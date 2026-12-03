"""Measure 59 zone modes, 41 settled modes and the 3B01 brightness command from the camera sessions
and write web/data/modes.json.  Uses the raw camera profiles (cleaner than the decoded colours for
on/off and brightness).   .venv/bin/python capture/analysis/modes_analysis.py"""
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from seg import raw, S1, S2
from brightness_3b01 import curves, linearise, hue_shift

FPS = 30.0
R3 = lambda x: round(float(x), 3)

# ------------------------------------------------------------------ zones (0x59)
def shift_track(r, f0=12):
    x = r - r.mean(1, keepdims=True); F = np.fft.fft(x[f0], axis=0); out = []
    for fr in x:
        cc = np.fft.ifft(np.fft.fft(fr, axis=0) * np.conj(F), axis=0).real.sum(1)
        k = int(np.argmax(cc)); a, b, c = cc[(k-1) % 73], cc[k], cc[(k+1) % 73]
        out.append(k + 0.5*(a-c)/(a-2*b+c))
    return np.unwrap(np.array(out)*2*np.pi/73)*73/(2*np.pi)

def ticks(r):
    b = r.sum(2); n = b / (np.percentile(b, 97, axis=0) + 1)
    d = np.abs(np.diff(n, axis=0)).mean(1); th = max(0.04, 0.3*np.percentile(d, 99))
    pk = []
    for k in range(1, len(d)-1):
        if d[k] > th and d[k] >= d[k-1] and d[k] > d[k+1] and (not pk or k+1-pk[-1] > 2): pk.append(k+1)
    st = np.array([n[(a+c)//2] for a, c in zip(pk[:-1], pk[1:])])
    return n, pk, st

zones = {}
run = {}
for i in (3, 4, 5, 6):
    r, p = raw(S1, i); s = shift_track(r)
    run[(p['dir'], p['speed'])] = np.polyfit(np.arange(15, len(s))/FPS, s[15:], 1)[0]
known = {1: 1.9, 25: 3.16, 50: 5.91, 75: 16.12, 100: 55.43}
pts = dict(known); pts[30] = abs(run[(0, 30)]); pts[80] = abs(run[(0, 80)])
sp = np.array(sorted(pts)); v = np.array([pts[k] for k in sp])
cub = np.polyfit(sp, np.log(v), 3)
zones['2'] = {
    "name": "Running water",
    "what": "The 73-entry colour list rotates circularly, 1 LED per step, hard steps (no fading). "
            "NOTE: the list is drawn mirrored compared with static mode 1: at start LED k (1-based) shows colors[73-k] "
            "(0-based index), i.e. list index 0 sits at LED73.",
    "startLayout": "reversed (colors[0] at LED73)",
    "direction": {"0": "pattern travels toward LED73 (away from controller)", "1": "pattern travels toward LED1 (controller end)"},
    "formula": "LED k (0-based) at step n shows colors[(72 - k + n) mod 73] for dir 0, colors[(72 - k - n) mod 73] for dir 1",
    "ledsPerSec": {"speed30": {"dir0": R3(abs(run[(0, 30)])), "dir1": R3(abs(run[(1, 30)]))},
                   "speed80": {"dir0": R3(abs(run[(0, 80)])), "dir1": R3(abs(run[(1, 80)]))}},
    "loopSeconds": {"speed30": R3(73/abs(run[(0, 30)])), "speed80": R3(73/abs(run[(0, 80)]))},
    "speedCurve": {
        "points": [[int(a), R3(b)] for a, b in zip(sp, v)],
        "recommended": "interpolate ln(LEDs/s) linearly between the points (curve is not a clean exponential)",
        "cubicFitLn": {"coef_s3_s2_s1_s0": [float('%.6g' % c) for c in cub],
                       "maxRelError": R3(np.max(np.abs(np.exp(np.polyval(cub, sp))/v - 1)))}}}

tick = {}; lit = {}; dark = {}
for i in range(7, 23):
    r, p = raw(S1, i); n, pk, st = ticks(r)
    tick[(p['mode'], p['dir'], p['speed'])] = (pk[-1]-pk[1])/(len(pk)-2)/FPS
    on = st[st.mean(1) > 0.1][2:]
    lit[(p['mode'], p['speed'], p['dir'])] = on.mean(); dark[(p['mode'], p['speed'], p['dir'])] = (on < 0.3).mean()
T = lambda m, s: R3(np.mean([tick[(m, d, s)] for d in (0, 1)]))
common = ("Colour list stays in place, NOT mirrored (colors[0] at LED1, like static mode 1). On every tick a new random "
          "set of LEDs is blanked (roughly 10-20 % of the bar; runs of 1-3 LEDs, occasionally up to ~10), the rest show their own list colour "
          "at full brightness. Hard cuts, no fading, no motion; successive masks are independent. dir has no visible effect.")
for m, nm, extra in ((3, "Strobe", "Alternates one tick of the random-masked palette with one tick fully off."),
                     (4, "Jump", "No black ticks - the masked palette is simply re-drawn with a new random mask each tick."),
                     (5, "Breathe", "In this capture indistinguishable from mode 4 (no brightness ramp was seen)."),
                     (6, "Twinkle", "In this capture indistinguishable from modes 4 and 5.")):
    z = {"name": nm, "what": extra + " " + common,
         "tickSeconds": {"speed30": T(m, 30), "speed80": T(m, 80)},
         "meanBrightnessOfLitTick": R3(np.mean([lit[(m, 80, d)] for d in (0, 1)])),
         "fractionLedsDarkPerTick": R3(np.mean([dark[(m, 80, d)] for d in (0, 1)])),
         "direction": {"0": "no visible effect", "1": "no visible effect"}}
    if m == 3:
        z["strobe"] = {"speed30": {"onSeconds": T(3, 30), "offSeconds": T(3, 30), "periodSeconds": R3(2*T(3, 30))},
                       "speed80": {"onSeconds": T(3, 80), "offSeconds": T(3, 80), "periodSeconds": R3(2*T(3, 80))}}
    if m == 4: z["stepsThrough"] = "random blanking masks over the fixed palette (it does not step through the colours)"
    if m == 5: z["breathe"] = {"periodSeconds": None, "depth": None, "note": "no breathing observed; behaves as random-mask jump with the same tick"}
    if m == 6: z["twinkle"] = {"whichLeds": "random, uniform over the bar, roughly 10-20 % off per tick", "ratePerSecond": {"speed30": R3(1/T(6, 30)), "speed80": R3(1/T(6, 80))}}
    zones[str(m)] = z
zones["_notes"] = [
    "Palette was 7 bands (8 on + 2 off) so 14 of 73 list entries are black; modes 3-6 may be designed for few-colour lists - worth re-testing with a solid list.",
    "Every clip shows a ~0.3-0.5 s soft brightness rise after a black frame (also on static zones), so it is not mode specific (camera or controller fade-in).",
    "Ticks of modes 3-6 are 3.4x (speed 30) and 2.6x (speed 80) the running-water step time."]

# ------------------------------------------------------------------ settled (0x41), speed 60
def band(i, thr=50):
    r, p = raw(S1, i); w = r[:, :, 0] if p['mode'] != 6 else r.sum(2)/3
    cen, ln = [], []
    for f in range(8, len(r)):
        idx = np.nonzero(w[f] > thr)[0]
        if len(idx): cen.append((f, np.angle(np.exp(2j*np.pi*idx/73).mean())*73/(2*np.pi))); ln.append(len(idx))
    fs, x = zip(*cen); x = np.unwrap(np.array(x)*2*np.pi/73)*73/(2*np.pi)
    return np.polyfit(np.array(fs)/FPS, x, 1)[0], float(np.median(ln))
def dot(i):
    r, p = raw(S1, i); R = r[:, :, 0]; pos = [(f, int(np.argmax(R[f]))) for f in range(6, len(r)) if R[f].max() > 60]
    fs, x = map(np.array, zip(*pos)); brk = np.nonzero(np.abs(np.diff(x)) > 20)[0]; e = brk[0]+1 if len(brk) else len(x)
    return np.polyfit(fs[:e]/FPS, x[:e], 1)[0]
r, _ = raw(S1, 23); wipe = [(f, (r[f, :, 2] > 80).sum()) for f in range(len(r))]
wf = [(f, n) for f, n in wipe if 3 < n < 70]; wipe_v = np.polyfit(np.array([f for f, _ in wf])/FPS, [n for _, n in wf], 1)[0]
def chase(i):
    r, _ = raw(S1, i); R = r[:, :, 0]; u = np.unwrap(np.angle((R*np.exp(2j*np.pi*np.arange(73)/4)).sum(1)))*4/(2*np.pi)
    return np.polyfit(np.arange(10, len(u))/FPS, u[10:], 1)[0]
def flash(i):
    r, _ = raw(S1, i); on = r[:, :, 0].mean(1) > 60; ed = np.nonzero(np.diff(on.astype(int)) == 1)[0]
    return np.diff(ed).mean()/FPS, on[ed[0]:ed[-1]].mean()
xs1, ys1 = curves(S1)
r, _ = raw(S1, 35); m7 = linearise(r, xs1, ys1)[:, :, [0, 2]].mean((1, 2))
r, _ = raw(S1, 37); l8 = linearise(r, xs1, ys1); fg_seen = l8[21].mean(0); bg_seen = l8[10].mean(0)
B = {i: band(i) for i in (29, 30, 31, 32, 33, 34, 41, 42)}
D = {i: dot(i) for i in (25, 26, 39, 40)}
fp, fd = flash(37)
TO73, TO1 = "toward LED73 (away from controller)", "toward LED1 (controller end)"
def S(name, beh, fg, bg, motion, d0, d1, **kw):
    assert len(name) <= 24, name
    return {"name": name, "behaviour": beh, "fg": fg, "bg": bg, "motionAtSpeed60": motion, "dir": {"0": d0, "1": d1}, **kw}
settled = {
 "1": S("Colour wipe", "Whole bar first shows the previously stored colour (dim red on first use), then the fg colour wipes across "
        "LED by LED and stays solid. With dir 1 the bar was solid fg from the first frame (previous colour was already magenta), so its wipe was invisible.",
        "fills the whole bar", "not shown", {"wipeLedsPerSec": R3(wipe_v), "fullBarSeconds": R3(73/wipe_v)},
        "wipe starts at LED1 and runs " + TO73, "not verifiable in this capture (old and new colour identical) - presumably from LED73"),
 "2": S("Stacking dot", "Solid bg; a single fg pixel runs the length of the bar, parks at the far end and the next pixel starts "
        "(pixels pile up at the end; only the first parked pixel was captured in 8 s).",
        "1-LED moving dot + parked pixels at the far end", "whole bar",
        {"ledsPerSec": {"dir0": R3(abs(D[25])), "dir1": R3(abs(D[26]))}, "passSeconds": R3(73/abs(D[25]))},
        "dot runs LED1 -> LED73, stacks at LED73", "dot runs LED73 -> LED1 (parked pixel at LED1 only faintly visible, as if it lands just before LED1)"),
 "3": S("Theatre chase", "Repeating 4-LED pattern: 1 fg + 3 bg, shifting by one LED per step in hard steps.",
        "every 4th LED", "the other 3 of every 4 LEDs",
        {"ledsPerSec": {"dir0": R3(abs(chase(27))), "dir1": R3(abs(chase(28)))}, "stepSeconds": R3(1/abs(chase(27))), "patternLeds": 4},
        "pattern moves " + TO73, "pattern moves " + TO1),
 "4": S("Comet", "Solid bg with one fg comet about 10 LEDs long: dim tail (~10-15 %) brightening to the leading edge. Wraps around the bar.",
        "10-11 LED comet, brightest at the head", "rest of the bar",
        {"ledsPerSec": {"dir0": R3(abs(B[29][0])), "dir1": R3(abs(B[30][0]))}, "lengthLeds": B[29][1], "loopSeconds": R3(73/abs(B[29][0]))},
        "moves " + TO73 + ", bright head leading", "moves " + TO1 + ", bright head leading"),
 "5": S("Half-bar band", "Solid bg with one long full-brightness fg block (about half the bar) travelling along; it grows in from the start end, then its tail follows.",
        "~37 LED solid block", "rest of the bar",
        {"ledsPerSec": {"dir0": 8.42, "dir1": 8.22}, "lengthLeds": 37, "note": "front/tail edge speed; block fully entered after ~4.6 s"},
        "enters at LED1, moves " + TO73, "enters at LED73, moves " + TO1),
 "6": S("Capsule on black", "Bar is OFF except one 10-LED segment: 6 LEDs of bg colour capped by 2 fg LEDs at each end, all at reduced brightness (~40 %).",
        "2 LEDs at each end of the segment", "6-LED core of the segment (the rest of the bar is black, not bg)",
        {"ledsPerSec": {"dir0": R3(abs(B[33][0])), "dir1": R3(abs(B[34][0]))}, "lengthLeds": 10, "loopSeconds": R3(73/abs(B[33][0]))},
        "moves " + TO73, "moves " + TO1),
 "7": S("Slow fade-in", "Whole bar fades up from black to the fg colour, roughly linearly and very slowly; still rising when the 8 s clip ends.",
        "whole bar (fading)", "not shown",
        {"levelAfterSeconds": {str(t): R3(m7[int(t*FPS)]/255) for t in (1, 2, 4, 6, 7.9)},
         "note": "linearised camera estimate, +-15 %; full cycle (and whether it fades back down) not captured"},
        "no visible effect", "no visible effect"),
 "8": S("Flash on background", "Solid bg; the whole bar flashes fg for a short moment at a steady rate.",
        "whole bar during the flash", "whole bar between flashes",
        {"periodSeconds": R3(fp), "flashSeconds": R3(fp*fd), "duty": R3(fd)},
        "no visible effect", "no visible effect"),
 "9": S("Slow dot", "Solid bg with a single fg pixel crawling along the bar (same as mode 2 but ~2.7x slower; it had covered 2/3 of the bar after 8 s, so the end behaviour was not seen).",
        "1-LED moving dot", "whole bar",
        {"ledsPerSec": {"dir0": R3(abs(D[39])), "dir1": R3(abs(D[40]))}, "passSeconds": R3(73/abs(D[39]))},
        "dot runs LED1 -> LED73", "dot runs LED73 -> LED1"),
 "10": S("Soft band", "Solid bg with one ~15 LED fg band with soft edges (fades in over ~5 LEDs, bright ~5 LED core, fades out). Wraps around the bar.",
        "~15 LED band, brightest in the middle", "rest of the bar",
        {"ledsPerSec": {"dir0": R3(abs(B[41][0])), "dir1": R3(abs(B[42][0]))}, "lengthLeds": B[41][1], "loopSeconds": R3(73/abs(B[41][0]))},
        "moves " + TO73, "moves " + TO1),
 "_colours": {
    "sent": {"fg": [255, 0, 255], "bg": [0, 255, 255]},
    "seenLinearised": {"fgElement": [int(round(x)) for x in fg_seen], "bgElement": [int(round(x)) for x in bg_seen]},
    "channelOrder": "RGB (no R/G swap)",
    "evidence": "The bar really shows magenta and cyan (camera signatures match the magenta / cyan calibration patches). The moving dot, comet, "
                "flash, wipe and fade are magenta and the backdrop is cyan, which is the natural fg/bg reading for bytes sent as R,G,B.",
    "caveat": "Magenta and cyan are each other's image under an R<->G swap, so this colour pair cannot strictly exclude GRB (it would only exchange "
              "the fg/bg roles). A confirming shot with fg = [255,0,0], bg = [0,0,255] would settle it."},
 "_notes": ["All speeds measured at speed byte 60. Comet/band/capsule modes 4, 5, 6, 10 all travel at ~8.3 LEDs/s; chase 6.0; dots 16.2 (mode 2) and 6.1 (mode 9).",
            "The first ~0.1 s of each clip still shows the previous frame (BLE latency)."]}

# ------------------------------------------------------------------ 3B 01 brightness
xs, ys = curves(S2); lv = {}; ph = {}
for i in range(65, 71):
    r, p = raw(S2, i); lin = linearise(r, xs, ys); lv[(p['base'], p['b'])] = lin.max(2).mean(1)
    if p['base'] == 'effect1':
        h, _ = hue_shift(lin); v1 = np.polyfit(np.arange(12, 29), h[12:29], 1); v2 = np.polyfit(np.arange(34, 60), h[34:60], 1)
        ph[p['b']] = (np.polyval(v2, 31) - np.polyval(v1, 31), h[10], h[33])
fac = lambda base, b: lv[(base, b)][60:115].mean() / lv[(base, 100)][60:115].mean()
selfr = lambda base, b: lv[(base, b)][60:115].mean() / lv[(base, b)][20:30].mean()
bright = {
 "command": "3B 01 00 00 b 00 b 00 00 00 00 00",
 "worksOnEffects": True, "worksOnZones": False,
 "effects": {"base": "0x42 effect 1 (rainbow), speed 50, brightness 100",
             "factor": {"100": 1.0, "50": R3(fac('effect1', 50)), "10": R3(fac('effect1', 10))},
             "factorNote": "mean linearised peak-channel level 1-3 s after the command, relative to the b=100 clip at the same frames "
                           "(camera is strongly compressive, calibrated with the grey/primary patches; expect +-0.05 at b=50 and 0.04-0.07 at b=10). "
                           "b=50 is ~linear, b=10 comes out darker than 10 %.",
             "transition": "fades to the new level over ~0.3 s",
             "restartsEffect": True,
             "restartEvidence": {"huePhaseJumpCycles": {str(b): R3(ph[b][0]) for b in (100, 50, 10)},
                                 "note": "at b=50 and b=10 the rainbow phase snaps back to where the effect started (jump +0.21 cycle 1 s in); "
                                         "at b=100 (value unchanged) no jump and no visible change"}},
 "zones": {"base": "0x59 static rainbow", "factor": {str(b): R3(selfr('zones_static', b)) for b in (100, 50, 10)},
           "restartsEffect": False, "note": "no change at all for any b - 3B 01 is ignored while 0x59 per-LED colours are shown"}}

out = {"source": {"zones_settled": "capture/sessions/20261203-054819", "brightness": "capture/sessions/20261203-070223",
                  "method": "raw camera profiles at the LED positions, 30 fps; LED1 = controller end"},
       "zones": zones, "settled": settled, "brightness3B01": bright}
dst = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'web', 'data', 'modes.json')
os.makedirs(os.path.dirname(dst), exist_ok=True)
json.dump(out, open(dst, 'w'), indent=1)
print(json.dumps({"zones2": zones['2']['ledsPerSec'], "curve": zones['2']['speedCurve'], "ticks": {m: zones[m]['tickSeconds'] for m in '3456'},
                  "dark": {m: zones[m]['fractionLedsDarkPerTick'] for m in '3456'},
                  "settled": {k: v['motionAtSpeed60'] for k, v in settled.items() if k[0] != '_'}, "seen": settled['_colours']['seenLinearised'],
                  "bright": bright['effects']['factor'], "zb": bright['zones']['factor'], "jump": bright['effects']['restartEvidence']['huePhaseJumpCycles']}, indent=1))
