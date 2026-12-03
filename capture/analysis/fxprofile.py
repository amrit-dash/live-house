"""Motion-compensated pattern profile of a flowing effect in the clean speed-100 clip:
colour at phase u = (x - v t) mod P, then colour runs (nearest of off/R/G/B/Y/M/C/W)."""
import sys, numpy as np
from fxmetrics import ref, FPS
NAMES = ['off', 'R', 'G', 'B', 'Y', 'M', 'C', 'W']
PURE = np.array([[0,0,0],[1,0,0],[0,1,0],[0,0,1],[1,1,0],[1,0,1],[0,1,1],[1,1,1]], float)

def profile(n, v, P, step=0.5, t0=0, t1=None):
    K = ref(n, 100); T = len(K) if t1 is None else int(t1 * FPS)
    K = K[int(t0 * FPS):T]
    t = (np.arange(len(K)) / FPS + t0)[:, None]; x = np.arange(73)[None]
    u = np.mod(x - v * t, P)
    nb = int(np.ceil(P / step)); b = np.minimum((u / step).astype(int), nb - 1)
    out = np.zeros((nb, 3)); 
    for c in range(3):
        vals = K[..., c].ravel(); bb = b.ravel()
        order = np.argsort(bb); bs = bb[order]; vs = vals[order]
        edges = np.searchsorted(bs, np.arange(nb + 1))
        out[:, c] = [np.median(vs[edges[i]:edges[i+1]]) if edges[i+1] > edges[i] else np.nan for i in range(nb)]
    return out

def runs(prof, step=0.5, thr=0.12):
    lab = []
    for c in prof:
        m = np.nanmax(c)
        if not m > thr: lab.append('off'); continue
        ch = c / m; d = np.linalg.norm(PURE[1:] - ch, axis=1); k = d.argmin() + 1
        lab.append(NAMES[k] + ('' if m > 0.6 else '~%.2f' % m))
    out = []; s = 0
    for i in range(1, len(lab) + 1):
        if i == len(lab) or lab[i] != lab[s]: out.append((lab[s], round((i - s) * step, 1), round(s * step, 1))); s = i
    return out

if __name__ == '__main__':
    n, v, P = int(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3])
    pr = profile(n, v, P)
    for r in runs(pr): print(r)
