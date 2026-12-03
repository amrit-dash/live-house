"""Decode a phone video of a capture/session.py run into per-LED colours per segment.

  .venv/bin/python capture/decode_video.py <video> <session dir>

Steps
 1. Bar geometry: brightest-over-time image of the first minutes -> bar mask -> bar axis (PCA).
 2. Every frame -> a 1-D colour profile along the axis (PROFILE bins, averaged across the bar).
    Profiles are cached in <session>/profiles.npy (float16) so later steps are fast.
 3. LED positions on the axis from the calibration walk (one LED lit at a time).
 4. Slates (LEDs 1-3 green + 10-bit index) -> video time of each segment; fit video = a*wall + b.
 5. Colour model trained on the calibration patches + mixed frames (sent RGB is in the timeline):
    features = camera RGB at the LED and its neighbours, target = RGB sent.
 6. Every segment -> <session>/decoded/<i>_<name>.npz with leds (frames, 73, 3) uint8 and fps,
    plus a contact sheet PNG (x = LED 1..73 left to right, y = time).
"""
import json
import os
import subprocess
import sys

import numpy as np
from PIL import Image
from sklearn.ensemble import HistGradientBoostingRegressor

N = 73
PROFILE = 600          # samples along the bar
WIDTH = 960            # decode width (keeps memory sane; ~13 px per LED)


def probe(video):
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=width,height,r_frame_rate,nb_frames:stream_side_data=rotation",
                          "-of", "json", video], capture_output=True, text=True, check=True).stdout
    s = json.loads(out)["streams"][0]
    num, den = map(int, s["r_frame_rate"].split("/"))
    return s, num / den


def frames(video, w, h, start=0.0, duration=None):
    cmd = ["ffmpeg", "-v", "error", "-ss", str(start), "-i", video]
    if duration:
        cmd += ["-t", str(duration)]
    cmd += ["-vf", f"scale={w}:{h}", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"]
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, bufsize=w * h * 3 * 4)
    size = w * h * 3
    while True:
        buf = p.stdout.read(size)
        if len(buf) < size:
            break
        yield np.frombuffer(buf, np.uint8).reshape(h, w, 3)
    p.wait()


# ------------------------------------------------------------------ 1. geometry
def find_bar(video, w, h, fps):
    """Max image over the first 4 minutes (sync + calibration light the whole bar)."""
    mx = np.zeros((h, w), np.float32)
    for i, f in enumerate(frames(video, w, h, 0, 240)):
        if i % 3 == 0:
            np.maximum(mx, f.max(2).astype(np.float32), out=mx)
    thr = np.percentile(mx, 99.0) * 0.5
    ys, xs = np.nonzero(mx > thr)
    pts = np.stack([xs, ys], 1).astype(np.float32)
    c = pts.mean(0)
    _, _, vt = np.linalg.svd(pts - c, full_matrices=False)
    axis, normal = vt[0], vt[1]
    t = (pts - c) @ axis
    n = (pts - c) @ normal
    t0, t1 = np.percentile(t, 0.5), np.percentile(t, 99.5)
    half = max(2.0, np.percentile(np.abs(n), 90))
    return {"center": c.tolist(), "axis": axis.tolist(), "normal": normal.tolist(),
            "t0": float(t0), "t1": float(t1), "half": float(half)}, mx


def sampler(geo, w, h):
    """Pixel indices for PROFILE bins x K across-bar samples."""
    c, a, nrm = map(np.array, (geo["center"], geo["axis"], geo["normal"]))
    ts = np.linspace(geo["t0"], geo["t1"], PROFILE)
    ns = np.linspace(-geo["half"], geo["half"], 5)
    P = c[None, None] + ts[:, None, None] * a[None, None] + ns[None, :, None] * nrm[None, None]
    x = np.clip(np.round(P[..., 0]).astype(int), 0, w - 1)
    y = np.clip(np.round(P[..., 1]).astype(int), 0, h - 1)
    return y, x


def profiles(video, w, h, geo, cache, max_t=None):
    if os.path.exists(cache):
        return np.load(cache)
    y, x = sampler(geo, w, h)
    out = []
    for i, f in enumerate(frames(video, w, h, 0, max_t)):
        out.append(f[y, x].mean(1).astype(np.float16))          # (PROFILE, 3)
        if i % 3000 == 0:
            print(f"  profiles: frame {i}", flush=True)
    arr = np.stack(out)
    np.save(cache, arr)
    return arr


# ------------------------------------------------------------------ 3/4. walk + slates
def led_positions(prof, fps, t_walk):
    """The walk lights LED 1..73 one at a time (Bluetooth makes the real step time uneven), so
    follow the single bright spot over the walk window, split it into plateaus, and fit evenly
    spaced LEDs between the first and last plateau."""
    a, b = int((t_walk - 0.3) * fps), int((t_walk + N * 0.15 * 2.5) * fps)
    peaks = []
    for f in range(a, min(b, len(prof))):
        lum = np.convolve(prof[f].astype(np.float32).sum(1), np.ones(5) / 5, mode="same")
        if lum.max() > 60 and (lum > 0.5 * lum.max()).sum() < PROFILE * 0.08:   # one small spot lit
            peaks.append(int(np.argmax(lum)))
    runs, cur = [], [peaks[0]]
    for p in peaks[1:]:
        if abs(p - np.median(cur)) <= 3:
            cur.append(p)
        else:
            runs.append(float(np.median(cur)))
            cur = [p]
    runs.append(float(np.median(cur)))
    # keep the monotonic walk only (a slate or the next segment can follow it)
    sign = np.sign(runs[min(5, len(runs) - 1)] - runs[0]) or 1
    walk = [runs[0]]
    for r in runs[1:]:
        if (r - walk[-1]) * sign < -10:
            break
        walk.append(r)
    runs = walk
    first, last = runs[0], runs[-1]
    print(f"  walk: {len(peaks)} spot frames, {len(runs)} plateaus, LED1 at {first:.0f}, LED{N} at {last:.0f}", flush=True)
    return np.round(np.linspace(first, last, N)).astype(int)


def leds_from_profile(prof_f, pos, rad=3):
    idx = np.clip(pos[:, None] + np.arange(-rad, rad + 1)[None], 0, PROFILE - 1)
    return prof_f[idx].astype(np.float32).mean(1)               # (N, 3)


def find_sync(prof, fps):
    """Video time of the first sync flash. Flashes are white 0.5 s / off 0.5 s, three times; the
    bar may already be lit before them, so find two consecutive short bright runs (flash 2 and 3)
    and step back one period."""
    lum = prof.astype(np.float32).mean((1, 2))
    hi = lum > (np.percentile(lum, 99) * 0.6)
    runs, start = [], 0
    for i in range(1, len(hi) + 1):
        if i == len(hi) or hi[i] != hi[start]:
            runs.append((bool(hi[start]), start, i - start))
            start = i
    short = lambda n: 0.25 * fps <= n <= 0.8 * fps                     # noqa: E731
    for k in range(len(runs) - 2):
        (b1, s1, n1), (d1, _, m1), (b2, _, n2) = runs[k:k + 3]
        if b1 and not d1 and b2 and short(n1) and short(m1) and short(n2):
            return s1 / fps - 1.0
    raise SystemExit("sync flashes not found")


def find_walk(prof, fps, search_s=240):
    """Video time the calibration walk starts: the longest run of frames where only one small
    spot is lit (nothing else in the programme looks like that for ~10 s)."""
    best, cur, start = (0, 0), 0, 0
    for f in range(min(len(prof), int(search_s * fps))):
        lum = np.convolve(prof[f].astype(np.float32).sum(1), np.ones(5) / 5, mode="same")
        spot = lum.max() > 60 and (lum > 0.5 * lum.max()).sum() < PROFILE * 0.05
        if spot:
            if cur == 0:
                start = f
            cur += 1
            if cur > best[0]:
                best = (cur, start)
        elif cur and not spot:
            cur = 0 if lum.max() > 60 else cur          # tolerate dark gaps between steps
    if best[0] < 5 * fps:
        raise SystemExit("calibration walk not found")
    return best[1] / fps


def read_slates(prof, fps, pos):
    """Return [(video_time_of_slate_end, index)]."""
    out, f, F = [], 0, len(prof)
    while f < F:
        L = leds_from_profile(prof[f], pos)
        g = L[:3]
        rest = L[15:].mean()
        if g[:, 1].mean() > 120 and g[:, 1].mean() > 2 * g[:, [0, 2]].mean() and rest < 40:
            # average the steady middle of the slate
            seg = [leds_from_profile(prof[k], pos) for k in range(f + 3, min(F, f + int(0.5 * fps)))]
            if not seg:
                f += 1
                continue
            m = np.mean(seg, 0)
            bits = [(1 if m[i, 1] > 0.5 * m[i, 0] and m[i].mean() > 60 else 0) for i in range(4, 14)]
            idx = int("".join(map(str, bits)), 2)
            out.append(((f / fps) + 0.6, idx))
            f += int(0.8 * fps)
        else:
            f += 1
    return out


# ------------------------------------------------------------------ 5. colour model
def features(L):
    pad = np.pad(L, ((2, 2), (0, 0)), mode="edge") / 255.0
    neigh = np.concatenate([pad[k:k + N] for k in range(5)], 1)
    tot = L.sum(1, keepdims=True) + 1e-3
    pos = (np.arange(N) / (N - 1))[:, None]
    return np.concatenate([neigh, L / tot, pos], 1)


def train(prof, fps, to_video, segs):
    X, Y = [], []
    for s in segs:
        if s["name"] not in ("calib_patches", "calib_mixed"):
            continue
        frames_sent = ([[c] * N for c in s["params"]["colors"]] if s["name"] == "calib_patches" else s["params"]["frames"])
        # Real step = hold + Bluetooth send time (~0.625 s, not 0.6): derive it from the logged span.
        hold = (s["t1"] - s["t0"] - 0.2) / len(frames_sent)
        t0 = to_video(s["t0"])
        for k, sent in enumerate(frames_sent):
            a, b = int((t0 + k * hold + 0.25) * fps), int((t0 + k * hold + 0.5) * fps)
            for f in range(a, max(a + 1, b)):
                if f < len(prof):
                    X.append(features(leds_from_profile(prof[f], POS)))
                    Y.append(np.array(sent, np.float32))
    X, Y = np.concatenate(X), np.concatenate(Y)
    models = [HistGradientBoostingRegressor(max_iter=300, learning_rate=0.08).fit(X, Y[:, c]) for c in range(3)]
    pred = np.stack([m.predict(X) for m in models], 1)
    print(f"  colour model: {len(X)} samples, train MAE {np.abs(pred - Y).mean():.1f}", flush=True)
    return models


def decode_leds(models, prof_f):
    X = features(leds_from_profile(prof_f, POS))
    return np.clip(np.stack([m.predict(X) for m in models], 1), 0, 255)


# ------------------------------------------------------------------ main
def main(video, sess, max_t=None):
    tl = json.load(open(os.path.join(sess, "timeline.json")))
    segs = tl["segments"]
    s, fps = probe(video)
    vw, vh = int(s["width"]), int(s["height"])
    w, h = WIDTH, int(round(WIDTH * vh / vw / 2) * 2)
    print(f"video {vw}x{vh} @ {fps:.2f} fps -> {w}x{h}", flush=True)
    geo_path = os.path.join(sess, "geometry.json")
    if os.path.exists(geo_path):
        geo = json.load(open(geo_path))
    else:
        geo, mx = find_bar(video, w, h, fps)
        json.dump(geo, open(geo_path, "w"))
        Image.fromarray(np.clip(mx, 0, 255).astype(np.uint8)).save(os.path.join(sess, "max.png"))
    prof = profiles(video, w, h, geo, os.path.join(sess, "profiles.npy"), max_t)
    print(f"  {len(prof)} profiles", flush=True)

    # coarse alignment from the sync flash, then LED positions from the walk, then slates
    sync = next(x for x in segs if x["name"] == "sync")
    walk = next(x for x in segs if x["name"] == "calib_walk")
    off = find_walk(prof, fps) - walk["t0"]
    print(f"  walk starts at video {walk['t0'] + off:.2f} s", flush=True)
    global POS
    POS = led_positions(prof, fps, walk["t0"] + off)
    slates = read_slates(prof, fps, POS)
    # Pair each detected slate with the segment whose expected slate time is nearest (sync gives
    # a good first guess); the decoded index is only a cross-check because the diffuser blurs bits.
    starts = np.array([x["t0"] for x in segs if x["i"] >= 0])
    idxs = [x["i"] for x in segs if x["i"] >= 0]
    pairs, agree = [], 0
    for tv, code in slates:
        exp = starts + off - 0.3                                       # slate ends ~0.3 s before t0
        k = int(np.argmin(np.abs(exp - tv)))
        if abs(exp[k] - tv) < 1.0:
            pairs.append((starts[k], tv + 0.3))
            agree += code == idxs[k]
    wall, vid = np.array(pairs).T
    a, b = np.polyfit(wall, vid, 1)
    keep = np.abs(vid - (a * wall + b)) < 0.25
    a, b = np.polyfit(wall[keep], vid[keep], 1)
    print(f"  slates read {len(slates)}, paired {len(pairs)} (codes agree {agree}), kept {keep.sum()}, "
          f"drift {a - 1:+.2e}", flush=True)
    to_video = lambda t: a * t + b                                        # noqa: E731
    json.dump({"positions": POS.tolist(), "a": a, "b": b, "fps": fps}, open(os.path.join(sess, "align.json"), "w"))

    models = train(prof, fps, to_video, segs)
    out = os.path.join(sess, "decoded")
    os.makedirs(out, exist_ok=True)
    for sg in segs:
        if sg["i"] < 0:
            continue
        fa, fb = int(to_video(sg["t0"]) * fps), int(to_video(sg["t1"]) * fps)
        if fb >= len(prof):
            continue                                   # beyond the usable part of the video
        leds = np.stack([decode_leds(models, prof[f]) for f in range(fa, min(fb, len(prof)))]).astype(np.uint8)
        tag = f"{sg['i']:04d}_{sg['name']}"
        np.savez_compressed(os.path.join(out, tag + ".npz"), leds=leds, fps=fps, params=json.dumps(sg["params"]))
        img = np.repeat(np.repeat(leds, 4, 1), 1, 0)
        Image.fromarray(img).save(os.path.join(out, tag + ".png"))
        print(f"  {tag}: {len(leds)} frames", flush=True)


if __name__ == "__main__":
    # optional 3rd arg: only use the first N seconds of video (e.g. camera settings changed later)
    main(sys.argv[1], sys.argv[2], float(sys.argv[3]) if len(sys.argv) > 3 else None)
