"""Shared loaders + motion/structure metrics for comparing built-in-effect models with footage.

Reference footage:
  speed 100: effects_raw.npz (clean re-decode, linear drive 0..255, 30 fps, 24 s)
  speed 50 : ../recordings/effect_<n>.npz (8 s, irregular ~30 fps; colours unreliable, geometry good)
Model dumps: uint8 linear-drive*255 (frames, 73, 3) written by dump_models.mjs.
"""
import os, json
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
FPS = 30.0
_raw = None

def ref(n, speed):
    """-> float32 (T,73,3) 0..1 (linear drive for 100; raw decode for 50), uniform 30 fps."""
    global _raw
    if speed == 100:
        if _raw is None: _raw = np.load(os.path.join(HERE, 'effects_raw.npz'))
        return _raw[str(n)].astype(np.float32) / 255
    d = np.load(os.path.join(ROOT, 'recordings', f'effect_{n}.npz'), allow_pickle=True)
    t, s = d['t'], d['samples'].astype(np.float32) / 255
    tt = np.arange(0, t[-1], 1 / FPS)
    i = np.clip(np.searchsorted(t, tt), 1, len(t) - 1)
    w = ((tt - t[i - 1]) / np.maximum(t[i] - t[i - 1], 1e-6))[:, None, None]
    return s[i - 1] * (1 - w) + s[i] * w

def zscore(K):
    """Per-LED, per-channel z-score over time (kills the static camera gradient)."""
    m = K.mean(0, keepdims=True); s = K.std(0, keepdims=True)
    return (K - m) / (s + 0.02)

def shift(F, d):
    """Shift frames F (T,X,C) by d LEDs toward higher index (sub-LED linear). NaN outside."""
    T, X, C = F.shape
    x = np.arange(X) - d
    i0 = np.floor(x).astype(int); w = (x - i0)[None, :, None]
    ok = (i0 >= 0) & (i0 + 1 < X)
    i0c = np.clip(i0, 0, X - 1); i1c = np.clip(i0 + 1, 0, X - 1)
    o = F[:, i0c] * (1 - w) + F[:, i1c] * w
    o[:, ~ok] = np.nan
    return o

def _vs(Zh, v, k, L, fps):
    E = Zh[k:] - Zh[:-k]
    a = shift(E[:-L], v * L / fps); b = E[L:]
    m = ~np.isnan(a)
    a = np.where(m, a, 0); b = np.where(m, b, 0)
    return (a * b).sum() / (np.sqrt((a * a).sum() * (b * b).sum()) + 1e-9)

def vel_score(Z, v, fps=FPS, D=5.0, lo=0, hi=73, short=True):
    """Normalised correlation of temporal-difference maps (only moving edges are non-zero):
    E_t = Z[t+k]-Z[t] shifted by v*L/fps vs E_{t+L}. Minimum over a long lag (~D LEDs of motion)
    and 1-2 frame lags, so periodic patterns cannot alias to a wrong speed."""
    Zh = Z[:, lo:hi]; T = len(Zh)
    av = max(abs(v), 1e-6)
    k = int(np.clip(round(1.5 / av * fps), 1, T // 6))
    L = int(np.clip(round(D / av * fps), 1, T // 4))
    sc = [_vs(Zh, v, k, L, fps)]
    if short:
        for L2 in (1, 2):
            if L2 < L: sc.append(_vs(Zh, v, 1, L2, fps))
    return min(sc)

VGRID = np.concatenate([-np.geomspace(300, 0.5, 120), np.geomspace(0.5, 300, 120)])

def velocity(Z, lo=0, hi=73, fps=FPS):
    """-> dict(v best signed, s score, vp/sp best positive, vn/sn best negative).
    Alias-proof score (long lag + 1-2 frame lags) when it finds fast motion (>= 20 LEDs/s);
    otherwise the long-lag score alone (1-frame differences of slow motion are mostly noise)."""
    def spectrum(short):
        return np.array([vel_score(Z, v, fps, lo=lo, hi=hi, short=short) for v in VGRID])
    sc, short = spectrum(True), True
    if abs(VGRID[sc.argmax()]) < 20 or sc.max() < 0.3: sc, short = spectrum(False), False
    pos = VGRID > 0
    ip = np.argmax(np.where(pos, sc, -9)); ineg = np.argmax(np.where(~pos, sc, -9))
    def refine(i):
        v0 = VGRID[i]; vs = v0 * np.geomspace(0.93, 1.07, 15)
        s = np.array([vel_score(Z, v, fps, lo=lo, hi=hi, short=short) for v in vs]); j = s.argmax(); return vs[j], s[j]
    vp, sp = refine(ip); vn, sn = refine(ineg)
    vb, sb = (vp, sp) if sp >= sn else (vn, sn)
    return dict(v=float(vb), s=float(sb), vp=float(vp), sp=float(sp), vn=float(vn), sn=float(sn), short=short)

def spatial(Z):
    """Spatial autocorrelation of the z-scored kymograph -> dict(period or None, half-width)."""
    X = Z.shape[1]; R = []
    for s in range(0, 48):
        a = Z[:, :X - s]; b = Z[:, s:]
        R.append((a * b).sum() / (np.sqrt((a * a).sum() * (b * b).sum()) + 1e-9))
    R = np.array(R)
    hw = next((s for s in range(1, len(R)) if R[s] < 0.5), len(R))
    # interpolate half-width
    if hw < len(R): hw = hw - 1 + (R[hw - 1] - 0.5) / max(R[hw - 1] - R[hw], 1e-6)
    per = None
    mn = next((s for s in range(1, len(R) - 1) if R[s] <= R[s - 1] and R[s] <= R[s + 1]), None)
    if mn is not None:
        k = mn + int(np.argmax(R[mn:])); 
        if R[k] - R[mn] > 0.25 and R[k] > 0.15 and k < len(R) - 1: per = float(k)
    return dict(period=per, hw=float(hw), R=R)

def temporal(K, fps=FPS, maxs=12.0):
    """First strong peak of mean temporal autocorrelation (s) of the z-scored kymograph."""
    Z = zscore(K); T = len(Z); out = []
    for L in range(1, min(T - 10, int(maxs * fps))):
        a = Z[:-L]; b = Z[L:]
        out.append((a * b).sum() / (np.sqrt((a * a).sum() * (b * b).sum()) + 1e-9))
    R = np.array(out)
    if len(R) < 3: return None
    mn = next((i for i in range(1, len(R) - 1) if R[i] <= R[i - 1] and R[i] <= R[i + 1]), None)
    if mn is None: return None
    top = R[mn:].max()
    k = next((i for i in range(mn, len(R)) if R[i] >= 0.8 * top and (i == len(R) - 1 or R[i] >= R[i + 1])), len(R) - 1)
    if R[k] - R[mn] > 0.25 and R[k] > 0.3 and k < len(R) - 1: return (k + 1) / fps
    return None
