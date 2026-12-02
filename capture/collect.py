"""Collect training data for the colour reader: show random known frames, save camera samples.

Each frame: what we sent (73x3) + camera samples at every LED (73x3) + scene brightness.
Saves capture/train.npz. Frames mix the kinds of patterns effects produce.
Usage: python collect.py [frames]
"""
import asyncio
import colorsys
import os
import random
import sys

import numpy as np

from rig import HERE, N, Rig, sample

MAXV = 40
rnd = random.Random(int(os.environ.get("SEED", "11")))


def hsv(h, s=1.0, v=1.0):
    return tuple(round(c * MAXV) for c in colorsys.hsv_to_rgb(h % 1, s, v))


def random_frame(k):
    kind = k % 6
    if kind == 0:                                     # smooth gradient
        h0, h1, v = rnd.random(), rnd.random() * 2, rnd.choice([1, 0.6, 0.3])
        return [hsv(h0 + h1 * i / N, 1, v) for i in range(N)]
    if kind == 1:                                     # blocks of colours
        blk, pal = rnd.choice([2, 3, 5, 8, 12]), [hsv(rnd.random(), rnd.choice([1, 1, 0.5]), rnd.choice([1, 0.6, 0.3])) for _ in range(30)]
        return [pal[(i // blk) % 30] for i in range(N)]
    if kind == 2:                                     # sparse dots on black / dim background
        bg = rnd.choice([(0, 0, 0), hsv(rnd.random(), 1, 0.15)])
        out = [bg] * N
        for _ in range(rnd.randint(3, 15)):
            out[rnd.randrange(N)] = hsv(rnd.random(), rnd.choice([1, 0.4, 0]), rnd.choice([1, 0.6]))
        return out
    if kind == 3:                                     # solid colour
        c = hsv(rnd.random(), rnd.choice([1, 0.5, 0]), rnd.choice([1, 0.6, 0.3, 0.1]))
        return [c] * N
    if kind == 4:                                     # comet / fade tail
        h, head, ln = rnd.random(), rnd.randrange(N), rnd.randint(4, 30)
        return [hsv(h, 1, max(0, 1 - ((head - i) % N) / ln)) if (head - i) % N < ln else (0, 0, 0) for i in range(N)]
    return [hsv(rnd.random(), rnd.random(), rnd.random()) for _ in range(N)]   # noise


async def main():
    frames = int(sys.argv[1]) if len(sys.argv) > 1 else 360
    sent, seen, scene = [], [], []
    async with Rig() as rig:
        await rig.raw([0x3B, 0x23, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0])
        for k in range(frames):
            cols = random_frame(k)
            t = await rig.show(cols)
            await asyncio.sleep(0.1)
            f = await rig.read(t)
            sent.append(cols)
            seen.append(sample(f, rig.points))
            scene.append(float(f.mean()))
            if k % 40 == 0:
                print(f"frame {k + 1}/{frames}", flush=True)
    np.savez(os.path.join(HERE, os.environ.get("OUT", "train.npz")), sent=np.array(sent, np.float32), seen=np.array(seen, np.float32),
             scene=np.array(scene, np.float32), maxv=MAXV)
    print("saved capture/train.npz")


asyncio.run(main())
