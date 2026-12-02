"""How does the level bar respond to the 74 <volume> value? Hold fixed volumes, count lit LEDs."""
import asyncio

import numpy as np

from rig import N, Rig


async def main():
    async with Rig() as rig:
        await rig.raw([0x3B, 0x23, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0])
        await rig.raw([0x73, 0x00, 0x26, 6, 255, 0, 255, 0, 0, 0, 50, 15])
        await asyncio.sleep(0.8)
        base = None
        for v in [0, 25, 50, 75, 100, 150, 200, 255]:
            rig.cam.start_tape()
            for _ in range(30):                      # hold the volume ~1.5 s
                await rig.raw([0x74, v])
                await asyncio.sleep(0.05)
            tape = rig.cam.stop_tape()
            s = np.array([r[1] for r in tape[-10:]]).mean(0).mean(1)   # brightness per LED
            if base is None:
                base = s
            lit = int((s - base > 12).sum())
            print(f"volume {v:3d}: about {lit:2d} of {N} LEDs lit", flush=True)


asyncio.run(main())
