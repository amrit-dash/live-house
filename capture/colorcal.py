"""Colour calibration + blind accuracy test.

Calibration: show ~150 known uniform colours (all LEDs the same), record what the camera sees at
every LED, and fit a per-LED model  camera(linear) -> bar RGB.
Reading a frame: sample each LED, undo camera gamma, undo diffuser spill (spill matrix from
calibrate2.py), then map through the per-LED model.
Blind test: show random per-LED colour frames the reader hasn't seen, decode them, and report
how close the decoded colours are to what was actually sent.

Writes capture/colormodel.json and prints accuracy numbers.
"""
import asyncio
import colorsys
import json
import os
import random

import numpy as np

from rig import HERE, N, Rig, load_map, sample

MAXV = 40          # record everything dim so the camera never saturates
GAMMA = 2.2


def lin(v, dark):
    return np.clip((v - dark) / 255.0, 0, None) ** GAMMA


class Reader:
    def __init__(self, ledmap, model=None):
        self.points = ledmap["points_crop"]
        S = np.array(ledmap["spill"], np.float32)
        S = np.clip(S, 0, None)
        np.fill_diagonal(S, 1.0)
        # light at spot j = sum_i S[i, j] * own_i  ->  own = solve(S^T, measured)
        self.unspill = np.linalg.pinv(S.T, rcond=1e-3)
        self.model = model

    def linear(self, frame, dark):
        raw = sample(frame, self.points)               # (N,3) camera values
        return self.unspill @ lin(raw, dark)            # (N,3) each LED's own light

    def decode(self, frame, dark):
        L = self.linear(frame, dark)
        A = np.array(self.model["A"])                   # (N,3,3) per-LED camera->RGB
        out = np.einsum("nij,nj->ni", A, L)
        return np.clip(out, 0, 255)


def hsv_err(sent, got):
    hs, ss, vs = colorsys.rgb_to_hsv(*(np.array(sent) / 255))
    hg, sg, vg = colorsys.rgb_to_hsv(*(np.array(got) / 255))
    dh = min(abs(hs - hg), 1 - abs(hs - hg)) * 360
    return dh, abs(ss - sg), abs(vs - vg) / max(vs, 1e-3)


async def main():
    ledmap = load_map()
    reader = Reader(ledmap)
    async with Rig() as rig:
        await rig.raw([0x3B, 0x23, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0])
        t = await rig.show([(0, 0, 0)] * N)
        await asyncio.sleep(0.4)
        dark = sample(await rig.read(t), rig.points)

        # ---- calibration colours ----
        cal = []
        for h in range(0, 360, 15):
            for s in (1.0, 0.5):
                for v in (1.0, 0.6, 0.3):
                    cal.append(tuple(round(c * MAXV) for c in colorsys.hsv_to_rgb(h / 360, s, v)))
        cal += [(MAXV, MAXV, MAXV), (24, 24, 24), (12, 12, 12)]
        sent, seen = [], []
        import time as _t
        for k, c in enumerate(cal):
            a0 = _t.time()
            t = await rig.show([c] * N)
            a1 = _t.time()
            await asyncio.sleep(0.15)
            fr = await rig.read(t)
            a2 = _t.time()
            L = reader.linear(fr, dark)
            a3 = _t.time()
            if k < 6:
                print(f"  step {k}: send {a1 - a0:.3f}s read {a2 - a1:.3f}s decode {a3 - a2:.3f}s", flush=True)
            sent.append(c)
            seen.append(L)
            if k % 25 == 0:
                print(f"calibration {k + 1}/{len(cal)}", flush=True)
        sent = np.array(sent, np.float32)               # (K,3)
        seen = np.array(seen, np.float32)               # (K,N,3)

        # per-LED least squares: sent ~= A_i @ seen_i
        A = np.zeros((N, 3, 3), np.float32)
        for i in range(N):
            X = seen[:, i, :]
            sol, *_ = np.linalg.lstsq(X, sent, rcond=None)
            A[i] = sol.T
        reader.model = {"A": A.tolist(), "maxv": MAXV, "gamma": GAMMA}
        fit = np.einsum("nij,knj->kni", A, seen)
        print(f"calibration fit: mean abs error {np.abs(fit - sent[:, None, :]).mean():.2f} (of {MAXV})", flush=True)

        # ---- blind test ----
        rnd = random.Random(7)
        herr, verr, serr, n_ok = [], [], [], 0
        total = 0
        for k in range(24):
            if k % 2 == 0:   # smooth gradients, like most effects
                h0, h1 = rnd.random(), rnd.random()
                frame_cols = [tuple(round(c * MAXV) for c in colorsys.hsv_to_rgb((h0 + (h1 - h0) * i / N) % 1, 1, 1)) for i in range(N)]
            else:            # blocks of random colours (harder)
                blk = rnd.choice([4, 6, 8, 12])
                pal = [tuple(round(c * MAXV) for c in colorsys.hsv_to_rgb(rnd.random(), rnd.choice([1, 1, 0.6]), rnd.choice([1, 0.6]))) for _ in range(20)]
                frame_cols = [pal[(i // blk) % len(pal)] for i in range(N)]
            t = await rig.show(frame_cols)
            await asyncio.sleep(0.15)
            got = reader.decode(await rig.read(t), dark)
            for i in range(N):
                s = frame_cols[i]
                if max(s) < 8:
                    continue
                dh, ds, dv = hsv_err(s, got[i])
                herr.append(dh); serr.append(ds); verr.append(dv)
                total += 1
                n_ok += dh <= 15 and dv <= 0.3
        herr, verr = np.array(herr), np.array(verr)
        print("\nBLIND TEST (decoded vs actually sent, per LED):")
        print(f"  hue error: median {np.median(herr):.1f} deg, 90% within {np.percentile(herr, 90):.1f} deg")
        print(f"  brightness error: median {np.median(verr) * 100:.0f}%, 90% within {np.percentile(verr, 90) * 100:.0f}%")
        print(f"  LEDs right (hue within 15 deg and brightness within 30%): {n_ok}/{total} = {n_ok / total * 100:.0f}%")

        with open(os.path.join(HERE, "colormodel.json"), "w") as f:
            json.dump({**reader.model, "dark": dark.tolist(),
                       "blind": {"hue_median": float(np.median(herr)), "hue_p90": float(np.percentile(herr, 90)),
                                 "ok_pct": n_ok / total * 100}}, f)
        print("saved capture/colormodel.json")


asyncio.run(main())
