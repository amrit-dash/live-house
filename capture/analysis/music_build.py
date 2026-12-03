"""Build web/data/music.json + web/data/music.bin + capture/analysis/music_sheet.png from the
music-mode recordings (session 20261203-070223).  Run music_raw.py first (makes music_raw.npz).

Known input per segment (app-mic volume 0..100): t0=0.2 s, ramp 0->100 over 4 s, hold 1 s,
6 s of 120 BPM exp-decay beats, 1 s silence.  30 fps, 73 LEDs, index 0 = LED 1 (controller end)."""
import json, os, sys, colorsys
import numpy as np
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from music_feat import D, lum, is_magenta, volume, ROOT
PROJ = os.path.dirname(ROOT); OUT = os.path.join(PROJ, 'web/data'); os.makedirs(OUT, exist_ok=True)
N = 73; F0, F_RAMP_END, F_HOLD_END, F_BEAT_END = 6, 126, 156, 336
LAG = 7.5            # a 0.3 s EMA lags the 25 units/s ramp by 7.5 units -> curves are indexed by smoothed level
KEYS = [('strip', n) for n in range(1, 17)] + [('screen', n) for n in range(1, 31)]
key = lambda d, n: f'{d}_{n}'
hexs = lambda c: [int(round(float(x))) for x in np.clip(c, 0, 255)]

def norm(c):
    c = np.asarray(c, float); return c / np.maximum(c.max(-1, keepdims=True), 1) * 255
def extent(k, origin='start', thr=0.12):
    """per frame: contiguous lit length from the origin (L) and farthest lit LED (P)"""
    m = lum(k) > thr; mg = is_magenta(k)
    if origin == 'end': m, mg = m[:, ::-1], mg[:, ::-1]
    if origin == 'centre': m = m[:, 36:] | m[:, 36::-1]; mg = mg[:, 36:] | mg[:, 36::-1]
    L = np.zeros(len(m)); P = np.zeros(len(m))
    for f in range(len(m)):
        k_ = 0
        for i in range(m.shape[1]):
            if m[f, i]: k_ = i + 1
            elif i - k_ >= 2: break
        idx = np.where(m[f])[0]; P[f] = idx.max() + 1 if len(idx) else 0
        if k_ >= P[f] and k_ > 0:                 # peak dot sits on top of the fill: remove its 2 LEDs
            k_ = max(0, k_ - 2) if mg[f, max(0, k_ - 1)] else k_
        L[f] = k_
    return L, P
def ramp_curve(val, lag=LAG):
    """val(frame) -> 101-point curve indexed by smoothed level (running max over the ramp, hold max at 100)"""
    f = np.arange(F0, F_RAMP_END + 1); s = (f - F0) / 120 * 100 - lag
    run = np.maximum.accumulate(val[F0:F_RAMP_END + 1])
    xs = np.r_[s, 100.0]; ys = np.r_[run, max(run[-1], np.max(val[F_RAMP_END:F_HOLD_END]))]
    c = np.interp(np.arange(101), xs, ys, left=0); c[0] = 0
    return np.maximum.accumulate(c)
def smooth(c, w=5):
    k = np.ones(w) / w; p = np.pad(c, w // 2, mode='edge'); return np.convolve(p, k, 'valid')
def dominant_colours(k, zone=None, maxn=7):
    c = D[k]; l = lum(k); m = l > 0.55
    if zone is not None: m[:, :zone[0]] = False; m[:, zone[1]:] = False
    c = norm(c[m]); 
    if len(c) < 20: return []
    names = {}
    for x in c[:: max(1, len(c) // 4000)]:
        r, g, b = x / 255; h, s, v = colorsys.rgb_to_hsv(r, g, b)
        b_ = 'w' if s < 0.35 else int(((h * 360 + 15) % 360) // 30)
        names.setdefault(b_, []).append(x)
    tot = sum(len(v) for v in names.values())
    out = sorted(names.items(), key=lambda kv: -len(kv[1]))
    return [hexs(np.median(v, 0)) for b_, v in out if len(v) / tot > 0.06][:maxn]
def episodes(k, f0=160, f1=F_BEAT_END):
    m = lum(k) > 0.12; anyl = m.any(1); ev = []; f = f0
    while f < f1:
        if anyl[f]:
            g = f
            while g < f1 and anyl[g]: g += 1
            ext = max((np.where(m[h])[0].max() + 1) for h in range(f, g)); ev.append((g - f, ext)); f = g
        else: f += 1
    return ev
def loud_threshold(k):
    m = lum(k) > 0.12
    for f in range(F0, F_HOLD_END):
        idx = np.where(m[f])[0]
        if len(idx) and idx.max() >= 60 and m[f].sum() > 45: return float(np.clip((f - F0) / 120 * 100, 0, 100))
    return None
def step_curve(onset, low, thr, high=1.0):
    c = np.zeros(101); c[int(round(onset)):] = low
    if thr is not None: c[int(round(thr)):] = high
    return c

# ---------------------------------------------------------------- VU family measurements
def vu_origin(d, n):
    if d == 'strip': return 'end'
    if n >= 25: return 'centre'
    return 'end' if ((n - 1) // 3) % 2 == 0 else 'start'
VU = [('strip', 12), ('strip', 13)] + [('screen', n) for n in range(1, 31)]
vu = {}
for d, n in VU:
    o = vu_origin(d, n); L, P = extent(key(d, n), o)
    dL = np.diff(L); seg = slice(160, 330)
    fall = -np.mean(dL[seg][(L[:-1][seg] > 3) & (dL[seg] <= 0) & (dL[seg] > -4)]) * 30
    dP = np.diff(P); sel = (dP[170:370] <= 0) & (P[170:370] > L[170:370] + 2)
    pfall = -np.mean(dP[170:370][sel]) * 30 if sel.sum() > 20 else None
    vu[(d, n)] = dict(o=o, L=L, P=P, fall=fall, pfall=pfall, clean=L[10] < 8)
span = {'end': 73.0, 'start': 73.0, 'centre': 37.0}
def pooled(orgs):
    # centre looks: use the peak dots (they ride on the fill top while the level rises; variant 3 hides the fill)
    cs = [ramp_curve(np.maximum(v['P'] - 2, 0) if v['o'] == 'centre' else v['L']) / span[v['o']]
          for kk, v in vu.items() if v['o'] in orgs and v['clean'] and v['P'][12] < 8]
    return smooth(np.percentile(cs, 60, axis=0), 7), len(cs)
CURVE_END, n_end = pooled(('end', 'start')); CURVE_CEN, n_cen = pooled(('centre',))
CURVE_END = np.maximum.accumulate(CURVE_END); CURVE_CEN = np.maximum.accumulate(CURVE_CEN); CURVE_END[0] = CURVE_CEN[0] = 0
FALL = float(np.median([v['fall'] for v in vu.values() if v['o'] != 'centre']))
FALL_CEN = float(np.median([v['fall'] for kk, v in vu.items() if v['o'] == 'centre' and kk[1] in (25, 26, 28, 29)]))
PFALL = float(np.median([v['pfall'] for v in vu.values() if v['pfall']]))
print(f'VU: pooled curve from {n_end} end + {n_cen} centre recordings; fill fall {FALL:.1f} LEDs/s, peak fall {PFALL:.1f} LEDs/s')
print('  curve end  @0,10..100:', np.round(CURVE_END[::10] * 73, 1)); print('  curve cen  @0,10..100:', np.round(CURVE_CEN[::10] * 37, 1))

# fixed gradient (position from origin) pooled over screens 7-12 + strip 12
def gradient():
    acc = [[] for _ in range(N)]
    for d, n in [('strip', 12)] + [('screen', n) for n in range(7, 13)]:
        v = vu[(d, n)]; c = D[key(d, n)]; l = lum(key(d, n))
        if v['o'] == 'end': c, l = c[:, ::-1], l[:, ::-1]
        for i in range(N):
            m = (l[:, i] > 0.5) & (v['L'] > i + 3)
            if m.sum() > 3: acc[i].append(np.median(norm(c[m, i]), 0))
    meas = [np.median(a, 0) if len(a) >= 2 else None for a in acc]
    last = max(i for i, x in enumerate(meas) if x is not None)
    pal = []
    for i in range(N):
        if meas[i] is not None: pal.append(meas[i])
        elif i <= last: pal.append(pal[-1])
        else:                                                   # beyond the measured 46 LEDs: continue towards red
            t = (i - last) / max(1, N - 1 - last); pal.append((1 - t) * np.array(pal[last]) + t * np.array([255, 0, 0]))
    return [hexs(p) for p in pal], last + 1
GRAD, GRAD_MEAS = gradient()
# scrolling green->red->rose palette (one palette length = ~73 LEDs, one cycle = ~4.3 s) : measured
FLOW_PAL = [[13, 255, 28], [40, 255, 0], [78, 255, 0], [125, 255, 0], [210, 255, 0], [255, 255, 0], [255, 200, 0],
            [255, 165, 0], [255, 127, 0], [255, 85, 0], [255, 43, 0], [255, 0, 0], [255, 0, 0], [255, 9, 0], [255, 0, 40], [255, 0, 56]]
FLOW = dict(dir='towards-origin', ledsPerS=17.0, periodS=4.3, paletteLeds=73)
RAINBOW = [hexs(np.array(colorsys.hsv_to_rgb(h / 360, 1, 1)) * 255) for h in (60, 30, 0, 330, 300, 270, 240, 200, 160, 120, 90)]
HUE_CYCLE_S = 8.8
PEAK = dict(holdS=0.0, fallLedsPerS=round(PFALL, 1), widthLeds=2, color='fg')

# ---------------------------------------------------------------- per-pattern models
NEAR, FAR = 'LED1', 'LED73'
models = {'strip': {}, 'screen': {}}
def base(d, n, name, desc, typ, origin, palette, pmode, curve, usesFg=False, usesBg=False, peak=None, scroll=None,
         idle='dark', conf='medium', similar=None, **params):
    assert len(name) <= 26, name
    models[d][str(n)] = dict(name=name, desc=desc, type=typ, origin=origin, palette=palette, paletteMode=pmode,
        levelCurve=[round(float(x), 3) for x in curve], peak=peak, scroll=scroll, idle=idle, usesFg=usesFg, usesBg=usesBg,
        params=params, similar=similar or [], confidence=conf)

# --- strip: flash family (1, 2, 11): LEDs 1-37 flash on every beat, LEDs 38-73 join when it is loud
for n, name, desc, pal, pm, bg in [
    (1, 'Half-bar colour flash', 'LEDs 1-37 flash a new random colour on every beat; when loud LEDs 38-73 flash too in their own colour.', None, 'randomPerBeat', False),
    (2, 'Loudness colour flash', 'LEDs 1-37 flash on the beat, green when quiet through yellow to red on hard hits; whole bar when loud.',
        [[40, 255, 0], [255, 255, 0], [255, 60, 0], [255, 0, 0]], 'byLevel', False),
    (11, 'Colour half-bar pulse', 'LEDs 1-37 pulse in the chosen colour on every beat; whole bar when loud.', ['bg'], 'solid', True)]:
    k = key('strip', n); thr = loud_threshold(k); ev = episodes(k)
    onset = next(f for f in range(F0, 126) if (lum(k)[f] > 0.12).sum() > 20); onset_v = (onset - F0) / 120 * 100
    base('strip', n, name, desc, 'flash', NEAR, pal or dominant_colours(k), pm, step_curve(max(1, onset_v - LAG), 37 / 73, thr - LAG),
         usesBg=bg, conf='high' if n != 2 else 'medium', similar=[['strip', 11]] if n == 1 else ([['strip', 1]] if n == 11 else []),
         segments=[[1, 37], [38, 73]], loudThreshold=round(thr - LAG), flashS=round(float(np.median([e[0] for e in ev])) / 30, 2),
         trigger='beat (rise in level); while the level keeps rising it retriggers about every 0.3 s',
         secondSegmentColour='independent random colour' if n == 1 else 'same')
# --- strip: burst family (3, 6-10): pulse launched from LED 1, random length <= ~19 LEDs, whole bar when loud
for n, name, desc, pm, pal in [
    (3, 'Random colour dart', 'Very short darts from LED 1 (3-19 LEDs, random length and colour) on each beat; full-bar flashes when loud.', 'randomPerBeat', None),
    (6, 'Yellow burst', 'Yellow pulse shot from LED 1 over the first quarter (random 5-19 LEDs), fading from the tail; whole bar when loud.', 'solid', None),
    (7, 'Two-tone colour burst', 'Like the yellow burst but each pulse takes a random colour (white/red/blue/magenta) with a 3-LED head; LEDs 9-73 flash when loud.', 'randomPerBeat', None),
    (8, 'Yellow burst II', 'Same as Yellow burst: quarter-bar yellow pulses from LED 1, whole bar when loud.', 'solid', None),
    (9, 'Yellow burst III', 'Same as Yellow burst: quarter-bar yellow pulses from LED 1, whole bar when loud.', 'solid', None),
    (10, 'Hue-drift burst', 'Quarter-bar pulses from LED 1 whose colour drifts slowly green > cyan > blue > magenta; whole bar when loud.', 'drift', None)]:
    k = key('strip', n); thr = loud_threshold(k); ev = episodes(k); ext = [e[1] for e in ev if e[1] < 40]
    pal = dominant_colours(k)
    if n in (6, 8, 9): pal = pal[:1]
    if n == 10: pal = [[0, 255, 40], [0, 255, 255], [0, 60, 255], [200, 0, 255]]
    base('strip', n, name, desc, 'burst', NEAR, pal, pm, step_curve(2, np.percentile(ext, 90) / 73, thr - LAG),
         conf='medium', similar=[['strip', m] for m in (6, 8, 9) if m != n] if n in (6, 8, 9) else [],
         burstLeds=[int(np.percentile(ext, 10)), int(round(np.median(ext))), int(max(ext))], burstS=round(float(np.median([e[0] for e in ev])) / 30, 2),
         loudThreshold=round(thr - LAG), loudSegment=[9, 73] if n == 7 else [1, 73], lengthRandomPerBeat=True,
         fade='erodes from the LED-1 side while dimming', **({'driftCycleS': 22} if n == 10 else {}))
# --- strip: sparkle (4, 5)
for n, name, desc in [(4, 'Multicolour sparkle', 'Bursts of 2-6 LED sparks (green/yellow/cyan/white) at random places on each beat, each shrinking away in ~0.4 s; nearly the whole bar when loud.'),
                      (5, 'Green-gold sparkle', 'Same sparkle bursts as Multicolour sparkle but only green and yellow.')]:
    k = key('strip', n); m = lum(k) > 0.15; frac = m.mean(1)
    lowd = float(np.median([frac[f:f + 15].mean() for f in range(36, 80, 4)])); hid = float(np.max([frac[f:f + 15].mean() for f in range(100, 150, 4)]))
    life = []
    for i in range(N):
        ch = np.diff(np.r_[0, m[:, i].astype(int), 0]); life += list(np.where(ch == -1)[0] - np.where(ch == 1)[0])
    thr = next(min(100, (f - F0) / 120 * 100) for f in range(40, 156) if frac[f:f + 6].mean() > 0.6)
    base('strip', n, name, desc, 'sparkle', 'random', dominant_colours(k), 'randomPerSpark', step_curve(2, lowd, thr - LAG, hid),
         conf='medium', similar=[['strip', 9 - n]], sparkLeds=[2, 6], sparkLifeS=round(float(np.median(life)) / 30, 2),
         spawn='in bursts on each beat; each spark erodes from one side', loudThreshold=round(thr - LAG))
# --- strip 12/13 + screens: VU family
def vu_model(d, n, name, desc, pal, pm, peak, scroll=None, usesBg=False, conf='medium', similar=None, **kw):
    v = vu[(d, n)]; cen = v['o'] == 'centre'
    base(d, n, name, desc, 'centre' if cen else 'fill', 'centre' if cen else (FAR if v['o'] == 'end' else NEAR), pal, pm,
         CURVE_CEN if cen else CURVE_END, usesFg=bool(peak), usesBg=usesBg, peak=PEAK if peak else None, scroll=scroll,
         idle='dark; the peak dot keeps falling back to the origin' if peak else 'dark', conf=conf, similar=similar,
         riseLedsPerS='instant (steps)', fallLedsPerS=round(FALL_CEN if cen else FALL, 1), measuredFallLedsPerS=round(float(v['fall']), 1),
         maxLedsAtV100=int(np.max(v['P'][100:160]) - (2 if peak else 0)), levelCurveSpan='half bar (37 LEDs) each side' if cen else 'whole bar (73 LEDs)', **kw)
vu_model('strip', 12, 'Gradient meter, far end', 'VU bar growing from LED 73 with a fixed pale-green > yellow > orange gradient; falls back slowly. No peak dot.',
         GRAD, 'along', False, similar=[['screen', 7], ['screen', 8], ['screen', 9]], paletteMeasuredLeds=GRAD_MEAS)
vu_model('strip', 13, 'Flow meter, far end', 'VU bar from LED 73 filled with a green > yellow > red gradient that flows towards the base. No peak dot.',
         FLOW_PAL, 'scroll', False, scroll=FLOW, similar=[['screen', 1], ['screen', 2], ['screen', 3]])
# --- strip 14: jittery fill in the chosen colour
k = key('strip', 14); L14, _ = extent(k, 'start')
c14 = np.array([np.percentile(L14[max(F0, f - 8):f + 9], 90) for f in range(len(L14))])
base('strip', 14, 'Colour jitter meter', 'Nervous VU bar from LED 1 in the chosen colour: length jumps frame to frame, reaching about half the bar when loud; short spikes on beats.',
     'fill', NEAR, ['bg'], 'solid', smooth(ramp_curve(c14) / 73, 9), usesBg=True, conf='medium', jitter='length re-drawn every ~2 frames between ~40% and 100% of the curve value',
     fallLedsPerS=120, maxLedsAtV100=int(L14[60:160].max()))
# --- strip 15/16: comets
for n, name, desc, pal, pm, bg in [
    (15, 'Colour comets', 'Steady stream of comets in the chosen colour running LED 1 > LED 73 (bright head, dim tail), one every ~0.9 s. Barely reacts to volume.', ['bg'], 'solid', True),
    (16, 'Rainbow comets', 'Comets running LED 1 > LED 73, each a random colour (white/cyan/green/yellow/magenta/red); some slots skipped. Barely reacts to volume.', None, 'randomPerStreak', False)]:
    k = key('strip', n); m1 = lum(k)[:, 0] > 0.15; ch = np.diff(np.r_[0, m1.astype(int), 0]); on = np.where(ch == 1)[0]; off = np.where(ch == -1)[0]
    base('strip', n, name, desc, 'streak', NEAR, pal or dominant_colours(k), pm, np.ones(101), usesBg=bg, scroll=dict(dir='LED1->LED73', ledsPerS=10.0),
         idle='keeps streaming (not volume gated in this recording)', conf='medium' if n == 15 else 'low',
         spawnEveryS=0.93, spacingLeds=9.3, streakLeds=round(float(np.median(off - on)) / 3, 1), reactive='weak / not observed',
         headBrightTailDim=True)
# --- screens
LOOKS = [  # first n, base name, description, palette, mode, scroll, usesBg
    (1, 'Flow VU', 'green > yellow > red gradient flowing towards the base', FLOW_PAL, 'scroll', FLOW, False),
    (7, 'Gradient VU', 'fixed pale-green > yellow > orange gradient', GRAD, 'along', None, False),
    (13, 'Hue-cycle VU', 'whole column one colour that cycles through the rainbow every ~9 s', RAINBOW, 'timeCycle', None, False),
    (19, 'Colour VU', 'column in the chosen BG colour', ['bg'], 'solid', None, True)]
for first, bname, bdesc, pal, pm, sc, bg in LOOKS:
    for j in range(6):
        n = first + j; far = j < 3; var = j % 3 + 1
        trip = [first + (0 if far else 3) + i for i in range(3)]
        vu_model('screen', n, f"{bname} {'far' if far else 'near'} end {var}",
                 f"VU column growing from LED {'73' if far else '1'}, {bdesc}; FG-coloured peak dot falls slowly. Variant {var} of 3 (same on a 1-D bar).",
                 pal, pm, True, scroll=sc, usesBg=bg, conf='high' if pm in ('solid', 'along') else 'medium',
                 similar=[['screen', m] for m in trip if m != n] + ([['strip', 13]] if first == 1 and far else []) + ([['strip', 12]] if first == 7 and far else []),
                 mirrorOf=['screen', n + 3 if far else n - 3], **({'cycleS': HUE_CYCLE_S} if pm == 'timeCycle' else {}),
                 **({'paletteMeasuredLeds': GRAD_MEAS} if pm == 'along' else {}))
for first, bname, bdesc, pal, pm, sc, bg in [
    (25, 'Flow VU centre', 'green > yellow > red gradient flowing towards the centre', FLOW_PAL, 'scroll', FLOW, False),
    (28, 'Colour VU centre', 'in the chosen BG colour', ['bg'], 'solid', None, True)]:
    for j in range(3):
        n = first + j; k = key('screen', n); v = vu[('screen', n)]
        shown = float(((v['L'] > 1) & (v['P'] > 3)).sum() / max(1, (v['P'] > 3).sum()))
        note = {1: '', 2: '', 3: ' In this variant the fill was hidden most of the time (peak dots only, fill in short bursts).'}[j + 1]
        vu_model('screen', n, f'{bname}-out {j + 1}', f'Mirrored VU growing out from the centre (LED 37) to both sides, {bdesc}; two FG peak dots fall back slowly.{note}',
                 pal, pm, True, scroll=sc, usesBg=bg, conf='medium' if j < 2 else 'low', similar=[['screen', first + i] for i in range(3) if i != j],
                 fillVisibleFraction=round(shown, 2), fillMode='always' if j < 2 else 'intermittent')

# ---------------------------------------------------------------- clips + json
blob = bytearray(); CL0, CL1 = F_HOLD_END, F_BEAT_END
for d, n in KEYS:
    clip = np.clip(D[key(d, n)][CL0:CL1:2], 0, 255).round().astype(np.uint8)       # 90 frames @ 15 fps
    models[d][str(n)]['clip'] = dict(offset=len(blob), frames=int(clip.shape[0]), leds=N, fps=15, bytes=int(clip.size))
    blob += clip.tobytes()
open(os.path.join(OUT, 'music.bin'), 'wb').write(blob)
meta = dict(leds=N, ledOrder='index 0 = LED 1 (controller end)', source='capture/sessions/20261203-070223 (camera, re-decoded by capture/analysis/music_raw.py)',
    sent=dict(fg=[255, 0, 255], bg=[0, 255, 255], mic='app', volume='74 v every 40 ms'),
    bin=dict(file='music.bin', layout='uint8 RGB, frames x 73 x 3, row = frame', fps=15, section='beat section 5.0-11.0 s of each segment (120 BPM, v = 100*exp(-5*frac(2t)))', totalBytes=len(blob)),
    input=dict(note='The bar reacts to a smoothed level, not the instantaneous value: levelCurve is indexed by s = EMA(v, tau ~0.3 s). A 100-peak 120 BPM beat train only reaches s ~35-40, a held 100 reaches 100.',
               smoothTauS=0.3, beat='flash/burst/sparkle patterns retrigger on each rise of the level (and ~every 0.3 s while it keeps rising)',
               loud='strip patterns switch from a partial zone to the whole bar when s exceeds loudThreshold (~45-65)'),
    vu=dict(fillFallLedsPerS=round(FALL, 1), peakFallLedsPerS=round(PFALL, 1), peakHoldS=0.0, maxFractionAtV100=round(float(CURVE_END[100]), 3),
            note='a steady v=100 lights only ~46 of 73 LEDs (centre looks: ~25 of 37 per side)'),
    tokens=dict(fg='foreground colour chosen in the app (screen: peak dot)', bg='background colour chosen in the app (screen 19-24, 28-30 column; strip 11, 14, 15 - the light-bar app sends one colour in both slots)'),
    levelCurve='101 values, index = smoothed level 0..100, value = fraction of the span lit (span = 73 LEDs, or 37 per side for type centre). For flash/burst it is the zone size; for sparkle the lit density; for streak constant.',
    types=dict(flash='fixed segments flash on beats', burst='random-length pulse from LED 1 on beats', sparkle='random sparks', fill='VU bar from one end with slow fall',
               centre='mirrored VU from the centre', streak='comets travelling along the bar'))
json.dump(dict(meta=meta, strip=models['strip'], screen=models['screen']), open(os.path.join(OUT, 'music.json'), 'w'), separators=(',', ':'))
print('music.bin', len(blob), 'bytes; music.json', os.path.getsize(os.path.join(OUT, 'music.json')), 'bytes')

# ---------------------------------------------------------------- contact sheet
SX, SY, PAD, LAB, COLS = 3, 1, 10, 34, 12
rows = -(-len(KEYS) // COLS); W = Image.new('RGB', (COLS * (N * SX + PAD) + 40, rows * (376 * SY + LAB + PAD) + 22), (24, 24, 24)); dr = ImageDraw.Draw(W)
dr.text((44, 4), 'ZENGGE music patterns - x: LED 1..73, y: time 0..12.5 s (ramp 0-100 to 4.2 s, hold to 5.2 s, 120 BPM beats to 11.2 s, silence). FG magenta, BG cyan. White trace = volume.', fill=(220, 220, 220))
for i, (d, n) in enumerate(KEYS):
    x0 = 40 + (i % COLS) * (N * SX + PAD); y0 = 22 + (i // COLS) * (376 * SY + LAB + PAD)
    im = np.clip(D[key(d, n)][:376], 0, 255).astype(np.uint8)
    W.paste(Image.fromarray(im).resize((N * SX, im.shape[0] * SY), Image.NEAREST), (x0, y0 + LAB))
    mdl = models[d][str(n)]
    dr.text((x0, y0), f'{d} {n}  [{mdl["type"]}]', fill=(255, 220, 90)); dr.text((x0, y0 + 11), mdl['name'], fill=(255, 255, 255))
    dr.text((x0, y0 + 22), ('FG ' if mdl['usesFg'] else '') + ('BG ' if mdl['usesBg'] else '') + f'conf:{mdl["confidence"]}', fill=(150, 200, 255))
    if i % COLS == 0:
        v = volume(np.arange(376) / 30)
        for f in range(376): dr.line([(2, y0 + LAB + f), (2 + int(v[f] * 0.34), y0 + LAB + f)], fill=(200, 200, 200))
W.save(os.path.join(ROOT, 'analysis/music_sheet.png'))
print('sheet', W.size)
for d, n in KEYS:
    m = models[d][str(n)]; print(f"{d:6s} {n:2d} {m['name']:26s} {m['type']:8s} fg={int(m['usesFg'])} bg={int(m['usesBg'])} {m['confidence']:6s} pal={m['palette'][:4]} {json.dumps(m['params'])[:150]}")
