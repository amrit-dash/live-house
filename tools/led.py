"""Control a ZENGGE LEDnetWF (model 0xA3, addressable) LED bar over BLE from a Mac.

Usage:
  python led.py scan                      list nearby BLE devices
  python led.py state                     print power / mode / colour
  python led.py on | off
  python led.py color ff0080 [bright]     hex colour, optional brightness 0-100
  python led.py effect <1-100> [speed]    built-in animated effect, speed 0-100
  python led.py music [1-16] [sens] [screen]  react to bar's mic; default strip layout, magenta, sens 49
  python led.py rainbow                   cycle hues from the laptop (Ctrl+C stops)

Device: set LED_ADDR=<address from scan>, else auto-picks first "LEDnetWF*" device.
Close the ZENGGE phone app first: the bar accepts one connection at a time.

Protocol notes (reverse engineered, sent to char ff01, replies on ff02 as JSON):
  packet  = 00 SEQ 80 00 LEN_HI LEN_LO LEN+1 FAMILY + payload
  FAMILY  = 0x0A expects reply, 0x0B no reply
  payload ends with checksum = sum(payload) & 0xFF
  power   = 3B 23 (on) / 3B 24 (off), ..., 32 00 00
  colour  = 3B A1 H/2 S V 00.. (H 0-360, S/V 0-100)
  effect  = 42 N SPEED BRIGHT
  state   = 81 8A 8B (family 0x0A)
"""
import asyncio
import colorsys
import json
import os
import sys

from bleak import BleakClient, BleakScanner

WRITE = "0000ff01-0000-1000-8000-00805f9b34fb"
NOTIFY = "0000ff02-0000-1000-8000-00805f9b34fb"
MODES = {0x61: "static colour", 0x25: "effect", 0x62: "music/other", 0x24: "effect"}


class Bar:
    def __init__(self, client: BleakClient):
        self.c = client
        self.seq = 0
        self.reply: asyncio.Future | None = None

    def _on_notify(self, _, data: bytearray):
        try:
            body = json.loads(bytes(data[8:]).decode())
            raw = bytes.fromhex(body["payload"])
        except Exception:
            raw = bytes(data)
        if self.reply and not self.reply.done():
            self.reply.set_result(raw)

    async def start(self):
        await self.c.start_notify(NOTIFY, self._on_notify)

    async def send(self, payload: list[int], family: int = 0x0B):
        payload = payload + [sum(payload) & 0xFF]
        self.seq = (self.seq + 1) & 0xFF
        n = len(payload)
        pkt = bytes([0x00, self.seq, 0x80, 0x00, n >> 8, n & 0xFF, (n + 1) & 0xFF, family, *payload])
        await self.c.write_gatt_char(WRITE, pkt, response=False)

    async def state(self) -> dict:
        self.reply = asyncio.get_running_loop().create_future()
        await self.send([0x81, 0x8A, 0x8B], family=0x0A)
        r = await asyncio.wait_for(self.reply, 5)
        if r[3] == 0x25:
            return {"model": hex(r[1]), "on": r[2] == 0x23, "mode": "effect",
                    "effect": r[4], "speed": r[5], "brightness": r[6], "raw": r.hex(" ")}
        return {
            "model": hex(r[1]),
            "on": r[2] == 0x23,
            "mode": MODES.get(r[3], hex(r[3])),
            "rgb": "#%02x%02x%02x" % (r[6], r[7], r[8]) if len(r) > 8 else None,
            "raw": r.hex(" "),
        }

    async def power(self, on: bool):
        await self.send([0x3B, 0x23 if on else 0x24, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0])

    async def hsv(self, h: float, s: float, v: float):
        """h 0-360, s/v 0-100."""
        await self.send([0x3B, 0xA1, int(h / 2) % 181, int(s), int(v), 0, 0, 0, 0, 0, 0, 0])

    async def rgb(self, r: int, g: int, b: int, bright: int | None = None):
        h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
        await self.hsv(h * 360, s * 100, bright if bright is not None else v * 100)

    async def effect(self, n: int, speed: int = 50, bright: int = 100):
        await self.send([0x42, n, speed, bright])

    async def music(self, effect: int = 1, sensitivity: int = 49, bright: int = 100,
                    screen: bool = False, fg=(0xFF, 0x00, 0xFF), bg=(0x00, 0x00, 0x00)):
        """React to the bar's own mic. screen=True is the column / volume-bar layout (0x27)."""
        await self.send([0x73, 0x01, 0x27 if screen else 0x26, effect, *fg, *bg, sensitivity, bright])


async def scan():
    found = await BleakScanner.discover(timeout=8, return_adv=True)
    for addr, (d, adv) in sorted(found.items(), key=lambda x: -x[1][1].rssi):
        mark = "  <-- ZENGGE" if (d.name or "").startswith("LEDnet") else ""
        print(f"{addr}  {d.name!r:28} rssi={adv.rssi}{mark}")


async def find_device():
    """Scan until the bar shows up; macOS needs a fresh sighting before connecting.

    Matches LED_ADDR, else the cached address, else any "LEDnet*" name
    (macOS sometimes reports the name as 'undefined', hence the cache).
    """
    cache = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".led_addr")
    want = os.environ.get("LED_ADDR") or (open(cache).read().strip() if os.path.exists(cache) else None)

    def match(d, adv):
        if want:
            return d.address.lower() == want.lower()
        return (d.name or adv.local_name or "").startswith("LEDnet")

    d = await BleakScanner.find_device_by_filter(match, timeout=20)
    if not d:
        sys.exit("LED bar not found. Close the ZENGGE app, then run `scan` (and set LED_ADDR if needed).")
    open(cache, "w").write(d.address)
    return d


async def main(argv):
    if not argv or argv[0] in ("-h", "--help"):
        return print(__doc__)
    cmd, args = argv[0], argv[1:]
    if cmd == "scan":
        return await scan()

    async with BleakClient(await find_device(), timeout=20) as client:
        bar = Bar(client)
        await bar.start()
        if cmd == "state":
            print(await bar.state())
        elif cmd in ("on", "off"):
            await bar.power(cmd == "on")
        elif cmd == "color":
            h = args[0].lstrip("#")
            await bar.rgb(*(int(h[i:i + 2], 16) for i in (0, 2, 4)), int(args[1]) if len(args) > 1 else None)
        elif cmd == "effect":
            await bar.effect(int(args[0]), int(args[1]) if len(args) > 1 else 50)
        elif cmd == "music":
            await bar.power(True)
            await bar.music(int(args[0]) if args else 1, int(args[1]) if len(args) > 1 else 49,
                            screen=len(args) > 2 and args[2] == "screen")
        elif cmd == "rainbow":
            hue = 0
            while True:
                await bar.hsv(hue, 100, 100)
                hue = (hue + 4) % 360
                await asyncio.sleep(0.05)
        else:
            print(__doc__)
        await asyncio.sleep(0.3)  # let the last write flush before disconnect


if __name__ == "__main__":
    try:
        asyncio.run(main(sys.argv[1:]))
    except KeyboardInterrupt:
        pass
