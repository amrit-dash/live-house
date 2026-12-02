"""Send a full 73-LED rainbow split into ZENGGE fragments (per 8none1's notes), check the bar survives.

Fragment layout tried:
  first: 40 SEQ 00 00 TOTAL_HI TOTAL_LO CHUNK+1 0B <chunk>
  last : 40 SEQ 80 01 CHUNK_LEN <chunk>
TOTAL = payload length incl. checksum (same meaning as in unfragmented packets).
Usage: python test_fragment.py [first_chunk_size]
"""
import asyncio
import colorsys
import sys

from bleak import BleakClient

from led import Bar, find_device

WRITE = "0000ff01-0000-1000-8000-00805f9b34fb"


def zones(colors, transition=1, speed=50):
    n = 9 + len(colors) * 3
    return [0x59, n >> 8, n & 0xFF, *[v for c in colors for v in c], 0x00, 0x1E, transition, speed, 0x00]


def fragments(seq, payload, first_chunk=180, family=0x0B):
    p = payload + [sum(payload) & 0xFF]
    total = len(p)
    chunks = [p[:first_chunk]] + [p[i:i + 190] for i in range(first_chunk, total, 190)]
    out = []
    for k, ch in enumerate(chunks):
        last = k == len(chunks) - 1
        if k == 0:
            hdr = [0x40, seq, 0x80 if last else 0x00, 0x00, total >> 8, total & 0xFF, (len(ch) + 1) & 0xFF, family]
        else:
            hdr = [0x40, seq, 0x80 if last else 0x00, k, len(ch) & 0xFF]
        out.append(bytes(hdr + ch))
    return out


async def alive(bar):
    bar.reply = asyncio.get_running_loop().create_future()
    await bar.send([0x81, 0x8A, 0x8B], family=0x0A)
    try:
        return await asyncio.wait_for(bar.reply, 4)
    except asyncio.TimeoutError:
        return None


async def main():
    first = int(sys.argv[1]) if len(sys.argv) > 1 else 180
    async with BleakClient(await find_device(), timeout=20) as c:
        bar = Bar(c)
        await bar.start()
        r = await alive(bar)
        print("before:", r.hex(" ") if r else "NO REPLY (power-cycle the bar first)", flush=True)
        if not r:
            return
        cols = [tuple(int(v * 255) for v in colorsys.hsv_to_rgb(i / 73 * 0.85, 1, 1)) for i in range(73)]
        frs = fragments(60, zones(cols), first)
        for f in frs:
            print(f"  fragment {len(f)} B: {f[:9].hex(' ')} ...", flush=True)
            await c.write_gatt_char(WRITE, f, response=False)
            await asyncio.sleep(0.05)
        await asyncio.sleep(1.5)
        r = await alive(bar)
        print("after :", r.hex(" ") if r else "NO REPLY (bar choked)", flush=True)
        print("Check the bar: rainbow across ALL LEDs = fragments work.")


asyncio.run(main())
