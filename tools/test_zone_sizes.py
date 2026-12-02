"""Find the largest per-LED (0x59 zones) packet the bar accepts.

Sends zone packets with increasing point counts; after each, checks the bar still answers
a state query. Reports the MTU too.
"""
import asyncio
import sys

from bleak import BleakClient

from led import Bar, find_device


def zones(colors, transition=1, speed=50):
    n = 9 + len(colors) * 3
    return [0x59, n >> 8, n & 0xFF, *[v for c in colors for v in c], 0x00, 0x1E, transition, speed, 0x00]


async def main():
    counts = [int(x) for x in sys.argv[1:]] or [8, 16, 24, 30, 40, 50]
    async with BleakClient(await find_device(), timeout=20) as c:
        print("mtu:", c.mtu_size, flush=True)
        bar = Bar(c)
        await bar.start()
        for n in counts:
            cols = [(255, 0, 255) if i % 2 else (0, 200, 255) for i in range(n)]
            payload = zones(cols)
            await bar.send(payload)
            await asyncio.sleep(1.0)
            bar.reply = asyncio.get_running_loop().create_future()
            await bar.send([0x81, 0x8A, 0x8B], family=0x0A)
            try:
                r = await asyncio.wait_for(bar.reply, 4)
                print(f"points {n:3d}  packet {8 + len(payload) + 1:3d} B  OK   state {r.hex(' ')}", flush=True)
            except asyncio.TimeoutError:
                print(f"points {n:3d}  packet {8 + len(payload) + 1:3d} B  NO REPLY (bar choked)", flush=True)
                return
            await asyncio.sleep(1.5)


asyncio.run(main())
