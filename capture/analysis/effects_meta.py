"""Hand-curated description of each built-in effect, written after inspecting contact sheets of the
raw-profile decode (effects_raw.npz) and metrics.json. Build hints:
  clean   : 'snap' (discrete colours -> pure values, two brightness levels) | 'grad' (gradients, soft
            edges or aliased flicker: denoise only)
  loop    : 'auto' (shortest seamless loop from metrics) | 'full' (no loop inside the recording) |
            float seconds (explicit loop period)
  dots    : True -> thin moving dots are motion-smeared and read too dark; promote their peak pixel
  captured: False when the 24 s window does not contain one full colour cycle
"""
SEVEN = ['R', 'G', 'B', 'Y', 'M', 'C', 'W']
FULL = {'R': 'red', 'G': 'green', 'B': 'blue', 'Y': 'yellow', 'M': 'magenta', 'C': 'cyan', 'W': 'white'}
T73, T1, BOTH, NONE = 'toward LED73', 'toward LED1', 'both', 'none'
M = {}

def add(n, name, desc, family, dir, v, colours, structure, clean='snap', loop='auto', captured=True, note=None, cycle=None, dots=False):
    assert len(name) <= 28, (n, name, len(name))
    M[n] = dict(name=name, desc=desc, family=family, dir=dir, ledsPerSec=v, colours=colours, structure=structure,
                clean=clean, loop=loop, captured=captured, note=note, cycle=cycle, dots=dots)

PILE = 'Stack reached 31 of 73 LEDs in the 24 s window; a full fill takes about 38.6 s (measured for effect 2 inside the 255 demo).'

add(1, 'Rainbow flow ←', 'Full rainbow, one wavelength per bar length, scrolling toward LED1.', 'rainbow flow', T1, 76,
    ['rainbow'], 'wavelength ~73 LEDs, 0.97 s per pass', clean='grad')
add(2, '7-colour dot stack →', 'A dot runs LED1→LED73 on black and joins a pile at the far end; the whole pile takes each arriving dot\'s colour and grows until the bar is full.',
    'dot + pile-up', T73, 73, SEVEN + ['off'], '1-LED dot every 0.93 s (sooner as the pile grows); pile grows ~1.2 LEDs per dot',
    loop='full', cycle=38.6, dots=True,
    note='Own 24 s recording stops at 31/73 LEDs; the clip is the complete 38.6 s cycle cut from the 255 demo recording.')
add(3, 'Warm rainbow flow ←', 'Red, yellow, white and magenta bands blending into each other, scrolling toward LED1.', 'rainbow flow', T1, 75,
    ['R', 'Y', 'W', 'M'], 'wavelength ~50 LEDs, 0.67 s per pass', clean='grad')
add(4, '7-colour curtain, layered', 'Each colour opens from the centre (dim, then full), the previous colour closes over it from the ends, then black closes in.',
    'curtain', BOTH, 61, SEVEN + ['off'], '1.89 s per colour, edges cross a half bar in 0.6 s')
add(5, '7-colour curtain, in & out', 'Every colour makes two passes: opens from the centre and is cleared by black, then closes in from the ends and is cleared again.',
    'curtain', BOTH, 61, SEVEN + ['off'], '2.5 s per colour')
add(6, '7-colour wipe →', 'The whole bar is repainted from LED1 to LED73, one solid colour after another.', 'wipe/fill', T73, 60,
    SEVEN, '1.28 s per colour, front crosses the bar in 1.2 s')
add(7, 'Rainbow block runner →', 'A block of single-pixel rainbow colours runs toward LED73 on black.', 'block runner', T73, 50,
    ['rainbow', 'off'], 'block ~20 LEDs, one per 1.5 s', clean='grad')
add(8, 'Red-yellow gradient flow →', 'Sawtooth gradient white-yellow→orange→red scrolling toward LED73.', 'gradient flow', T73, 55,
    ['R', 'Y'], 'wavelength ~73 LEDs, 1.33 s per pass', clean='grad')
add(9, '7-colour soft bands →', 'Narrow soft-edged bands in 7 colours with dark gaps, scrolling toward LED73.', 'colour bands flow', T73, 58,
    SEVEN + ['off'], 'bands ~8 LEDs, 7-colour pattern repeats every ~100 LEDs (1.73 s)', clean='grad')
add(10, '7-colour solid bands →', 'Solid full-brightness bands in 7 colours scrolling toward LED73.', 'colour bands flow', T73, 55,
    ['W', 'M', 'C', 'Y', 'B', 'G', 'R'], 'bands ~43 LEDs wide, 0.79 s each')
add(11, 'Green-cyan gradient flow →', 'Sawtooth gradient white-cyan→green scrolling toward LED73.', 'gradient flow', T73, 55,
    ['G', 'C'], 'wavelength ~73 LEDs, 1.33 s per pass', clean='grad')
add(12, 'Red dot stack → (=18)', 'A red dot runs LED1→LED73 on black and stacks into a growing red pile. Frame-for-frame identical to 18.',
    'dot + pile-up', T73, 73, ['R', 'off'], '1-LED dot every 0.93 s', loop='full', captured=False, cycle=38.6, note=PILE, dots=True)
add(13, '7-colour soft bands, wide →', 'Same as 9 with wider bands.', 'colour bands flow', T73, 58,
    SEVEN + ['off'], 'bands ~20 LEDs, pattern repeats every ~166 LEDs (2.87 s)', clean='grad')
add(14, '7-colour bars ←', 'A solid bar crosses toward LED1 on black; each new bar takes the next of 7 colours.', 'colour-cycling bars', T1, 58,
    SEVEN + ['off'], 'bar ~39 LEDs, one every 1.94 s')
add(15, '7-colour bars →', 'Mirror of 14: colour-cycling bar crossing toward LED73 on black.', 'colour-cycling bars', T73, 58,
    SEVEN + ['off'], 'bar ~39 LEDs, one every 1.95 s')
add(16, '7-colour dot stack ←', 'Mirror of 2: the dot runs LED73→LED1 and the colour-changing pile grows from LED1.', 'dot + pile-up', T1, 73,
    SEVEN + ['off'], '1-LED dot every 0.93 s; pile grows ~1.2 LEDs per dot', loop='full', captured=False, cycle=38.6, note=PILE, dots=True)
add(17, 'Blue-magenta gradient flow →', 'Sawtooth gradient white-magenta→blue scrolling toward LED73.', 'gradient flow', T73, 55,
    ['B', 'M'], 'wavelength ~73 LEDs, 1.33 s per pass', clean='grad')
for i, c in enumerate('RGBYMC'):
    add(18 + i, '%s dot stack →' % FULL[c].capitalize(), 'A %s dot runs LED1→LED73 on black and stacks into a growing %s pile.' % (FULL[c], FULL[c]),
        'dot + pile-up', T73, 73, [c, 'off'], '1-LED dot every 0.93 s', loop='full', captured=False, cycle=38.6, note=PILE, dots=True)
for i, (a, b) in enumerate(['GB', 'BY', 'YM', 'MC', 'CW']):
    add(24 + i, 'Fine stripes %s/%s →' % (a, b), 'Narrow %s and %s stripes with soft edges scrolling toward LED73.' % (FULL[a], FULL[b]), 'stripes', T73, 57,
        [a, b], 'stripe pair ~26 LEDs (~13 each), 0.45 s per pair', clean='grad')
for i, (a, b) in enumerate(['GR', 'BG', 'YB', 'MY', 'CM', 'WC', 'RW']):
    add(29 + i, 'Centre curtain %s on %s' % (a, b), 'Bar shows %s; %s opens from the centre, then black opens from the centre; repeats.' % (FULL[b], FULL[a]),
        'curtain', BOTH, 60, [b, a, 'off'], 'centre-out, 1.9 s per cycle, half bar in 0.6 s')
add(36, 'Red half-bar blocks →', 'Red blocks and equal black gaps scrolling toward LED73.', 'block runner', T73, 58,
    ['R', 'off'], 'block ~37 LEDs, gap ~38 LEDs, 1.3 s per block')
for i, (a, b) in enumerate(['RG', 'GB', 'BY', 'YM', 'MC', 'CW']):
    add(37 + i, 'Wide stripes %s/%s →' % (a, b), 'Two half-bar stripes, %s and %s, scrolling toward LED73.' % (FULL[a], FULL[b]), 'stripes', T73, 55,
        [a, b], 'stripes ~36 LEDs each, 1.33 s per pass')
add(43, 'Red dot runner →', 'A single red dot runs LED1→LED73 on black, over and over.', 'chase dot', T73, 58,
    ['R', 'off'], '1-LED dot, one pass per 1.3 s', dots=True)
for i, (a, b) in enumerate(['RG', 'GB', 'BY', 'YM', 'MC', 'CW']):
    add(44 + i, '%s dot on %s →' % (FULL[b].capitalize(), FULL[a]), 'Solid %s bar with a single %s dot running toward LED73.' % (FULL[a], FULL[b]), 'dot on solid', T73, 56,
        [a, b], '1-2 LED dot, one pass per 1.33 s', loop=1.367 if i == 5 else 'auto')
for i, c in enumerate(SEVEN):
    add(50 + i, '%s bouncing dot ↔' % FULL[c].capitalize(), 'A single %s dot bounces end to end on black.' % FULL[c], 'bounce', BOTH, 49,
        [c, 'off'], '1-LED dot, 2.97 s per round trip', dots=True, loop=2.967)
for i, c in enumerate(SEVEN):
    add(57 + i, '%s block on black →' % FULL[c].capitalize(), 'A solid %s block crosses a black bar toward LED73.' % FULL[c], 'block runner', T73, 57,
        [c, 'off'], 'block ~34 LEDs, one every 1.95 s')
for i, (a, b) in enumerate(['RG', 'GB', 'BY', 'YM']):
    add(64 + i, 'Slow thin dot on %s →' % FULL[a], 'Solid %s bar with a faint 1-LED dot running toward LED73, slower than 44-49.' % FULL[a], 'dot on solid', T73, 48,
        [a, b], '1-LED dot, one pass per 1.5 s', loop={0: 3.033, 1: 'auto', 2: 1.5, 3: 1.533}[i],
        note='Dot is thin and faint in the capture; its colour (%s) is a weak reading.' % FULL[b])
for i, c in enumerate('GBYMCW'):
    add(68 + i, '%s comet →' % FULL[c].capitalize(), 'A short %s bar with whitish tips at both ends runs toward LED73 on black.' % FULL[c], 'comet', T73, 58,
        [c, 'W', 'off'], 'bar ~10 LEDs, one per 1.3 s', clean='grad')
for i, c in enumerate('RGBYMC'):
    add(74 + i, 'Double dot on %s →' % FULL[c], 'Solid %s bar with a pair of thin contrasting dots running toward LED73.' % FULL[c], 'dot on solid', T73, 55,
        [c], 'two 1-LED dots ~4 LEDs apart, one pass per 1.33 s', note='Dot colours not resolved.', loop=1.367 if i == 5 else 'auto')
for i, (a, b) in enumerate(['RG', 'GB', 'BY', 'YM', 'MC', 'CW', 'W.']):
    bn = 'off' if b == '.' else b
    add(80 + i, 'Bouncing curtain %s/%s ↔' % (a, bn), 'Two-colour curtain: %s opens from the centre to full and shrinks back, then closes in from the ends and retreats, over %s.' % (FULL[a], 'black' if b == '.' else FULL[b]),
        'curtain', BOTH, 60, [a, bn], '2.5 s per cycle, edges cross a half bar in 0.6 s')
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
    ['W', 'R', 'G', 'B', 'Y', 'M', 'C'], '3.1 s per colour; 1-LED dot, one round trip per colour')
add(97, '7-colour wipe ↔ alternating', 'Solid-colour wipes that alternate direction: one from LED1, the next from LED73.', 'wipe/fill', BOTH, 59,
    SEVEN, '1.27 s per wipe, 14 wipes per full cycle')
add(98, '7-colour curtain criss-cross', 'Each colour opens from the centre; the bar then flips to the next colour and the old one closes in from the ends.', 'curtain', BOTH, 60,
    SEVEN, '1.28 s per colour')
add(99, '7-colour wedge centre-out', 'Each of 7 colours opens from the centre to full on black, then the bar clears.', 'curtain', BOTH, 60,
    SEVEN + ['off'], '0.63 s per colour')
add(100, '7-colour wedge ends-in', 'Mirror of 99: each colour closes in from both ends to the centre, then the bar clears.', 'curtain', BOTH, 60,
    SEVEN + ['off'], '0.63 s per colour')
add(255, 'Auto demo (cycles effects)', 'Plays the built-in effects in order: effect 1 for 10.2 s, effect 2 for one full 38.6 s fill, effect 3 for 10.4 s, then effect 4.',
    'demo', NONE, None, ['all'], 'each effect ~10 s or one full cycle, whichever is longer', clean='grad', loop='full', captured=False,
    note='The 60 s recording covers only effects 1-3 and the start of 4.')
assert sorted(M) == list(range(1, 101)) + [255]
