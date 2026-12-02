"""Time each step of a command -> camera reading round trip, and the camera frame rate."""
import asyncio
import time

from rig import N, Rig, sample


async def main():
    async with Rig() as rig:
        for k in range(8):
            col = (30, 0, 30) if k % 2 else (0, 30, 30)
            t0 = time.time()
            with rig.cam.cv:
                n0 = rig.cam.count
            t = await rig.show([col] * N)
            t1 = time.time()
            f = await rig.read(t)
            t2 = time.time()
            s = sample(f, rig.points)
            t3 = time.time()
            with rig.cam.cv:
                n1 = rig.cam.count
            print(f"send {t1 - t0:.3f}s  wait-for-frame {t2 - t1:.3f}s  sample {t3 - t2:.3f}s  frames during: {n1 - n0}", flush=True)


asyncio.run(main())
