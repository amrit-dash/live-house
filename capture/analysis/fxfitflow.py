"""Fit (velocity, period) of flowing effects on the clean speed-100 clips: the pair that makes the
motion-compensated profile sharpest (least within-bin variance)."""
import json, sys, numpy as np
from fxmetrics import ref, FPS
from fxprofile import runs

def cost(K, v, P, step=0.5):
    T = len(K); t = (np.arange(T) / FPS)[:, None]; x = np.arange(73)[None]
    u = np.mod(x - v * t, P); nb = int(np.ceil(P / step)); b = np.minimum((u / step).astype(int), nb - 1).ravel()
    tot = 0.0
    cnt = np.bincount(b, minlength=nb) + 1e-9
    for c in range(3):
        y = K[..., c].ravel(); s1 = np.bincount(b, y, nb); s2 = np.bincount(b, y * y, nb)
        tot += (s2 - s1 * s1 / cnt).sum()
    return tot / y.size

def fit(n, v0, P0, t1=24):
    K = ref(n, 100)[:int(t1 * FPS)]
    best = None
    for v in v0 * np.linspace(0.85, 1.15, 31):
        for P in P0 * np.linspace(0.8, 1.25, 46):
            c = cost(K, v, P)
            if best is None or c < best[0]: best = (c, v, P)
    c, v, P = best
    for _ in range(2):
        for v2 in v * np.linspace(0.98, 1.02, 21):
            for P2 in P * np.linspace(0.98, 1.02, 21):
                c2 = cost(K, v2, P2)
                if c2 < c: c, v, P = c2, v2, P2
    return v, P, c

if __name__ == '__main__':
    E = json.load(open('../../web/data/effects.json'))['effects']
    for a in sys.argv[1:]:
        n = int(a); e = E[a]; s = -1 if e['dir'] == 'toward LED1' else 1
        v0 = s * e['ledsPerSec']; P0 = abs(v0) * e['cycleS']
        v, P, c = fit(n, v0, P0)
        print(n, 'v %.2f P %.2f cost %.4f' % (v, P, c))
