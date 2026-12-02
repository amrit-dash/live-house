// Built-in dynamic scenes.
//
// A scene is a weighted list of steps. The engine plays one step for a random time in its
// [min, max] window, then picks a different step, so a scene keeps changing how it moves:
//   zones  - a 73-LED palette on the bar with transition 1 static / 2 running / 3 strobe
//   effect - one of the bar's built-in animations (centre-out, ends-in, wipes, twinkle, ...)
//   music  - an app-mic music pattern fed with a synthetic volume curve (flicker, swell, beat,
//            siren, lightning ...), streamed by the engine at 25 Hz
// Hard cuts between steps are hidden by a 120 ms bridge frame in the scene's base colour (or by
// dropping the volume to 0 when leaving a music step).
//
// scenePreview(id) draws an approximation of the same steps on its own deterministic clock.
import { TRANSITION } from './protocol.js';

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
const hash2 = (a, b) => hash(a * 12.9898 + b * 78.233);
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

// ---------- measured bar timings (log-interpolated) ----------
const RUN_TABLE = [[1, 1.9], [25, 3.16], [50, 5.91], [75, 16.12], [100, 55.43]];
const STROBE_TABLE = [[1, 3.58], [50, 1.07], [100, 0.068]];
function logInterp(tab, x) {
  x = clamp(x, tab[0][0], tab[tab.length - 1][0]);
  for (let i = 0; i < tab.length - 1; i++) {
    const x0 = tab[i][0], y0 = tab[i][1], x1 = tab[i + 1][0], y1 = tab[i + 1][1];
    if (x <= x1) return Math.exp(Math.log(y0) + (Math.log(y1) - Math.log(y0)) * ((x - x0) / (x1 - x0)));
  }
  return tab[tab.length - 1][1];
}
const runSpeed = s => logInterp(RUN_TABLE, s);
const strobePeriod = s => logInterp(STROBE_TABLE, s);
// App-mic volume → LEDs lit (measured on 73 LEDs; non-linear).
const VOL_TABLE = [[0, 0], [25, 15], [50, 15], [75, 61], [100, 73]];
function volLeds(v, n) {
  v = clamp(v, 0, 100);
  for (let i = 0; i < VOL_TABLE.length - 1; i++) {
    if (v <= VOL_TABLE[i + 1][0]) {
      const f = (v - VOL_TABLE[i][0]) / (VOL_TABLE[i + 1][0] - VOL_TABLE[i][0]);
      return lerp(VOL_TABLE[i][1], VOL_TABLE[i + 1][1], f) * n / 73;
    }
  }
  return n;
}

// ---------- speed setting ----------
// Scene speed 1-100 (50 = as designed) scales the bar speed of each step, the step durations and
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

// ---------- palettes (functions of n) ----------
const fireRow = n => Array.from({ length: n }, (_, i) => {
  const h = clamp01(loopNoise(i / n * 9, 9, 1) * 0.7 + loopNoise(i / n * 23, 23, 2) * 0.4 - 0.05);
  return h < 0.35 ? mix([0x28, 0, 0], [255, 45, 0], h / 0.35)
    : h < 0.75 ? mix([255, 45, 0], [255, 150, 0], (h - 0.35) / 0.4)
      : mix([255, 150, 0], [255, 225, 110], (h - 0.75) / 0.25);
});
const forestRow = n => Array.from({ length: n }, (_, i) => {
  const leaf = loopNoise(i / n * 7, 7, 3), sun = Math.pow(loopNoise(i / n * 4, 4, 4), 3);
  return mix(mix([0, 60, 8], [40, 170, 20], leaf), [255, 220, 120], clamp01(sun * 0.9));
});
const stormBase = n => Array.from({ length: n }, (_, i) => {
  const d = loopNoise(i / n * 5, 5, 7) * 0.7 + loopNoise(i / n * 13, 13, 8) * 0.3;
  return mix([2, 4, 20], [15, 25, 70], d);
});
const stormFlash = n => Array.from({ length: n }, (_, i) => {
  const d = loopNoise(i / n * 6, 6, 9);
  return d > 0.7 ? mix([110, 125, 190], [220, 230, 255], (d - 0.7) / 0.3) : mix([30, 40, 100], [60, 75, 150], d / 0.7);
});
const halves = (a, b) => n => Array.from({ length: n }, (_, i) => hex(i < n / 2 ? a : b));
const redWhiteCentre = n => Array.from({ length: n }, (_, i) => {
  const d = Math.abs(i - (n - 1) / 2) / (n / 2);
  return mix([255, 255, 255], [255, 0, 0], smooth(clamp01((d - 0.08) / 0.25)));
});
const stops = list => n => loopGradient(list, n);
const rotated = (fn, k) => n => { const p = fn(n); return p.map((_, i) => p[(i + k) % n]); };

// ---------- volume curves: (t seconds, seed) → v 0..100 ----------
// The bar's response is non-linear (v 50 → 15 LEDs, 75 → 61, 100 → 73), so curves meant for
// volume bars live mostly in 55..100.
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
const flick = () => (t, s) => 74 + 13 * N(2.2 * t, s) + 9 * N(7.3 * t, s + 1) + 16 * spikes(t, 0.35, 0.3, 0.12, s);
const ember = () => (t, s) => 30 + 10 * N(1.3 * t, s) + 68 * spikes(t, 0.4, 0.3, 0.18, s + 3);
const swell = T => (t, s) => 55 + 42 * (0.5 - 0.5 * Math.cos(2 * Math.PI * t / T)) + 4 * N(1.7 * t, s);
const beat = bpm => (t, s) => {
  const p = 60 / bpm, ph = ((t % p) + p) % p, ph2 = (((t + p / 2) % p) + p) % p;
  return 30 + 70 * Math.exp(-ph / 0.11) + 22 * Math.exp(-ph2 / 0.07) + 5 * N(3 * t, s);
};
const siren = f => t => { const x = (t * f) % 1; return 25 + 75 * (1 - Math.abs(x * 2 - 1)); };
const bolt = () => (t, s) => {
  let v = 5 + 4 * N(0.7 * t, s);
  const slot = 0.5, k0 = Math.floor(t / slot);
  for (let k = k0 - 2; k <= k0; k++) {
    if (hash(k * 1.91 + s * 17.3) < 0.1) {
      const cnt = 2 + Math.floor(hash(k * 7.7 + s) * 3);
      let off = k * slot;
      for (let j = 0; j < cnt; j++) {
        const d = t - off;
        if (d >= 0) { const a = 100 * Math.exp(-d / 0.06); if (a > v) v = a; }
        off += 0.06 + 0.1 * hash(k + j * 3.3 + s);
      }
    }
  }
  return v;
};
const candle = () => (t, s) => 60 + 12 * N(3 * t, s) + 8 * N(11 * t, s + 5);

// ---------- step builders ----------
const span = d => (Array.isArray(d) ? d : [d, d * 1.25]);
const Z = (palette, transition, speed, dur, w = 1, label = '') =>
  ({ kind: 'zones', palette: Array.isArray(palette) ? stops(palette) : palette, transition, speed, dur: span(dur), w, label });
const FX = (n, speed, dur, w = 1) => ({ kind: 'effect', n, speed, dur: span(dur), w, label: `effect ${n}` });
const M = (pattern, fg, bg, curve, dur, w = 1, label = '') =>
  ({ kind: 'music', pattern, fg, bg, curve, dur: span(dur), w, label: label || `music ${pattern}` });

const randomHueFg = { random: 'hue' };

const DEFS = [
  {
    id: 'fire', name: 'Fire', blurb: 'Flames that leap, flicker and burst along the bar.', base: '#ff2d00',
    swatch: ['#280000', '#ff2d00', '#ff9600', '#ffe16e'],
    steps: [
      M(5, '#ff5a00', '#400800', flick(), [8, 14], 3, 'sparks'),
      M(9, '#ff9600', '#300400', flick(), [6, 10], 3, 'flame bar'),
      Z(fireRow, RUN, 92, [5, 8], 2, 'rolling flames'),
      M(2, '#ff7800', '#3a0500', flick(), [5, 8], 1, 'flicker'),
      M(13, '#ffb400', '#500a00', ember(), [4, 6], 1, 'ember bursts'),
      FX(8, 60, [3, 4], 0.4),
    ],
  },
  {
    id: 'ocean', name: 'Ocean', blurb: 'Deep blue swells, foam and glints of light.', base: '#0077c8',
    swatch: ['#001a78', '#0077c8', '#9fe6ff', '#00a0d0'],
    steps: [
      Z(['#001a78', '#0077c8', '#9fe6ff', '#00a0d0', '#002a90'], RUN, 22, [15, 25], 3, 'swell'),
      M(10, '#9fe6ff', '#0050b0', swell(7), [12, 18], 2, 'tide'),
      FX(92, 30, [6, 10], 1),
      M(4, '#9fe6ff', '#001a78', swell(5), [8, 12], 1, 'glints'),
    ],
  },
  {
    id: 'aurora', name: 'Aurora', blurb: 'Green and violet ribbons drifting and shimmering.', base: '#00b0a0',
    swatch: ['#00ff78', '#00b0a0', '#6a00ff', '#00d060'],
    steps: [
      Z(['#00ff78', '#00b0a0', '#6a00ff', '#05001a', '#00d060'], RUN, 6, [20, 30], 3, 'ribbons'),
      Z(['#00d060', '#05001a', '#6a00ff', '#00b0a0', '#00ff78'], RUN, 14, [15, 15], 2, 'ribbons reversed'),
      M(16, '#00ff78', '#12003a', swell(11), [10, 15], 1.5, 'streaks'),
      M(4, '#6a00ff', '#001a10', ember(), [8, 8], 1, 'shimmer'),
    ],
  },
  {
    id: 'sunset', name: 'Sunset', blurb: 'Reds, oranges and pinks melting into violet.', base: '#ff8a00',
    swatch: ['#ff2a00', '#ff8a00', '#ff2d6e', '#8a00c8'],
    steps: [
      Z(['#ff2a00', '#ff8a00', '#ff2d6e', '#8a00c8'], RUN, 5, [30, 30], 3, 'drift'),
      Z(rotated(stops(['#ff2a00', '#ff8a00', '#ff2d6e', '#8a00c8']), 36), STATIC, 50, [20, 20], 2, 'still'),
      M(12, '#ffb030', '#8a00c8', swell(13), [12, 12], 1, 'glow'),
      Z(['#ff5a00', '#ffb030', '#ff2d6e'], RUN, 10, [20, 20], 2, 'golden'),
    ],
  },
  {
    id: 'forest', name: 'Forest', blurb: 'Leaf greens with dapples of sunlight and fireflies.', base: '#28aa14',
    swatch: ['#003c08', '#28aa14', '#ffdc78', '#b4e650'],
    steps: [
      Z(forestRow, RUN, 8, [20, 30], 3, 'canopy'),
      M(4, '#ffdc78', '#0a5a0a', ember(), [8, 12], 2, 'fireflies'),
      FX(87, 15, [5, 5], 0.5),
      Z(['#0a5a0a', '#50c81e', '#b4e650'], RUN, 3, [20, 20], 2, 'meadow'),
    ],
  },
  {
    id: 'police', name: 'Police', blurb: 'Red and blue flashing, sweeping and wailing.', base: '#0028ff',
    swatch: ['#ff0000', '#0028ff', '#ff0000', '#0028ff'],
    steps: [
      Z(halves('#ff0000', '#0028ff'), STROBE, 70, [4, 4], 2, 'flash'),
      Z(halves('#0028ff', '#ff0000'), STROBE, 70, [4, 4], 2, 'flash swapped'),
      M(7, '#ff0000', '#0028ff', siren(4), [5, 5], 1.5, 'wail'),
      Z(['#ff0000', '#ff0000', '#000000', '#0028ff', '#0028ff', '#000000'], RUN, 96, [3, 3], 1.5, 'sweep'),
      FX(16, 100, [3, 3], 1),
    ],
  },
  {
    id: 'ambulance', name: 'Ambulance', blurb: 'Red and white beacons racing and flashing.', base: '#ff0000',
    swatch: ['#ff0000', '#ffffff', '#ff0000', '#280000'],
    steps: [
      Z(['#ff0000', '#ff0000', '#ffffff', '#280000'], RUN, 95, [5, 5], 2, 'beacons'),
      FX(98, 90, [4, 4], 1),
      FX(97, 90, [4, 4], 1),
      Z(redWhiteCentre, STROBE, 85, [3, 3], 1.5, 'flash'),
    ],
  },
  {
    id: 'storm', name: 'Storm', blurb: 'Rolling clouds split by lightning.', base: '#0f1946',
    swatch: ['#0f1946', '#3c4c9c', '#dce6ff', '#6478c8'],
    steps: [
      Z(stormBase, RUN, 12, [8, 15], 3, 'clouds'),
      M(13, '#dce6ff', '#081236', bolt(), [10, 20], 3, 'lightning'),
      Z(stormFlash, STROBE, 96, [0.4, 0.8], 1.2, 'flash'),
      M(4, '#6478c8', '#02040f', ember(), [8, 8], 1, 'rain'),
    ],
  },
  {
    id: 'candle', name: 'Candle', blurb: 'A warm flame that never sits still.', base: '#ff7a10',
    swatch: ['#ff7a10', '#ffa040', '#ff6000', '#401400'],
    steps: [
      M(9, '#ffa040', '#401400', candle(), [30, 60], 3, 'flame'),
      Z(['#ff7a10', '#ffa040', '#ff6000'], RUN, 3, [20, 20], 1, 'glow'),
    ],
  },
  {
    id: 'party', name: 'Party', blurb: 'Shuffles bright effects, beats and strobes.', base: '#ff00ff',
    swatch: ['#ff00ff', '#00c8ff', '#ffee00', '#40ff00'],
    steps: [
      ...[1, 9, 13, 16, 95, 7].map(n => FX(n, [70, 100], [6, 10], 1)),
      ...[1, 3, 13, 16].map(p => M(p, randomHueFg, randomHueFg, beat(120), [6, 10], 1, `beat ${p}`)),
      Z(['#ff00ff', '#00c8ff', '#ffee00'], RUN, 85, [6, 10], 1, 'flow'),
      Z(['#ff00ff', '#00c8ff', '#ffee00'], STROBE, 80, [2, 2], 1, 'strobe'),
    ],
  },
  {
    id: 'daycycle', name: 'Day cycle', blurb: 'Follows the clock: blue mornings, white noon, golden evenings, lava nights.',
    base: c => dayColor(c.hour), day: true,
    swatch: ['#78c4ff', '#ffffff', '#ffb030', '#ff3000'],
    steps: [
      { ...Z((n, c) => dayPalette(c.hour, n), RUN, 8, [240, 420], 6, 'daylight'), refresh: 120 },
      M(4, c => dayColor(c.hour), c => scale(dayColor(c.hour + 3), 0.35), ember(), [8, 12], 1, 'sparkle'),
      FX(87, 20, [6, 8], 0.6),
    ],
  },
  {
    id: 'neon', name: 'Neon', blurb: 'Magenta and cyan sliding, pulsing and bursting.', base: '#ff00ff',
    swatch: ['#ff00ff', '#00c8ff', '#7a00ff', '#003cff'],
    steps: [
      Z(['#ff00ff', '#00c8ff'], RUN, 30, [15, 25], 3, 'slide'),
      Z(['#00c8ff', '#ff00ff', '#7a00ff'], RUN, 55, [10, 12], 2, 'fast slide'),
      M(16, '#ff00ff', '#003cff', swell(6), [10, 15], 1, 'streaks'),
      FX(80, 50, [6, 8], 1),
    ],
  },
  {
    id: 'rainbow', name: 'Rainbow', blurb: 'The full spectrum flowing, fading and bouncing.', base: '#ff0000',
    swatch: ['#ff0000', '#ffb000', '#40ff00', '#0040ff', '#c000ff'],
    steps: [
      Z(['#ff0000', '#ffb000', '#40ff00', '#00ffd0', '#0040ff', '#c000ff'], RUN, 45, [20, 30], 3, 'flow'),
      FX(1, 60, [10, 15], 2),
      FX(3, 50, [10, 10], 1),
      Z(['#ff0000', '#ffb000', '#40ff00', '#00ffd0', '#0040ff', '#c000ff', '#ff0000', '#ffb000', '#40ff00', '#00ffd0', '#0040ff', '#c000ff'], RUN, 70, [10, 10], 1, 'double'),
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
const ctxAt = ms => { const d = new Date(ms); return { hour: d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600 }; };
const colourOf = (spec, c) => (typeof spec === 'function' ? spec(c) : hex(spec)).map(x => clamp(Math.round(x), 0, 255));
/** Bytes (at brightness b) for a zones step — exported for tests / UI thumbnails. */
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
  if (step.kind === 'music') {
    const hue = rnd() * 360;
    r.fg = step.fg && step.fg.random ? hsv(hue) : colourOf(step.fg, c);
    r.bg = step.bg && step.bg.random ? hsv(hue + 180, 1, 0.3) : colourOf(step.bg, c);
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
    if (step.kind === 'zones') return cmd.zones(toBytes(norm, b), step.transition, sp);
    if (step.kind === 'effect') return cmd.effect(step.n, sp, b);
    return cmd.music({ layout: 0x26, effect: step.pattern, fg: res.fg, bg: res.bg, sensitivity: 100, brightness: b });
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
const CYCLE = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const strHash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

function setPx(out, i, r, g, b) { out[i * 3] = r; out[i * 3 + 1] = g; out[i * 3 + 2] = b; }
function addPx(out, i, r, g, b, k) {
  out[i * 3] = Math.min(1, out[i * 3] + r * k); out[i * 3 + 1] = Math.min(1, out[i * 3 + 1] + g * k); out[i * 3 + 2] = Math.min(1, out[i * 3 + 2] + b * k);
}
function fill(out, n, r, g, b) { for (let i = 0; i < n; i++) setPx(out, i, r, g, b); }

function renderZones(pal, transition, sp, t, out, n) {
  if (transition === STROBE) {
    const p = strobePeriod(sp);
    if ((t % p) / p >= 0.5) { fill(out, n, 0, 0, 0); return; }
  }
  const off = transition === RUN ? runSpeed(sp) * t : 0;
  for (let i = 0; i < n; i++) {
    let x = (i - off) % n; if (x < 0) x += n;
    const a = Math.floor(x), f = x - a, b = (a + 1) % n;
    setPx(out, i, lerp(pal[a * 3], pal[b * 3], f), lerp(pal[a * 3 + 1], pal[b * 3 + 1], f), lerp(pal[a * 3 + 2], pal[b * 3 + 2], f));
  }
}

function renderEffect(e, sp, t, out, n) {
  const v = runSpeed(sp), pass = n / v, k = Math.floor(t / pass), ph = (t % pass) / pass;
  const c = CYCLE[k % 7], p = CYCLE[(k + 6) % 7];
  if (e === 1 || e === 3 || e === 255) {
    for (let i = 0; i < n; i++) {
      const h = ((i / n) * (e === 3 ? 2 : 1) - t * v / n) * 6;
      const x = ((h % 6) + 6) % 6, s = Math.floor(x), f = x - s;
      const r = s === 0 || s === 5 ? 1 : s === 1 ? 1 - f : s === 4 ? f : 0;
      const g = s === 1 || s === 2 ? 1 : s === 0 ? f : s === 3 ? 1 - f : 0;
      const b = s === 3 || s === 4 ? 1 : s === 2 ? f : s === 5 ? 1 - f : 0;
      setPx(out, i, r, g, b);
    }
  } else if (e === 4 || (e >= 80 && e <= 86) || e === 99) {
    const half = n / 2;
    for (let i = 0; i < n; i++) { const on = Math.abs(i - (n - 1) / 2) <= ph * half; const q = on ? c : p; setPx(out, i, q[0], q[1], q[2]); }
  } else if (e === 5 || (e >= 29 && e <= 35) || e === 98 || e === 100) {
    const half = n / 2;
    for (let i = 0; i < n; i++) { const on = Math.min(i, n - 1 - i) <= ph * half; const q = on ? c : p; setPx(out, i, q[0], q[1], q[2]); }
  } else if (e >= 87 && e <= 92) {
    for (let i = 0; i < n; i++) {
      const slot = Math.floor(t * 3 + hash(i) * 7), f = (t * 3 + hash(i) * 7) - slot;
      const on = hash2(i, slot) > 0.6 ? Math.sin(f * Math.PI) : 0, q = CYCLE[Math.floor(hash2(slot, i) * 7)];
      setPx(out, i, q[0] * on, q[1] * on, q[2] * on);
    }
  } else if (e === 93) {
    const x = (t / 3) % 7, a = CYCLE[Math.floor(x)], b = CYCLE[(Math.floor(x) + 1) % 7], f = smooth(x - Math.floor(x));
    fill(out, n, lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f));
  } else if (e === 94) {
    const x = t / 4, q = CYCLE[Math.floor(x) % 7], k2 = Math.sin((x % 1) * Math.PI);
    fill(out, n, q[0] * k2, q[1] * k2, q[2] * k2);
  } else if (e === 95) {
    const q = CYCLE[Math.floor(t / Math.max(0.15, strobePeriod(sp))) % 7];
    fill(out, n, q[0], q[1], q[2]);
  } else if (e === 16 || e === 2 || e === 12 || (e >= 18 && e <= 23)) {
    fill(out, n, 0, 0, 0);
    const a = ph * (n - 1);
    for (let i = 0; i < n; i++) {
      const d1 = Math.abs(i - a), d2 = e === 16 ? Math.abs(i - (n - 1 - a)) : 99;
      if (d1 < 2.5) addPx(out, i, c[0], c[1], c[2], 1 - d1 / 2.5);
      if (d2 < 2.5) { const q = CYCLE[(k + 3) % 7]; addPx(out, i, q[0], q[1], q[2], 1 - d2 / 2.5); }
    }
  } else if (e === 7 || e === 9 || e === 13) {
    const gap = e === 7 ? 6 : e === 9 ? 9 : 12, len = e === 13 ? 4 : 2;
    for (let i = 0; i < n; i++) {
      const x = (((i - t * v) % gap) + gap) % gap, on = x < len ? 1 : 0;
      const q = CYCLE[Math.floor((i - t * v) / gap + 700) % 7];
      setPx(out, i, q[0] * on, q[1] * on, q[2] * on);
    }
  } else {
    for (let i = 0; i < n; i++) { const q = i <= ph * n ? c : p; setPx(out, i, q[0], q[1], q[2]); }
  }
}

function renderMusic(pat, fg, bg, v, t, seed, out, n) {
  const lv = clamp01(v / 100);
  if (pat === 4 || pat === 5) {
    for (let i = 0; i < n; i++) {
      const x = t * 10 + hash(i + seed) * 5, slot = Math.floor(x), f = x - slot;
      const on = hash2(i + seed, slot) < lv * 0.5 ? 1 - f : 0;
      setPx(out, i, lerp(bg[0], fg[0], on), lerp(bg[1], fg[1], on), lerp(bg[2], fg[2], on));
    }
  } else if (pat === 13) {
    fill(out, n, bg[0], bg[1], bg[2]);
    const slot = 0.3, k0 = Math.floor(t / slot);
    for (let k = k0 - 3; k <= k0; k++) {
      const age = t - k * slot, centre = hash(k * 3.7 + seed) * n, rad = 2 + lv * 12 * (0.5 + hash(k + seed));
      const amp = Math.exp(-age / 0.35) * (0.4 + lv);
      const r = rad * Math.min(1, age / 0.15 + 0.3);
      const lo = Math.max(0, Math.floor(centre - r)), hi = Math.min(n - 1, Math.ceil(centre + r));
      for (let i = lo; i <= hi; i++) addPx(out, i, fg[0], fg[1], fg[2], amp * (1 - Math.abs(i - centre) / (r + 1)));
    }
  } else if (pat === 16) {
    fill(out, n, bg[0], bg[1], bg[2]);
    const sp = 8 + lv * 40;
    for (let s = 0; s < 4; s++) {
      const head = ((s * n / 4 + t * sp + seed) % n + n) % n;
      for (let j = 0; j < 8; j++) { const i = Math.floor(head - j + n) % n; addPx(out, i, fg[0], fg[1], fg[2], (1 - j / 8) * (0.3 + lv)); }
    }
  } else if (pat === 6 || pat === 8 || pat === 9 || pat === 10 || pat === 11) {
    const h = volLeds(v, n);
    for (let i = 0; i < n; i++) {
      const on = clamp01(h - i), peak = Math.abs(i - h) < 1 ? 1 : 0;
      setPx(out, i, Math.min(1, lerp(bg[0], fg[0], on) + peak * 0.5), Math.min(1, lerp(bg[1], fg[1], on) + peak * 0.5), Math.min(1, lerp(bg[2], fg[2], on) + peak * 0.5));
    }
  } else if (pat === 1 || pat === 3 || pat === 7 || pat === 12) {
    const h = volLeds(v, n) / 2, mid = (n - 1) / 2;
    for (let i = 0; i < n; i++) {
      const on = clamp01(h - Math.abs(i - mid) + 0.5);
      setPx(out, i, lerp(bg[0], fg[0], on), lerp(bg[1], fg[1], on), lerp(bg[2], fg[2], on));
    }
  } else {
    for (let i = 0; i < n; i++) {
      const w = lv * (0.7 + 0.3 * Math.sin(i * 0.4 + t * 3));
      setPx(out, i, lerp(bg[0], fg[0], w), lerp(bg[1], fg[1], w), lerp(bg[2], fg[2], w));
    }
  }
}

/** (t seconds, out Float32Array(n*3)) → void, linear 0..1 at full brightness. Deterministic. */
export function scenePreview(id, { n = 73, speed = 50 } = {}) {
  const def = defById(id) || DEFS[0];
  const rnd = mulberry32(strHash(def.id));
  const c = ctxAt(Date.now());
  const pals = def.steps.map(s => {
    if (s.kind !== 'zones') return null;
    const p = normalise(s.palette(n, c)), f = new Float32Array(n * 3);
    p.forEach((col, i) => { f[i * 3] = col[0] / 255; f[i * 3 + 1] = col[1] / 255; f[i * 3 + 2] = col[2] / 255; });
    return f;
  });
  const tl = [];
  let total = 0, prev = -1;
  while (tl.length < 64 && total < 1200) {
    const i = pickStep(def.steps, prev, rnd), s = def.steps[i], r = resolveStep(s, rnd, c);
    const dur = lerp(s.dur[0], s.dur[1], rnd()) * durMul(speed);
    tl.push({
      i, start: total, dur, speed: stepSpeed(r.speed, speed), seed: r.seed,
      fg: Float32Array.from(r.fg || [0, 0, 0], x => x / 255), bg: Float32Array.from(r.bg || [0, 0, 0], x => x / 255),
    });
    total += dur; prev = i;
  }
  let cur = 0;
  return (t, out) => {
    let tt = t % total; if (tt < 0) tt += total;
    if (tt < tl[cur].start || tt >= tl[cur].start + tl[cur].dur) {
      cur = 0;
      while (cur < tl.length - 1 && tt >= tl[cur].start + tl[cur].dur) cur++;
    }
    const e = tl[cur], s = def.steps[e.i], local = tt - e.start;
    if (s.kind === 'zones') renderZones(pals[e.i], s.transition, e.speed, local, out, n);
    else if (s.kind === 'effect') renderEffect(s.n, e.speed, local, out, n);
    else renderMusic(s.pattern, e.fg, e.bg, clamp(s.curve(local * clockMul(speed), e.seed), 0, 100), local, e.seed, out, n);
  };
}
