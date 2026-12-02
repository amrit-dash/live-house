"""Measure the bar's own transitions with the camera.

Running water: a red block on dim blue; track its position -> direction + LEDs/second per speed.
Breathing / strobe: a uniform colour; record brightness over time -> period, depth, curve shape.
Jump: four colour blocks; record what each LED shows over time -> what "jump" actually does.
Saves capture/transitions.npz (raw tapes) and prints a summary.
"""
import asyncio
import json
import os

import numpy as np

from rig import HERE, N, Rig

RUN, STROBE, JUMP, BREATH = 2, 3, 4, 5
SPEEDS = [1, 25, 50, 75, 100]


async def tape(rig, cols, transition, speed, seconds):
    await rig.show(cols, transition, speed)
    await asyncio.sleep(0.8)                 # let it start and the camera catch up
    rig.cam.start_tape()
    await asyncio.sleep(seconds)
    rec = rig.cam.stop_tape()
    t = np.array([r[0] for r in rec]); t -= t[0]
    s = np.array([r[1] for r in rec])        # (frames, N, 3)
    return t, s


def block_position(s):
    """Circular centroid (in LED index units) of 'redness' along the bar, per frame."""
    red = np.clip(s[:, :, 0] - s[:, :, 2], 0, None)
    ang = np.arange(N) / N * 2 * np.pi
    z = (red * np.exp(1j * ang)).sum(1)
    pos = np.unwrap(np.angle(z)) / (2 * np.pi) * N
    return pos


def period_of(x, t):
    x = x - x.mean()
    if np.allclose(x, 0):
        return None
    fs = len(t) / (t[-1] - t[0])
    ac = np.correlate(x, x, "full")[len(x) - 1:]
    ac /= ac[0]
    # first peak after the first dip
    dip = np.argmax(ac < 0) if (ac < 0).any() else 1
    pk = dip + np.argmax(ac[dip:])
    return pk / fs if pk > 0 else None


async def main():
    out, summary = {}, {"running": {}, "breathing": {}, "strobe": {}, "jump": {}}
    async with Rig() as rig:
        await rig.raw([0x3B, 0x23, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0])
        block = [(40, 0, 0) if i < 10 else (0, 0, 6) for i in range(N)]
        for sp in SPEEDS:
            t, s = await tape(rig, block, RUN, sp, 7)
            pos = block_position(s)
            v = np.polyfit(t, pos, 1)[0]
            out[f"run_{sp}_t"], out[f"run_{sp}_s"] = t, s
            summary["running"][sp] = round(float(v), 2)
            print(f"running water speed {sp:3d}: {v:+6.2f} LEDs/s  ({'towards higher LED numbers' if v > 0 else 'towards LED 1'})", flush=True)

        white = [(40, 40, 40)] * N
        for sp in SPEEDS:
            t, s = await tape(rig, white, BREATH, sp, 9)
            b = s.mean((1, 2))
            p = period_of(b, t)
            out[f"breath_{sp}_t"], out[f"breath_{sp}_s"] = t, s
            summary["breathing"][sp] = {"period_s": p and round(p, 2), "min_over_max": round(float(b.min() / max(b.max(), 1e-3)), 2)}
            print(f"breathing speed {sp:3d}: period {p and round(p, 2)} s, dimmest/brightest {b.min() / b.max():.2f}", flush=True)

        for sp in [1, 50, 100]:
            t, s = await tape(rig, white, STROBE, sp, 5)
            b = s.mean((1, 2))
            p = period_of(b, t)
            on = (b > (b.min() + b.max()) / 2).mean()
            out[f"strobe_{sp}_t"], out[f"strobe_{sp}_s"] = t, s
            summary["strobe"][sp] = {"period_s": p and round(p, 3), "on_fraction": round(float(on), 2)}
            print(f"strobe speed {sp:3d}: period {p and round(p, 3)} s, on {on * 100:.0f}% of the time", flush=True)

        blocks = [[(40, 0, 0), (0, 40, 0), (0, 0, 40), (40, 40, 0)][i * 4 // N] for i in range(N)]
        for sp in [1, 50, 100]:
            t, s = await tape(rig, blocks, JUMP, sp, 9)
            out[f"jump_{sp}_t"], out[f"jump_{sp}_s"] = t, s
            dom = np.argmax(s, 2)                      # dominant channel per LED per frame
            changes = (np.diff(dom, axis=0) != 0).any(1).sum()
            uniform = np.mean([(np.bincount(row, minlength=3).max() / N) for row in dom])
            summary["jump"][sp] = {"changes": int(changes), "uniformity": round(float(uniform), 2)}
            print(f"jump speed {sp:3d}: {changes} switches in 9 s, bar {'mostly one colour at a time' if uniform > 0.8 else 'keeps several colours'} ({uniform:.2f})", flush=True)

    np.savez(os.path.join(HERE, "transitions.npz"), **out)
    with open(os.path.join(HERE, "transitions.json"), "w") as f:
        json.dump(summary, f, indent=1)
    print("saved capture/transitions.npz + transitions.json")


asyncio.run(main())
