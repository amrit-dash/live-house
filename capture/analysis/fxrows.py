"""Print each frame of a clean speed-100 clip as colour runs: e.g. 'R18 .37 R18' (. = off, lower = dim)."""
import sys, numpy as np
from fxmetrics import ref, FPS
PURE = np.array([[1,0,0],[0,1,0],[0,0,1],[1,1,0],[1,0,1],[0,1,1],[1,1,1]], float); NM = 'RGBYMCW'
def lab(px):
    m = px.max()
    if m < 0.1: return '.'
    d = np.linalg.norm(PURE - px / m, axis=1); k = NM[d.argmin()]
    return k if m > 0.55 else k.lower()
def row(f):
    L = [lab(p) for p in f]; out = []; s = 0
    for i in range(1, 74):
        if i == 73 or L[i] != L[s]: out.append(f'{L[s]}{i-s}'); s = i
    return ' '.join(out)
if __name__ == '__main__':
    n = int(sys.argv[1]); sp = int(sys.argv[2]) if len(sys.argv) > 2 else 100
    t0, t1, st = (float(a) for a in (sys.argv[3:6] if len(sys.argv) > 5 else (0, 6, 0.1)))
    K = ref(n, sp); prev = None
    for k in range(int(t0 * FPS), min(len(K), int(t1 * FPS)), max(1, int(st * FPS))):
        r = row(K[k])
        if r != prev: print('%6.2f  %s' % (k / FPS, r)); prev = r
