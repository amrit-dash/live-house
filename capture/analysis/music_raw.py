"""Re-extract the music segments from the raw camera profiles with a simple, well-behaved colour
model (hue from white-balanced chroma via nearest calibration patches, brightness from the raw
level; dark LEDs are exactly 0).
The gradient-boosted decoder in decode_video.py biases unlit LEDs to ~(61,38,35) and darkens dim
colours, which hurts level / idle analysis.  Output: analysis/music_raw.npz
  key "<display>_<n>" -> float32 (frames,73,3) linear-calibrated RGB 0..255 ; fps 30"""
import numpy as np, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from music_common import ROOT
S = os.path.join(ROOT, 'sessions/20261203-070223')
prof = np.load(os.path.join(S, 'profiles.npy'), mmap_mode='r')
al = json.load(open(os.path.join(S, 'align.json')))
POS = np.array(al['positions']); a, b, fps = al['a'], al['b'], al['fps']
tl = json.load(open(os.path.join(S, 'timeline.json')))['segments']
tv = lambda t: a * t + b
def leds(f0, f1, rad=3):
    idx = np.clip(POS[:, None] + np.arange(-rad, rad + 1)[None], 0, prof.shape[1] - 1)
    return np.asarray(prof[f0:f1]).astype(np.float32)[:, idx].mean(2)      # (F,73,3)
# --- calibration: uniform patches
pat = next(s for s in tl if s['name'] == 'calib_patches')
X, Y = [], []
hold = pat['params']['hold_s']; t0 = tv(pat['t0'])
for k, c in enumerate(pat['params']['colors']):
    fa, fb = int((t0 + k * hold + 0.25) * fps), int((t0 + k * hold + 0.5) * fps)
    X.append(leds(fa, fb).mean(0)); Y.append(c)
X = np.array(X); Y = np.array(Y, np.float32)                             # (K,73,3),(K,3)
print('patches', X.shape, 'raw black', X[np.all(Y == 0, 1)].mean((0, 1)), 'raw white', X[np.all(Y == 255, 1)].mean((0, 1)))
black = X[np.all(Y == 0, 1)].mean(0)                                      # (73,3)
# Colour = hue/saturation from chroma (nearest calibration patches in white-balanced chroma space)
#          x brightness from the raw level.  Robust for dim / partly lit states.
whiteRGB = X[np.all(Y == 255, 1)].mean(0) - black                          # (73,3) per-LED white response
white = whiteRGB.max(-1)[None, :, None]
def chroma(R):
    W = np.clip(R / whiteRGB, 0, None); return W / (W.sum(-1, keepdims=True) + 1e-4)
bright = Y.max(1) >= 200                                                    # full-brightness patches only
Cc = chroma(X[bright] - black).mean(1)                                      # (K,3) patch chroma (LED-averaged)
Yc = Y[bright] / Y[bright].max(1, keepdims=True) * 255
def decode(R):
    c = chroma(R); sh = c.shape[:-1]; c = c.reshape(-1, 3)
    out = np.zeros_like(c)
    for a0 in range(0, len(c), 20000):
        d2 = ((c[a0:a0 + 20000, None] - Cc[None]) ** 2).sum(-1)
        nn = np.argsort(d2, 1)[:, :3]; w = 1 / (np.take_along_axis(d2, nn, 1) + 1e-4)
        out[a0:a0 + 20000] = (Yc[nn] * w[..., None]).sum(1) / w.sum(1, keepdims=True)
    lum = np.clip((R / whiteRGB).max(-1), 0, 1)
    lum[(R / white).max(-1) < 0.05] = 0
    return np.clip(out.reshape(*sh, 3) * lum[..., None], 0, 255)
pr = decode(X[bright] - black)
print('hue model MAE on bright patches', np.abs(pr - Y[bright][:, None]).mean().round(1))
out = {}
for s in tl:
    if s['name'] != 'music': continue
    fa, fb = int(tv(s['t0']) * fps), int(tv(s['t1']) * fps)
    R = leds(fa, fb) - black
    out[f"{s['params']['display']}_{s['params']['pattern']}"] = decode(R).astype(np.float32)
    out[f"raw_{s['params']['display']}_{s['params']['pattern']}"] = (R / whiteRGB).astype(np.float32)
np.savez_compressed(os.path.join(ROOT, 'analysis/music_raw.npz'), **out)
print('saved', len(out))
