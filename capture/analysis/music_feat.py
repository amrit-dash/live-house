"""Feature helpers for the music-mode analysis (fill length / peak tracking from raw brightness)."""
import numpy as np, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from music_common import ROOT, volume
D = np.load(os.path.join(ROOT, 'analysis/music_raw.npz'))
FPS = 30
def lum(key): return D['raw_' + key].max(-1)              # (F,73) 0..~1
def is_magenta(key):
    c = D[key]; return (c[..., 0] > 60) & (c[..., 2] > 40) & (c[..., 1] < 0.45 * c[..., 0])
def fill_and_peak(key, origin, peak=True, thr=0.12):
    """origin: 'start' (LED1), 'end' (LED73), 'centre'.  Returns L(t) = contiguous lit LEDs from the
    origin (non-peak colour) and P(t) = distance of the farthest lit LED (the peak dot)."""
    l = lum(key); m = l > thr
    if peak: body = m & ~is_magenta(key)
    else: body = m
    if origin == 'end': m, body = m[:, ::-1], body[:, ::-1]
    if origin == 'centre':
        half = lambda a: a[:, 36:] | a[:, 36::-1]          # fold around LED 37 (index 36)
        m, body = half(m), half(body)
    n = m.shape[1]; L = np.zeros(len(m)); P = np.zeros(len(m))
    for f in range(len(m)):
        b = body[f]; k = 0; gap = 0
        for i in range(n):
            if b[i]: k = i + 1; gap = 0
            else:
                gap += 1
                if gap > 2: break
        L[f] = k
        idx = np.where(m[f])[0]; P[f] = idx.max() + 1 if len(idx) else 0
    return L, P
