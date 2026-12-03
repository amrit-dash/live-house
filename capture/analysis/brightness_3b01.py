"""3B01 brightness command: measured factor (camera-linearised with the calib patches) and restart check."""
import numpy as np, colorsys, sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from seg import raw, S2

def curves(S):
    """Per-LED, per-channel raw->sent-level lookup from calib patches (actual patch pitch = len/227)."""
    r, p = raw(S, 1); c = np.array(p['colors']); per = len(r) / len(c)
    patch = lambda k: r[int(k*per + per*.45):int(k*per + per*.85)].mean(0)
    lv = {0: [4], 12: [221], 25: [222], 50: [223], 100: [224]}           # greys (per channel)
    prim = {51: (149, 161, 173), 128: (77, 89, 101), 255: (5, 17, 29)}     # pure R, G, B
    xs, ys = [0, 12, 25, 50, 100, 128, 255], []
    for L in xs:
        if L in prim: ys.append(np.stack([patch(prim[L][ch])[:, ch] for ch in range(3)], 1))
        else: ys.append(patch(lv[L][0]))
    return np.array(xs, float), np.stack(ys)                                # (7,), (7,73,3)

def linearise(r, xs, ys):
    out = np.zeros_like(r)
    for i in range(73):
        for ch in range(3):
            y = np.maximum.accumulate(ys[:, i, ch] + np.arange(len(xs)) * 1e-3)
            out[:, i, ch] = np.interp(r[:, i, ch], y, xs)
    return out

def hue_shift(lin):
    """Track the rainbow along the bar: unwrapped phase of exp(i*hue) at its dominant spatial frequency."""
    h = np.array([[colorsys.rgb_to_hsv(*(px / max(px.max(), 1e-3)))[0] for px in fr] for fr in lin])
    z = np.exp(2j * np.pi * h)
    k = np.arange(73)
    best = max(np.linspace(0.2, 4, 77), key=lambda w: np.abs((z * np.exp(-2j*np.pi*w*k/73)).sum(1)).mean())
    ph = np.unwrap(np.angle((z * np.exp(-2j*np.pi*best*k/73)).sum(1)))
    return ph / (2*np.pi), best

if __name__ == '__main__':
    xs, ys = curves(S2); res = {}
    ref = None
    for i in range(65, 71):
        r, p = raw(S2, i); lin = linearise(r, xs, ys); lvl = lin.max(2).mean(1)
        rawm = r.max(2).mean(1)
        a, b = lvl[20:30].mean(), lvl[60:115].mean()
        res[(p['base'], p['b'])] = (a, b, lvl)
        print(i, p, 'raw before %.0f after %.0f | level before %.0f after %.0f ratio %.3f' % (rawm[20:30].mean(), rawm[60:115].mean(), a, b, b/a))
        if p['base'] == 'effect1':
            ph, w = hue_shift(lin)
            v1 = np.polyfit(np.arange(12, 30), ph[12:30], 1); v2 = np.polyfit(np.arange(50, 115), ph[50:115], 1)
            d = np.diff(lvl); k = int(np.argmax(np.abs(d[25:45]))) + 25
            jump = np.polyval(v2, k) - np.polyval(v1, k)
            print('   waves on bar %.2f; hue cycles/s before %.3f after %.3f; change at frame %d; phase jump at change %.3f cycles'
                  % (w, v1[0]*30, v2[0]*30, k, jump))
            print('   phase', ph[10:60:2].round(2))
    for b in (50, 10):
        l100 = res[('effect1', 100)][2]; l = res[('effect1', b)][2]
        print('effect1 b=%d factor vs b=100 clip, same frames: %.3f (frames 60-115), early (45-55) %.3f' % (b, l[60:115].mean()/l100[60:115].mean(), l[45:55].mean()/l100[45:55].mean()))
