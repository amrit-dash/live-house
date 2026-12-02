"""Read strip config, paint a per-pixel gradient, then stream frames to measure max FPS."""
import asyncio
import colorsys
import time

from bleak import BleakClient

from led import Bar, find_device


async def main():
    async with BleakClient(await find_device(), timeout=20) as c:
        bar = Bar(c)
        await bar.start()

        bar.reply = asyncio.get_running_loop().create_future()
        await bar.send([0x63, 0x12, 0x21, 0x0F], family=0x0A)
        try:
            cfg = await asyncio.wait_for(bar.reply, 4)
            print("strip config raw:", cfg.hex(" "))
        except asyncio.TimeoutError:
            print("strip config: no reply")
            cfg = None
        pixels = (cfg[2] << 8) + cfg[3] if cfg and len(cfg) > 3 and cfg[1] == 0x63 else 30
        print("pixels:", pixels)

        def zones(colors, transition=1, speed=50):
            n = 9 + len(colors) * 3
            return [0x59, n >> 8, n & 0xFF, *[v for c in colors for v in c], 0x00, 0x1E, transition, speed, 0x00]

        grad = [tuple(int(v * 255) for v in colorsys.hsv_to_rgb(i / pixels, 1, 1)) for i in range(pixels)]
        await bar.send(zones(grad))
        print("sent rainbow gradient (static). check the bar.")
        await asyncio.sleep(3)

        frames, t0 = 0, time.perf_counter()
        while time.perf_counter() - t0 < 6:
            off = frames
            await bar.send(zones([grad[(i + off) % pixels] for i in range(pixels)]))
            frames += 1
            await asyncio.sleep(0.03)
        print(f"streamed {frames} frames in 6 s = {frames / 6:.1f} fps written (watch if the bar kept up smoothly)")

        bar.reply = asyncio.get_running_loop().create_future()
        await bar.send([0x81, 0x8A, 0x8B], family=0x0A)
        st = await asyncio.wait_for(bar.reply, 4)
        print("state after:", st.hex(" "))


asyncio.run(main())
