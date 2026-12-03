"""Shared loader for the built-in effect recordings.

load_all() returns the re-decode from the raw camera profiles (effects_raw.py -> effects_raw.npz):
off LEDs are exactly black and hues are trustworthy. load_decoded() returns the original
gradient-boosted decode (decoded/*.npz), which reads unlit LEDs as dim red/brown and distorts dim
colours, so it is only kept for comparison."""
import glob, json, os
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # capture/
SESSIONS = ['20261203-054819', '20261203-063844', '20261203-070223']

def load_decoded():
    out = {}
    for s in SESSIONS:
        for f in sorted(glob.glob(os.path.join(ROOT, 'sessions', s, 'decoded', '*_effect.npz'))):
            d = np.load(f, allow_pickle=True)
            p = json.loads(str(d['params']))
            out[int(p['n'])] = (d['leds'], float(d['fps']), f)
    return out

def load_all():
    """{n: (leds uint8 (T,73,3), fps, source)} for every built-in effect."""
    f = os.path.join(HERE, 'effects_raw.npz')
    d = np.load(f)
    return {int(k): (d[k], 30.0, f) for k in d.files}
