"""Write the parametric built-in-effect models into web/data/effects.json (effects[n].model).

Geometry, colours and timings at speed 100 come from the clean clips (effects_raw.npz):
flowing patterns from fxfitflow.py (velocity + period that make the motion-compensated profile
sharpest, saved in fxflowfit.json), curtains / wipes / whole-bar timelines from fxrows.py
listings, dots from fxdot.py tracks. `rate50` = speed-50 motion / speed-100 motion measured on
the speed-50 footage (recordings/effect_<n>.npz) with fxmetrics.velocity (or colour timing for
whole-bar effects)."""
import json, os
import numpy as np
HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HERE, '..', '..', 'web', 'data', 'effects.json')
FIT = json.load(open(os.path.join(HERE, 'fxflowfit.json')))
SEQ7 = ['R', 'G', 'B', 'Y', 'M', 'C', 'W']
NEXT = {c: SEQ7[(i + 1) % 7] for i, c in enumerate(SEQ7)}
PAIRS = [('R', 'G'), ('G', 'B'), ('B', 'Y'), ('Y', 'M'), ('M', 'C'), ('C', 'W')]
R_RUN = 0.103          # most effects: 5.9 LEDs/s at speed 50 vs ~57 at 100 (= running-water ratio)
M = {}

def fv(n): return round(FIT[str(n)]['v'], 2)
def fP(n): return round(FIT[str(n)]['P'], 2)

def grad(n, step=2.0):
    """Colour stops sampled from the fitted profile every `step` LEDs, normalised per stop."""
    pr = np.array(FIT[str(n)]['prof']); P = FIT[str(n)]['P']; out = []
    for u in np.arange(0, P, step):
        c = pr[min(len(pr) - 1, int(u / 0.5))]; m = c.max()
        out.append([round(float(u), 1), [round(float(x), 3) for x in (c / m if m > 0.05 else c * 0)]])
    return out

NAMED = {'off': (0, 0, 0), 'R': (1, 0, 0), 'G': (0, 1, 0), 'B': (0, 0, 1), 'Y': (1, 1, 0), 'M': (1, 0, 1), 'C': (0, 1, 1), 'W': (1, 1, 1)}
def seg_profile(segs, P, step=0.5):
    tot = sum(w for _, w in segs); out = []; at = 0
    for c, w in segs:
        k = 0.4 if c.endswith('~') else 1; rgb = np.array(NAMED[c.rstrip('~')]) * k
        end = at + w * P / tot
        while (len(out) + 0.5) * step < end: out.append(rgb)
        at = end
    return np.array(out[:int(np.ceil(P / step))])

def phase_of(n, segs, P):
    """Shift (LEDs) that lines the hand-written segment list up with the fitted profile, so the
    pattern starts where the bar's does (profile u = x - v t at t = 0)."""
    pr = np.array(FIT[str(n)]['prof']); mine = seg_profile(segs, P)
    L = min(len(pr), len(mine)); pr = pr[:L]; mine = mine[:L]
    a = pr / (pr.max() + 1e-6); b = mine / (mine.max() + 1e-6)
    sc = [-(np.abs(np.roll(b, k, 0) - a)).sum() for k in range(L)]
    return round(float(np.argmax(sc)) * 0.5, 1)

def flow(n, rate=R_RUN, P=None, **kw):
    P = P or fP(n)
    if 'segs' in kw: kw['phase'] = phase_of(n, kw['segs'], P)
    M[n] = dict(type='flow', v=fv(n), period=P, rate50=rate, **kw)

# rainbow / gradient flows
flow(1, 0.186, hue=[120, -1])                       # G->Y->R->M->B->C along +u, one wavelength ~73 LEDs
flow(3, 0.186, grad=grad(3))
for n in (8, 11, 17): flow(n, grad=grad(n))
# bands / bars
flow(9, soft=2, segs=[[c, w] for b in ['W', 'C', 'M', 'Y', 'R', 'G', 'B'] for c, w in ((b + '~', 6.2), ('off', 8.0))])
flow(13, soft=3, segs=[[c, w] for b in ['W', 'C', 'M', 'Y', 'R', 'G', 'B'] for c, w in ((b + '~', 9.5), ('off', 13.7))])
flow(10, segs=[[c, 1] for c in ['R', 'G', 'B', 'Y', 'C', 'M', 'W']])
flow(14, segs=[[c, w] for b in ['W', 'R', 'G', 'B', 'Y', 'M', 'C'] for c, w in ((b + '~', 38.5), ('off', 71.2))])
flow(15, segs=[[c, w] for b in ['W', 'C', 'M', 'Y', 'B', 'G', 'R'] for c, w in (('off', 71.2), (b + '~', 38.8))])
flow(7, 0.078, segs=[['off', 2], ['G', 1], ['off', 2], ['B', 1], ['off', 2], ['Y', 1], ['off', 2], ['M', 1], ['off', 2], ['C', 1], ['off', 2], ['W', 1], ['off', 2], ['R', 1], ['off', 52.4]])
# stripes
for n, (a, b) in zip((24, 25), [('G', 'B'), ('Y', 'B')]):
    flow(n, soft=4, segs=[[a + '~', 9.5], ['off', 3.2], [b + '~', 9.5], ['off', 3.2]])
for n, (a, b) in zip((26, 27, 28), [('M', 'Y'), ('C', 'M'), ('W', 'C')]):
    flow(n, soft=5, segs=[[a + '~', 12.7], [b + '~', 12.7]])
flow(36, segs=[['off', 37], ['R~', 37]])
for n, (a, b) in zip(range(37, 43), PAIRS):
    flow(n, segs=[[a, 37], [b, 37]])
# dots / blocks / comets
flow(43, segs=[['R', 3], ['off', 71]])
for n, (bg, dot) in zip(range(44, 50), PAIRS):         # 3-LED dot (footage half-width ~2.2, vs 1.0 for the 1-LED bounce dot)
    flow(n, segs=[[dot, 3], [bg, 71.2]])
for n, c in zip(range(57, 64), SEQ7):
    flow(n, segs=[[c + '~', 34.5], ['off', 75.5]])
for n, c in zip(range(64, 68), ['R', 'G', 'B', 'Y']):
    flow(n, 0.091, P=74.0, segs=[[NEXT[c] + '~', 1], [c, 73]])
for n, c in zip(range(68, 74), ['G', 'B', 'Y', 'M', 'C', 'W']):
    flow(n, segs=[['W~', 2], [c + '~', 6], ['W~', 2], ['off', 63.7]])
for n, c in zip(range(74, 80), ['R', 'G', 'B', 'Y', 'M', 'C']):
    flow(n, segs=[[NEXT[c], 1], [c, 3.5], [NEXT[c], 1], [c, 68.2]])

# dot stacks: dot runs at 72 LEDs/s to the pile top; 73 dots fill the bar in 38.6 s
for n, dots, pile, frm in [(2, SEQ7, 'arrival', 'LED1'), (16, SEQ7, 'arrival', 'LED73'), (12, ['R'], 'own', 'LED1'),
                           (18, ['R'], 'own', 'LED1'), (19, ['G'], 'own', 'LED1'), (20, ['B'], 'own', 'LED1'),
                           (21, ['Y'], 'own', 'LED1'), (22, ['M'], 'own', 'LED1'), (23, ['C'], 'own', 'LED1')]:
    M[n] = dict(type='stack', v=72.0, gap=0.015, hold=0.5, dots=dots, pile=pile, **{'from': frm}, rate50=0.192)
# bouncing dot: starts at LED 1 heading for LED 73, 49.3 LEDs/s (2.93 s round trip)
for n, c in zip(range(50, 57), SEQ7):
    M[n] = dict(type='bounce', v=49.3, fg=c, bg='off', width=1, rate50=0.091)

# curtains: c / p / n = current / previous / next colour; '~' = dim drive
cur = lambda d, base, fill, frm, a=(0, 1): dict(d=d, base=base, fill=fill, **{'from': frm}, a=list(a))
M[4] = dict(type='phases', seq=SEQ7, rate50=0.1, steps=[cur(.6, 'off', 'c~', 'centre'), cur(.6, 'c', 'p', 'ends'), cur(.6, 'p', 'off', 'ends'), dict(d=.086, base='off')])
M[5] = dict(type='phases', seq=SEQ7, rate50=0.1, t0=16.2, steps=[cur(.6, 'off', 'c~', 'centre'), cur(.6, 'c', 'off', 'centre'),
                                                                    cur(.6, 'off', 'c~', 'ends'), cur(.6, 'c', 'off', 'ends'), dict(d=.096, base='off')])
for n, (a, b) in zip(range(29, 36), PAIRS + [('W', 'R')]):
    M[n] = dict(type='phases', seq=[a], rate50=0.1, steps=[cur(.63, 'off', 'c~', 'ends'), cur(.6, 'c', b, 'centre'), cur(.6, b, 'off', 'centre'), dict(d=.04, base='off')])
for n, (a, b) in zip(range(80, 87), PAIRS + [('W', 'off')]):
    M[n] = dict(type='phases', seq=[a], rate50=0.1, steps=[cur(.62, 'c', b, 'centre'), cur(.62, b, 'c', 'centre'), cur(.62, 'c', b, 'ends'), cur(.62, b, 'c', 'ends'), dict(d=.02, base='c')])
M[98] = dict(type='phases', seq=SEQ7, rate50=0.1, steps=[cur(.62, 'c', 'p', 'ends'), cur(.62, 'p', 'c', 'centre'), dict(d=.04, base='c')])
M[99] = dict(type='phases', seq=SEQ7, rate50=0.103, steps=[cur(.6, 'off', 'c', 'centre'), dict(d=.03, base='c')])
M[100] = dict(type='phases', seq=SEQ7, rate50=0.103, steps=[dict(d=.03, base='c'), cur(.6, 'c', 'off', 'ends')])
# wipes
M[6] = dict(type='phases', seq=SEQ7, rate50=0.1, steps=[cur(1.2, 'p', 'c', 'start'), dict(d=.077, base='c')])
M[97] = dict(type='phases', seq=SEQ7, alt=True, rate50=0.1, steps=[cur(1.22, 'p', 'c', 'start'), dict(d=.054, base='c')])
# shimmer: alternate LEDs swap (~27 Hz at speed 100, so the bar reads as a flickering blend)
for n, (a, b) in zip(range(87, 93), PAIRS):
    M[n] = dict(type='shimmer', a=a, b=b, swapS=0.037, duty=0.3, rate50=0.103)
# whole bar
W7 = ['W', 'R', 'G', 'B', 'Y', 'M', 'C']
M[93] = dict(type='phases', seq=W7, rate50=0.73, steps=[dict(d=2.333, base='c', mix='n')])
M[94] = dict(type='phases', seq=SEQ7, rate50=0.2, steps=[dict(d=1.55, base='c', env=[0, 1]), dict(d=0.55, base='c'), dict(d=1.53, base='c', env=[1, 0])])
M[95] = dict(type='phases', seq=SEQ7, rate50=0.11, steps=[dict(d=0.0378, base='c')])
M[96] = dict(type='phases', seq=W7, rate50=0.097, steps=[dict(d=3.1, base='c', dot=dict(v=46.5, c='n', w=2))])

if __name__ == '__main__':
    D = json.load(open(WEB))
    for k, e in D['effects'].items():
        for f in ('offset', 'frames', 'seamMAE', 'clipS', 'loops', 'fullCycleCaptured'): e.pop(f, None)
        n = int(k)
        if n in M: e['model'] = M[n]
    D['effects']['255']['model'] = dict(type='demo', note='plays 1..100 in turn: 10.2 s each, or one full cycle when longer')
    D.pop('format', None); D.pop('dimLevel', None)
    D['notes'] = ('Built-in effect models: each effects[n].model is a parametric description (fitted to camera '
                  'footage by capture/analysis/fxbuild.py) rendered by web/js/drivers/zengge/models.js. Times and '
                  'speeds are at speed byte 100; rate50 = effect-clock rate at speed 50 relative to 100. LED index 0 = LED1.')
    D['recorded'] = {'speeds': [100, 50], 'brightness': 100, 'captureFps': 30}
    json.dump(D, open(WEB, 'w'), ensure_ascii=False, indent=1)
    missing = [k for k in D['effects'] if 'model' not in D['effects'][k]]
    print('models written; missing:', missing)
