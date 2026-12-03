"""Contact sheets for zones (59), settled (41) and 3B01 brightness captures. x = LED, y = time."""
import numpy as np, json, glob, os
from PIL import Image, ImageDraw
R = os.path.join(os.path.dirname(__file__), '..', 'sessions')
def load(f):
    d = np.load(f, allow_pickle=True); return d['leds'], json.loads(str(d['params']))
def panel(leds, label, sx=5, sy=2, h=241):
    a = np.zeros((h, 73, 3), np.uint8); a[:min(h, len(leds))] = leds[:h]
    im = Image.fromarray(a).resize((73*sx, h*sy), Image.NEAREST)
    out = Image.new('RGB', (73*sx+6, h*sy+16), (30, 30, 30)); out.paste(im, (3, 14))
    ImageDraw.Draw(out).text((3, 1), label, fill=(255, 255, 255)); return out
def grid(panels, cols):
    w, h = panels[0].size; rows = -(-len(panels)//cols)
    g = Image.new('RGB', (w*cols, h*rows), (30, 30, 30))
    for i, p in enumerate(panels): g.paste(p, ((i % cols)*w, (i//cols)*h))
    return g
def make(sess, pat, lab, cols, out, h=241):
    ps = []
    for f in sorted(glob.glob(f'{R}/{sess}/decoded/{pat}')):
        l, p = load(f); ps.append(panel(l, os.path.basename(f)[:4]+' '+lab(p), h=h))
    g = grid(ps, cols); g.save(out); return g
if __name__ == '__main__':
    A = os.path.dirname(__file__)
    a = make('20261203-054819', '*_zones.npz', lambda p: f"59 m{p['mode']} d{p['dir']} s{p['speed']}", 4, f'{A}/modes_sheet_zones.png')
    b = make('20261203-054819', '*_settled.npz', lambda p: f"41 m{p['mode']} d{p['dir']}", 4, f'{A}/modes_sheet_settled.png')
    c = make('20261203-070223', '*_bright_3B01.npz', lambda p: f"3B01 {p['base']} b{p['b']}", 6, f'{A}/modes_sheet_bright.png', h=122)
    W = max(a.width, b.width, c.width); g = Image.new('RGB', (W, a.height+b.height+c.height), (30, 30, 30))
    y = 0
    for im in (a, b, c): g.paste(im, (0, y)); y += im.height
    g.save(f'{A}/modes_sheet.png'); print(g.size)
