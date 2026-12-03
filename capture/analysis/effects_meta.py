"""Hand-curated description of each built-in effect, written after inspecting the contact sheets
and metrics.json. Fields: name, desc, family, dir, ledsPerSec, colours, structure, plus build hints:
  bg     : None | 'dimred' | 'black' | 'solid'   background handling when cleaning
  clean  : 'snap' (discrete colours) | 'grad' (gradients / unreliable colours: no snapping)
  loop   : 'auto' (shortest seamless loop from metrics) | 'full' (no loop inside the recording)
  captured: False when the 24 s window does not contain one full colour cycle
"""
SEVEN = ['R', 'G', 'B', 'Y', 'M', 'C', 'W']
FULL = {'R': 'red', 'G': 'green', 'B': 'blue', 'Y': 'yellow', 'M': 'magenta', 'C': 'cyan', 'W': 'white'}
T73, T1, BOTH, NONE = 'toward LED73', 'toward LED1', 'both', 'none'
M = {}

def add(n, name, desc, family, dir, v, colours, structure, bg=None, clean='snap', loop='auto', captured=True, note=None, cycle=None, quant=False):
    assert len(name) <= 28, (n, name, len(name))
    M[n] = dict(name=name, desc=desc, family=family, dir=dir, ledsPerSec=v, colours=colours, structure=structure,
                bg=bg, clean=clean, loop=loop, captured=captured, note=note, cycle=cycle, quant=quant)

DIMNOTE = 'Colours other than red read as dim pastel tints (teal/purple/olive/rose/steel/grey) in the capture; names are the inferred firmware colours.'
PILE = 'Stack was 31 of 73 LEDs after 24 s; full cycle is about 38.6 s (measured for effect 2 inside the 255 demo).'

add(1, 'Rainbow flow ←', 'Full rainbow, one wavelength per bar length, scrolling toward LED1.', 'rainbow flow', T1, 76,
    ['rainbow'], 'wavelength ~73 LEDs, 0.97 s per pass', clean='grad')
add(2, '7-colour dot stack →', 'A dot runs LED1→LED73 over dim red and stacks at the far end; the pile grows in 7-colour blocks until the bar is full.',
    'dot + pile-up', T73, 73, SEVEN + ['dim R (background)'], 'dot ~3 LEDs, one every 0.9 s (faster as the pile grows); pile blocks ~4-5 LEDs',
    bg='dimred', loop='full', quant=True, cycle=38.6,
    note='Own 24 s recording stops at 31/73 LEDs; clip is the complete 38.6 s cycle cut from the 255 demo recording. ' + DIMNOTE)
add(3, 'Warm rainbow flow ←', 'Red, yellow, white and magenta bands blending into each other, scrolling toward LED1.', 'rainbow flow', T1, 75,
    ['R', 'Y', 'W', 'M'], 'wavelength ~50 LEDs, 0.67 s per pass', clean='grad')
add(4, '7-colour curtain, layered', 'Over dim red each colour opens from the centre (dim, then bright), the previous colour closes over it from the ends, then black closes in.',
    'curtain', BOTH, 61, SEVEN + ['off', 'dim R (background)'], '1.89 s per colour, edges cross a half bar in 0.6 s', bg='dimred')
add(5, '7-colour curtain, in & out', 'Like 4 but every colour makes two passes: opens from the centre and clears, then closes in from the ends and clears.',
    'curtain', BOTH, 61, SEVEN + ['off', 'dim R (background)'], '2.5 s per colour', bg='dimred')
add(6, '7-colour wipe →', 'The whole bar is repainted from LED1 to LED73, one solid colour after another.', 'wipe/fill', T73, 60,
    SEVEN, '1.28 s per colour, front crosses the bar in 1.2 s')
add(7, 'Rainbow block runner →', 'A block of alternating rainbow pixels runs toward LED73 over dim red.', 'block runner', T73, 50,
    ['rainbow', 'dim R (background)'], 'block ~20 LEDs, one per 1.5 s', bg='dimred', clean='grad')
add(8, 'Red-yellow gradient flow →', 'Sawtooth gradient yellow→orange→red scrolling toward LED73.', 'gradient flow', T73, 55,
    ['R', 'Y'], 'wavelength ~73 LEDs, 1.33 s per pass', clean='grad')
add(9, '7-colour dim bands →', 'Soft, dim multi-colour bands with dark gaps drifting toward LED73.', 'colour bands flow', T73, 58,
    SEVEN + ['off'], 'bands ~8-12 LEDs, pattern repeats every ~100 LEDs (1.73 s)', clean='grad', note='Band colours are dim and poorly resolved by the reader.')
add(10, '7-colour solid bands →', 'Solid full-brightness bands in 7 colours scrolling toward LED73.', 'colour bands flow', T73, 55,
    ['W', 'M', 'C', 'Y', 'B', 'G', 'R'], 'bands ~43 LEDs wide, 0.79 s each')
add(11, 'Green-cyan gradient flow →', 'Sawtooth gradient cyan→green scrolling toward LED73.', 'gradient flow', T73, 55,
    ['G', 'C'], 'wavelength ~73 LEDs, 1.33 s per pass', clean='grad')
add(12, 'Red dot stack → (=18)', 'A dark dot runs LED1→LED73 over dim red and stacks into a growing bright-red pile. Indistinguishable from 18.',
    'dot + pile-up', T73, 73, ['R', 'dim R (background)'], 'dot ~3 LEDs, one every 0.9 s', bg='dimred', loop='full', captured=False, quant=True, cycle=38.6, note=PILE)
add(13, '7-colour dim bands, wide →', 'Same as 9 with wider, slower-repeating bands.', 'colour bands flow', T73, 58,
    SEVEN + ['off'], 'bands ~15-25 LEDs, pattern repeats every ~166 LEDs (2.87 s)', clean='grad', note='Band colours are dim and poorly resolved by the reader.')
add(14, '7-colour bars ←', 'A solid bar crosses the bar toward LED1 over dim red; each new bar takes the next of 7 colours.', 'colour-cycling bars', T1, 58,
    SEVEN + ['dim R (background)'], 'bar ~39 LEDs, one every 1.94 s', bg='dimred', quant=True, note=DIMNOTE)
add(15, '7-colour bars →', 'Mirror of 14: colour-cycling bar crossing toward LED73 over dim red.', 'colour-cycling bars', T73, 58,
    SEVEN + ['dim R (background)'], 'bar ~39 LEDs, one every 1.95 s', bg='dimred', quant=True, note=DIMNOTE)
add(16, '7-colour dot stack ←', 'Mirror of 2: the dot runs LED73→LED1 and the 7-colour pile grows from LED1.', 'dot + pile-up', T1, 72,
    SEVEN + ['dim R (background)'], 'dot ~3 LEDs, one every 0.9 s; pile blocks ~4-5 LEDs', bg='dimred', loop='full', captured=False, quant=True, cycle=38.6,
    note=PILE + ' ' + DIMNOTE)
add(17, 'Blue-magenta gradient flow →', 'Sawtooth gradient magenta→blue scrolling toward LED73.', 'gradient flow', T73, 55,
    ['B', 'M'], 'wavelength ~73 LEDs, 1.33 s per pass', clean='grad')
for i, c in enumerate('RGBYMC'):
    add(18 + i, '%s dot stack →' % FULL[c].capitalize(), 'A dot runs LED1→LED73 over dim red and stacks into a growing %s pile.' % FULL[c],
        'dot + pile-up', T73, 73, [c, 'dim R (background)'], 'dot ~3 LEDs, one every 0.9 s', bg='dimred', loop='full', captured=False, quant=True, cycle=38.6,
        note=PILE + ('' if c == 'R' else ' ' + DIMNOTE))
for i, (a, b) in enumerate(['GB', 'BY', 'YM', 'MC', 'CW']):
    add(24 + i, 'Fine stripes %s/%s →' % (a, b), 'Narrow dim %s and %s stripes scrolling toward LED73.' % (FULL[a], FULL[b]), 'stripes', T73, 57,
        [a, b], 'stripe pair ~26 LEDs (~13 each), 0.45 s per pair', clean='grad', note=DIMNOTE)
for i, (a, b) in enumerate(['GR', 'BG', 'YB', 'MY', 'CM', 'WC', 'RW']):
    add(29 + i, 'Centre curtain %s on %s' % (a, b), '%s opens from the centre over %s, then black opens from the centre and the bar resets to dim red.' % (FULL[a].capitalize(), FULL[b]),
        'curtain', BOTH, 60, [b, a, 'off', 'dim R (background)'], 'centre-out, 1.9 s per cycle, half bar in 0.6 s', bg='dimred')
add(36, 'Red block on dim red →', 'A bright-red block led by a dark dot runs toward LED73 over dim red.', 'block runner', T73, 58,
    ['R', 'off', 'dim R (background)'], 'block ~35 LEDs, one per 1.3 s', bg='dimred')
for i, (a, b) in enumerate(['RG', 'GB', 'BY', 'YM', 'MC', 'CW']):
    add(37 + i, 'Wide stripes %s/%s →' % (a, b), 'Two half-bar stripes, %s and %s, scrolling toward LED73.' % (FULL[a], FULL[b]), 'stripes', T73, 55,
        [a, b], 'stripes ~36 LEDs each, 1.33 s per pass')
add(43, 'Dark-edged dash →', 'A short dim dash outlined by dark dots runs toward LED73 over dim red.', 'block runner', T73, 58,
    ['off', 'dim R (background)'], 'dash ~8 LEDs, one per 1.3 s', bg='dimred')
for i, (a, b) in enumerate(['RG', 'GB', 'BY', 'YM', 'MC', 'CW']):
    add(44 + i, '%s dot on %s →' % (FULL[b].capitalize(), FULL[a]), 'Solid %s bar with a single %s dot running toward LED73.' % (FULL[a], FULL[b]), 'dot on solid', T73, 56,
        [a, b], 'dot ~3 LEDs, one pass per 1.33 s', bg='solid', note='Dot colour inferred from the series (reader blends it with the background).')
for i, c in enumerate(SEVEN):
    add(50 + i, '%s bouncing dot ↔' % FULL[c].capitalize(), 'A single %s dot bounces end to end on a dark bar.' % FULL[c], 'bounce', BOTH, 49,
        [c, 'off'], 'dot ~3 LEDs, 2.97 s per round trip', bg='black', clean='grad', note='Dot colour inferred from the series; an isolated dim dot is not resolved by the reader.')
for i, c in enumerate(SEVEN):
    add(57 + i, '%s block on black →' % FULL[c].capitalize(), 'A solid %s block crosses a dark bar toward LED73.' % FULL[c], 'block runner', T73, 57,
        [c, 'off'], 'block ~34 LEDs, one every 1.95 s', bg='black', quant=True, note=None if c == 'R' else DIMNOTE)
for i, c in enumerate('RGBY'):
    add(64 + i, 'Slow sparkle dot on %s →' % FULL[c], 'Solid %s bar with a thin two-tone dot running toward LED73, slower than 44-49.' % FULL[c], 'dot on solid', T73, 48,
        [c], 'dot ~2 LEDs, one pass per 1.5 s' + (' (two alternating dots, 3.03 s cycle)' if c == 'R' else ''), bg='solid',
        note='Dot colour not resolved.')
for i, c in enumerate('GBYMCW'):
    add(68 + i, '%s comet →' % FULL[c].capitalize(), 'A %s comet with bright edges runs toward LED73 on a dark bar.' % FULL[c], 'comet', T73, 58,
        [c, 'off'], 'comet ~12 LEDs, one per 1.3 s', bg='black', clean='grad', note=None if c == 'W' else DIMNOTE)
for i, c in enumerate('RGBYMC'):
    add(74 + i, 'Dashed runner on %s →' % FULL[c], 'Solid %s bar with a chequered dash running toward LED73.' % FULL[c], 'dash on solid', T73, 55,
        [c], 'dash ~8 LEDs of alternating pixels, one pass per 1.33 s', bg='solid', note='Dash colour not resolved.')
for i, (a, b) in enumerate(['RG', 'GB', 'BY', 'YM', 'MC', 'CW', 'W.']):
    bn = 'off' if b == '.' else b
    add(80 + i, 'Bouncing curtain %s/%s ↔' % (a, bn), 'Two-colour curtain: %s opens from the centre to full and shrinks back, then closes in from the ends and retreats, over %s.' % (FULL[a], 'black' if b == '.' else FULL[b]),
        'curtain', BOTH, 60, [a, bn], '2.5 s per cycle, edges cross a half bar in 0.6 s', bg='black' if b == '.' else None)
for i, (a, b) in enumerate(['RG', 'GB', 'BY', 'YM', 'MC', 'CW']):
    add(87 + i, 'Pixel shimmer %s/%s' % (a, b), 'Alternate LEDs in %s and %s swapping faster than the camera frame rate; reads as a flickering blend.' % (FULL[a], FULL[b]),
        'strobe/shimmer', NONE, 0, [a, b], 'alternating single pixels, swap rate above 30 Hz', clean='grad',
        note='Aliased: the swap is faster than the 30 fps capture, so the clip shows the beat pattern, not each swap.')
add(93, '7-colour cross-fade', 'Whole bar fades smoothly from one colour to the next.', 'whole-bar fade', NONE, 0,
    ['W', 'R', 'G', 'B', 'Y', 'M', 'C'], '2.33 s per colour', clean='grad')
add(94, '7-colour breathe', 'Whole bar fades each colour up from black and back down.', 'whole-bar breathe', NONE, 0,
    SEVEN, '~3.6 s per colour', clean='grad', loop='full', captured=False, cycle=25.4,
    note='Cycle is ~25.4 s; the 24 s window misses the last ~1.4 s (white fading out).')
add(95, '7-colour fast strobe', 'Whole bar jumps through the 7 colours several times a second.', 'whole-bar jump/strobe', NONE, 0,
    SEVEN, '~0.1 s per colour', loop='full', cycle=1.03,
    note='Aliased: colour changes are near the 30 fps capture rate, so the recorded order is irregular.')
add(96, '7-colour jump + runner dot', 'Whole bar steps through 7 solid colours while a thin dot sweeps to LED73 and back.', 'whole-bar jump', BOTH, 48,
    ['W', 'R', 'G', 'B', 'Y', 'M', 'C'], '3.1 s per colour; dot ~2 LEDs, one round trip per colour')
add(97, '7-colour wipe ↔ alternating', 'Solid-colour wipes that alternate direction: one from LED1, the next from LED73.', 'wipe/fill', BOTH, 59,
    SEVEN, '1.27 s per wipe, 14 wipes per full cycle')
add(98, '7-colour curtain criss-cross', 'Each colour opens from the centre; the bar then flips to the next colour and the old one closes in from the ends.', 'curtain', BOTH, 60,
    SEVEN, '1.28 s per colour')
add(99, '7-colour wedge centre-out', 'Over dim red each of 7 colours opens from the centre to full, then the bar snaps back.', 'curtain', BOTH, 60,
    SEVEN + ['dim R (background)'], '0.63 s per colour', bg='brown', note=DIMNOTE)
add(100, '7-colour wedge ends-in', 'Mirror of 99: each colour closes in from both ends to the centre, then the bar snaps back.', 'curtain', BOTH, 60,
    SEVEN + ['dim R (background)'], '0.63 s per colour', bg='brown', note=DIMNOTE)
add(255, 'Auto demo (cycles effects)', 'Plays the built-in effects in order: effect 1 for 10.2 s, effect 2 for one full 38.6 s cycle, effect 3 for 10.4 s, then effect 4.',
    'demo', NONE, None, ['all'], 'each effect ~10 s or one full cycle, whichever is longer', clean='grad', loop='full', captured=False,
    note='60 s recording covers only effects 1-3 and the start of 4.')
assert sorted(M) == list(range(1, 101)) + [255]
