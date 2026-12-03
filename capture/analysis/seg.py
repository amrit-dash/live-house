"""Shared loader: decoded LEDs + raw camera per-LED values for a session segment."""
import numpy as np, json, os, glob
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'sessions')
_cache = {}
def sess(s):
    if s not in _cache:
        d = os.path.join(ROOT, s)
        al = json.load(open(f'{d}/align.json')); tl = json.load(open(f'{d}/timeline.json'))
        _cache[s] = (al, {x['i']: x for x in tl['segments']}, np.load(f'{d}/profiles.npy', mmap_mode='r'))
    return _cache[s]
def raw(s, i, pre=0.0, post=0.0, rad=3):
    """Raw camera RGB per LED (frames,73,3) float32 for segment i (optionally padded in seconds)."""
    al, segs, prof = sess(s); sg = segs[i]; fps = al['fps']
    fa = int((al['a']*sg['t0']+al['b'])*fps - pre*fps); fb = int((al['a']*sg['t1']+al['b'])*fps + post*fps)
    pos = np.array(al['positions'])
    idx = np.clip(pos[:, None] + np.arange(-rad, rad+1)[None], 0, prof.shape[1]-1)
    return np.asarray(prof[fa:fb]).astype(np.float32)[:, idx].mean(2), sg['params']
def dec(s, i):
    f = glob.glob(f'{ROOT}/{s}/decoded/{i:04d}_*.npz')[0]
    d = np.load(f, allow_pickle=True)
    return d['leds'], json.loads(str(d['params']))
S1, S2 = '20261203-054819', '20261203-070223'

def letters(frame, on=60, rel=0.35):
    """Classify raw camera RGB per LED into R,Y,G,C,B,M,W or ' ' (dark) / '.' (dim)."""
    out = []
    for v in frame:
        m = v.max()
        if m < on / 3: out.append(' '); continue
        if m < on: out.append('.'); continue
        bits = tuple(int(x > rel * m) for x in v)
        out.append({(1,0,0):'R',(1,1,0):'Y',(0,1,0):'G',(0,1,1):'C',(0,0,1):'B',(1,0,1):'M',(1,1,1):'W'}[bits])
    return ''.join(out)
