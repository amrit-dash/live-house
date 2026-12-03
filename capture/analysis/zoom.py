"""Zoomed raw views of chosen effects: zoom.py OUT.png SECONDS START_S n,n,n  (4 px per LED)."""
import sys
import numpy as np
from PIL import Image, ImageDraw
from common import load_all
out = sys.argv[1]; secs = float(sys.argv[2]); t0 = float(sys.argv[3]); ns = [int(x) for x in sys.argv[4].split(',')]
E = load_all(); W = 73*4+10
im = Image.new('RGB', (W*len(ns), 740), (30, 30, 30)); dr = ImageDraw.Draw(im)
for i, n in enumerate(ns):
    a = E[n][0][int(t0*30):int((t0+secs)*30)]
    im.paste(Image.fromarray(a).resize((292, 720), Image.NEAREST), (i*W, 18)); dr.text((i*W+2, 2), str(n), fill=(255, 255, 255))
im.save(out)
