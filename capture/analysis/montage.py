"""Raw montage pages (x = LED, y = time) for eyeballing: 12 effects per page."""
import sys, os
import numpy as np
from PIL import Image, ImageDraw
from common import load_all
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
E = load_all(); ns = sorted(E)
per = 12
for pi in range(0, len(ns), per):
    chunk = ns[pi:pi+per]
    W = 73*2+8; H = 740
    im = Image.new('RGB', (W*len(chunk), H), (30, 30, 30)); dr = ImageDraw.Draw(im)
    for i, n in enumerate(chunk):
        a = E[n][0][:720]
        t = Image.fromarray(a).resize((146, a.shape[0]), Image.NEAREST)
        im.paste(t, (i*W, 18)); dr.text((i*W+2, 2), str(n), fill=(255, 255, 255))
    im.save(os.path.join(out, 'raw_%03d.png' % chunk[0]))
print(len(ns), ns[:3], ns[-3:])
