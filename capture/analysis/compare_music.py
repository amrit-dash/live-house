"""Music patterns: camera (clean re-decode music_raw.npz, fg magenta / bg cyan) vs the app preview
driven by the same synthetic volume programme (dump_music.mjs).  x = LED 1..73, y = time 0..12.5 s;
the strip under each panel is the volume (ramp 0-4 s, hold, beats 5-11 s, silence).
  node dump_music.mjs m.bin; python compare_music.py m.bin [tag]"""
import os, sys, numpy as np
from PIL import Image
from kymo import kymo, sheet
from music_common import volume
HERE = os.path.dirname(os.path.abspath(__file__))
SECS = 12.5
def volbar(secs, pxs=18, w=24):
    t = np.arange(int(secs * pxs)) / pxs; v = volume(t) / 100
    a = np.zeros((len(t), w, 3), np.uint8); 
    for i, x in enumerate(v): a[i, :int(round(x * w))] = (200, 200, 200)
    return Image.fromarray(a)
if __name__ == '__main__':
    path = sys.argv[1]; tag = sys.argv[2] if len(sys.argv) > 2 else 'final'
    D = np.load(os.path.join(HERE, 'music_raw.npz'))
    jobs = [('strip', p) for p in range(1, 17)] + [('screen', p) for p in range(1, 31)]
    M = np.fromfile(path, np.uint8).reshape(len(jobs), -1, 73, 3).astype(np.float32) / 255
    P = []
    for k, (d, p) in enumerate(jobs):
        cam = D[f'{d}_{p}'] / 255.
        P.append((f'{d} {p}: camera | preview | vol', [kymo(cam, SECS, px_per_s=18, xs=3), kymo(M[k], SECS, px_per_s=18, xs=3), volbar(SECS)]))
    for i in range(0, len(P), 16):
        sheet(P[i:i + 16], 4, os.path.join(HERE, f'music_compare_{tag}_{i // 16}.png'))
