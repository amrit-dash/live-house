"""Stream a smooth moving glow (full 73 LEDs, fragmented) at rising frame rates.

Watch the bar: note the lowest rate that looks smooth and whether any rate stutters or freezes.
After each rate the bar is asked for its state to confirm it's still keeping up.
"""
import asyncio
import math
import time

from bleak import BleakClient

from led import Bar, find_device

WRITE = "0000ff01-0000-1000-8000-00805f9b34fb"
N = 73


def zones(colors, transition=1, speed=0):
    n = 9 + len(colors) * 3
    return [0x59, n >> 8, n & 0xFF, *[v for c in colors for v in c], 0x00, 0x1E, transition, speed, 0x00]


def packets(seq, payload, family=0x0B):
    p = payload + [sum(payload) & 0xFF]
    if 8 + len(p) <= 197:
        return [bytes([0x00, seq, 0x80, 0x00, len(p) >> 8, len(p) & 0xFF, (len(p) + 1) & 0xFF, family, *p])]
    chunks = [p[:180]] + [p[i:i + 190] for i in range(180, len(p), 190)]
    out = []
    for k, ch in enumerate(chunks):
        last = k == len(chunks) - 1
        hdr = ([0x40, seq, 0x80 if last else 0, 0, len(p) >> 8, len(p) & 0xFF, len(ch) + 1, family] if k == 0
               else [0x40, seq, 0x80 if last else 0, k, len(ch)])
        out.append(bytes(hdr + ch))
    return out


def glow(t):
    """Soft magenta-to-cyan wave drifting along the bar, one cycle every ~4 s."""
    out = []
    for i in range(N):
        x = i / N
        w = 0.5 + 0.5 * math.sin((x - t * 0.25) * math.tau)
        out.append((int(255 * w), int(40 + 180 * (1 - w)), 255))
    return out


async def main():
    async with BleakClient(await find_device(), timeout=20) as c:
        bar = Bar(c)
        await bar.start()
        seq = 0
        for fps in (10, 15, 20, 25, 30):
            print(f"\n>>> {fps} fps for 6 s ... watch the bar", flush=True)
            t0 = time.perf_counter(); sent = 0
            while (now := time.perf_counter()) - t0 < 6:
                seq = (seq + 1) & 0xFF
                for pkt in packets(seq, zones(glow(now - t0))):
                    await c.write_gatt_char(WRITE, pkt, response=False)
                sent += 1
                await asyncio.sleep(max(0, (t0 + sent / fps) - time.perf_counter()))
            await asyncio.sleep(0.6)
            bar.reply = asyncio.get_running_loop().create_future()
            await bar.send([0x81, 0x8A, 0x8B], family=0x0A)
            try:
                await asyncio.wait_for(bar.reply, 4)
                print(f"    {sent / 6:.1f} fps delivered, bar OK", flush=True)
            except asyncio.TimeoutError:
                print(f"    bar stopped replying at {fps} fps", flush=True)
                return
        print("\ndone")


asyncio.run(main())
