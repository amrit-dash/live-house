"""Send 20 points: 10 magenta then 10 cyan, and leave it on the bar.

If the bar stretches points over all LEDs you'll see half magenta / half cyan across the whole bar.
If it maps one point per LED you'll see colour only on the first 20 LEDs.
"""
import asyncio

from bleak import BleakClient

from led import Bar, find_device


async def main():
    async with BleakClient(await find_device(), timeout=20) as c:
        bar = Bar(c)
        await bar.start()
        cols = [(255, 0, 255)] * 10 + [(0, 220, 255)] * 10
        n = 9 + len(cols) * 3
        await bar.send([0x59, n >> 8, n & 0xFF, *[v for col in cols for v in col], 0x00, 0x1E, 1, 50, 0x00])
        await asyncio.sleep(1)
        print("sent: 10 magenta + 10 cyan points (static). Look at the bar.")


asyncio.run(main())
