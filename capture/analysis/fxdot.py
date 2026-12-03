"""Track a single moving dot (bounce / stack runner / chase / dot-on-solid): per-frame centroid of
the strongest z-scored deviation. Returns t, x (NaN when nothing stands out)."""
import numpy as np
from fxmetrics import zscore, FPS

def track(K, thr=2.5, excl=None):
    Z = zscore(K); A = np.abs(Z).sum(-1)       # (T,73)
    if excl is not None: A[:, excl] = 0
    x = np.full(len(A), np.nan)
    for t, a in enumerate(A):
        i = int(a.argmax())
        if a[i] < thr * (np.median(a) + 0.3): continue
        lo, hi = max(0, i - 2), min(73, i + 3); w = a[lo:hi] - np.median(a)
        w = np.clip(w, 0, None); x[t] = (np.arange(lo, hi) * w).sum() / (w.sum() + 1e-9)
    return np.arange(len(A)) / FPS, x
