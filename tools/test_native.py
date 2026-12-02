"""Show the bar's OWN transitions (sent once, animated on the bar's chip) so we can judge smoothness.

Each step is one packet; the bar animates by itself. Watch for smoothness and speed.
"""
import asyncio
import colorsys

from bleak import BleakClient

from led import Bar, find_device

WRITE = "0000ff01-0000-1000-8000-00805f9b34fb"
N = 73


def zones(colors, transition, speed):
    n = 9 + len(colors) * 3
    return [0x59, n >> 8, n & 0xFF, *[v for c in colors for v in c], 0x00, 0x1E, transition, speed, 0x00]


def packets(seq, payload, family=0x0B):
    p = payload + [sum(payload) & 0xFF]
    if 8 + len(p) <= 197:
        return [bytes([0x00, seq, 0x80, 0x00, len(p) >> 8, len(p) & 0xFF, (len(p) + 1) & 0xFF, family, *p])]
    chunks = [p[:180]] + [p[i:i + 190] for i in range(180, len(p), 190)]
    return [bytes(([0x40, seq, 0x80 if k == len(chunks) - 1 else 0, 0, len(p) >> 8, len(p) & 0xFF, len(ch) + 1, family] if k == 0
                   else [0x40, seq, 0x80 if k == len(chunks) - 1 else 0, k, len(ch)]) + ch) for k, ch in enumerate(chunks)]


def gradient(stops):
    out = []
    for i in range(N):
        x = i / N * len(stops)
        a, b = stops[int(x) % len(stops)], stops[(int(x) + 1) % len(stops)]
        t = x - int(x)
        out.append(tuple(int(a[j] + (b[j] - a[j]) * t) for j in range(3)))
    return out


MAGENTA_CYAN = gradient([(255, 0, 255), (0, 200, 255)])
OCEAN = gradient([(0, 20, 120), (0, 150, 220), (180, 240, 255), (0, 60, 180)])
RAINBOW = [tuple(int(v * 255) for v in colorsys.hsv_to_rgb(i / N, 1, 1)) for i in range(N)]

STEPS = [
    ("running water, magenta/cyan, speed 20", MAGENTA_CYAN, 2, 20),
    ("running water, magenta/cyan, speed 50", MAGENTA_CYAN, 2, 50),
    ("running water, magenta/cyan, speed 90", MAGENTA_CYAN, 2, 90),
    ("running water, ocean palette, speed 35", OCEAN, 2, 35),
    ("running water, rainbow, speed 50", RAINBOW, 2, 50),
    ("breathing, ocean palette, speed 40", OCEAN, 5, 40),
]


async def main():
    async with BleakClient(await find_device(), timeout=20) as c:
        bar = Bar(c)
        await bar.start()
        await bar.power(True)
        for k, (name, cols, tr, sp) in enumerate(STEPS, 1):
            print(f"\n>>> {k}. {name}  (8 s)", flush=True)
            for pkt in packets(100 + k, zones(cols, tr, sp)):
                await c.write_gatt_char(WRITE, pkt, response=False)
            await asyncio.sleep(8)
        print("\ndone (last one stays on)")


asyncio.run(main())
