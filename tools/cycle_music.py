"""Step through the 16 strip-mode music patterns so you can spot the one you want.

Play music near the bar, watch, note the number. Ctrl+C to stop.
Usage: python cycle_music.py [start] [seconds_each] [sensitivity]
"""
import asyncio
import sys

from bleak import BleakClient

from led import Bar, find_device


async def main():
    start = int(sys.argv[1]) if len(sys.argv) > 1 else 1
    secs = float(sys.argv[2]) if len(sys.argv) > 2 else 8
    sens = int(sys.argv[3]) if len(sys.argv) > 3 else 35
    async with BleakClient(await find_device(), timeout=20) as c:
        bar = Bar(c)
        await bar.start()
        await bar.power(True)
        for n in range(start, 17):
            print(f"\n>>> PATTERN {n:2d}  (strip, magenta, sensitivity {sens})", flush=True)
            await bar.music(n, sens)
            await asyncio.sleep(secs)
        print("\ndone. Re-run with a start number to repeat from there.")


try:
    asyncio.run(main())
except KeyboardInterrupt:
    pass
