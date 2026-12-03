"""Why does bar-mic music behave only while something is connected?

Each test: connect, put the bar in a variant of music mode, keep the connection for a short
'connected' check, then DISCONNECT and let you judge the bar with nothing connected.
After each test type:  g = follows sound   f = random flicker   d = dark   (+ any note)
Results go to tools/mic_standalone_results.txt. Your settings and the Day cycle timers are put
back at the end (also on Ctrl-C).
Run with Live House quit:  .venv/bin/python tools/mic_standalone_test.py
"""
import asyncio, datetime, sys, time
from pathlib import Path
from bleak import BleakClient

ADDR = "AC47DD81-9783-6B6A-64CB-8E6A448EED39"
W, N = "0000ff01-0000-1000-8000-00805f9b34fb", "0000ff02-0000-1000-8000-00805f9b34fb"
OUT = Path(__file__).with_name("mic_standalone_results.txt")
seq = 0

def frame(p, fam=0x0b):
    global seq
    p = p + [sum(p) & 0xff]
    seq = (seq + 1) & 0xff
    n = len(p)
    return bytes([0, seq, 0x80, 0, n >> 8, n & 0xff, (n + 1) & 0xff, fam, *p])

FG = [255, 30, 0]
def music(mic=1, display=0x26, pattern=14, fg=FG, sens=45, bright=100):
    bg = fg if display == 0x26 else [255, 0, 0]
    return [0x73, mic, display, pattern, *fg, *bg, sens, bright]
POWER_ON = [0x3b, 0x23, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0]
POWER_OFF = [0x3b, 0x24, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0]
STATE = [0x81, 0x8a, 0x8b]

# On-bar timers (layout in web/js/drivers/zengge/timers.js): the Day cycle set written 3 Dec.
def slot_colour(h, m, rgb):  return [0xf0, 0, 0, 0, h, m, 0, 0xfe, 0x61, *rgb, 0, 0xf0]
DAY = [(6, 0, [125, 198, 255]), (9, 0, [194, 228, 255]), (12, 0, [255, 254, 251]), (16, 0, [255, 224, 138]), (18, 30, [255, 158, 40]), (21, 0, [140, 26, 0])]
TIMERS_DAY = [0x21] + sum((slot_colour(*s) for s in DAY), []) + [0x00, 0xf0]
TIMERS_NONE = [0x21] + [0x0f] + [0] * 13 + ([0x0f] + [0] * 13) * 5 + [0x00, 0xf0]

TESTS = [
    ("baseline: your settings (pattern 14, sensitivity 45, brightness 100)", [music()]),
    ("sensitivity 100", [music(sens=100)]),
    ("sensitivity 5", [music(sens=5)]),
    ("brightness 20 (less LED current)", [music(bright=20)]),
    ("pattern 1, light bar", [music(pattern=1)]),
    ("light screen set, pattern 1", [music(display=0x27, pattern=1)]),
    ("power off then on, then music (fresh start)", [POWER_OFF, "wait", POWER_ON, music()]),
    ("no timers stored on the bar", [TIMERS_NONE, music()]),
]

async def connect():
    for i in range(5):
        try:
            c = BleakClient(ADDR, timeout=20)
            await c.connect()
            await c.start_notify(N, lambda *_: None)
            return c
        except Exception as e:
            print(f"  connect failed ({e}); retrying"); await asyncio.sleep(3)
    sys.exit("Could not connect. Is Live House (or a phone) connected to the bar?")

async def send(c, payload):
    await c.write_gatt_char(W, frame(payload, 0x0a if payload == STATE else 0x0b), response=False)
    await asyncio.sleep(0.4)

def countdown(label, secs):
    for s in range(secs, 0, -1):
        print(f"  {label} ... {s:2d}s ", end="\r", flush=True); time.sleep(1)
    print(" " * 70, end="\r")

async def restore():
    print("\nRestoring your settings and Day cycle timers...")
    c = await connect()
    for p in (TIMERS_DAY, POWER_ON, music()): await send(c, p)
    await c.disconnect()
    print("Restored.")

async def main():
    print(__doc__)
    input("Quit Live House, play some music or talk, then press Enter to start...")
    log = [f"run {datetime.datetime.now():%Y-%m-%d %H:%M}"]
    try:
        for i, (name, steps) in enumerate(TESTS, 1):
            print(f"\n=== Test {i}/{len(TESTS)}: {name}")
            c = await connect()
            for st in steps:
                if st == "wait": await asyncio.sleep(2)
                else: await send(c, st)
            countdown("CONNECTED: watch the bar (talk, then stay quiet)", 12)
            await c.disconnect()
            countdown("DISCONNECTED: talk for 10 s, then stay quiet for 10 s", 22)
            v = input("  Disconnected: g = follows sound, f = random flicker, d = dark (+ note): ").strip()
            log.append(f"{i}. {name}: {v}")
            OUT.write_text("\n".join(log) + "\n")
    finally:
        await restore()
        OUT.write_text("\n".join(log) + "\n")
        print(f"Results saved to {OUT}")

asyncio.run(main())
