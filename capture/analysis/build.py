"""SUPERSEDED: the app no longer replays clips (effects.bin was dropped); effects are parametric
models written by fxbuild.py. Running this rewrites effects.json without models: run fxbuild.py after.

Build the in-app replay clips: web/data/effects.bin + effects.json, and analysis/effects_sheet.png.

Per effect: pick the shortest seamless loop that covers the full colour cycle (a few repeats of it
when it is shorter than ~4 s, the whole recording when there is no loop), denoise (temporal median
of 3 that keeps moving dots), snap confident near-primary colours to pure values at one of two
brightness levels, resample 30 -> 15 fps, quantise to uint8.
"""
import json, os, sys
import numpy as np
from PIL import Image, ImageDraw
from common import load_all, HERE, ROOT
from analyze import classify, PURE, dlag
from effects_meta import M

FPS_OUT = 15
GAMMA = 2.2
DIM, FULLV = 170, 255          # two firmware drive levels; dim measures ~0.35-0.45 of full drive = ~170 after display gamma
WEB = os.path.join(os.path.dirname(ROOT), 'web', 'data')
MAX_BYTES = 6 * 1024 * 1024

def denoise(a):
    """Temporal median of 3, except where a pixel that differs from the median is supported by a
    similar pixel within +-4 LEDs in the previous or next frame (a moving dot or edge)."""
    x = a.astype(np.int16)
    p = np.concatenate([x[:1], x, x[-1:]])
    med = np.median(np.stack([p[:-2], p[1:-1], p[2:]]), 0).astype(np.int16)
    dev = np.abs(x - med).sum(-1) > 60
    sup = np.zeros(dev.shape, bool)
    for other in (p[:-2], p[2:]):
        for dx in range(-4, 5):
            if dx == 0: continue
            sh = np.roll(other, dx, axis=1)
            ok = np.abs(sh - x).sum(-1) < 90
            if dx > 0: ok[:, :dx] = False
            else: ok[:, dx:] = False
            sup |= ok
    out = np.where((dev & sup)[..., None], x, med)
    return out.astype(np.uint8)

def encode(a):
    """Linear LED drive -> display-ready value (gamma 2.2), hue preserved."""
    v = a.max(-1, keepdims=True).astype(np.float32)
    g = np.where(v > 0, 255.0 * (v / 255.0) ** (1 / GAMMA) / np.maximum(v, 1), 0)
    return np.clip(np.round(a * g), 0, 255).astype(np.uint8)

def snap(a, dots):
    cls, v = classify(a)                      # -1 off, 0..6 RGBYCMW, 7 unsure
    out = encode(a); conf = (cls >= 0) & (cls < 7)
    pure = PURE[np.clip(cls, 0, 6)]
    # full vs dim is decided on a 3-frame x 7-LED median of the brightness, so single noisy pixels
    # inside a solid area cannot flip level
    vp = np.pad(v, ((1, 1), (3, 3)), mode='edge')
    vs = np.median(np.stack([vp[dt:dt + v.shape[0], dx:dx + v.shape[1]] for dt in range(3) for dx in range(7)]), 0)
    lvl = np.where(np.abs(vs - v.astype(np.float32)) < 90, vs, v)      # keep a pixel's own value at real edges
    full = conf & (lvl >= 150); dim = conf & (v >= 60) & (lvl < 150)
    if dots:   # motion-smeared 1-LED dots: promote the local peak of a faint streak to the dim level
        vv = v.astype(np.int16); l = np.roll(vv, 1, 1); r = np.roll(vv, -1, 1); l[:, 0] = 0; r[:, -1] = 0
        dim |= conf & (v >= 22) & (v < 60) & (vv >= l) & (vv >= r) & (np.maximum(l, r) < 60)
    out[full] = (pure[full] * FULLV).astype(np.uint8)
    out[dim] = (pure[dim] * DIM).astype(np.uint8)
    out[v < 14] = 0
    return out

def pick_loop(a, L0, fps, target_s=4.0, max_s=9.0):
    """(start, length) in source frames: k repeats of the base period L0 (frames), k chosen so the
    clip is >= target_s when the recording allows, start chosen for the smallest seam."""
    T = len(a); D = dlag(a, min(T - 30, int(max_s * fps) + L0 + 8))
    cands = []
    for k in range(1, 40):
        c = k * L0; w = 1 + k // 2
        if c + w >= len(D): break
        l = max(4, c - w) + int(np.argmin(D[max(4, c - w):c + w + 1])); cands.append((l, D[l]))
        if l / fps >= target_s: break
    best = min(d for _, d in cands)
    ok = [(l, d) for l, d in cands if d <= best * 1.4 + 1.0]
    lag = next((l for l, d in ok if l / fps >= target_s), ok[-1][0])
    x = a.astype(np.int16)
    seam = np.array([np.abs(x[s + lag] - x[s]).mean() for s in range(0, T - lag)])
    s = int(np.argmin(seam[:max(1, min(len(seam), 240))]))
    return s, lag, float(seam[s])

def build():
    E = load_all(); metrics = json.load(open(os.path.join(HERE, 'metrics.json')))
    index = {}; blobs = []; offset = 0; clips = {}
    for n in sorted(M):
        meta = M[n]; mt = metrics[str(n)]; leds, fps, _ = E[n]; src = 'own recording'
        if n == 2:      # full fill cycle exists only inside the 255 demo recording
            leds = E[255][0][308:1462]; src = '255 demo recording, 10.3-48.7 s'
        a = denoise(leds)
        loop = meta['loop']; L = mt['loop_s'] if loop == 'auto' else loop
        if loop == 'full' or L is None:
            s, lag, seam = 0, len(a), None; looped = False
        else:
            s, lag, seam = pick_loop(a, int(round(L * fps)), fps); looped = True
        clip = a[s:s + lag]
        if meta['clean'] == 'snap': clip = snap(clip, meta['dots'])
        else: clip = encode(np.where(clip.max(-1, keepdims=True) < 14, 0, clip).astype(np.uint8))
        nout = max(2, int(round(len(clip) * FPS_OUT / fps)))
        idx = np.minimum(np.round(np.arange(nout) * fps / FPS_OUT).astype(int), len(clip) - 1)
        out = np.ascontiguousarray(clip[idx]); clips[n] = out
        cyc = meta['cycle'] if meta['cycle'] else (L if isinstance(L, (int, float)) else None)
        e = {'name': meta['name'], 'desc': meta['desc'], 'family': meta['family'], 'dir': meta['dir'],
             'ledsPerSec': meta['ledsPerSec'], 'colours': meta['colours'],
             'cycleS': round(float(cyc), 2) if cyc else None, 'offset': offset, 'frames': int(nout), 'speedRecorded': 100,
             'structure': meta['structure'], 'motionS': mt['motion_s'], 'clipS': round(nout / FPS_OUT, 2),
             'loops': looped, 'fullCycleCaptured': bool(meta['captured']), 'source': src}
        if seam is not None: e['seamMAE'] = round(seam, 1)
        if meta['note']: e['note'] = meta['note']
        index[str(n)] = e; blobs.append(out.tobytes()); offset += out.nbytes
    assert offset <= MAX_BYTES, offset
    os.makedirs(WEB, exist_ok=True)
    open(os.path.join(WEB, 'effects.bin'), 'wb').write(b''.join(blobs))
    doc = {'fps': FPS_OUT, 'leds': 73, 'format': 'uint8 RGB, frames x 73 x 3 per effect at byte offset; LED index 0 = LED1 (controller end)',
           'dimLevel': DIM, 'recorded': {'speed': 100, 'brightness': 100, 'captureFps': 30},
           'notes': 'Clips come from the raw camera profiles (analysis/effects_raw.py), not the decoded/*.npz reader output. '
                    'Values are display-ready: linear LED drive encoded with gamma 2.2. The firmware uses two drive levels: full (255) and dim (~35-45%% drive, stored as %d).' % DIM,
           'effects': index}
    json.dump(doc, open(os.path.join(WEB, 'effects.json'), 'w'), ensure_ascii=False, indent=1)
    print('effects.bin', offset, 'bytes; frames', offset // 219)
    return clips, index

def sheet(clips, index, path, rows_max=360, per_row=17):
    ns = sorted(clips); W = 73 * 2 + 8; H = rows_max + 30
    nrows = (len(ns) + per_row - 1) // per_row
    im = Image.new('RGB', (W * per_row, H * nrows), (34, 34, 34)); dr = ImageDraw.Draw(im)
    for i, n in enumerate(ns):
        c = clips[n]; x0 = (i % per_row) * W; y0 = (i // per_row) * H
        reps = c if len(c) >= rows_max else np.concatenate([c] * (rows_max // len(c) + 1))   # tile loops to show the seam
        t = Image.fromarray(reps[:rows_max]).resize((146, rows_max), Image.NEAREST)
        im.paste(t, (x0, y0 + 26))
        dr.text((x0 + 1, y0 + 1), '%d %s' % (n, index[str(n)]['name'].replace('←', '<').replace('→', '>').replace('↔', '<>')[:24]), fill=(255, 255, 255))
        dr.text((x0 + 1, y0 + 13), '%df %.1fs%s' % (len(c), len(c) / FPS_OUT, '' if index[str(n)]['loops'] else ' full'), fill=(170, 170, 170))
        if len(c) < rows_max:
            for k in range(len(c), rows_max, len(c)): dr.line([(x0 + 146, y0 + 26 + k), (x0 + 150, y0 + 26 + k)], fill=(255, 255, 255))
    im.save(path)

if __name__ == '__main__':
    clips, index = build()
    sheet(clips, index, os.path.join(HERE, 'effects_sheet.png'))
    for n in sorted(clips):
        e = index[str(n)]; print(n, e['frames'], e['clipS'], e['cycleS'], e.get('seamMAE'))
