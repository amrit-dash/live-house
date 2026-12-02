"""Measure camera latency: switch the bar from off to on and time the first frame that shows it."""
import asyncio
import time

import numpy as np

from rig import N, Rig


async def main():
    async with Rig() as rig:
        lats = []
        for k in range(5):
            await rig.show([(0, 0, 0)] * N)
            await asyncio.sleep(1.2)
            with rig.cam.cv:
                base = float(rig.cam.frame.mean())
            t0 = await rig.show([(40, 40, 40)] * N)
            seen = None
            while time.time() - t0 < 3:
                with rig.cam.cv:
                    rig.cam.cv.wait(0.1)
                    m, ft = float(rig.cam.frame.mean()), rig.cam.t
                if m > base + 8:
                    seen = ft - t0
                    break
            lats.append(seen)
            print(f"trial {k + 1}: light visible after {seen if seen is None else round(seen, 3)} s", flush=True)
        good = [x for x in lats if x]
        print(f"latency median {np.median(good):.3f}s, max {max(good):.3f}s")


asyncio.run(main())
