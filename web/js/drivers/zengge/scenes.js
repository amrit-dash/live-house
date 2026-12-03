// Built-in dynamic scenes.
//
// A scene is a weighted list of steps. The engine plays one step for a random time in its
// [min, max] window, then picks a different step, so a scene keeps changing how it moves.
// Every step uses only behaviour confirmed on camera (web/data/*.json):
//   zones   - 73 colours (LED order) on the bar: 1 still, 2 running (either direction), 3 strobe
//   settled - a two-colour mode (41): comet, soft band, theatre chase, half-bar band, stacking dot…
//   effect  - a built-in animation (42): curtains, bouncing dots, wipes, shimmer 87-92 …
//   music   - an app-mic music pattern (73) fed with a synthetic volume curve at 25 Hz: strip
//             sparkle / bursts / comets, or the light-screen centre-out VU (fg peak dots, bg columns)
// Hard cuts between steps are hidden by a 120 ms bridge frame in the scene's base colour (or by
// dropping the volume to 0 when leaving a music step).
//
// scenePreview(id) draws the same steps with the measured models in models.js on its own
// deterministic clock.
import { TRANSITION, zonesForBar } from './protocol.js';
import { effectModel, musicModel, settledModel, zonesModel, mulberry32 } from './models.js';

const STATIC = TRANSITION.STATIC, RUN = TRANSITION.RUNNING, STROBE = TRANSITION.STROBE;
const BRIDGE_MS = 120;
const FEED_MS = 40;
const ADJUST_MS = 200;

// ---------- small maths ----------
const lerp = (a, b, t) => a + (b - a) * t;
const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const scale = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const clamp01 = x => clamp(x, 0, 1);
const smooth = t => t * t * (3 - 2 * t);
const hex = h => (typeof h === 'string' ? [0, 2, 4].map(i => parseInt(h.slice(1 + i, 3 + i), 16)) : h);
const hash = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
/** Smooth non-periodic noise in [-1, 1]. */
const N = (x, seed = 0) => {
  const i = Math.floor(x), f = x - i;
  return lerp(hash(i + seed * 7919.3), hash(i + 1 + seed * 7919.3), smooth(f)) * 2 - 1;
};
/** Periodic value noise over [0, period): wraps seamlessly so running water has no seam. */
function loopNoise(x, period, seed = 0) {
  const i = Math.floor(x), f = x - i;
  const a = hash(((i % period) + period) % period + seed * 97), b = hash((((i + 1) % period) + period) % period + seed * 97);
  return lerp(a, b, smooth(f));
}
/** Seamless gradient through colour stops (the last blends back into the first). */
export function loopGradient(stops, n) {
  const cs = stops.map(hex);
  return Array.from({ length: n }, (_, i) => {
    const x = (i / n) * cs.length, k = Math.floor(x);
    return mix(cs[k % cs.length], cs[(k + 1) % cs.length], smooth(x - k));
  });
}
function hsv(h, s = 1, v = 1) {
  h = ((h % 360) + 360) % 360 / 60;
  const i = Math.floor(h), f = h - i, p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
  const c = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
  return c.map(x => Math.round(x * 255));
}

// ---------- speed setting ----------
// Scene speed 1-100 (50 = as designed) scales each step's speed byte, the step durations and
// the volume curves' clock.
const speedMul = s => 0.4 + 1.2 * clamp(s, 1, 100) / 100;      // 50 → 1
const durMul = s => 1.6 - 1.2 * clamp(s, 1, 100) / 100;        // 50 → 1, 100 → 0.4
const clockMul = s => 0.5 + clamp(s, 1, 100) / 100;            // 50 → 1
const stepSpeed = (base, s) => clamp(Math.round(base * speedMul(s)), 1, 100);

// ---------- day cycle ----------
export const DAY_KEYS = [
  [0.0, '#ff2200'], [2.0, '#ff4a00'], [3.5, '#ffa000'], [4.5, '#c8e040'], [5.3, '#70e0b0'],
  [6.0, '#78c4ff'], [8.5, '#a8d8ff'], [10.5, '#dcefff'], [12.0, '#ffffff'], [14.5, '#fff3d6'],
  [16.5, '#ffe08a'], [18.5, '#ffb030'], [20.0, '#ff6a10'], [21.5, '#ff3000'], [24.0, '#ff2200'],
].map(([h, c]) => [h, hex(c)]);
export function dayColor(hour) {
  hour = ((hour % 24) + 24) % 24;
  for (let i = 0; i < DAY_KEYS.length - 1; i++) {
    const [h0, c0] = DAY_KEYS[i], [h1, c1] = DAY_KEYS[i + 1];
    if (hour >= h0 && hour <= h1) return mix(c0, c1, smooth((hour - h0) / (h1 - h0)));
  }
  return DAY_KEYS[0][1];
}
/** Palette for a moment of the day: the current colour flowing into the next 1.5 hours'. */
export function dayPalette(hour, n) {
  const a = dayColor(hour), b = dayColor(hour + 1.5), c = scale(mix(a, b, 0.5), 0.8);
  return loopGradient([a, mix(a, b, 0.5), b, c], n);
}

// ---------- palettes (functions of n, LED order) ----------
const fireRow = n => Array.from({ length: n }, (_, i) => {
  const h = clamp01(loopNoise(i / n * 9, 9, 1) * 0.7 + loopNoise(i / n * 23, 23, 2) * 0.4 - 0.05);
  return h < 0.35 ? mix([0x60, 0, 0], [255, 40, 0], h / 0.35)
    : h < 0.75 ? mix([255, 40, 0], [255, 140, 0], (h - 0.35) / 0.4)
      : mix([255, 140, 0], [255, 220, 90], (h - 0.75) / 0.25);
});
const forestRow = n => Array.from({ length: n }, (_, i) => {
  const leaf = loopNoise(i / n * 7, 7, 3), sun = Math.pow(loopNoise(i / n * 4, 4, 4), 3);
  return mix(mix([0, 110, 10], [60, 220, 20], leaf), [255, 220, 90], clamp01(sun * 0.9));
});
const stormBase = n => Array.from({ length: n }, (_, i) => {
  const d = loopNoise(i / n * 5, 5, 7) * 0.7 + loopNoise(i / n * 13, 13, 8) * 0.3;
  return d > 0.78 ? mix([90, 110, 255], [230, 235, 255], (d - 0.78) / 0.22) : mix([5, 10, 80], [40, 60, 200], d / 0.78);
});
const blocks = (list, size) => n => Array.from({ length: n }, (_, i) => hex(list[Math.floor(i / size) % list.length]));
const halves = (a, b) => n => Array.from({ length: n }, (_, i) => hex(i < n / 2 ? a : b));
const stops = list => n => loopGradient(list, n);

// ---------- volume curves: (t seconds, seed) → v 0..100 ----------
// The bar smooths the level (EMA ~0.3 s): VU patterns follow sustained level (held 100 lights
// ~62 %), flash / burst / sparkle patterns fire on each rise.
function spikes(t, slot, p, decay, seed) {
  let v = 0;
  const k0 = Math.floor(t / slot);
  for (let k = k0 - 4; k <= k0; k++) {
    if (hash(k * 1.37 + seed * 31.1) < p) {
      const d = t - (k + hash(k * 5.3 + seed) * 0.8) * slot;
      if (d >= 0) { const a = Math.exp(-d / decay) * (0.6 + 0.4 * hash(k * 3.1 + seed * 2.7)); if (a > v) v = a; }
    }
  }
  return v;
}
/** Flames: high, restless level with sudden licks. */
const flames = () => (t, s) => clamp(50 + 22 * N(1.9 * t, s) + 10 * N(6.1 * t, s + 1) + 55 * spikes(t, 0.28, 0.5, 0.12, s), 0, 100);
const candle = () => (t, s) => clamp(48 + 14 * N(1.6 * t, s) + 8 * N(6 * t, s + 5) + 30 * spikes(t, 0.5, 0.35, 0.15, s), 0, 100);
/** Kicks: sharp rises the flash / burst / sparkle patterns fire on. */
const beat = bpm => (t, s) => {
  const p = 60 / bpm, ph = ((t % p) + p) % p;
  return 100 * Math.exp(-ph / 0.09) + 8 * N(3 * t, s);
};
const pulses = (rate, p = 0.6) => (t, s) => 100 * spikes(t, 1 / rate, p, 0.08, s);
const swell = T => (t, s) => 62 + 36 * (0.5 - 0.5 * Math.cos(2 * Math.PI * t / T)) + 4 * N(1.7 * t, s);
const siren = f => t => { const x = (t * f) % 1; return 45 + 55 * (1 - Math.abs(x * 2 - 1)); };
const bolt = () => (t, s) => {
  let v = 10 + 6 * N(0.7 * t, s);
  const slot = 0.6, k0 = Math.floor(t / slot);
  for (let k = k0 - 2; k <= k0; k++) {
    if (hash(k * 1.91 + s * 17.3) < 0.22) {
      const cnt = 2 + Math.floor(hash(k * 7.7 + s) * 3);
      let off = k * slot;
      for (let j = 0; j < cnt; j++) {
        const d = t - off;
        if (d >= 0) { const a = 100 * Math.exp(-d / 0.12); if (a > v) v = a; }
        off += 0.08 + 0.12 * hash(k + j * 3.3 + s);
      }
    }
  }
  return v;
};

// ---------- step builders ----------
const span = d => (Array.isArray(d) ? d : [d, d * 1.25]);
/** Zones: palette in LED order; dir 0 runs toward LED 73 (the driver mirrors the list for us). */
const Z = (palette, transition, speed, dur, w = 1, label = '', dir = 0) =>
  ({ kind: 'zones', palette: Array.isArray(palette) ? stops(palette) : palette, transition, speed, dir, dur: span(dur), w, label });
/** Two-colour mode (41). */
const S = (mode, fg, bg, speed, dir, dur, w = 1, label = '') => ({ kind: 'settled', mode, fg, bg, speed, dir, dur: span(dur), w, label: label || `two-colour ${mode}` });
const FX = (n, speed, dur, w = 1, label = '') => ({ kind: 'effect', n, speed, dur: span(dur), w, label: label || `effect ${n}` });
/** Light bar music pattern: one colour (the bar reads the BG slot; sent in both). */
const MS = (pattern, colour, curve, dur, w = 1, label = '') =>
  ({ kind: 'music', display: 'strip', pattern, fg: colour, bg: colour, curve, dur: span(dur), w, label: label || `music ${pattern}` });
/** Light screen music pattern: fg = peak dots, bg = column colour (19-24, 28-30). */
const MV = (pattern, fg, bg, curve, dur, w = 1, label = '') =>
  ({ kind: 'music', display: 'screen', pattern, fg, bg, curve, dur: span(dur), w, label: label || `vu ${pattern}` });
const randomHue = { random: 'hue' };
const randomHueDim = { random: 'hue2' };

const DEFS = [
  {
    id: 'fire', name: 'Fire', blurb: 'Flames rising from the centre, licking comets and rolling embers.', base: '#ff3000',
    swatch: ['#ff2000', '#ff7000', '#ffc000', '#ffe080'],
    steps: [
      MV(28, '#ffd040', '#ff3000', flames(), [10, 16], 3, 'flames from the centre'),
      S(4, '#ffb000', '#ff2000', 62, 0, [6, 10], 2, 'licking comet'),
      S(10, '#ffd060', '#c01800', 55, 1, [6, 10], 2, 'heat wave'),
      Z(fireRow, RUN, 62, [8, 12], 2, 'rolling flames', 0),
      Z(fireRow, RUN, 50, [6, 10], 1, 'flames back', 1),
      MS(6, '#ffc000', pulses(3.5), [5, 8], 1, 'sparks'),
      FX(8, 70, [5, 8], 1, 'red-yellow flow'),
    ],
  },
  {
    id: 'ocean', name: 'Ocean', blurb: 'Rolling blue swells, foam crests and glinting water.', base: '#0060ff',
    swatch: ['#0020c0', '#0080ff', '#00d0ff', '#b0f0ff'],
    steps: [
      Z(['#0018b0', '#0070ff', '#00d0ff', '#80f0ff', '#0040e0'], RUN, 45, [10, 16], 3, 'swell', 0),
      Z(['#0030ff', '#00b0ff', '#0018a0', '#00e0e0'], RUN, 35, [8, 12], 2, 'undertow', 1),
      S(10, '#60e8ff', '#0030d0', 58, 0, [6, 10], 2, 'wave'),
      S(4, '#e0f8ff', '#0050e0', 66, 1, [5, 8], 2, 'foam crest'),
      FX(81, 70, [5, 8], 1, 'tide (curtain)'),
      FX(88, 60, [4, 6], 1, 'glints'),
      MS(15, '#80e8ff', swell(6), [6, 9], 1, 'surf'),
    ],
  },
  {
    id: 'aurora', name: 'Aurora', blurb: 'Green and violet ribbons drifting both ways across the sky.', base: '#00e070',
    swatch: ['#00ff70', '#00c0a0', '#8000ff', '#3000c0'],
    steps: [
      Z(['#00ff70', '#00c0a0', '#7000ff', '#00ff40', '#2000c0'], RUN, 40, [10, 16], 3, 'ribbons', 0),
      Z(['#00e0a0', '#8000ff', '#00ff60', '#4000e0'], RUN, 48, [8, 12], 2, 'ribbons back', 1),
      S(10, '#00ff80', '#5000d0', 55, 1, [6, 10], 2, 'curtain of light'),
      S(5, '#a000ff', '#00c070', 52, 0, [6, 9], 1, 'violet band'),
      FX(33, 65, [5, 8], 1, 'cyan opens on magenta'),
      MS(15, '#60ff90', swell(9), [6, 9], 1, 'streamers'),
    ],
  },
  {
    id: 'sunset', name: 'Sunset', blurb: 'Gold, coral and violet sliding past a glowing sun.', base: '#ff6000',
    swatch: ['#ff2000', '#ff8000', '#ff2a6e', '#a000c0'],
    steps: [
      Z(['#ff2000', '#ff7000', '#ff2a6e', '#a000c0', '#ff9000'], RUN, 38, [10, 16], 3, 'drift', 1),
      Z(['#ffa000', '#ff3060', '#ff5000', '#c000a0'], RUN, 42, [8, 12], 2, 'drift back', 0),
      S(10, '#ffb030', '#e01050', 50, 0, [6, 10], 2, 'glow'),
      S(4, '#ffd060', '#ff3000', 58, 1, [5, 8], 2, 'last light'),
      FX(8, 60, [5, 8], 1, 'golden flow'),
      MV(28, '#ffe080', '#ff4000', swell(7), [8, 12], 1, 'sun from the centre'),
    ],
  },
  {
    id: 'forest', name: 'Forest', blurb: 'Leaf greens, rays of sun and fireflies.', base: '#20c020',
    swatch: ['#008010', '#30d020', '#c0ff40', '#ffe070'],
    steps: [
      Z(forestRow, RUN, 36, [10, 16], 3, 'canopy', 0),
      Z(forestRow, RUN, 30, [8, 12], 1, 'breeze back', 1),
      S(10, '#ffe070', '#108010', 52, 0, [6, 10], 2, 'sun ray'),
      S(3, '#c0ff40', '#0a7010', 60, 1, [5, 8], 2, 'rustling leaves'),
      MS(5, '#40ff40', beat(100), [6, 10], 2, 'fireflies'),
      FX(11, 60, [5, 8], 1, 'green-cyan flow'),
    ],
  },
  {
    id: 'police', name: 'Police', blurb: 'Red and blue flashing, sweeping and wailing.', base: '#0028ff',
    swatch: ['#ff0000', '#0028ff', '#ff0000', '#0028ff'],
    steps: [
      Z(halves('#ff0000', '#0028ff'), STROBE, 78, [3, 5], 2, 'flash'),
      Z(blocks(['#ff0000', '#0028ff'], 9), RUN, 85, [3, 5], 2, 'sweep', 0),
      Z(blocks(['#0028ff', '#ff0000'], 9), RUN, 85, [3, 5], 2, 'sweep back', 1),
      S(8, '#ff0000', '#0028ff', 85, 0, [3, 5], 2, 'flicker'),
      S(5, '#ff0000', '#0028ff', 80, 1, [3, 5], 1, 'half and half'),
      MV(28, '#ffffff', '#ff0000', siren(1.6), [4, 6], 1, 'wail'),
    ],
  },
  {
    id: 'ambulance', name: 'Ambulance', blurb: 'Red and white beacons racing and flashing.', base: '#ff0000',
    swatch: ['#ff0000', '#ffffff', '#ff0000', '#600000'],
    steps: [
      Z(blocks(['#ff0000', '#ff0000', '#ffffff'], 6), RUN, 88, [4, 6], 2, 'beacons', 0),
      Z(blocks(['#ffffff', '#ff0000', '#ff0000'], 6), RUN, 88, [4, 6], 2, 'beacons back', 1),
      S(8, '#ffffff', '#ff0000', 88, 0, [3, 5], 2, 'flash'),
      S(3, '#ffffff', '#ff0000', 85, 1, [3, 5], 1, 'chase'),
      FX(35, 80, [4, 6], 1, 'red on white curtain'),
      Z(halves('#ff0000', '#ffffff'), STROBE, 80, [3, 4], 1, 'strobe'),
    ],
  },
  {
    id: 'storm', name: 'Storm', blurb: 'Rolling clouds, wind and lightning bursting from the centre.', base: '#1830c0',
    swatch: ['#0a1480', '#3050ff', '#c8d8ff', '#ffffff'],
    steps: [
      Z(stormBase, RUN, 50, [8, 14], 3, 'clouds', 1),
      MV(28, '#ffffff', '#7090ff', bolt(), [8, 12], 3, 'lightning'),
      S(4, '#c0d0ff', '#0a1890', 72, 0, [4, 7], 2, 'gust'),
      S(8, '#e8eeff', '#102080', 40, 0, [2, 3], 1, 'flicker'),
      MS(15, '#8098ff', swell(5), [5, 8], 1, 'rain streaks'),
      Z(stormBase, RUN, 62, [5, 8], 1, 'clouds race', 0),
    ],
  },
  {
    id: 'candle', name: 'Candle', blurb: 'A warm flame that never sits still.', base: '#ff6a00',
    swatch: ['#ff6a00', '#ffa040', '#ff4000', '#ffd080'],
    steps: [
      MV(28, '#ffd080', '#ff6000', candle(), [14, 24], 3, 'flame'),
      S(10, '#ffb040', '#c03800', 40, 0, [8, 12], 2, 'glow drifts'),
      S(10, '#ffc060', '#b03000', 40, 1, [8, 12], 1, 'glow drifts back'),
      Z(['#ff6a00', '#ffa040', '#ff4000', '#ff8020'], RUN, 30, [8, 12], 2, 'warm flow', 0),
    ],
  },
  {
    id: 'party', name: 'Party', blurb: 'Shuffles bright effects, beats, bursts and strobes.', base: '#ff00ff',
    swatch: ['#ff00ff', '#00c8ff', '#ffee00', '#40ff00'],
    steps: [
      ...[[1, 80], [9, 85], [13, 85], [4, 85], [98, 80], [99, 85], [100, 85], [7, 90]].map(([n, sp]) => FX(n, sp, [5, 8], 1)),
      MS(4, '#ffffff', beat(124), [5, 8], 1, 'sparkle'),
      MS(7, '#ffffff', beat(124), [5, 8], 1, 'bursts'),
      MS(10, '#ffffff', beat(124), [5, 8], 1, 'hue bursts'),
      MV(28, randomHue, randomHueDim, beat(124), [5, 8], 1, 'centre VU'),
      S(3, randomHue, randomHueDim, 88, 1, [4, 6], 1, 'chase'),
      Z(['#ff00ff', '#00c8ff', '#ffee00', '#40ff00'], RUN, 85, [4, 7], 1, 'flow', 0),
      Z(['#ffee00', '#ff00ff', '#00c8ff'], STROBE, 80, [2, 3], 1, 'strobe'),
    ],
  },
  {
    id: 'daycycle', name: 'Day cycle', blurb: 'Follows the clock: blue mornings, white noon, golden evenings, lava nights.',
    base: c => dayColor(c.hour), day: true,
    swatch: ['#78c4ff', '#ffffff', '#ffb030', '#ff3000'],
    steps: [
      { ...Z((n, c) => dayPalette(c.hour, n), RUN, 32, [40, 80], 4, 'daylight', 0), refresh: 120 },
      { ...Z((n, c) => dayPalette(c.hour, n), RUN, 32, [20, 40], 2, 'daylight back', 1), refresh: 120 },
      S(10, c => dayColor(c.hour + 1.5), c => scale(dayColor(c.hour), 0.7), 45, 0, [10, 16], 2, 'soft band'),
      S(4, c => dayColor(c.hour + 3), c => dayColor(c.hour), 50, 1, [8, 12], 1, 'comet'),
    ],
  },
  {
    id: 'neon', name: 'Neon', blurb: 'Magenta and cyan sliding, chasing and shimmering.', base: '#ff00ff',
    swatch: ['#ff00ff', '#00e0ff', '#8000ff', '#0040ff'],
    steps: [
      Z(['#ff00ff', '#00e0ff'], RUN, 55, [8, 12], 3, 'slide', 0),
      Z(['#00e0ff', '#ff00ff', '#8000ff'], RUN, 66, [6, 10], 2, 'slide back', 1),
      S(4, '#00e0ff', '#ff00c0', 70, 0, [5, 8], 2, 'comet'),
      S(3, '#ff00ff', '#0040ff', 75, 1, [4, 7], 1, 'chase'),
      FX(84, 70, [5, 8], 1, 'bouncing curtain'),
      FX(91, 60, [3, 5], 1, 'shimmer'),
      MS(15, '#ff00ff', swell(6), [5, 8], 1, 'streaks'),
    ],
  },
  {
    id: 'rainbow', name: 'Rainbow', blurb: 'The full spectrum flowing, opening and bouncing.', base: '#ff0000',
    swatch: ['#ff0000', '#ffb000', '#40ff00', '#0040ff', '#c000ff'],
    steps: [
      Z(['#ff0000', '#ffb000', '#40ff00', '#00ffd0', '#0040ff', '#c000ff'], RUN, 55, [8, 14], 3, 'flow', 0),
      FX(1, 70, [6, 10], 2, 'rainbow flow'),
      FX(3, 70, [5, 8], 1, 'warm rainbow'),
      FX(99, 80, [5, 8], 1, 'wedges out'),
      FX(100, 80, [5, 8], 1, 'wedges in'),
      FX(97, 80, [6, 9], 1, 'wipes both ways'),
      MS(16, '#ffffff', swell(6), [5, 8], 1, 'rainbow comets'),
      Z(['#ff0000', '#ffb000', '#40ff00', '#00ffd0', '#0040ff', '#c000ff', '#ff0000', '#ffb000', '#40ff00', '#00ffd0', '#0040ff', '#c000ff'], RUN, 70, [5, 8], 1, 'double', 1),
    ],
  },
];

export const SCENES = DEFS.map(({ id, name, blurb, swatch }) => ({ id, name, blurb, swatch }));
export const sceneById = id => SCENES.find(s => s.id === id);
const defById = id => DEFS.find(s => s.id === id);

// ---------- palette processing ----------
/** Normalise so the peak channel is 255, lift the floor (255·(c/255)^0.8). Returns 0..255 floats. */
function normalise(pal) {
  let peak = 1;
  for (const c of pal) peak = Math.max(peak, c[0], c[1], c[2]);
  const k = 255 / peak;
  return pal.map(c => c.map(x => 255 * Math.pow(clamp01((x * k) / 255), 0.8)));
}
const brightFactor = b => Math.pow(clamp(b, 1, 100) / 100, 2.2);
/** Final bytes for the bar: × (b/100)^2.2, non-zero channels stay ≥ 1. */
function toBytes(norm, b) {
  const f = brightFactor(b);
  return norm.map(c => c.map(x => (x <= 0 ? 0 : Math.max(1, Math.round(x * f)))));
}
/** 41 has no brightness byte: scale colours linearly, like the driver does. */
const scaleRgb = (c, b) => c.map(v => (v > 0 ? Math.max(1, Math.round(v * b / 100)) : 0));
const ctxAt = ms => { const d = new Date(ms); return { hour: d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600 }; };
const colourOf = (spec, c) => (typeof spec === 'function' ? spec(c) : hex(spec)).map(x => clamp(Math.round(x), 0, 255));
/** Bytes (at brightness b, LED order) for a zones step — exported for tests / UI thumbnails. */
export function zonesBytes(step, b = 100, n = 73, c = ctxAt(Date.now())) {
  return toBytes(normalise(step.palette(n, c)), b);
}
/** Internal recipes (read-only) for tests and tooling. */
export const RECIPES = DEFS;

function pickStep(steps, prev, rnd) {
  let total = 0;
  for (let i = 0; i < steps.length; i++) if (i !== prev || steps.length === 1) total += steps[i].w;
  let r = rnd() * total;
  for (let i = 0; i < steps.length; i++) {
    if (i === prev && steps.length > 1) continue;
    r -= steps[i].w;
    if (r <= 0) return i;
  }
  for (let i = steps.length - 1; i >= 0; i--) if (i !== prev || steps.length === 1) return i;
  return 0;
}

/** Concrete values for one play of a step (random speed in a range, random party hues, seed). */
function resolveStep(step, rnd, c) {
  const r = { seed: Math.floor(rnd() * 1000) };
  r.speed = Array.isArray(step.speed) ? Math.round(lerp(step.speed[0], step.speed[1], rnd())) : step.speed;
  if (step.kind === 'music' || step.kind === 'settled') {
    const hue = rnd() * 360;
    const col = spec => (spec?.random === 'hue' ? hsv(hue) : spec?.random === 'hue2' ? hsv(hue + 150) : colourOf(spec, c));
    r.fg = col(step.fg);
    r.bg = col(step.bg);
  }
  return r;
}

// ---------- engine ----------
export function createSceneEngine({
  send, cmd, n = 73,
  now = () => Date.now(),
  setTimeout: setT = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: clearT = h => globalThis.clearTimeout(h),
  random = Math.random,
  onStep = null,
} = {}) {
  let scene = null, speed = 50, brightness = 100;
  let gen = 0, idx = -1, step = null, res = null, norm = null, live = false, stepStart = 0, stepEnd = 0;
  let stepTimer = null, feedTimer = null, refreshTimer = null, adjustTimer = null, pending = false;

  const safeSend = p => { try { return Promise.resolve(send(p)).catch(() => {}); } catch { return Promise.resolve(); } };
  const wait = ms => new Promise(r => setT(r, ms));
  const clear = h => { if (h != null) clearT(h); return null; };
  const clearStep = () => { stepTimer = clear(stepTimer); feedTimer = clear(feedTimer); refreshTimer = clear(refreshTimer); };

  function stepCommand() {
    const b = clamp(Math.round(brightness), 1, 100);
    const sp = stepSpeed(res.speed, speed);
    switch (step.kind) {
      case 'zones': return cmd.zones(zonesForBar(toBytes(norm, b), step.transition), step.transition, sp, step.dir ? 1 : 0);
      case 'settled': return cmd.settled({ mode: step.mode, fg: scaleRgb(res.fg, b), bg: scaleRgb(res.bg, b), speed: sp, dir: step.dir ? 1 : 0 });
      case 'effect': return cmd.effect(step.n, sp, b);
      default: return cmd.music({ mic: 'app', display: step.display, effect: step.pattern, fg: res.fg, bg: res.bg, sensitivity: 100, brightness: b });
    }
  }
  function bridgeCommand() {
    const base = colourOf(scene.base, ctxAt(now()));
    const norm1 = normalise([base])[0];
    return cmd.zones(toBytes(Array.from({ length: n }, () => norm1), brightness), STATIC, 50);
  }
  function startFeed(g) {
    const tick = () => {
      if (g !== gen) return;
      if (!pending) {
        pending = true;
        const t = ((now() - stepStart) / 1000) * clockMul(speed);
        const v = clamp(Math.round(step.curve(t, res.seed)), 0, 100);
        safeSend(cmd.appVolume(v)).then(() => { pending = false; });
      }
      feedTimer = setT(tick, FEED_MS);
    };
    tick();
  }
  function startRefresh(g) {
    refreshTimer = setT(() => {
      if (g !== gen) return;
      norm = normalise(step.palette(n, ctxAt(now())));
      safeSend(stepCommand());
      startRefresh(g);
    }, step.refresh * 1000);
  }

  async function enter(i, first) {
    const g = ++gen;
    const prev = step;
    clearStep();
    live = false;
    step = scene.steps[i]; idx = i;
    res = resolveStep(step, random, ctxAt(now()));
    norm = step.kind === 'zones' ? normalise(step.palette(n, ctxAt(now()))) : null;
    if (!first && prev) {
      await safeSend(prev.kind === 'music' ? cmd.appVolume(0) : bridgeCommand());
      if (g !== gen) return;
      await wait(BRIDGE_MS);
      if (g !== gen) return;
    }
    const sent = safeSend(stepCommand());
    live = true;
    stepStart = now();
    const d = lerp(step.dur[0], step.dur[1], random()) * durMul(speed) * 1000;
    stepEnd = stepStart + d;
    stepTimer = setT(() => { if (g === gen) enter(pickStep(scene.steps, idx, random), false); }, d);
    if (onStep) onStep({ id: scene.id, index: i, kind: step.kind, label: step.label, ms: Math.round(d), at: stepStart });
    if (step.kind === 'music') { await sent; if (g === gen) startFeed(g); }
    if (step.refresh) startRefresh(g);
  }

  function scheduleAdjust() {
    adjustTimer = clear(adjustTimer);
    const g = gen;
    adjustTimer = setT(() => {
      adjustTimer = null;
      if (g !== gen || !live || !step) return;
      safeSend(stepCommand());
    }, ADJUST_MS);
  }

  const api = {
    play(id, { speed: s, brightness: b } = {}) {
      const def = defById(id);
      if (!def) throw new Error(`Unknown scene ${id}`);
      api.stop();
      scene = def;
      if (s != null) speed = clamp(s, 1, 100);
      if (b != null) brightness = clamp(b, 1, 100);
      step = null;
      enter(pickStep(def.steps, -1, random), true);
    },
    stop() {
      gen++;
      clearStep();
      adjustTimer = clear(adjustTimer);
      scene = null; step = null; res = null; live = false; idx = -1;
    },
    setBrightness(b) { brightness = clamp(b, 1, 100); if (scene) scheduleAdjust(); },
    setSpeed(s) { speed = clamp(s, 1, 100); if (scene) scheduleAdjust(); },
    get current() {
      if (!scene) return null;
      return { id: scene.id, speed, brightness, step: step && { index: idx, kind: step.kind, label: step.label, endsAt: stepEnd } };
    },
  };
  return api;
}

// ---------- preview ----------
const strHash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

/** Model for one resolved step, on its own clock (t = seconds since the step started). */
function stepModel(s, e, n, speed, c) {
  switch (s.kind) {
    case 'zones': return zonesModel({ colors: normalise(s.palette(n, c)), transition: s.transition, speed: e.speed, dir: s.dir }, n);
    case 'settled': return settledModel({ mode: s.mode, fg: e.fg, bg: e.bg, speed: e.speed, dir: s.dir }, n);
    case 'effect': return effectModel(s.n, e.speed, n);
    default: return musicModel({ display: s.display, pattern: s.pattern, fg: e.fg, bg: e.bg }, n, t => s.curve(t * clockMul(speed), e.seed));
  }
}

/** (t seconds, out Float32Array(n*3)) → void, linear 0..1 at full brightness. Deterministic. */
export function scenePreview(id, { n = 73, speed = 50 } = {}) {
  const def = defById(id) || DEFS[0];
  const rnd = mulberry32(strHash(def.id));
  const c = ctxAt(Date.now());
  const tl = [];
  let total = 0, prev = -1;
  while (tl.length < 64 && total < 1200) {
    const i = pickStep(def.steps, prev, rnd), s = def.steps[i], r = resolveStep(s, rnd, c);
    const dur = lerp(s.dur[0], s.dur[1], rnd()) * durMul(speed);
    tl.push({ i, start: total, dur, speed: stepSpeed(r.speed, speed), seed: r.seed, fg: r.fg, bg: r.bg });
    total += dur; prev = i;
  }
  let cur = -1, model = null;
  return (t, out) => {
    let tt = t % total; if (tt < 0) tt += total;
    let k = cur >= 0 && tt >= tl[cur].start && tt < tl[cur].start + tl[cur].dur ? cur : -1;
    if (k < 0) { k = 0; while (k < tl.length - 1 && tt >= tl[k].start + tl[k].dur) k++; }
    if (k !== cur) { cur = k; model = stepModel(def.steps[tl[k].i], tl[k], n, speed, c); }
    model(tt - tl[k].start, out);
  };
}
