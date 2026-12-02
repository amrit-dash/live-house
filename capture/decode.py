"""Turn raw recordings into real per-LED colours and package them for the app.

For every capture/recordings/*.npz: decode each camera frame with the trained reader, rescale
from recording brightness to full brightness, resample to a steady 15 fps, and write
  js/recorded.bin   uint8 frames, all modes back to back (frames x 73 x RGB)
  js/recorded.json  index: mode key -> {offset, frames, fps, loop_s, kind, id, layout}
Previews then replay exactly what the bar did.
"""
import glob
import json
import os
import pickle

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
FPS = 15

reader = pickle.load(open(os.path.join(HERE, "reader.pkl"), "rb"))
model, maxv = reader["model"], reader["maxv"]
N = 73


def features(seen_f, scene_f):
    pad = np.pad(seen_f, ((2, 2), (0, 0)), mode="edge")
    neigh = np.concatenate([pad[k:k + N] for k in range(5)], 1) / 255.0
    pos = (np.arange(N) / (N - 1))[:, None]
    sc = np.full((N, 1), scene_f / 255.0)
    tot = seen_f.sum(1, keepdims=True) + 1e-3
    return np.concatenate([neigh, seen_f / tot, pos, sc], 1)


def decode(samples, scene):
    X = np.concatenate([features(s, sc) for s, sc in zip(samples, scene)])
    pred = np.stack([m.predict(X) for m in model], 1) if isinstance(model, list) else model.predict(X)
    return np.clip(pred, 0, maxv).reshape(len(samples), N, 3)


def loop_length(frames, fps):
    """Shortest repeat period (s) by autocorrelation of the whole frame, else full clip."""
    x = frames.reshape(len(frames), -1).astype(np.float32)
    x -= x.mean(0)
    best, best_s = None, 0.0
    for lag in range(int(fps * 0.8), len(x) - int(fps * 0.8)):
        a, b = x[:-lag], x[lag:]
        den = np.sqrt((a * a).sum() * (b * b).sum()) + 1e-6
        c = (a * b).sum() / den
        if c > 0.85 and c > best_s:
            best, best_s = lag, c
            break
    return (best / fps) if best else len(frames) / fps


index, blobs, offset = {}, [], 0
for path in sorted(glob.glob(os.path.join(HERE, "recordings", "*.npz"))):
    d = np.load(path)
    t, rgb = d["t"], decode(d["samples"], d["scene"])
    level = float(d["brightness"]) / 100 * 255           # what full brightness was scaled to
    rgb = np.clip(rgb / max(level, 1) * 255, 0, 255)
    # the camera renders white LEDs as lavender: low-saturation bright colours -> neutral white
    mx, mn = rgb.max(2), rgb.min(2)
    whiteish = (mn > 0.55 * mx) & (mx > 60)
    rgb[whiteish] = mx[whiteish][:, None]
    rgb[mx < 18] = 0                                       # dim speckle -> off
    grid = np.arange(0, t[-1], 1 / FPS)
    res = np.stack([np.stack([np.interp(grid, t, rgb[:, i, c]) for c in range(3)], 1) for i in range(N)], 1)
    frames = res.round().astype(np.uint8)
    key = os.path.basename(path)[:-4]
    index[key] = {"offset": offset, "frames": len(frames), "fps": FPS, "loop_s": round(loop_length(frames, FPS), 2),
                  "kind": str(d["kind"]), "id": int(d["id"]), **({"layout": str(d["layout"])} if "layout" in d else {})}
    blobs.append(frames.tobytes())
    offset += len(frames)
    print(f"{key}: {len(frames)} frames, loop {index[key]['loop_s']} s", flush=True)

open(os.path.join(ROOT, "js", "recorded.bin"), "wb").write(b"".join(blobs))
json.dump({"leds": N, "modes": index}, open(os.path.join(ROOT, "js", "recorded.json"), "w"))
print(f"wrote js/recorded.bin ({sum(len(b) for b in blobs) / 1e6:.1f} MB) and js/recorded.json ({len(index)} modes)")
