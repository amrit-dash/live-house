// What the bar's built-in effects (0x42, 1-100 + 255) and music patterns (0x73) look like,
// grouped into families from camera recordings of the real bar (x = LED, y = time, speed 50).
// The firmware has no names; effects cycle the same motion through several colours and our
// 8 s recordings never saw a full cycle, so labels describe motion only, never colours.
// "Runs" = moves away from the controller end (LED 1 -> LED 73).

export const FAMILIES = {
  rainbow: { label: 'Rainbow flow', desc: 'A rainbow drifts along the bar.' },
  dot: { label: 'Colour-cycling dot', desc: 'A single dot runs the length of the bar, changing colour each pass.' },
  train: { label: 'Dashes & comets', desc: 'Trains of short dashes or fading comets run along the bar.' },
  stripes: { label: 'Running stripes', desc: 'Two-colour stripes flow along the bar.' },
  wipe: { label: 'Wipe / fill', desc: 'A colour sweeps along the bar, replacing the one before it.' },
  streak: { label: 'Streak on background', desc: 'A thin streak runs across a solid background.' },
  slowdot: { label: 'Slow dot', desc: 'One dot crawls along the bar, on black or on a coloured background.' },
  band: { label: 'Moving band', desc: 'A block of about 8 LEDs runs along the bar.' },
  twin: { label: 'Twin dots', desc: 'Two dots run together across a solid background.' },
  curtain: { label: 'Curtains', desc: 'Colour opens from the centre or closes in from both ends.' },
  twinkle: { label: 'Twinkle', desc: 'Two colours flicker LED by LED.' },
  whole: { label: 'Whole bar', desc: 'The whole bar changes colour at once.' },
};

const GROUPS = [
  ['rainbow', [1, 3, 255]],
  ['dot', [2, 12, 16, 18, 19, 20, 21, 22, 23]],
  ['train', [7, 9, 13]],
  ['stripes', [24, 25, 26, 27, 28]],
  ['wipe', [6, 8, 10, 11, 14, 15, 17, 36, 37, 38, 39, 40, 41, 42, 57, 58, 59, 60, 61, 62, 63, 97]],
  ['streak', [43, 44, 45, 46, 47, 48, 49]],
  ['slowdot', [50, 51, 52, 53, 54, 55, 56, 64, 65, 66, 67, 96]],
  ['band', [68, 69, 70, 71, 72, 73]],
  ['twin', [74, 75, 76, 77, 78, 79]],
  ['curtain', [4, 5, 29, 30, 31, 32, 33, 34, 35, 80, 81, 82, 83, 84, 85, 86, 98, 99, 100]],
  ['twinkle', [87, 88, 89, 90, 91, 92]],
  ['whole', [93, 94, 95]],
];

// Per-effect label / description where it differs from the family default.
const SPECIAL = {
  1: ['Rainbow flow', 'Smooth rainbow drifting along the bar.'],
  3: ['Rainbow flow', 'Wide rainbow bands drifting along the bar.'],
  255: ['Cycle all', 'The bar steps through all of its built-in effects.'],
  16: ['Crossing dots', 'Two dots run in opposite directions and cross.'],
  7: ['Dot train', 'A short train of multicoloured dots runs along the bar.'],
  9: ['Dashes', 'Short dashes in changing colours run along the bar.'],
  13: ['Comets', 'Fading comets run along the bar.'],
  14: ['Wipe from far end', 'Colour fills in from the far end, then clears.'],
  15: ['Wipe / fill', 'Colour fills from the controller end, then clears.'],
  17: ['Gradient wipe', 'A soft-edged colour gradient sweeps along the bar.'],
  64: ['Dot on background', 'One dot runs across a solid coloured background.'],
  65: ['Dot on background', 'One dot runs across a solid coloured background.'],
  66: ['Dot on background', 'One dot runs across a solid coloured background.'],
  67: ['Dot on background', 'One dot runs across a solid coloured background.'],
  96: ['Dot on background', 'One dot runs across a light background.'],
  4: ['Curtain from centre', 'Colour grows out from the centre, then pulls back.'],
  5: ['Curtain from ends', 'Colour closes in from both ends, then opens again.'],
  98: ['Curtain from centre', 'Colour grows out from the centre over a light background.'],
  99: ['Curtain from centre', 'Colours open from the centre one after another.'],
  100: ['Curtain from ends', 'Colours close in from both ends one after another.'],
  93: ['Fade', 'The whole bar fades slowly through colours.'],
  94: ['Breathing', 'The whole bar breathes in and out.'],
  95: ['Jump', 'The whole bar jumps between seven colours.'],
};
for (let n = 29; n <= 35; n++) SPECIAL[n] = ['Curtains in & out', 'Colour closes in from the ends, the next opens from the centre.'];
for (let n = 80; n <= 86; n++) SPECIAL[n] = ['Curtain from centre', 'Each new colour opens from the centre over the last.'];
for (let n = 50; n <= 56; n++) SPECIAL[n] = ['Slow dot', 'One dot crawls along the bar on black.'];

const FAMILY_OF = {};
for (const [fam, ns] of GROUPS) for (const n of ns) FAMILY_OF[n] = fam;

export const EFFECTS = [...Array.from({ length: 100 }, (_, i) => i + 1), 255].map(n => {
  const family = FAMILY_OF[n];
  const [label, desc] = SPECIAL[n] || [FAMILIES[family].label, FAMILIES[family].desc];
  return { n, family, label, desc };
});

export const EFFECT_BY_N = Object.fromEntries(EFFECTS.map(e => [e.n, e]));
/** "#12 · Colour-cycling dot" */
export const effectName = n => `#${n} · ${EFFECT_BY_N[n]?.label ?? 'Effect'}`;

// ---------- music patterns ----------
// Hints are low-confidence (earlier recordings). `kind` drives the approximate preview.
const BAR_HINTS = {
  7: ['Volume bar with peak dot', 'bars-far'], 8: ['Volume bar with peak dot', 'bars-far'], 9: ['Volume bar with peak dot', 'bars-far'],
  10: ['Volume bar with peak dot', 'bars'], 11: ['Volume bar with peak dot', 'bars'], 12: ['Volume bar with peak dot', 'bars'],
};
const APP_HINTS = {
  4: ['Sparkles', 'sparkle'], 5: ['Sparkles', 'sparkle'],
  6: ['Volume bar', 'bars'], 8: ['Volume bar', 'bars'], 9: ['Volume bar', 'bars'], 10: ['Volume bar', 'bars'],
  13: ['Beat bursts', 'burst'], 16: ['Colour streaks', 'streak'],
};
const patterns = hints => Array.from({ length: 16 }, (_, i) => {
  const pattern = i + 1, [hint, kind] = hints[pattern] || ['', 'pulse'];
  return { pattern, label: `Pattern ${pattern}`, hint, kind };
});
export const MUSIC = { bar: patterns(BAR_HINTS), app: patterns(APP_HINTS) };

// ---------- measured timings (speed byte -> real motion) ----------
export const RUN_LEDS_PER_S = [[1, 1.9], [25, 3.16], [50, 5.91], [75, 16.12], [100, 55.43]];
export const STROBE_PERIOD_S = [[1, 3.58], [50, 1.07], [100, 0.068]];

/** Log-interpolate a measured [speed, value] table. */
export function measured(table, speed) {
  if (!(speed > table[0][0])) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [s0, v0] = table[i - 1], [s1, v1] = table[i];
    if (speed <= s1) return v0 * Math.pow(v1 / v0, (speed - s0) / (s1 - s0));
  }
  return table[table.length - 1][1];
}
/** Running-water speed in LEDs per second. */
export const runSpeed = speed => measured(RUN_LEDS_PER_S, speed);
/** Strobe on+off period in seconds. */
export const strobePeriod = speed => measured(STROBE_PERIOD_S, speed);
/** How much faster built-in effects run than at speed 50 (the recorded speed). */
export const effectSpeedScale = speed => runSpeed(speed) / runSpeed(50);
