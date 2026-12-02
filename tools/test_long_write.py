"""Send a full 73-LED rainbow as one 236-byte packet using write-WITH-response (BLE long write).

If the bar shows a rainbow across all 73 LEDs and still answers a state query, long writes work.
"""
import asyncio
import colorsys

from bleak import BleakClient

from led import Bar, find_device

WRITE = "0000ff01-0000-1000-8000-00805f9b34fb"


def zones(colors, transition=1, speed=50):
    n = 9 + len(colors) * 3
    return [0x59, n >> 8, n & 0xFF, *[v for c in colors for v in c], 0x00, 0x1E, transition, speed, 0x00]


def frame(seq, payload, family=0x0B):
    p = payload + [sum(payload) & 0xFF]
    n = len(p)
    return bytes([0x00, seq, 0x80, 0x00, n >> 8, n & 0xFF, (n + 1) & 0xFF, family, *p])


async def main():
    async with BleakClient(await find_device(), timeout=20) as c:
        bar = Bar(c)
        await bar.start()
        cols = [tuple(int(v * 255) for v in colorsys.hsv_to_rgb(i / 73 * 0.85, 1, 1)) for i in range(73)]
        pkt = frame(50, zones(cols))
        print(f"packet {len(pkt)} bytes, mtu {c.mtu_size}; writing with response...", flush=True)
        try:
            await c.write_gatt_char(WRITE, pkt, response=True)
            print("write acknowledged", flush=True)
        except Exception as e:
            print("write failed:", repr(e), flush=True)
            return
        await asyncio.sleep(1.5)
        bar.reply = asyncio.get_running_loop().create_future()
        await bar.send([0x81, 0x8A, 0x8B], family=0x0A)
        try:
            r = await asyncio.wait_for(bar.reply, 4)
            print("bar still responding, state:", r.hex(" "))
        except asyncio.TimeoutError:
            print("NO REPLY after long write")


asyncio.run(main())
