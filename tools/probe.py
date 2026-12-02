"""Probe a LEDnetWF device: list GATT, subscribe to notifications, send test packets."""
import asyncio
import sys

from bleak import BleakClient

ADDR = sys.argv[1] if len(sys.argv) > 1 else "AC47DD81-9783-6B6A-64CB-8E6A448EED39"
WRITE = "0000ff01-0000-1000-8000-00805f9b34fb"
NOTIFY = "0000ff02-0000-1000-8000-00805f9b34fb"
seq = 0


def wrap(payload: list[int], family: int = 0x0B) -> bytes:
    """8-byte LEDnetWF BLE header + payload (payload carries its own checksum)."""
    global seq
    seq = (seq + 1) & 0xFF
    n = len(payload)
    return bytes([0x00, seq, 0x80, 0x00, n >> 8, n & 0xFF, (n + 1) & 0xFF, family, *payload])


def cs(p: list[int]) -> list[int]:
    return p + [sum(p) & 0xFF]


async def main():
    async with BleakClient(ADDR, timeout=20) as c:
        print("connected")
        for s in c.services:
            print("service", s.uuid)
            for ch in s.characteristics:
                print("   char", ch.uuid, ch.properties)
        await c.start_notify(NOTIFY, lambda _, d: print("NOTIFY", d.hex(" ")))

        steps = [
            ("state query", wrap(cs([0x81, 0x8A, 0x8B]), 0x0A)),
            ("power on", wrap(cs([0x3B, 0x23, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0]))),
            ("red (HSV)", wrap(cs([0x3B, 0xA1, 0, 100, 100, 0, 0, 0, 0, 0, 0, 0]))),
            ("green (HSV)", wrap(cs([0x3B, 0xA1, 60, 100, 100, 0, 0, 0, 0, 0, 0, 0]))),
            ("blue (HSV)", wrap(cs([0x3B, 0xA1, 120, 100, 100, 0, 0, 0, 0, 0, 0, 0]))),
        ]
        for name, pkt in steps:
            print(f"\n>> {name}: {pkt.hex(' ')}")
            await c.write_gatt_char(WRITE, pkt, response=False)
            await asyncio.sleep(2.5)


asyncio.run(main())
