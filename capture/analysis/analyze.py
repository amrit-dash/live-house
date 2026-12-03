"""Per-effect motion/colour metrics -> metrics.json (+ compact table on stdout).

Metrics: static background, loop periods (frame self-difference vs lag), drift velocity of the
left/right halves (LEDs/s, + = toward LED73), colour census and colour run-lengths at probe LEDs.
"""
import json, os, sys
import numpy as np
from common import load_all

HERE = os.path.dirname(os.path.abspath(__file__))
NAMES = 'RGBYCMW'
PURE = np.array([[1,0,0],[0,1,0],[0,0,1],[1,1,0],[0,1,1],[1,0,1],[1,1,1]], float)

def med3(a):
    p = np.concatenate([a[:1], a, a[-1:]])
    return np.median(np.stack([p[:-2], p[1:-1], p[2:]]), 0).astype(np.uint8)

def classify(a):
    """-> (cls, v): cls -1 off, 0..6 RGBYCMW, 7 unsure ; dim flag via v."""
    a = a.astype(float); v = a.max(-1)
    ch = a / np.maximum(v, 1)[..., None]
    d = np.linalg.norm(ch[..., None, :] - PURE, axis=-1)
    o = np.sort(d, -1); cls = d.argmin(-1)
    cls = np.where((o[..., 0] < 0.48) & (o[..., 1] - o[..., 0] > 0.12), cls, 7)
    cls = np.where(v < 28, -1, cls)
    return cls, v

def dlag(a, maxlag):
    x = a.astype(np.int16)
    return np.array([np.abs(x[l:] - x[:-l]).mean() if l else 0 for l in range(maxlag)])

def velocity(a, lo, hi):
    """Drift of moving edges in columns lo:hi. Cross-correlates the frame-to-frame change maps
    (only moving edges are non-zero) at dt=2,3,4 frames. Returns (LEDs/frame, peak quality)."""
    x = a.astype(np.int16)
    e = np.abs(x[1:] - x[:-1]).sum(-1).astype(np.float32)[:, lo:hi]
    e = np.where(e > 60, e, 0); S = 16; W = e.shape[1]; num = den = 0.0; qs = []
    for dt in (2, 3, 4):
        f0, f1 = e[:-dt], e[dt:]; c = []
        for s in range(-S, S + 1):
            if s >= 0: v = (f1[:, s:] * f0[:, :W - s]).sum() / max(W - s, 1)
            else: v = (f1[:, :s] * f0[:, -s:]).sum() / max(W + s, 1)
            c.append(v)
        c = np.array(c); i = int(c.argmax()); sub = 0.0
        if c[i] <= 0: continue
        if 0 < i < 2 * S:
            d = c[i-1] - 2 * c[i] + c[i+1]
            if d < 0: sub = 0.5 * (c[i-1] - c[i+1]) / d
        if abs(i - S) >= S: continue
        num += dt * (i - S + sub); den += dt * dt; qs.append(c[i] / (c.sum() + 1e-6))
    if not den: return 0.0, 0.0
    return num / den, float(np.mean(qs))

def runs(cls, v, fps):
    out = []; s = 0
    lab = [('.' if c < 0 else '?' if c == 7 else (NAMES[c] if vv >= 170 else NAMES[c].lower())) for c, vv in zip(cls, v)]
    for i in range(1, len(lab) + 1):
        if i == len(lab) or lab[i] != lab[s]:
            if i - s >= 3: out.append((lab[s], round((i - s) / fps, 2)))
            s = i
    return out

def analyse(n, leds, fps):
    a = med3(leds); T = len(a); m = {'n': n, 'frames': T}
    med = np.median(a, 0); near = np.abs(a.astype(int) - med).sum(2) < 60
    m['bg'] = [int(x) for x in np.median(med, 0)]; m['bgfrac'] = round(float(near.mean()), 3)
    m['bg_led_min'] = round(float(near.mean(0).min()), 3)
    D = dlag(a, T - 45); m['Dmed'] = round(float(np.median(D[5:])), 1)
    mins = [l for l in range(4, len(D) - 1) if D[l] <= D[l-1] and D[l] <= D[l+1] and D[l] < 0.6 * np.median(D[5:])]
    # merge adjacent
    mm = []
    for l in mins:
        if mm and l - mm[-1] <= 2:
            if D[l] < D[mm[-1]]: mm[-1] = l
        else: mm.append(l)
    m['minima'] = [(round(l / fps, 2), round(float(D[l]), 1)) for l in mm[:12]]
    if mm:
        best = min(D[l] for l in mm)
        full = next(l for l in mm if D[l] <= best * 1.35 + 2.5)
        m['loop_s'] = round(full / fps, 3); m['loop_D'] = round(float(D[full]), 1); m['motion_s'] = round(mm[0] / fps, 3)
    else:
        m['loop_s'] = None; m['motion_s'] = None
    m['D1'] = round(float(D[1]), 1)
    vl, rl = velocity(a, 0, 36); vr, rr = velocity(a, 37, 73); va, ra = velocity(a, 0, 73)
    m['vel'] = {'left': round(vl * fps, 1), 'right': round(vr * fps, 1), 'all': round(va * fps, 1), 'q': [round(rl, 2), round(rr, 2), round(ra, 2)]}
    cls, v = classify(a)
    cen = {}
    for c in range(-1, 8):
        for dim in (0, 1):
            f = float(((cls == c) & ((v < 170) == bool(dim))).mean())
            if f > 0.01: cen[('.' if c < 0 else '?' if c == 7 else NAMES[c].lower() if dim else NAMES[c])] = round(f, 3)
    m['census'] = cen
    m['spatial_std'] = round(float(a.astype(float).std(1).mean()), 1)   # 0 = whole bar uniform
    m['temporal_std'] = round(float(a.astype(float).mean(1).std(0).mean()), 1)
    m['probes'] = {str(x + 1): runs(cls[:, x], v[:, x], fps)[:40] for x in (0, 18, 36, 54, 72)}
    return m

if __name__ == '__main__':
    E = load_all(); out = {}
    for n in sorted(E):
        leds, fps, _ = E[n]; m = analyse(n, leds, fps); out[n] = m
        print('%3d bg%s %.2f/%.2f loop %s (D %s/%s) mot %s | v L%+.0f R%+.0f A%+.0f q%s | sp %.0f tm %.0f | %s' % (
            n, m['bg'], m['bgfrac'], m['bg_led_min'], m['loop_s'], m.get('loop_D'), m['Dmed'], m['motion_s'],
            m['vel']['left'], m['vel']['right'], m['vel']['all'], m['vel']['q'], m['spatial_std'], m['temporal_std'],
            ' '.join('%s%.0f' % (k, v * 100) for k, v in m['census'].items())))
    json.dump(out, open(os.path.join(HERE, 'metrics.json'), 'w'), indent=1, default=float)
