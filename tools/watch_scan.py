"""Scan for 30 s and report every sighting of the bar (by name or cached address)."""
import asyncio
import time

from bleak import BleakScanner

ADDR = "AC47DD81-9783-6B6A-64CB-8E6A448EED39"


async def main():
    t0 = time.time()
    seen = []

    def cb(d, adv):
        name = d.name or adv.local_name or ""
        if d.address == ADDR or name.startswith("LEDnet"):
            seen.append(time.time() - t0)
            print(f"{time.time() - t0:5.1f}s  SEEN {d.address} {name!r} rssi={adv.rssi}", flush=True)

    async with BleakScanner(cb):
        await asyncio.sleep(90)
    print("total sightings:", len(seen))


asyncio.run(main())
