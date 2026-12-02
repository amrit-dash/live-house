"""Find the 'app volume' message for app-mic mode, using the camera to see what the bar does.

1. Query mic info (72 00 72) and print the reply.
2. Put the bar in app-mic mode (73 00 26 ...) with a music pattern.
3. For each candidate volume format, send a volume that swings 0 -> 100 -> 0 (1.5 s cycle) for
   5 s while recording. A format that works makes the bar's brightness follow the swing.
Score = correlation between the volume we sent and the bar's brightness, plus overall activity.
"""
import asyncio
import math
import time

import numpy as np

from rig import N, Rig

WRITE = "0000ff01-0000-1000-8000-00805f9b34fb"

CANDIDATES = {
    "74 v":          lambda v: [0x74, v],
    "74 v 00":       lambda v: [0x74, v, 0x00],
    "74 01 v":       lambda v: [0x74, 0x01, v],
    "72 v":          lambda v: [0x72, v],
    "72 01 v":       lambda v: [0x72, 0x01, v],
    "75 v":          lambda v: [0x75, v],
    "73 v (2 byte)": lambda v: [0x73, v],
}


async def query(rig, payload, timeout=2.5):
    rig.bar.reply = asyncio.get_running_loop().create_future()
    await rig.bar.send(payload, family=0x0A)
    try:
        return await asyncio.wait_for(rig.bar.reply, timeout)
    except asyncio.TimeoutError:
        return None


async def trial(rig, name, make):
    rig.cam.start_tape()
    t0 = time.time()
    sent = []
    while (now := time.time()) - t0 < 5:
        v = int(round(50 - 50 * math.cos((now - t0) / 1.5 * 2 * math.pi)))
        await rig.raw(make(v))
        sent.append((now, v))
        await asyncio.sleep(1 / 15)
    tape = rig.cam.stop_tape()
    tt = np.array([r[0] for r in tape]); bright = np.array([r[1].mean() for r in tape])
    vt = np.array([s[0] for s in sent]); vv = np.array([s[1] for s in sent], float)
    vol_at = np.interp(tt, vt, vv)
    best = 0.0
    for lag in np.arange(0, 0.6, 0.05):            # allow the bar some reaction delay
        vlag = np.interp(tt - lag, vt, vv)
        if bright.std() > 0.05 and vlag.std() > 0:
            best = max(best, float(np.corrcoef(vlag, bright)[0, 1]))
    activity = float(np.abs(np.diff(np.array([r[1] for r in tape]), axis=0)).mean()) if len(tape) > 2 else 0
    print(f"{name:16s} follows-volume score {best:+.2f}   activity {activity:5.2f}   brightness range {bright.min():.0f}-{bright.max():.0f}", flush=True)
    return best, activity


async def main():
    async with Rig() as rig:
        await rig.raw([0x3B, 0x23, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0])
        r = await query(rig, [0x72, 0x00])
        print("mic info (72 00 72) reply:", r.hex(" ") if r is not None else "no reply", flush=True)

        # app-mic mode, pattern 1, magenta, sensitivity 50, brightness 15
        await rig.raw([0x73, 0x00, 0x26, 0x01, 255, 0, 255, 0, 0, 0, 50, 15])
        await asyncio.sleep(1.0)
        st = await query(rig, [0x81, 0x8A, 0x8B])
        print("state in app-mic mode:", st.hex(" ") if st is not None else "no reply", flush=True)

        print("\nbaseline (no volume sent):", flush=True)
        await trial(rig, "nothing", lambda v: [0x81, 0x8A, 0x8B][:0] or [0x3B, 0x23, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0])
        print("\ncandidates:", flush=True)
        for name, make in CANDIDATES.items():
            await rig.raw([0x73, 0x00, 0x26, 0x01, 255, 0, 255, 0, 0, 0, 50, 15])   # re-enter app-mic mode
            await asyncio.sleep(0.6)
            await trial(rig, name, make)
        st = await query(rig, [0x81, 0x8A, 0x8B])
        print("\nstate after probing:", st.hex(" ") if st is not None else "no reply")


asyncio.run(main())
