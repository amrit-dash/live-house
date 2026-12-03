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
//
// Every scene also has a "Live" style (the default): a procedural animation from live.js that
// the app renders and streams to the bar frame by frame (the driver's streamer, not this engine).
// The app has to stay open for it; the on-bar styles keep running with the app closed.
import { TRANSITION, zonesForBar } from './protocol.js';
import { effectModel, musicModel, settledModel, zonesModel, mulberry32 } from './models.js';
import { DAY_KEYS, dayColor, hasLive, isFlow, createLiveStream, sceneClock } from './live.js';
import { resolveParams } from './sceneparams.js';

export { DAY_KEYS, dayColor };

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
/** Palette for a moment of the day: the current colour flowing into the next 1.5 hours'. */
export function dayPalette(hour, n) {
  const a = dayColor(hour), b = dayColor(hour + 1.5), c = scale(mix(a, b, 0.5), 0.8);
  return loopGradient([a, mix(a, b, 0.5), b, c], n);
}

// ---------- palettes (functions of n, LED order) ----------
const fireRow = n => Array.from({ length: n }, (_, i) => {
  const h = clamp01(loopNoise(i / n * 9, 9, 1) * 0.7 + loopNoise(i / n * 23, 23, 2) * 0.4 - 0.05);
  // Fire on WS2812 LEDs: deep red to orange; green stays low (green above ~90 reads as yellow-white).
  return h < 0.4 ? mix([110, 0, 0], [255, 22, 0], h / 0.4)
    : h < 0.8 ? mix([255, 22, 0], [255, 60, 0], (h - 0.4) / 0.4)
      : mix([255, 60, 0], [255, 95, 0], (h - 0.8) / 0.2);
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

// ---------- scenes ----------
// A scene is ONE continuous look that the bar animates by itself: one command, sent once, no
// switching or cuts. Some themes have alternative looks; the user picks one as a "style".
// Only behaviour confirmed on camera is used (web/data/modes.json, effects.json, music.json).
const SPARKLE = 6;                       // 59 modes 4-6 look the same: random LEDs blink out each tick
const FOREVER = [86400, 86400];          // one step per scene: never re-entered, so never restarted
const one = step => ({ ...step, dur: FOREVER, w: 1 });
const amberRow = n => Array.from({ length: n }, (_, i) => {
  const h = loopNoise(i / n * 6, 6, 11) * 0.7 + loopNoise(i / n * 17, 17, 12) * 0.3;
  return mix([255, 50, 0], [255, 115, 8], h);
});

const starRow = n => Array.from({ length: n }, (_, i) => {
  const star = hash(i * 3.7 + 21) > 0.82;
  return star ? [200, 210, 255] : [0, 4, 40];
});

const DEFS = [
  {
    id: 'fire', name: 'Fire', blurb: 'Warm embers flickering across the whole bar.', base: '#ff3000',
    swatch: ['#6e0000', '#ff1600', '#ff3c00', '#ff5f00'],
    styles: [
      { id: 'embers', label: 'Embers', note: 'Runs on the bar by itself', step: Z(fireRow, SPARKLE, 72, 1) },
      { id: 'flames', label: 'Rising flames', note: 'Keep the app open: it drives the flames', step: MV(28, '#ff6a00', '#ff1800', flames(), 1) },
      { id: 'rolling', label: 'Rolling fire', note: 'Runs on the bar by itself', step: Z(fireRow, RUN, 38, 1, 1, '', 0) },
    ],
  },
  {
    id: 'ocean', name: 'Ocean', blurb: 'Slow blue waves rolling along the bar.', base: '#0060ff',
    swatch: ['#0020c0', '#0080ff', '#00d0ff', '#b0f0ff'],
    styles: [
      { id: 'waves', label: 'Waves', step: Z(['#0018b0', '#0070ff', '#00d0ff', '#9ff4ff', '#0040e0'], RUN, 26, 1, 1, '', 1) },
      { id: 'swell', label: 'Swell', step: S(10, '#60e8ff', '#0030d0', 40, 0, 1) },
    ],
  },
  {
    id: 'aurora', name: 'Aurora', blurb: 'Green and violet light drifting slowly.', base: '#00e070',
    swatch: ['#00ff70', '#00c0a0', '#8000ff', '#3000c0'],
    styles: [
      { id: 'drift', label: 'Drift', step: Z(['#00ff70', '#00c0a0', '#7000ff', '#00ff40', '#2000c0'], RUN, 18, 1, 1, '', 0) },
      { id: 'curtain', label: 'Curtain', step: S(10, '#00ff80', '#5000d0', 34, 1, 1) },
    ],
  },
  {
    id: 'sunset', name: 'Sunset', blurb: 'Red, orange and pink glowing softly.', base: '#ff6000',
    swatch: ['#ff2000', '#ff7000', '#ff3070', '#9000d0'],
    styles: [
      { id: 'glow', label: 'Still glow', step: Z(['#ff2a00', '#ff8a00', '#ff2d6e', '#8a00c8'], STATIC, 1, 1) },
      { id: 'drift', label: 'Slow drift', step: Z(['#ff2a00', '#ff8a00', '#ff2d6e', '#8a00c8'], RUN, 12, 1, 1, '', 1) },
    ],
  },
  {
    id: 'forest', name: 'Forest', blurb: 'Leaf greens with patches of sunlight.', base: '#30c020',
    swatch: ['#006010', '#30c020', '#a0e040', '#ffdc78'],
    styles: [
      { id: 'canopy', label: 'Canopy', step: Z(forestRow, RUN, 16, 1, 1, '', 0) },
      { id: 'fireflies', label: 'Firefly', step: S(9, '#ffe060', '#0a6010', 30, 0, 1) },
    ],
  },
  {
    id: 'police', name: 'Police', blurb: 'Red and blue emergency lights.', base: '#0028ff',
    swatch: ['#ff0000', '#000000', '#0028ff'],
    styles: [
      { id: 'flash', label: 'Flash', step: Z(halves('#ff0000', '#0028ff'), STROBE, 76, 1) },
      { id: 'sweep', label: 'Sweep', step: Z(['#ff0000', '#ff0000', '#000000', '#0028ff', '#0028ff', '#000000'], RUN, 85, 1, 1, '', 0) },
    ],
  },
  {
    id: 'ambulance', name: 'Ambulance', blurb: 'Red and white beacons.', base: '#ff0000',
    swatch: ['#ff0000', '#ffffff', '#ff0000'],
    styles: [
      { id: 'flash', label: 'Flash', step: Z(halves('#ff0000', '#ffffff'), STROBE, 80, 1) },
      { id: 'sweep', label: 'Sweep', step: Z(['#ff0000', '#ff0000', '#ffffff', '#ff0000', '#ff0000', '#200000'], RUN, 88, 1, 1, '', 1) },
    ],
  },
  {
    id: 'storm', name: 'Storm', blurb: 'Deep blue sky with lightning flashes.', base: '#0a1a70',
    swatch: ['#050a40', '#1030a0', '#e8f0ff'],
    styles: [
      { id: 'lightning', label: 'Lightning', step: S(8, '#e8f0ff', '#0a1a70', 25, 0, 1) },
      { id: 'clouds', label: 'Rolling clouds', step: Z(stormBase, RUN, 30, 1, 1, '', 1) },
    ],
  },
  {
    id: 'candle', name: 'Candle', blurb: 'Soft amber candlelight that flickers gently.', base: '#ff8a20',
    swatch: ['#ff5a00', '#ff9a30', '#ffc060'],
    styles: [
      { id: 'flicker', label: 'Flicker', step: Z(amberRow, SPARKLE, 28, 1) },
      { id: 'glow', label: 'Still glow', step: Z(amberRow, STATIC, 1, 1) },
    ],
  },
  {
    id: 'party', name: 'Party', blurb: 'Bright colour bands chasing along the bar.', base: '#ff00ff',
    swatch: ['#ff0000', '#ffee00', '#00ff40', '#0040ff', '#ff00ff'],
    styles: [
      { id: 'chase', label: 'Colour chase', step: FX(10, 80, 1) },
      { id: 'stripes', label: 'Stripes', step: FX(37, 70, 1) },
      { id: 'showcase', label: 'Showcase', note: 'The bar plays its built-in effects one after another', step: FX(255, 70, 1) },
    ],
  },
  {
    id: 'daycycle', name: 'Day cycle', blurb: 'Follows the clock: blue mornings, white noon, golden evenings, lava nights.', base: '#ffffff',
    swatch: ['#78c4ff', '#ffffff', '#ffb030', '#ff3000'],
    styles: [
      { id: 'clock', label: 'Follow the clock', note: 'Updates every 2 minutes while the app is open', step: { ...Z((n, c) => dayPalette(c.hour, n), STATIC, 1, 1), refresh: 120 } },
    ],
  },
  {
    id: 'neon', name: 'Neon', blurb: 'Magenta and cyan blending slowly.', base: '#ff00ff',
    swatch: ['#ff00ff', '#8000ff', '#00e0ff'],
    styles: [
      { id: 'drift', label: 'Drift', step: Z(['#ff00ff', '#8000ff', '#00e0ff', '#ff00c0'], RUN, 22, 1, 1, '', 0) },
      { id: 'band', label: 'Band', step: S(10, '#ff00ff', '#00c8ff', 38, 1, 1) },
    ],
  },
  {
    id: 'rainbow', name: 'Rainbow', blurb: 'A smooth rainbow flowing along the bar.', base: '#ff0000',
    swatch: ['#ff0000', '#ffee00', '#00ff40', '#00c8ff', '#c000ff'],
    styles: [
      { id: 'flow', label: 'Flow', step: FX(1, 45, 1) },
      { id: 'bands', label: '7-colour bands', step: FX(10, 45, 1) },
    ],
  },
  {
    id: 'rain', name: 'Rain', blurb: 'Cool blue drops streaking and splashing.', base: '#0030a0',
    swatch: ['#000a30', '#2060ff', '#80b0ff'],
    styles: [
      { id: 'drizzle', label: 'Drizzle', step: Z(['#000a30', '#000a30', '#2060ff', '#80b0ff', '#000a30', '#000a30', '#000a30', '#1040c0', '#000a30'], RUN, 30, 1, 1, '', 0) },
    ],
  },
  {
    id: 'lava', name: 'Lava lamp', blurb: 'Big soft blobs of red, orange and magenta merging slowly.', base: '#ff2000',
    swatch: ['#ff0800', '#ff3800', '#e00070', '#300008'],
    styles: [
      { id: 'flow', label: 'Slow flow', step: Z(['#ff0800', '#ff3800', '#300008', '#e00070', '#ff1000', '#300008'], RUN, 8, 1, 1, '', 1) },
    ],
  },
  {
    id: 'stars', name: 'Starry night', blurb: 'Deep navy sky with twinkling stars and the odd shooting star.', base: '#000828',
    swatch: ['#000828', '#c8d2ff', '#ffd090'],
    styles: [
      { id: 'twinkle', label: 'Twinkle', step: Z(starRow, SPARKLE, 20, 1) },
    ],
  },
].map(d => {
  // Live style first (the default); the existing styles run on the bar by themselves.
  const onBar = d.styles.map(st => ({ ...st, note: st.note && !/by itself/.test(st.note) ? st.note : 'On bar (works with the app closed)' }));
  const liveNote = isFlow(d.id) ? 'Bar animates it smoothly; the app keeps it changing while open' : 'Streamed from this app — keep it open';
  const styles = hasLive(d.id) ? [{ id: 'live', label: 'Live', note: liveNote, live: true }, ...onBar] : onBar;
  return { ...d, styles, steps: [one(onBar[0].step)] };
});

/** Steps for a scene in a given style (default: the first). */
function stepsFor(def, style) {
  const st = def.styles.find(x => x.id === style && !x.live) || def.styles.find(x => !x.live);
  return [one(st.step)];
}
/** The style a mode actually plays (default = the scene's first style). */
export function styleOf(id, style) {
  const def = DEFS.find(s => s.id === id);
  if (!def) return null;
  return def.styles.find(x => x.id === style) || def.styles[0];
}
/** True when this scene + style is streamed from the app (live.js) rather than run by the bar. */
export const isLiveStyle = (id, style) => !!styleOf(id, style)?.live;

export const SCENES = DEFS.map(({ id, name, blurb, swatch, styles }) => ({ id, name, blurb, swatch, styles: styles.map(({ id: sid, label, note, live }) => ({ id: sid, label, note, live: !!live })) }));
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
    play(id, { speed: s, brightness: b, style } = {}) {
      const def = defById(id);
      if (!def) throw new Error(`Unknown scene ${id}`);
      api.stop();
      scene = { ...def, steps: stepsFor(def, style) };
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

/** The streamer's frame clock: the preview steps and holds at the same rate. */
export const LIVE_PREVIEW_FPS = 16;

/** Live style preview: the exact generator, smoothing and clock the streamer uses. */
function livePreview(id, n, speed, audio, params) {
  const gen = createLiveStream(id, { n, audio, p: resolveParams(id, params), speed });
  const frame = new Float32Array(n * 3);
  let last = NaN;
  return (t, out) => {
    const q = Math.floor(t * LIVE_PREVIEW_FPS) / LIVE_PREVIEW_FPS;
    if (q !== last) { last = q; gen(q, sceneClock(id, q, speed), frame); }
    out.set(frame);
  };
}

/** (t seconds, out Float32Array(n*3)) → void, linear 0..1 at full brightness. Deterministic. */
export function scenePreview(id, { n = 73, speed = 50, style, audio = null, params = null } = {}) {
  if (isLiveStyle(id, style)) return livePreview(id, n, speed, audio, params);
  const base = defById(id) || DEFS[0];
  const def = { ...base, steps: stepsFor(base, style) };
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
