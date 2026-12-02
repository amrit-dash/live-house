"""Calibrate LED positions AND the diffuser blur, in the zoomed (cropped) camera view.

1. Light every LED dim, find the bar's centre line.
2. Light each LED alone (dim, so nothing saturates); find its position along the line and record
   its light profile along the whole bar.
3. From the profiles build the 73x73 "spill" matrix: how much LED i lights up the spot of LED j.
   Later readings are de-blurred with it.
Writes capture/ledmap.json (points_crop, spill) and capture/ledmap2.jpg.
"""
import asyncio
import json
import os

import numpy as np
from PIL import Image, ImageDraw

from rig import HERE, N, Rig, load_map

LEVEL = 25


def line_profile(frame, ys, half=5):
    """Luminance along the bar: for each x, mean over rows ys[x]-half..ys[x]+half."""
    lum = frame.mean(2)
    h = lum.shape[0]
    out = np.zeros(lum.shape[1], np.float32)
    for x in range(lum.shape[1]):
        y = int(round(ys[x]))
        out[x] = lum[max(0, y - half):min(h, y + half + 1), x].mean()
    return out


async def main():
    async with Rig() as rig:
        await rig.raw([0x3B, 0x23, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0])
        black = [(0, 0, 0)] * N
        t = await rig.show(black)
        await asyncio.sleep(0.6)
        dark = await rig.read(t)

        # 1. centre line of the bar: brightest row per column with everything lit
        t = await rig.show([(LEVEL, LEVEL, LEVEL)] * N)
        await asyncio.sleep(0.6)
        allon = (await rig.read(t)).mean(2) - dark.mean(2)
        cols = np.arange(allon.shape[1])
        strong = allon.max(0) > allon.max() * 0.3
        rows = np.argmax(allon, 0)
        fit = np.polyfit(cols[strong], rows[strong], 1)
        ys = np.polyval(fit, cols)
        xs_on = cols[strong]
        print(f"bar spans x={xs_on.min()}..{xs_on.max()} in the zoomed view, peak level {allon.max():.0f}", flush=True)

        # 2. one LED at a time
        darkp = line_profile(dark, ys)
        profiles, peaks = [], []
        for i in range(N):
            c = list(black)
            c[i] = (LEVEL, LEVEL, LEVEL)
            t = await rig.show(c)
            await asyncio.sleep(0.15)
            f = await rig.read(t)
            p = np.clip(line_profile(f, ys) - darkp, 0, None)
            k = np.ones(9) / 9
            ps = np.convolve(p, k, mode="same")
            peaks.append(float(np.argmax(ps)))
            profiles.append(p)
            if i % 8 == 0 or i == N - 1:
                print(f"LED {i + 1:2d}: x={peaks[-1]:.0f}  peak={ps.max():.1f}  (max raw {f.max():.0f})", flush=True)

        idx = np.arange(N)
        px = np.polyfit(idx, peaks, 1)
        res = np.abs(np.array(peaks) - np.polyval(px, idx))
        keep = res < max(6, np.percentile(res, 85))
        px = np.polyfit(idx[keep], np.array(peaks)[keep], 1)
        xs = np.polyval(px, idx)
        points = [[float(x), float(np.polyval(fit, x))] for x in xs]

        # 3. spill matrix: response of LED j's spot when LED i is lit, normalised per LED
        spill = np.zeros((N, N), np.float32)
        for i, p in enumerate(profiles):
            for j, x in enumerate(xs):
                xi = int(round(x))
                spill[i, j] = p[max(0, xi - 2):xi + 3].mean()
        diag = np.diag(spill).copy()
        spill = spill / np.maximum(diag[:, None], 1e-3)

        m = load_map()
        m.update(points_crop=points, spill=spill.tolist(), line_fit=list(map(float, fit)),
                 led_gain=list(map(float, diag / diag.mean())), level=LEVEL,
                 direction="right-to-left" if xs[0] > xs[-1] else "left-to-right",
                 spacing_px=float(abs(px[0])))
        with open(os.path.join(HERE, "ledmap.json"), "w") as f:
            json.dump(m, f)
        neigh = np.mean([spill[i, i + 1] for i in range(N - 1)])
        print(f"\nspacing {abs(px[0]):.1f}px/LED, LED 1 at x={xs[0]:.0f}, LED 73 at x={xs[-1]:.0f} ({m['direction']})")
        print(f"diffuser: a lit LED spills {neigh * 100:.0f}% of its brightness onto each neighbour")

        t = await rig.show([(LEVEL, 0, LEVEL) if i % 2 else (0, LEVEL, LEVEL) for i in range(N)])
        await asyncio.sleep(0.5)
        img = Image.fromarray((await rig.read(t)).astype(np.uint8))
        d = ImageDraw.Draw(img)
        for i, (x, y) in enumerate(points):
            d.ellipse([x - 4, y - 4, x + 4, y + 4], outline=(255, 255, 0))
        img.save(os.path.join(HERE, "ledmap2.jpg"))
        print("saved capture/ledmap.json and capture/ledmap2.jpg")


asyncio.run(main())
