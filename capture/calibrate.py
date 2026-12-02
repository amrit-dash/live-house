"""Locate every LED in the camera image by lighting them one at a time.

Writes capture/ledmap.json (pixel position of LED 1..73 in the 960x540 frame) and
capture/ledmap.jpg (a snapshot with the positions marked) for checking.
"""
import asyncio
import json
import os

import numpy as np
from PIL import Image, ImageDraw

from rig import HERE, N, Rig

DIM = (30, 30, 30)   # dim white so the camera does not saturate


def blur(img, k=5):
    out = img.copy()
    for axis in (0, 1):
        acc = np.zeros_like(out)
        for d in range(-k, k + 1):
            acc += np.roll(out, d, axis=axis)
        out = acc / (2 * k + 1)
    return out


async def main():
    async with Rig(zoom=False) as rig:
        await rig.raw([0x3B, 0x23, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0])   # power on
        black = [(0, 0, 0)] * N
        t = await rig.show(black)
        await asyncio.sleep(0.6)
        dark = (await rig.read(t)).mean(2)
        points, strengths = [], []
        for i in range(N):
            cols = [(0, 0, 0)] * N
            cols[i] = DIM
            t = await rig.show(cols)
            await asyncio.sleep(0.25)
            lum = (await rig.read(t)).mean(2)
            diff = blur(np.clip(lum - dark, 0, None))
            y, x = np.unravel_index(np.argmax(diff), diff.shape)
            points.append((float(x), float(y)))
            strengths.append(float(diff[y, x]))
            print(f"LED {i + 1:2d}: x={x:4d} y={y:4d} strength={diff[y, x]:.1f}", flush=True)

        # Robustness: LEDs sit on a line, so fit one and flag outliers.
        xs, ys = np.array(points).T
        idx = np.arange(N)
        px = np.polyfit(idx, xs, 2)
        py = np.polyfit(idx, ys, 1)
        fit = np.stack([np.polyval(px, idx), np.polyval(py, idx)], 1)
        err = np.hypot(xs - fit[:, 0], ys - fit[:, 1])
        bad = [int(i) + 1 for i in np.where(err > 12)[0]]
        final = [list(fit[i]) if err[i] > 12 else list(points[i]) for i in range(N)]

        ledmap = {"size": [960, 540], "points": final, "raw": points, "strength": strengths, "outliers": bad,
                  "direction": "right-to-left" if final[0][0] > final[-1][0] else "left-to-right"}
        with open(os.path.join(HERE, "ledmap.json"), "w") as f:
            json.dump(ledmap, f, indent=1)

        # Snapshot with every LED lit dim, positions marked.
        t = await rig.show([DIM] * N)
        await asyncio.sleep(0.5)
        img = Image.fromarray((await rig.read(t)).astype(np.uint8))
        d = ImageDraw.Draw(img)
        for i, (x, y) in enumerate(final):
            d.ellipse([x - 3, y - 3, x + 3, y + 3], outline=(255, 0, 0) if (i + 1) in bad else (0, 255, 0))
            if i % 6 == 0 or i == N - 1:
                d.text((x - 6, y + 10), str(i + 1), fill=(255, 255, 0))
        img.save(os.path.join(HERE, "ledmap.jpg"))
        print(f"\ndirection: LED 1 -> 73 runs {ledmap['direction']}; outliers corrected: {bad or 'none'}")
        print("saved capture/ledmap.json and capture/ledmap.jpg")


asyncio.run(main())
