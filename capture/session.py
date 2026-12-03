"""Camera session director: plays a full test programme on the bar while a phone records video.

The phone records one continuous video (locked exposure / white balance / focus). This script
only drives the bar over Bluetooth and writes a timeline. Every segment starts with a *slate*:
a binary code on the bar so the video can be lined up with the timeline without trusting clocks.

  slate  = LEDs 1-3 green, LEDs 5-14 = 10-bit segment index (white = 1, red = 0), rest off, 0.6 s
           then 0.3 s all off.

Usage (from the Terminal panel; Bash-spawned processes have no Bluetooth permission):
  .venv/bin/python capture/session.py                 # everything (~60 min)
  .venv/bin/python capture/session.py calib zones     # only some parts
  effects:79 = start the effects part at effect 79
  parts: sync calib zones settled effects music bright   (or just: expose  -> 60 s exposure check)

Output: capture/sessions/<timestamp>/timeline.json  (wall-clock times, segment params)
"""
import asyncio
import colorsys
import json
import math
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools"))
from bleak import BleakClient  # noqa: E402
from led import WRITE, find_device  # noqa: E402

N = 73
HERE = os.path.dirname(os.path.abspath(__file__))
PARTS = ["expose", "sync", "calib", "zones", "settled", "effects", "music", "bright"]

OFF = [0, 0, 0]
WHITE = [255, 255, 255]
MAGENTA = [255, 0, 255]
CYAN = [0, 255, 255]


# ---------------------------------------------------------------- protocol (see web/js/drivers/zengge/protocol.js)
def zones(colors, mode=1, speed=0, direction=0):
    """59: per-LED colours + on-bar animation. Tail = pixel count, mode 1-6, speed, direction."""
    n = len(colors)
    ln = 9 + n * 3
    return [0x59, ln >> 8, ln & 0xFF, *[int(v) for c in colors for v in c], n >> 8, n & 0xFF, mode, speed, direction]


def effect(n, speed=100, bright=100):
    return [0x42, n, speed, max(1, bright)]


def settled(mode, fg, bg, speed=60, direction=0):
    return [0x41, mode, *fg, *bg, speed, direction, 0x00, 0xF0]


def music(pattern, display="strip", mic="app", fg=MAGENTA, bg=CYAN, sens=100, bright=100):
    return [0x73, 1 if mic == "bar" else 0, 0x27 if display == "screen" else 0x26, pattern, *fg, *bg, sens, bright]


def volume(v):
    return [0x74, max(0, min(150, int(v)))]


def brightness(b):
    return [0x3B, 0x01, 0, 0, b, 0, b, 0, 0, 0, 0, 0]


def power(on):
    return [0x3B, 0x23 if on else 0x24, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0]


def packets(seq, payload, family=0x0B):
    """Frame + fragment (>197 bytes must be fragmented or the bar freezes)."""
    p = payload + [sum(payload) & 0xFF]
    if 8 + len(p) <= 197:
        return [bytes([0x00, seq, 0x80, 0x00, len(p) >> 8, len(p) & 0xFF, (len(p) + 1) & 0xFF, family, *p])]
    chunks = [p[:180]] + [p[i:i + 190] for i in range(180, len(p), 190)]
    return [bytes(([0x40, seq, 0x80 if k == len(chunks) - 1 else 0, 0, len(p) >> 8, len(p) & 0xFF, len(ch) + 1, family] if k == 0
                   else [0x40, seq, 0x80 if k == len(chunks) - 1 else 0, k, len(ch)]) + ch) for k, ch in enumerate(chunks)]


# ---------------------------------------------------------------- palettes
def hsv(h, s=1.0, v=1.0):
    return [round(x * 255) for x in colorsys.hsv_to_rgb(h % 1, s, v)]


def solid(c):
    return [list(c)] * N


def bands():
    """Seven colour bands with dark gaps: motion and direction are easy to track."""
    cols = [[255, 0, 0], [255, 200, 0], [0, 255, 0], [0, 255, 255], [0, 0, 255], [255, 0, 255], WHITE]
    out = []
    for i in range(N):
        k, r = divmod(i, 10)
        out.append(OFF if r >= 8 else cols[k % len(cols)])
    return out


def rainbow():
    return [hsv(i / N) for i in range(N)]


# ---------------------------------------------------------------- director
class Director:
    def __init__(self, client, out_dir):
        self.c = client
        self.seq = 0
        self.timeline = []
        self.index = 0
        self.out = out_dir
        self.effect_from = 1

    async def send(self, payload):
        self.seq = (self.seq + 1) & 0xFF
        for pkt in packets(self.seq, payload):
            await self.c.write_gatt_char(WRITE, pkt, response=False)
            await asyncio.sleep(0.01)

    async def slate(self):
        bits = [(self.index >> b) & 1 for b in range(9, -1, -1)]
        frame = [[0, 255, 0]] * 3 + [OFF] + [WHITE if b else [255, 0, 0] for b in bits] + [OFF] * (N - 14)
        await self.send(zones(frame))
        await asyncio.sleep(0.6)
        await self.send(zones(solid(OFF)))
        await asyncio.sleep(0.3)

    async def segment(self, name, params, run, seconds):
        """Slate, then `run()` (sends commands), hold for `seconds`, log start/end."""
        await self.slate()
        t0 = time.time()
        await run()
        await asyncio.sleep(seconds)
        self.timeline.append({"i": self.index, "name": name, "params": params, "t0": t0, "t1": time.time()})
        self.index += 1
        self.save()
        small = {k: v for k, v in params.items() if k not in ("colors", "frames")}
        print(f"[{self.index:4d}] {name} {json.dumps(small)}", flush=True)

    def save(self):
        with open(os.path.join(self.out, "timeline.json"), "w") as f:
            json.dump({"leds": N, "slate": "LEDs1-3 green, LEDs5-14 10-bit index white=1 red=0, 0.6s + 0.3s off",
                       "segments": self.timeline}, f, indent=1)

    # ---- parts
    async def expose(self):
        """Exposure check, not recorded: brightest colours on repeat for 60 s. Set the camera so
        full white on the bar is NOT clipped (Blackmagic Camera: zebras at 95% must not show)."""
        await self.send(power(True))
        cols = [WHITE, [255, 0, 0], [0, 255, 0], [0, 0, 255], MAGENTA, [255, 200, 0]]
        t0 = time.time()
        k = 0
        while time.time() - t0 < 60:
            await self.send(zones(solid(cols[k % len(cols)])))
            print(f"  showing {cols[k % len(cols)]}", flush=True)
            k += 1
            await asyncio.sleep(4 if k % len(cols) == 1 else 2)

    async def sync(self):
        await self.send(power(True))
        t0 = time.time()
        for _ in range(3):
            await self.send(zones(solid(WHITE)))
            await asyncio.sleep(0.5)
            await self.send(zones(solid(OFF)))
            await asyncio.sleep(0.5)
        self.timeline.append({"i": -1, "name": "sync", "params": {"flashes": 3}, "t0": t0, "t1": time.time()})

    async def calib(self):
        # 1) one LED at a time: LED positions in the frame
        async def walk():
            for i in range(N):
                f = solid(OFF)
                f[i] = WHITE
                await self.send(zones(f))
                await asyncio.sleep(0.15)
        await self.segment("calib_walk", {"step_s": 0.15}, walk, 0.2)
        # 2) whole-bar colour patches: colour model under this lighting
        patches = [WHITE, [255, 0, 0], [0, 255, 0], [0, 0, 255], OFF]
        patches += [hsv(h / 36, s, v) for v in (1.0, 0.5, 0.2) for s in (1.0, 0.55) for h in range(36)]
        patches += [[g, g, g] for g in (12, 25, 50, 100, 160, 220)]

        async def patch_run():
            for c in patches:
                await self.send(zones(solid(c)))
                await asyncio.sleep(0.6)
        await self.segment("calib_patches", {"hold_s": 0.6, "colors": patches}, patch_run, 0.2)
        # 3) mixed per-LED frames: neighbour bleed through the diffuser
        import random
        rnd = random.Random(7)
        frames = [[hsv(rnd.random(), rnd.choice([1, 1, 0.5, 0]), rnd.choice([1, 1, 0.5, 0.15, 0])) for _ in range(N)] for _ in range(40)]

        async def mixed_run():
            for f in frames:
                await self.send(zones(f))
                await asyncio.sleep(0.6)
        await self.segment("calib_mixed", {"hold_s": 0.6, "frames": frames}, mixed_run, 0.2)

    async def zones_modes(self):
        for mode in (2, 3, 4, 5, 6):
            for direction in (0, 1):
                for speed in (30, 80):
                    pal = bands()
                    await self.segment("zones", {"mode": mode, "dir": direction, "speed": speed, "colors": pal},
                                       lambda pal=pal, m=mode, d=direction, s=speed: self.send(zones(pal, m, s, d)), 8)

    async def settled_modes(self):
        for mode in range(1, 11):
            for direction in (0, 1):
                await self.segment("settled", {"mode": mode, "dir": direction, "speed": 60, "fg": MAGENTA, "bg": CYAN},
                                   lambda m=mode, d=direction: self.send(settled(m, MAGENTA, CYAN, 60, d)), 8)

    async def effects(self):
        for n in [n for n in list(range(1, 101)) + [255] if n >= self.effect_from]:
            secs = 60 if n == 255 else 24
            await self.segment("effect", {"n": n, "speed": 100, "bright": 100},
                               lambda n=n: self.send(effect(n, 100, 100)), secs)

    async def music_modes(self):
        """App-mic patterns driven by a known synthetic volume programme (recorded in the timeline)."""
        async def program():
            t0 = time.time()
            while (t := time.time() - t0) < 12:
                if t < 4:
                    v = 100 * t / 4                         # ramp up
                elif t < 5:
                    v = 100                                 # hold full
                elif t < 11:
                    v = 100 * math.exp(-5 * ((t - 5) * 2 % 1))   # 120 BPM beats
                else:
                    v = 0                                   # silence
                await self.send(volume(v))
                await asyncio.sleep(0.04)
        for display, count in (("strip", 16), ("screen", 30)):
            for p in list(range(1, count + 1)):
                async def run(p=p, display=display):
                    await self.send(music(p, display))
                    await asyncio.sleep(0.2)
                    await program()
                await self.segment("music", {"display": display, "pattern": p, "mic": "app", "fg": MAGENTA, "bg": CYAN,
                                             "volume": "ramp 0-100 over 4s, hold 1s, 120bpm decay beats 6s, silence 1s"},
                                   run, 0.3)

    async def bright(self):
        for label, start in (("effect1", effect(1, 50, 100)), ("zones_static", zones(rainbow()))):
            for b in (100, 50, 10):
                async def run(start=start, b=b):
                    await self.send(start)
                    await asyncio.sleep(1.0)
                    await self.send(brightness(b))
                await self.segment("bright_3B01", {"base": label, "b": b}, run, 3)


async def main(parts):
    stamp = time.strftime("%Y%m%d-%H%M%S")
    out = os.path.join(HERE, "sessions", stamp)
    os.makedirs(out, exist_ok=True)
    print(f"Timeline: {out}/timeline.json", flush=True)
    print("Start the phone recording NOW. Beginning in 10 s...", flush=True)
    await asyncio.sleep(10)
    async with BleakClient(await find_device(), timeout=20) as client:
        d = Director(client, out)
        d.effect_from = EFFECT_FROM
        for part in parts:
            print(f"--- {part}", flush=True)
            await {"sync": d.sync, "calib": d.calib, "zones": d.zones_modes, "settled": d.settled_modes,
                   "effects": d.effects, "music": d.music_modes, "bright": d.bright}[part]()
        await d.sync()                                   # closing sync marks the end
        d.save()
    print("DONE. Stop the phone recording.", flush=True)


if __name__ == "__main__":
    EFFECT_FROM = next((int(a.split(":")[1]) for a in sys.argv[1:] if a.startswith("effects:")), 1)
    argv = [a.split(":")[0] for a in sys.argv[1:]]
    chosen = [p for p in argv if p in PARTS] or [p for p in PARTS if p != "expose"]
    if chosen == ["expose"]:
        async def only_expose():
            async with BleakClient(await find_device(), timeout=20) as client:
                await Director(client, HERE).expose()
        asyncio.run(only_expose())
        sys.exit()
    if "sync" not in chosen:
        chosen = ["sync"] + chosen
    asyncio.run(main(chosen))
