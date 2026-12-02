"""Record what every built-in mode looks like, frame by frame, with the camera.

  python record_modes.py effects        effects 1..100 + 255 (cycle) at speed 50, brightness 15
  python record_modes.py music          music strip 1..16 and light screen 1..16 (plays a test track)
  python record_modes.py effects 5 9    just effects 5..9

Raw camera samples are saved to capture/recordings/<kind>_<id>.npz (t, samples, scene, meta);
decode.py turns them into colours with the trained reader.
"""
import asyncio
import math
import time
import os
import subprocess
import sys

import numpy as np

from rig import HERE, Rig

OUT = os.path.join(HERE, "recordings")
os.makedirs(OUT, exist_ok=True)
SECONDS = 8
BRIGHT = 15


async def record(rig, name, payload, meta):
    path = os.path.join(OUT, f"{name}.npz")
    if os.path.exists(path):
        print(f"{name}: already recorded, skipping", flush=True)
        return
    await rig.raw(payload)
    await asyncio.sleep(1.0)                 # let the mode start and the camera catch up
    rig.cam.start_tape()
    await asyncio.sleep(SECONDS)
    tape = rig.cam.stop_tape()
    t = np.array([r[0] for r in tape]); t -= t[0]
    np.savez(path, t=t, samples=np.array([r[1] for r in tape], np.float32),
             scene=np.array([r[2] for r in tape], np.float32), **meta)
    print(f"{name}: {len(tape)} frames", flush=True)


def music_track(path):
    """10 s loop: 120 bpm kick + bass + hats, volume swelling up and down every 4 s."""
    sr = 44100
    t = np.arange(sr * 10) / sr
    beat = (t * 2) % 1
    kick = np.sin(2 * np.pi * (50 + 80 * np.exp(-beat * 30)) * t) * np.exp(-beat * 9)
    bass = 0.35 * np.sin(2 * np.pi * 55 * t) * (0.5 + 0.5 * np.sign(np.sin(2 * np.pi * 1 * t)))
    rng = np.random.default_rng(0)
    hat = 0.15 * rng.standard_normal(len(t)) * np.exp(-((t * 4) % 1) * 40)
    swell = 0.15 + 0.85 * (0.5 - 0.5 * np.cos(2 * np.pi * t / 4))
    y = np.clip((kick + bass + hat) * swell * 0.8, -1, 1)
    import wave
    with wave.open(path, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
        w.writeframes((y * 32767).astype("<i2").tobytes())


async def main():
    kind = sys.argv[1] if len(sys.argv) > 1 else "effects"
    lo = int(sys.argv[2]) if len(sys.argv) > 2 else 1
    hi = int(sys.argv[3]) if len(sys.argv) > 3 else None
    async with Rig() as rig:
        await rig.raw([0x3B, 0x23, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0])
        if kind == "effects":
            ids = list(range(lo, (hi or 100) + 1)) + ([255] if hi is None else [])
            for n in ids:
                await record(rig, f"effect_{n}", [0x42, n, 50, BRIGHT], {"kind": "effect", "id": n, "speed": 50, "brightness": BRIGHT})
        elif kind == "appmic":
            # App-mic mode: 73 00 26 <pattern> ..., then the app streams 74 <volume> (found by appmic_probe.py).
            # Volume follows the same 120 bpm beat with a 4 s swell as the speaker test track.
            for n in range(lo, (hi or 16) + 1):
                name = f"music_app_{n}"
                if os.path.exists(os.path.join(OUT, f"{name}.npz")):
                    print(f"{name}: already recorded, skipping", flush=True)
                    continue
                await rig.raw([0x73, 0x00, 0x26, n, 255, 0, 255, 0, 0, 0, 50, BRIGHT])
                stop = asyncio.Event()

                async def feed():
                    t0 = time.time()
                    while not stop.is_set():
                        t = time.time() - t0
                        beat = math.exp(-((t * 2) % 1) * 7)
                        swell = 0.15 + 0.85 * (0.5 - 0.5 * math.cos(2 * math.pi * t / 4))
                        await rig.raw([0x74, int(round(100 * min(1, 0.1 + beat * swell)))])
                        await asyncio.sleep(0.05)
                feeder = asyncio.create_task(feed())
                await asyncio.sleep(1.0)
                rig.cam.start_tape()
                await asyncio.sleep(SECONDS)
                tape = rig.cam.stop_tape()
                stop.set(); await feeder
                t = np.array([r[0] for r in tape]); t -= t[0]
                np.savez(os.path.join(OUT, f"{name}.npz"), t=t, samples=np.array([r[1] for r in tape], np.float32),
                         scene=np.array([r[2] for r in tape], np.float32), kind="music", layout="app", id=n,
                         sensitivity=50, brightness=BRIGHT)
                print(f"{name}: {len(tape)} frames", flush=True)
        elif kind == "music":
            track = os.path.join(HERE, "test_track.wav")
            music_track(track)
            player = subprocess.Popen(["bash", "-c", f"while true; do afplay '{track}'; done"])
            try:
                for layout, lname in ((0x26, "strip"), (0x27, "screen")):
                    # strip: fg magenta on black. light screen: fg = falling dot (white), bg = column colour (magenta)
                    fg, bg = ((255, 0, 255), (0, 0, 0)) if layout == 0x26 else ((255, 255, 255), (255, 0, 255))
                    for n in range(lo, (hi or 16) + 1):
                        await record(rig, f"music_{lname}_{n}", [0x73, 0x01, layout, n, *fg, *bg, 50, BRIGHT],
                                     {"kind": "music", "layout": lname, "id": n, "sensitivity": 50, "brightness": BRIGHT})
            finally:
                player.terminate()
                subprocess.run(["pkill", "-f", "afplay"])
    print("done")


asyncio.run(main())
