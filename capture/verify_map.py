"""Light every 3rd LED dim and check the mapped positions sit on lit LEDs. Saves capture/verify.jpg."""
import asyncio
import os

import numpy as np
from PIL import Image, ImageDraw

from rig import HERE, N, Rig, sample


async def main():
    async with Rig() as rig:
        await rig.raw([0x3B, 0x23, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0])
        t = await rig.show([(0, 0, 0)] * N)
        await asyncio.sleep(0.5)
        dark = sample(await rig.read(t), rig.points).mean(1)
        lit = [(70, 70, 70) if i % 3 == 0 else (0, 0, 0) for i in range(N)]
        t = await rig.show(lit)
        await asyncio.sleep(0.5)
        frame = await rig.read(t)
        v = sample(frame, rig.points).mean(1) - dark
        on, off = v[::3], np.delete(v, np.arange(0, N, 3))
        print(f"lit LEDs mean +{on.mean():.1f}, unlit mean +{off.mean():.1f}, contrast {on.mean() / max(1, off.mean()):.1f}x")
        print("map OK" if on.mean() > 3 * max(1, off.mean()) else "MAP MISALIGNED - recalibrate")
        img = Image.fromarray(frame.astype(np.uint8))
        d = ImageDraw.Draw(img)
        for i, (x, y) in enumerate(rig.points):
            d.ellipse([x - 4, y - 4, x + 4, y + 4], outline=(0, 255, 0) if i % 3 == 0 else (255, 0, 0))
        img.save(os.path.join(HERE, "verify.jpg"))


asyncio.run(main())
