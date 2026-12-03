"""Shared loader for the built-in effect recordings."""
import glob, json, os
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # capture/
SESSIONS = ['20261203-054819', '20261203-063844', '20261203-070223']

def load_all():
    """Return {n: (leds uint8 (T,73,3), fps, path)} for every *_effect segment."""
    out = {}
    for s in SESSIONS:
        for f in sorted(glob.glob(os.path.join(ROOT, 'sessions', s, 'decoded', '*_effect.npz'))):
            d = np.load(f, allow_pickle=True)
            p = json.loads(str(d['params']))
            out[int(p['n'])] = (d['leds'], float(d['fps']), f)
    return out
