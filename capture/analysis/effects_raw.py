"""Re-extract every built-in-effect segment from the raw camera profiles (same colour model as
music_raw.py: hue from white-balanced chroma via nearest full-brightness calibration patches,
brightness from the raw level, dark LEDs exactly 0). The gradient-boosted decoder used for the
decoded/*.npz files reads unlit LEDs as dim red/brown and shifts the hue of dim colours.
Output: analysis/effects_raw.npz  key "<n>" -> uint8 (frames,73,3), fps 30."""
import json, os
import numpy as np
from common import ROOT, SESSIONS
HERE = os.path.dirname(os.path.abspath(__file__))

def session(sid, out):
    S = os.path.join(ROOT, 'sessions', sid)
    prof = np.load(os.path.join(S, 'profiles.npy'), mmap_mode='r')
    al = json.load(open(os.path.join(S, 'align.json')))
    POS = np.array(al['positions']); a, b, fps = al['a'], al['b'], al['fps']
    tl = json.load(open(os.path.join(S, 'timeline.json')))['segments']
    tv = lambda t: a * t + b
    def leds(f0, f1, rad=3):
        idx = np.clip(POS[:, None] + np.arange(-rad, rad + 1)[None], 0, prof.shape[1] - 1)
        return np.asarray(prof[f0:f1]).astype(np.float32)[:, idx].mean(2)
    pat = next(s for s in tl if s['name'] == 'calib_patches')
    X, Y = [], []; hold = pat['params']['hold_s']; t0 = tv(pat['t0'])
    for k, c in enumerate(pat['params']['colors']):
        fa, fb = int((t0 + k * hold + 0.25) * fps), int((t0 + k * hold + 0.5) * fps)
        X.append(leds(fa, fb).mean(0)); Y.append(c)
    X = np.array(X); Y = np.array(Y, np.float32)
    black = X[np.all(Y == 0, 1)].mean(0)
    whiteRGB = X[np.all(Y == 255, 1)].mean(0) - black
    white = whiteRGB.max(-1)[None, :, None]
    def chroma(R):
        W = np.clip(R / whiteRGB, 0, None); return W / (W.sum(-1, keepdims=True) + 1e-4)
    bright = Y.max(1) >= 200
    Cc = chroma(X[bright] - black).mean(1); Yc = Y[bright] / Y[bright].max(1, keepdims=True) * 255
    def decode(R):
        c = chroma(R); sh = c.shape[:-1]; c = c.reshape(-1, 3); o = np.zeros_like(c)
        for a0 in range(0, len(c), 20000):
            d2 = ((c[a0:a0 + 20000, None] - Cc[None]) ** 2).sum(-1)
            nn = np.argsort(d2, 1)[:, :3]; w = 1 / (np.take_along_axis(d2, nn, 1) + 1e-4)
            o[a0:a0 + 20000] = (Yc[nn] * w[..., None]).sum(1) / w.sum(1, keepdims=True)
        raw = (R / whiteRGB).max(-1)
        lum = level(raw) if level is not None else np.clip(raw, 0, 1)
        lum[(R / white).max(-1) < 0.05] = 0
        return np.clip(o.reshape(*sh, 3) * lum[..., None], 0, 255)
    # Brightness: the camera response is strongly compressive (20% drive already reads ~0.7 of
    # full), so invert it with the curve measured on the uniform colour patches (drive 51/128/255).
    level = None
    rawl = ((X - black) / whiteRGB).max(-1).mean(1); drive = Y.max(1)
    pts = [(0.05, 0.0)] + [(float(np.median(rawl[np.abs(drive - d) < 2])), d / 255) for d in (51, 127.5, 255)]
    px, py = np.array(pts).T
    level = lambda r: np.interp(r, px, py)
    print(sid, 'response raw->drive', [(round(a_, 3), round(b_, 2)) for a_, b_ in pts])
    pr = decode(X[bright] - black)
    half = (Y.max(1) > 100) & (Y.max(1) < 140)
    ph = decode(X[half] - black)
    print(sid, 'fps', fps, 'MAE bright', np.abs(pr - Y[bright][:, None]).mean().round(1), 'MAE half', np.abs(ph - Y[half][:, None]).mean().round(1),
          'half-level lum', (ph.max(-1).mean()).round(0))
    for s in tl:
        if s['name'] != 'effect': continue
        fa, fb = int(tv(s['t0']) * fps), int(tv(s['t1']) * fps)
        out[str(s['params']['n'])] = np.round(decode(leds(fa, fb) - black)).astype(np.uint8)

if __name__ == '__main__':
    out = {}
    for sid in SESSIONS: session(sid, out)
    np.savez_compressed(os.path.join(HERE, 'effects_raw.npz'), **out)
    print('saved', len(out), {k: v.shape for k, v in list(out.items())[:3]})
