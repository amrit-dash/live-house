// "Live" scenes: procedural animations rendered in the app and streamed to the bar frame by
// frame (59 packets, static mode). The bar applies streamed frames at only ~10 fps, so every
// design here is organic and slow-to-medium: noise fields, soft blobs, events that grow and
// fade over several frames. No fast single-LED motion.
//
// Each scene: create(seed, ctx) -> (t, out) where t = scene seconds (already scaled by the
// speed slider) and out = Float32Array(n*3), LINEAR 0..1 (= byte/255), LED 1 first (index
// space 0..n-1; the renderer and the static 59 send both use LED order, nothing mirrored).
// Generators are stateless in t (events come from hashed time slots), so they are
// deterministic per seed, never allocate per frame and cope with any frame rate or time jumps.
// The one exception is Party with a live mic, which reacts to audio.beats as it happens.

import { runSpeed } from './catalog.js';
import { resolveParams } from './sceneparams.js';

// ---------- hashing / noise ----------
const h32 = a => {
  a = Math.imul(a ^ (a >>> 16), 0x7feb352d);
  a = Math.imul(a ^ (a >>> 15), 0x846ca68b);
  return (a ^ (a >>> 16)) >>> 0;
};
/** Uniform [0,1) from (seed, integer k, channel j). */
const rand = (seed, k, j = 0) => h32((seed | 0) ^ h32(((k | 0) * 0x27d4eb2d + j * 0x165667b1) | 0)) / 4294967296;
const smooth = x => x * x * (3 - 2 * x);
const sat = x => (x < 0 ? 0 : x > 1 ? 1 : x);
const sstep = (a, b, x) => smooth(sat((x - a) / (b - a)));
const lerp = (a, b, t) => a + (b - a) * t;
/** 1D value noise in [0,1]. */
function vnoise(x, seed) {
  const i = Math.floor(x), f = smooth(x - i);
  return lerp(rand(seed, i, 7), rand(seed, i + 1, 7), f);
}
/** 2D value noise in [0,1] (x = along the bar, y = time). */
function vnoise2(x, y, seed) {
  const i = Math.floor(x), j = Math.floor(y), fx = smooth(x - i), fy = smooth(y - j);
  const r0 = j * 7919, r1 = (j + 1) * 7919;
  const a = rand(seed, i + r0, 11), b = rand(seed, i + 1 + r0, 11);
  const c = rand(seed, i + r1, 11), d = rand(seed, i + 1 + r1, 11);
  return lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
}
/** Two octaves, [0,1]. */
const fbm2 = (x, y, seed) => (vnoise2(x, y, seed) * 0.66 + vnoise2(x * 2.03 + 17.1, y * 1.97 + 5.3, seed + 1) * 0.34);

/**
 * Walk the events of one lane: each time slot of length `slot` holds an event with probability
 * p, starting at a random offset inside the slot. fn(age, k) is called for events younger than
 * maxDur (fn checks its own, possibly shorter, duration).
 */
function events(seed, lane, t, slot, p, maxDur, fn) {
  const k1 = Math.floor(t / slot), k0 = Math.floor((t - maxDur) / slot) - 1;
  for (let k = k0; k <= k1; k++) {
    if (rand(seed, k, lane * 37 + 1) >= p) continue;
    const age = t - (k + rand(seed, k, lane * 37 + 2) * 0.98) * slot;
    if (age >= 0 && age < maxDur) fn(age, k, lane);
  }
}
/** Event property j (0..) for slot k of a lane. */
const ev = (seed, lane, k, j) => rand(seed, k, lane * 37 + 3 + j);

// ---------- output helpers ----------
const add = (out, i, r, g, b) => { const o = i * 3; out[o] += r; out[o + 1] += g; out[o + 2] += b; };
function clampOut(out) { for (let o = 0; o < out.length; o++) { const v = out[o]; out[o] = v > 0 ? (v < 1 ? v : 1) : 0; } }
/** Piecewise-linear palette lookup: stops = Float32Array [x, r, g, b, x, r, g, b, ...]. */
function paletteInto(stops, x, out, i, k = 1) {
  const m = stops.length / 4;
  let j = 0;
  if (x <= stops[0]) j = 0;
  else if (x >= stops[(m - 1) * 4]) j = m - 2, x = stops[(m - 1) * 4];
  else while (j < m - 2 && x > stops[(j + 1) * 4]) j++;
  const a = j * 4, b = a + 4, w = sat((x - stops[a]) / (stops[b] - stops[a] || 1));
  const o = i * 3;
  out[o] += k * lerp(stops[a + 1], stops[b + 1], w);
  out[o + 1] += k * lerp(stops[a + 2], stops[b + 2], w);
  out[o + 2] += k * lerp(stops[a + 3], stops[b + 3], w);
}
const pal = list => new Float32Array(list.flat());
const rgb01 = c => [c[0] / 255, c[1] / 255, c[2] / 255];
/** User palette ([r,g,b] bytes, 2-5 stops, first = darkest) -> evenly spaced stops for paletteInto. */
const palCache = new WeakMap();
function palOf(colors) {
  let x = palCache.get(colors);
  if (!x) {
    const m = colors.length;
    x = pal(colors.map((c, i) => [m > 1 ? i / (m - 1) : 0, c[0] / 255, c[1] / 255, c[2] / 255]));
    palCache.set(colors, x);
  }
  return x;
}
/** Cyclic palette lookup (x wraps at 1, last stop blends back to the first), added into out. */
function cycInto(colors, x, out, i, k = 1) {
  const m = colors.length, f = (((x % 1) + 1) % 1) * m, a = Math.floor(f) % m, b = (a + 1) % m, w = smooth(f - Math.floor(f));
  const ca = colors[a], cb = colors[b], o = i * 3;
  out[o] += k * lerp(ca[0], cb[0], w) / 255; out[o + 1] += k * lerp(ca[1], cb[1], w) / 255; out[o + 2] += k * lerp(ca[2], cb[2], w) / 255;
}
/**
 * Contrast ("depth" 0-100, 50 = as designed): scales each LED by its own level^a, so above 50
 * dim parts get dimmer (deeper darks), below 50 they come up toward the highlights (even glow).
 */
export function applyDepth(out, depth = 50) {
  const a = ((+depth || 50) - 50) / 50 * 1.1;
  if (Math.abs(a) < 0.01) return out;
  for (let o = 0; o < out.length; o += 3) {
    const m = Math.max(out[o], out[o + 1], out[o + 2]);
    if (m <= 0) continue;
    const k = Math.min(1 / m, Math.pow(m, a));
    out[o] *= k; out[o + 1] *= k; out[o + 2] *= k;
  }
  return out;
}
/** HSV (h degrees) -> rgb added into out. Green trimmed a touch: it dominates on WS2812. */
function addHsv(out, i, h, s, v) {
  h = (((h % 360) + 360) % 360) / 60;
  const k = Math.floor(h), f = h - k, p = v * (1 - s), q = v * (1 - s * f), u = v * (1 - s * (1 - f));
  let r, g, b;
  switch (k) {
    case 0: r = v; g = u; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = u; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = u; g = p; b = v; break;
    default: r = v; g = p; b = q;
  }
  add(out, i, r, g * 0.8, b);
}

// ---------- day colours (shared with the on-bar Day cycle in scenes.js) ----------
const hexRgb = h => [0, 2, 4].map(i => parseInt(h.slice(1 + i, 3 + i), 16));
export const DAY_KEYS = [
  [0.0, '#ff2200'], [2.0, '#ff4a00'], [3.5, '#ffa000'], [4.5, '#c8e040'], [5.3, '#70e0b0'],
  [6.0, '#78c4ff'], [8.5, '#a8d8ff'], [10.5, '#dcefff'], [12.0, '#ffffff'], [14.5, '#fff3d6'],
  [16.5, '#ffe08a'], [18.5, '#ffb030'], [20.0, '#ff6a10'], [21.5, '#ff3000'], [24.0, '#ff2200'],
].map(([h, c]) => [h, hexRgb(c)]);
/** Colour (0..255 floats) for an hour of the day; writes into `into` when given. */
export function dayColor(hour, into = [0, 0, 0]) {
  hour = ((hour % 24) + 24) % 24;
  for (let i = 0; i < DAY_KEYS.length - 1; i++) {
    const [h0, c0] = DAY_KEYS[i], [h1, c1] = DAY_KEYS[i + 1];
    if (hour >= h0 && hour <= h1) {
      const w = smooth((hour - h0) / (h1 - h0));
      into[0] = lerp(c0[0], c1[0], w); into[1] = lerp(c0[1], c1[1], w); into[2] = lerp(c0[2], c1[2], w);
      return into;
    }
  }
  into[0] = DAY_KEYS[0][1][0]; into[1] = DAY_KEYS[0][1][1]; into[2] = DAY_KEYS[0][1][2];
  return into;
}

// ---------- scenes ----------
const FIRE = pal([
  [0.00, 0.05, 0.000, 0], [0.22, 0.30, 0.000, 0], [0.45, 0.80, 0.000, 0],
  [0.65, 1.00, 0.110, 0], [0.82, 1.00, 0.220, 0], [1.00, 1.00, 0.330, 0.02],
]);

function fire(seed, { n }) {
  const heat = new Float32Array(n);
  let T = 0;
  const tongue = (age, k, lane) => {
    const dur = 2.2 + 2 * ev(seed, lane, k, 0);
    if (age >= dur) return;
    const a = age / dur;
    const c = ev(seed, lane, k, 1) * (n - 1) + (ev(seed, lane, k, 2) - 0.5) * 2.4 * age;
    const peak = 0.5 + 0.45 * ev(seed, lane, k, 3), hwMax = 3 + 6 * ev(seed, lane, k, 4);
    const env = sstep(0, 0.25, a) * (1 - sstep(0.45, 1, a));
    const hw = 1.5 + (hwMax - 1.5) * sstep(0, 0.45, a);           // tongue licks outward
    const flick = 0.85 + 0.15 * vnoise(T * 1.6 + lane * 13.7 + k * 0.37, seed + 3);
    const lo = Math.max(0, Math.floor(c - hw * 1.3)), hi = Math.min(n - 1, Math.ceil(c + hw * 1.3));
    for (let i = lo; i <= hi; i++) {
      const rag = 0.85 + 0.3 * vnoise2(i * 0.35, T * 0.9, seed + 5);
      const d = Math.abs(i - c) / hw * rag;
      if (d < 1) { const p = 1 - d * d; heat[i] += env * peak * flick * p * p; }
    }
  };
  const spark = (age, k, lane) => {
    const dur = 1.4;
    if (age >= dur) return;
    const dir = ev(seed, lane, k, 0) < 0.5 ? -1 : 1;
    const c = ev(seed, lane, k, 1) * (n - 1) + dir * 1.5 * age;
    const e = sstep(0, 0.15, age) * Math.exp(-age / 0.45) * 0.8;
    for (let i = Math.max(0, Math.floor(c - 1)); i <= Math.min(n - 1, Math.ceil(c + 1)); i++) {
      const d = Math.abs(i - c);
      if (d < 1.5) heat[i] += 0.7 * e * (1 - d / 1.5);
    }
  };
  return (t, out) => {
    T = t;
    for (let i = 0; i < n; i++) {
      heat[i] = 0.17 + 0.14 * fbm2(i * 0.09, t * 0.25, seed);      // warm base glow
    }
    for (let lane = 0; lane < 4; lane++) events(seed, lane, t, 1.5 + lane * 0.23, 0.7, 4.3, tongue);
    events(seed, 9, t, 3.1, 0.5, 1.5, spark);
    out.fill(0);
    for (let i = 0; i < n; i++) paletteInto(FIRE, Math.min(1, heat[i]), out, i);
    clampOut(out);
  };
}

function candle(seed, { n, p }) {
  const MAXP = 6;
  const lvl = new Float32Array(MAXP), hw = new Float32Array(MAXP), cen = new Float32Array(MAXP);
  return (t, out) => {
    const P = Math.max(1, Math.min(MAXP, Math.round(p.flames))), fl = p.flicker / 100, gust = p.gusts / 100, wid = 0.55 + 0.9 * (p.width / 100);
    const P8 = palOf(p.colors);
    for (let j = 0; j < P; j++) {
      const pos = ((j + 0.5) / P) * (n - 1) + (rand(seed, j, 90) - 0.5) * (n / P) * 0.3;
      let g = 0;
      if (gust > 0) {
        events(seed, 20 + j, t, (14 - 11 * gust) + j * 1.7, 0.3 + 0.5 * gust, 2.2, age => {
          const a = age / 2.2, d = a < 0.12 ? smooth(a / 0.12) : 1 - smooth((a - 0.12) / 0.88);
          if (d > g) g = d;
        });
      }
      lvl[j] = (0.8 + 0.45 * fl * (vnoise(t * 0.55 + j * 9.1, seed) - 0.5) + 0.25 * fl * (vnoise(t * 1.8 + j * 4.3, seed + 1) - 0.5))
        * (1 - 0.5 * g) + g * 0.18 * (vnoise(t * 1.8 + j, seed + 2) - 0.5);
      hw[j] = (4.5 + 1.6 * vnoise(t * 0.35 + j * 3.3, seed + 4) - 1.5 * g) * wid * (n / 73) * (3 / Math.max(P, 2)) * 1.4;
      cen[j] = pos + 1.6 * fl * 2 * (vnoise(t * 0.4 + j * 7.7, seed + 6) - 0.5);
    }
    out.fill(0);
    for (let i = 0; i < n; i++) {
      let I = 0;
      for (let j = 0; j < P; j++) { const q = (i - cen[j]) / hw[j]; I += lvl[j] / (1 + q * q * 1.6); }
      paletteInto(P8, sat(I), out, i, Math.min(1, I) + 0.05);
    }
    clampOut(out);
  };
}

function ocean(seed, { n }) {
  const L = new Float32Array(n), R = new Float32Array(n);
  const wave = (age, k, lane) => {
    const dir = lane % 2 ? 1 : -1;
    const speed = 1.4 + 2.2 * ev(seed, lane, k, 0), W = 10 + 10 * ev(seed, lane, k, 1), amp = 0.5 + 0.4 * ev(seed, lane, k, 2);
    const travel = n + 3 * W, dur = travel / speed;
    if (age >= dur) return;
    const c = dir > 0 ? -1.5 * W + speed * age : n - 1 + 1.5 * W - speed * age;
    const acc = dir > 0 ? R : L;
    const lo = Math.max(0, Math.floor(c - 2.2 * W)), hi = Math.min(n - 1, Math.ceil(c + 2.2 * W));
    for (let i = lo; i <= hi; i++) {
      const u = (i - c) * dir;             // > 0 ahead of the crest
      const s = u > 0 ? u / (0.45 * W) : u / W;
      acc[i] += amp * Math.exp(-s * s);
    }
  };
  return (t, out) => {
    L.fill(0); R.fill(0);
    for (let lane = 0; lane < 3; lane++) events(seed, lane, t, 16 + lane * 3, 0.9, 120, wave);
    out.fill(0);
    for (let i = 0; i < n; i++) {
      const h = L[i] + R[i], depth = vnoise2(i * 0.09, t * 0.15, seed + 3);
      const shim = 0.92 + 0.08 * vnoise2(i * 0.15, t * 0.4, seed + 4);
      const a = sat(h * 0.85), b = sstep(0.7, 1.35, h);
      let r = 0, g = 0.05 + 0.03 * depth, bl = 0.16 + 0.08 * depth;  // deep trough
      r = lerp(r, 0, a); g = lerp(g, 0.3, a); bl = lerp(bl, 1, a);    // blue body
      r = lerp(r, 0.02, b); g = lerp(g, 0.72, b); bl = lerp(bl, 1, b); // cyan crest
      const foam = sstep(0.35, 0.8, Math.min(L[i], R[i])) * 0.8 + sstep(1.35, 1.9, h) * 0.6;
      add(out, i, (r + 0.6 * foam) * shim, (g + 0.5 * foam) * shim, (bl + 0.3 * foam) * shim);
    }
    clampOut(out);
  };
}

function aurora(seed, { n }) {
  return (t, out) => {
    out.fill(0);
    for (let i = 0; i < n; i++) {
      const A = fbm2(i * 0.045 + t * 0.03, t * 0.07, seed);
      const I = sstep(0.3, 0.7, A);
      const C = vnoise2(i * 0.03 - t * 0.02, t * 0.05 + 10, seed + 1);
      const tip = sstep(0.55, 0.85, vnoise2(i * 0.06 + 40, t * 0.06, seed + 2));
      const rip = 0.68 + 0.32 * vnoise2(i * 0.35 - t * 1.1, t * 0.35, seed + 3);
      const edge = 4 * I * (1 - I);
      const k = I * rip;
      // green -> teal body, violet edges and tips
      let r = 0, g = lerp(1, 0.75, C), b = lerp(0.28, 0.65, C);
      const v = sat(edge * 0.8 + tip * 0.65);
      r = lerp(r, 0.45, v); g = lerp(g, 0.0, v); b = lerp(b, 0.9, v);
      add(out, i, r * k, g * k, b * k + 0.055);
    }
    clampOut(out);
  };
}

const SKY = pal([
  [0.00, 1.00, 0.32, 0.00], [0.22, 1.00, 0.13, 0.00], [0.48, 0.92, 0.03, 0.22],
  [0.75, 0.55, 0.00, 0.50], [1.00, 0.25, 0.00, 0.45],
]);
function sunset(seed, { n, p }) {
  return (t, out) => {
    out.fill(0);
    const P8 = palOf(p.colors), glow = rgb01(p.colors[0]);
    const dr = p.drift / 100, sz = 0.4 + 1.2 * (p.sun / 100);
    const sun = (n - 1) * (0.5 + dr * 1.2 * (vnoise(t * 0.04, seed) - 0.5) + dr * 0.24 * Math.sin(t * 0.09));
    const breath = 0.86 + 0.14 * Math.sin(t * 0.5);
    const reach = n * (0.48 + 0.08 * Math.sin(t * 0.12 + 1)) * (0.7 + 0.3 * sz);
    for (let i = 0; i < n; i++) {
      const d = Math.abs(i - sun) / reach + 0.1 * (vnoise2(i * 0.05, t * 0.08, seed + 1) - 0.5);
      const haze = 0.7 + 0.3 * vnoise2(i * 0.12 + t * 0.45, t * 0.12, seed + 2);
      paletteInto(P8, sat(d), out, i, haze * breath);
      const s = (i - sun) / (5.5 * sz), g = Math.exp(-s * s) * (0.75 + 0.25 * breath);
      add(out, i, g * glow[0], g * glow[1], g * glow[2]);
    }
    clampOut(out);
  };
}

function forest(seed, { n }) {
  let OUT = null, T = 0;
  const spot = (age, k, lane) => {
    const dur = 7 + 7 * ev(seed, lane, k, 0);
    if (age >= dur) return;
    const v = (ev(seed, lane, k, 1) - 0.5) * 2.2, c = ev(seed, lane, k, 2) * (n - 1) + v * age;
    const hw = 1.5 + 2 * ev(seed, lane, k, 3);
    const e = sstep(0, 1.6, age) * (1 - sstep(dur - 1.8, dur, age)) * (0.55 + 0.3 * ev(seed, lane, k, 4)) * (0.8 + 0.2 * vnoise(T * 0.5 + k, seed + 8));
    for (let i = Math.max(0, Math.floor(c - 2 * hw)); i <= Math.min(n - 1, Math.ceil(c + 2 * hw)); i++) {
      const q = (i - c) / hw, w = e * Math.exp(-q * q);
      add(OUT, i, w * 0.95, w * 0.62, 0);
    }
  };
  const fly = (age, k, lane) => {
    const dur = 2.6 + 1.6 * ev(seed, lane, k, 0);
    if (age >= dur) return;
    const c = ev(seed, lane, k, 1) * (n - 1) + 1.8 * Math.sin(age * 0.9 + k);
    const a = age / dur, blink = Math.pow(Math.sin(Math.PI * a), 2) * (0.7 + 0.3 * Math.sin(age * 4.2));
    for (let i = Math.max(0, Math.floor(c - 2)); i <= Math.min(n - 1, Math.ceil(c + 2)); i++) {
      const q = (i - c) / 0.9, w = blink * Math.exp(-q * q);
      add(OUT, i, w * 0.65, w * 0.95, w * 0.05);
    }
  };
  return (t, out) => {
    OUT = out; T = t;
    out.fill(0);
    for (let i = 0; i < n; i++) {
      const leaf = fbm2(i * 0.11 + t * 0.04, t * 0.12, seed);
      const a = sat(leaf * 1.3 - 0.15);
      add(out, i, 0.06, lerp(0.08, 0.55, a), 0);
    }
    for (let lane = 0; lane < 3; lane++) events(seed, lane, t, 7 + lane * 1.3, 0.7, 15, spot);
    for (let lane = 4; lane < 7; lane++) events(seed, lane, t, 6 + lane, 0.45, 4.3, fly);
    clampOut(out);
  };
}

function storm(seed, { n, p }) {
  let OUT = null, P8 = null, boltC = [1, 1, 1];
  const bolt = (age, k, lane) => {
    if (age >= 1.6) return;
    const S = 0.25 + 0.75 * (p.strength / 100);
    const P = ev(seed, lane, k, 0) * (n - 1), W = 6 + 8 * ev(seed, lane, k, 1);
    const cnt = 1 + Math.floor(ev(seed, lane, k, 2) * 3);
    let off = 0, f = 0;
    for (let j = 0; j < cnt; j++) {
      const a = age - off;
      if (a >= 0) f = Math.max(f, (j === 0 ? 0.65 : 1) * (0.75 + 0.25 * ev(seed, lane, k, 5 + j)) * Math.exp(-a / 0.14));
      off += 0.13 + 0.2 * ev(seed, lane, k, 10 + j);
    }
    f *= S;
    const glow = Math.exp(-age / 0.6) * 0.18 * S;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(i - P + 3 * (ev(seed, lane, k, 3) - 0.5)) / W;
      const core = f * Math.exp(-d * d * 4), wide = (f * 0.45 + glow) * Math.exp(-d * d * 0.6);
      const v = core + wide * 0.4;
      add(OUT, i, boltC[0] * v, boltC[1] * v, boltC[2] * v);
    }
  };
  return (t, out) => {
    OUT = out;
    const cols = p.colors, last = cols[cols.length - 1];
    P8 = palOf(cols.length > 2 ? cols.slice(0, -1) : cols.slice(0, 1).concat([cols[0].map(v => v * 2.5)]));
    boltC = [last[0] / 255, last[1] / 255, last[2] / 255];
    const mv = 0.05 + 0.3 * (p.clouds / 100);
    out.fill(0);
    for (let i = 0; i < n; i++) {
      const d = sstep(0.25, 0.85, fbm2(i * 0.06 - t * mv, t * 0.06, seed));
      paletteInto(P8, d, out, i);
    }
    const L = p.lightning / 100;
    if (L > 0) {
      events(seed, 1, t, 9 - 7 * L, 0.25 + 0.4 * L, 1.6, bolt);
      events(seed, 2, t, 13 - 9 * L, 0.15 + 0.3 * L, 1.6, bolt);
    }
    clampOut(out);
  };
}

function rain(seed, { n, p }) {
  let OUT = null, cD = [0, 0.5, 1], cS = [0.3, 0.65, 1];
  const drop = (age, k, lane) => {
    const speed = 2.5 + 2 * ev(seed, lane, k, 0), travel = 3 + 3 * ev(seed, lane, k, 1);
    const T = travel / speed, dur = T + 0.9;
    if (age >= dur) return;
    const dir = ev(seed, lane, k, 2) < 0.5 ? -1 : 1, x0 = ev(seed, lane, k, 3) * (n - 1);
    const b = 0.5 + 0.35 * ev(seed, lane, k, 4) * (0.4 + 1.2 * p.variation / 100);
    const len = 1 + 5 * (p.length / 100);
    if (age < T) {
      const head = x0 + dir * speed * age, fin = sstep(0, 0.25, age);
      for (let i = Math.max(0, Math.floor(head - len - 1)); i <= Math.min(n - 1, Math.ceil(head + len + 1)); i++) {
        const u = (i - head) * dir;
        const w = u > 0 ? Math.max(0, 1 - u * 1.5) : Math.max(0, 1 + u / len);
        const v = b * fin * w * w;
        add(OUT, i, cD[0] * v, cD[1] * v, cD[2] * v);
      }
    } else {
      const a = age - T, end = x0 + dir * travel, hw = 1 + 2.5 * a, e = b * (0.55 + 0.25 * sstep(0, 0.12, a)) * Math.exp(-a / 0.35);
      for (let i = Math.max(0, Math.floor(end - 2 * hw)); i <= Math.min(n - 1, Math.ceil(end + 2 * hw)); i++) {
        const q = (i - end) / hw, v = e * Math.exp(-q * q);
        add(OUT, i, cS[0] * v, cS[1] * v, cS[2] * v);
      }
    }
  };
  return (t, out) => {
    OUT = out;
    const cols = p.colors, sky = cols[0];
    cD = rgb01(cols[Math.min(1, cols.length - 1)]); cS = rgb01(cols[cols.length - 1]);
    out.fill(0);
    for (let i = 0; i < n; i++) {
      const m = 0.8 + 0.4 * vnoise2(i * 0.08, t * 0.1, seed + 2);
      add(out, i, sky[0] / 255 * m, sky[1] / 255 * m, sky[2] / 255 * m);
    }
    const D = p.drops / 100, lanes = 1 + Math.round(6 * D);
    for (let lane = 0; lane < lanes; lane++) events(seed, lane, t, 1.7 + lane * 0.3, 0.3 + 0.5 * D, 4, drop);
    clampOut(out);
  };
}

// ---- emergency lights ----
// Flash tables: [start, end] in seconds within the pattern period, per colour. Every on/off
// lasts ≥ 0.3 s at rate 50: the bar sometimes holds a streamed frame ~330 ms, which would
// swallow a shorter flash and break the rhythm.
const POLICE = {
  single: { period: 1.6, a: [0, 0.4], b: [0.8, 1.2], w: [] },
  double: { period: 2.4, a: [0, 0.32, 0.5, 0.82], b: [1.2, 1.52, 1.7, 2.02], w: [] },
  white: { period: 2.0, a: [0, 0.6], b: [1.0, 1.6], w: [0.6, 0.95] },
};
const inFlash = (list, x) => {
  for (let i = 0; i < list.length; i += 2) if (x >= list[i] && x < list[i + 1]) return 1 - 0.25 * sat((x - list[i]) / (list[i + 1] - list[i]));
  return 0;
};
function police(seed, { n, p }) {
  const half = (n - 1) / 2, keys = Object.keys(POLICE);
  return (t, out) => {
    out.fill(0);
    const k = Math.pow(2, (p.rate - 50) / 40);              // rate 50 = as designed
    const tt = t * k, block = Math.floor(tt / 6);
    const pat = POLICE[p.pattern === 'mix' || !POLICE[p.pattern] ? keys[Math.floor(rand(seed, block, 3) * keys.length)] : p.pattern];
    const x = (tt - block * 6) % pat.period;
    const r = inFlash(pat.a, x), b = inFlash(pat.b, x), w = inFlash(pat.w, x);
    const tk = p.pattern === 'mix' && rand(seed, block, 4) < 0.25 ? inFlash([4.3, 4.65, 4.95, 5.3], tt - block * 6) : 0;
    const cols = p.colors, A = rgb01(cols[0]), B = rgb01(cols[Math.min(1, cols.length - 1)]), W = rgb01(cols.length > 2 ? cols[cols.length - 1] : [255, 255, 255]);
    for (let i = 0; i < n; i++) {
      let side;
      if (p.split === 'whole') side = -1;
      else if (p.split === 'thirds') side = i < n / 3 ? 0 : i >= (2 * n) / 3 ? 1 : 0.5;
      else side = sstep(-1.5, 1.5, i - half);
      const mod = p.split === 'whole' ? 1 : 0.78 + 0.22 * Math.cos(((i % 12) / 12) * Math.PI * 2);
      let ka, kb;
      if (side < 0) { ka = r; kb = b; } else if (side === 0.5) { ka = kb = 0; } else { ka = r * (1 - side); kb = b * side; }
      const kw = Math.max(w * (side === 0.5 || side < 0 ? 1 : Math.exp(-(((i - half) / 5) ** 2))), tk);
      for (let c = 0; c < 3; c++) out[i * 3 + c] = (A[c] * ka + B[c] * kb + W[c] * kw) * mod;
    }
    clampOut(out);
  };
}

function ambulance(seed, { n, p }) {
  const beacons = [{ at: 0.18, ph: 0 }, { at: 0.5, ph: Math.PI }, { at: 0.82, ph: Math.PI * 0.5 }];
  const base = 0.5 + 0.06 * rand(seed, 0, 5);
  return (t, out) => {
    out.fill(0);
    const rate = base * Math.pow(2, (p.rate - 50) / 40), wk = 0.5 + p.width / 100;
    const cols = p.colors;
    beacons.forEach((bc, j) => {
      const col = rgb01(cols[j % cols.length]);
      const phase = t * rate * Math.PI * 2 + bc.ph;
      const I = Math.pow(0.5 + 0.5 * Math.cos(phase), 2);
      const c = bc.at * (n - 1) + 5 * Math.sin(phase), wd = (3 + 8 * I) * wk;
      for (let i = 0; i < n; i++) {
        const q = (i - c) / wd, v = I * Math.exp(-q * q);
        add(out, i, col[0] * v, col[1] * v, col[2] * v);
      }
    });
    clampOut(out);
  };
}

function party(seed, { n, audio, p }) {
  const BEAT = 0.8;                      // 75 BPM at speed 50 (bar shows ~10 uneven fps)
  const V = new Float32Array(n), H = new Float32Array(n);   // strongest burst per LED (max blend keeps colours pure)
  const RING = 24;
  const ring = new Float64Array(RING * 4);   // live mic: [time, pos, palette x, strength]
  let ringN = 0, lastBeats = -1, lastT = -1;
  const burst = (age, c, x, s) => {
    if (age < 0 || age > 2.6) return;
    const sz = 0.5 + p.size / 100;
    const hw = (1.5 + 4.5 * sstep(0, 0.5, age)) * sz, e = s * Math.exp(-age / 0.7) * sstep(0, 0.05, age);
    for (let i = Math.max(0, Math.floor(c - 2 * hw)); i <= Math.min(n - 1, Math.ceil(c + 2 * hw)); i++) {
      const q = (i - c) / hw, v = e * Math.exp(-q * q);
      if (v > V[i]) { V[i] = v; H[i] = x; }
    }
  };
  return (t, out) => {
    V.fill(0);
    const live = p.react && audio && audio.state === 'live';
    const varK = p.variation / 100, per = 0.4 + 1.6 * (p.bursts / 100);
    let wash = 0;
    if (live) {
      const beats = audio.beats | 0, lvl = Math.min(1, audio.level || 0);
      if (lastBeats < 0 || t < lastT) lastBeats = beats;
      while (lastBeats < beats) {
        lastBeats++;
        const cnt = Math.max(1, Math.floor(per + rand(seed, lastBeats, 1)));
        for (let j = 0; j < cnt; j++) {
          const o = (ringN % RING) * 4;
          ring[o] = t; ring[o + 1] = rand(seed, lastBeats, 2 + j) * (n - 1);
          ring[o + 2] = lastBeats * 0.2 + varK * rand(seed, lastBeats, 6 + j); ring[o + 3] = 0.55 + 0.45 * Math.max(lvl, 0.4);
          ringN++;
        }
      }
      for (let j = 0; j < Math.min(ringN, RING); j++) { const o = j * 4; burst(t - ring[o], ring[o + 1], ring[o + 2], ring[o + 3]); }
      wash = lvl > 0.3 ? 0.08 * lvl : 0;
    } else {
      lastBeats = -1;
      const k1 = Math.floor(t / BEAT);
      for (let k = k1 - 4; k <= k1; k++) {
        const cnt = Math.max(1, Math.floor(per + rand(seed, k, 1)));
        for (let j = 0; j < cnt; j++) burst(t - k * BEAT, rand(seed, k, 2 + j) * (n - 1), k * 0.2 + varK * rand(seed, k, 6 + j), 0.8 + 0.2 * rand(seed, k, 9 + j));
      }
    }
    lastT = t;
    out.fill(0);
    for (let i = 0; i < n; i++) {
      if (wash > 0) cycInto(p.colors, t * 0.06 + i / n, out, i, wash * Math.max(0, 1 - V[i] * 5));
      if (V[i] > 0.003) cycInto(p.colors, H[i], out, i, V[i]);
    }
    clampOut(out);
  };
}

function neon(seed, { n, p }) {
  const F = new Float32Array(8);
  return (t, out) => {
    out.fill(0);
    const T = Math.max(2, Math.min(8, Math.round(p.tubes * n / 73))), gap = 2, fl = p.flicker / 100;
    const len = (n - (T - 1) * gap) / T;
    for (let j = 0; j < T; j++) F[j] = 1 - 0.12 * fl + 0.12 * fl * vnoise(t * 1.3 + j * 7.1, seed);
    if (fl > 0) {
      events(seed, 0, t, 7 - 5 * fl, 0.2 + 0.4 * fl, 1.1, (age, k) => {
        const j = Math.floor(ev(seed, 0, k, 0) * T), step = Math.floor(age / 0.13);
        const v = rand(seed, k * 31 + step, 50);
        F[j] *= v < 0.4 ? 0.12 + v : 0.85 + 0.15 * v;
      });
    }
    const cols = p.colors;
    for (let j = 0; j < T; j++) {
      const w = 0.5 + 0.5 * Math.sin(Math.PI * 2 * (t / 20 + j * 0.27 + rand(seed, j, 60) * 0.1));
      let m = sstep(0.38, 0.62, w);
      if (j % 2) m = 1 - m;
      const a = rgb01(cols[j % cols.length]), b = rgb01(cols[(j + 1) % cols.length]);
      const r = lerp(a[0], b[0], m), g = lerp(a[1], b[1], m), bl = lerp(a[2], b[2], m);
      const s = j * (len + gap), e = s + len;
      for (let i = Math.max(0, Math.floor(s - 1)); i <= Math.min(n - 1, Math.ceil(e)); i++) {
        const inside = i >= s && i < e - 0.001;
        const k = inside ? (i - s < 1 || e - i < 2 ? 0.7 : 1) : 0.06;
        add(out, i, r * k * F[j], g * k * F[j], bl * k * F[j]);
      }
    }
    clampOut(out);
  };
}

function rainbow(seed, { n }) {
  return (t, out) => {
    out.fill(0);
    const breath = 0.85 + 0.15 * Math.sin(t * 0.6);
    for (let i = 0; i < n; i++) {
      const wob = 25 * (vnoise(i * 0.04 + t * 0.05, seed) - 0.5);
      addHsv(out, i, (i / n) * 300 + t * 18 + wob, 1, breath * (0.92 + 0.08 * Math.sin(t * 0.6 + i * 0.08)));
    }
    clampOut(out);
  };
}

function daycycle(seed, { n, now, p }) {
  const a = [0, 0, 0], b = [0, 0, 0];
  return (t, out) => {
    const d = new Date(now());
    const hour = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
    dayColor(hour, a); dayColor(hour + 1.5, b);
    const lum = (a[0] + a[1] + a[2]) / 765, day = sstep(6, 8, hour) * (1 - sstep(18, 20, hour));
    out.fill(0);
    for (let i = 0; i < n; i++) {
      const x = i / (n - 1), w = smooth(0.5 + 0.5 * Math.sin((x - 0.5) * Math.PI));
      const r = lerp(a[0], b[0], w) / 255, g = lerp(a[1], b[1], w) / 255, bl = lerp(a[2], b[2], w) / 255;
      const cl = sstep(0.5, 0.82, fbm2(i * 0.06 - t * 0.15, t * 0.04, seed)) * Math.min(1.3, (p?.clouds ?? 50) / 50);
      const grey = 0.5 * lum;
      // day: clouds whiten/grey the sky; night: they darken it
      const R = lerp(r, lerp(r * 0.45, grey, day), cl * 0.75), G = lerp(g, lerp(g * 0.45, grey, day), cl * 0.75), B = lerp(bl, lerp(bl * 0.45, grey * 1.08, day), cl * 0.75);
      add(out, i, R, G, B);
    }
    clampOut(out);
  };
}

const LAVA = [[1, 0, 0], [1, 0.2, 0], [0.9, 0, 0.42], [1, 0.08, 0], [1, 0, 0.22]];
function lava(seed, { n }) {
  const B = 5;
  const w1 = new Float32Array(B), w2 = new Float32Array(B), w3 = new Float32Array(B), p1 = new Float32Array(B), p2 = new Float32Array(B), p3 = new Float32Array(B);
  const P = new Float32Array(B), Rr = new Float32Array(B);
  for (let j = 0; j < B; j++) {
    w1[j] = 0.05 + 0.07 * rand(seed, j, 1); w2[j] = 0.09 + 0.08 * rand(seed, j, 2); w3[j] = 0.07 + 0.08 * rand(seed, j, 3);
    p1[j] = rand(seed, j, 4) * 6.28; p2[j] = rand(seed, j, 5) * 6.28; p3[j] = rand(seed, j, 6) * 6.28;
  }
  return (t, out) => {
    for (let j = 0; j < B; j++) {
      P[j] = (n - 1) * (0.5 + 0.3 * Math.sin(t * w1[j] + p1[j]) + 0.17 * Math.sin(t * w2[j] + p2[j]));
      Rr[j] = (n / 73) * (3.5 + 3.5 * (0.5 + 0.5 * Math.sin(t * w3[j] + p3[j])));
    }
    out.fill(0);
    for (let i = 0; i < n; i++) {
      let F = 0, r = 0, g = 0, b = 0;
      for (let j = 0; j < B; j++) {
        const d = i - P[j], f = (Rr[j] * Rr[j]) / (d * d + Rr[j] * Rr[j] * 0.35);
        F += f; const c = LAVA[j]; r += c[0] * f; g += c[1] * f; b += c[2] * f;
      }
      const inside = sstep(0.9, 2.0, F), k = inside * (0.8 + 0.2 * sat(F / 4)) / (F || 1);
      add(out, i, 0.09 + r * k, g * k, b * k);
    }
    clampOut(out);
  };
}

const STAR_COLS = [[0.9, 0.9, 1], [0.6, 0.72, 1], [1, 0.8, 0.55], [0.85, 0.88, 1]];
function stars(seed, { n }) {
  const S = Math.max(3, Math.round(n / 5));
  const pos = new Int16Array(S), rate = new Float32Array(S), col = new Uint8Array(S);
  for (let j = 0; j < S; j++) {
    pos[j] = Math.min(n - 1, Math.floor((j + 0.15 + 0.7 * rand(seed, j, 1)) * n / S));
    rate[j] = 0.1 + 0.2 * rand(seed, j, 2); col[j] = Math.floor(rand(seed, j, 3) * STAR_COLS.length);
  }
  let OUT = null;
  const shoot = (age, k) => {
    const speed = 3.5 + 1.5 * ev(seed, 0, k, 0), travel = 14 + 10 * ev(seed, 0, k, 1), dur = travel / speed;
    if (age >= dur + 0.5) return;
    const dir = ev(seed, 0, k, 2) < 0.5 ? -1 : 1, x0 = ev(seed, 0, k, 3) * (n - 1);
    const head = x0 + dir * speed * Math.min(age, dur), env = sstep(0, 0.15, age) * (1 - sstep(dur - 0.2, dur + 0.5, age));
    const tail = 8;
    for (let i = Math.max(0, Math.floor(head - tail - 1)); i <= Math.min(n - 1, Math.ceil(head + tail + 1)); i++) {
      const u = (i - head) * dir;
      const w = u > 0 ? Math.max(0, 1 - u * 1.4) : Math.pow(Math.max(0, 1 + u / tail), 2);
      const v = env * w, white = u > -1.5 ? 1 : 0.35;
      add(OUT, i, v * lerp(0.45, 1, white), v * lerp(0.55, 1, white), v);
    }
  };
  return (t, out) => {
    OUT = out;
    out.fill(0);
    for (let i = 0; i < n; i++) {
      const m = vnoise2(i * 0.05, t * 0.03, seed + 4);
      add(out, i, 0, 0, 0.06 + 0.03 * m);
    }
    for (let j = 0; j < S; j++) {
      const b = 0.12 + 0.88 * Math.pow(vnoise(t * rate[j] + j * 17.3, seed + 5), 2.2), c = STAR_COLS[col[j]], i = pos[j];
      add(out, i, c[0] * b, c[1] * b, c[2] * b);
    }
    events(seed, 0, t, 9, 0.6, 4, shoot);
    clampOut(out);
  };
}

export const LIVE = {
  fire, candle, ocean, aurora, sunset, forest, storm, rain, police, ambulance, party, neon, rainbow,
  daycycle, lava, stars,
};
export const hasLive = id => Object.prototype.hasOwnProperty.call(LIVE, id);

/** Deterministic seed for a scene id (the app preview and the streamer use the same one). */
export function liveSeed(id) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Scene-clock multiplier for the speed slider (1-100, 50 = as designed): ×0.32 … ×3.2. */
export const speedK = s => Math.pow(2, (Math.max(1, Math.min(100, +s || 50)) - 50) / 30);

/**
 * Generator for a live scene. ctx: { n = 73, seed = liveSeed(id), audio = null, now = Date.now }.
 * Returns (t scene-seconds, out Float32Array(n*3)) => void.
 */
export function createLive(id, { n = 73, seed = liveSeed(id), audio = null, now = () => Date.now(), p = resolveParams(id) } = {}) {
  const make = LIVE[id];
  if (!make) throw new Error(`No live scene ${id}`);
  return make(seed >>> 0, { n, audio, now, p });
}

/**
 * Shared scene clocks: the app preview and the streamer read the same clock (real time =
 * performance.now()/1000, which both use), so the preview shows what is being sent. A speed
 * change re-anchors the clock so the scene continues smoothly instead of jumping.
 */
const clocks = new Map();
export function sceneClock(id, real, speed) {
  const k = speedK(speed);
  let c = clocks.get(id);
  if (!c) { c = { real, base: real * k, k }; clocks.set(id, c); }
  if (real < c.real) return real * k;              // someone asked about the past (still frames)
  if (k !== c.k) { c.base += (real - c.real) * c.k; c.real = real; c.k = k; }
  return c.base + (real - c.real) * k;
}

// ---------- flow scenes: the app paints, the bar animates ----------
// Streamed frames can never look smooth on this bar: it applies them unevenly (most ~100 ms
// apart, some held ~330 ms), and camera footage shows its own running mode (59 mode 2) steps
// the painted list one LED at a time on a perfectly regular clock instead. So the ambient
// scenes paint one seamless 73-LED texture (flame tongues, wave crests...) and let the bar
// scroll it. Every `change` seconds the app cross-fades to a gently varied texture over a
// few sends, each rotated to where the bar's scroll has got to, so the motion carries on
// without a visible restart. Twinkly (mode 6) does the same for stars. Like WLED/Twinkly
// "upload and let the controller play" rather than Hyperion-style host frame streaming.
//
// spec: mode (2 running, 6 twinkly), v50 = LEDs/s at speed 50 (scaled by speedK).
// paint(seed, n, e, out, p) adds linear RGB for texture epoch e (integer) with scene params p
// (sceneparams.js). Textures wrap seamlessly (index arithmetic mod n). Drift direction and the
// change period come from p.dir / p.change.
const cdist = (i, c, n) => { const d = Math.abs(((i - c) % n + n) % n); return Math.min(d, n - d); };
/** Seamless 1-D noise around the ring: sum of integer-frequency cosines, [0,1]. */
function ringNoise(seed, i, n, e, j, base = 1) {
  let v = 0, w = 0;
  for (let k = base; k < base + 4; k++) {
    const a = base / k, ph = 6.2832 * rand(seed, k, j) + 0.7 * (rand(seed, k + e * 13 + 1, j) - 0.5);   // epochs drift, not reshuffle
    v += a * Math.cos(6.2832 * k * i / n + ph); w += a;
  }
  return 0.5 + 0.5 * v / w;
}
/** Per-epoch variation: v(e) for item j. */
const vary = (seed, j, e, amt) => (rand(seed, j, 500 + e) - 0.5) * amt;
const V = p => (p.variation ?? 50) / 50;          // 0..2, 1 = as designed

function fireTex(seed, n, e, out, p) {
  const heat = new Float32Array(n), v = V(p);
  const ember = 0.03 + 0.3 * (p.embers / 100), hk = 0.2 + 0.8 * (p.heat / 100), sz = 0.45 + 1.1 * (p.size / 100);
  for (let i = 0; i < n; i++) heat[i] = ember * (0.6 + 0.8 * ringNoise(seed, i, n, e, 1));
  const T = Math.max(1, Math.round(p.flames * n / 73));
  for (let j = 0; j < T; j++) {
    const c = (j + 0.5 + 0.5 * v * (rand(seed, j, 1) - 0.5)) * n / T + vary(seed, j, e, 1.5 * v);
    const hw = (5 + 3.5 * v * rand(seed, j, 2)) * sz * Math.min(1.4, 5 / T * 1.1) + vary(seed, j + 50, e, 1.2);
    const peak = hk * (0.62 + 0.4 * v * (rand(seed, j, 3) - 0.5)) + vary(seed, j + 90, e, 0.16 * v);
    for (let i = 0; i < n; i++) {
      const d = cdist(i, c, n) / Math.max(1.5, hw);
      if (d < 1) { const q = 1 - d * d; heat[i] += peak * q * q; }
    }
    if (rand(seed, j, 4) < 0.5) {
      const c2 = c + (rand(seed, j, 5) < 0.5 ? -1 : 1) * (hw + 1), p2 = peak * 0.4, w2 = 3.2 * sz;
      for (let i = 0; i < n; i++) { const d = cdist(i, c2, n) / w2; if (d < 1) { const q = 1 - d * d; heat[i] += p2 * q * q; } }
    }
  }
  const P8 = palOf(p.colors);
  for (let i = 0; i < n; i++) paletteInto(P8, Math.min(1, heat[i]), out, i);
}

function oceanTex(seed, n, e, out, p) {
  const W = Math.max(1, Math.round(p.waves * n / 73)), v = V(p), lk = 0.5 + p.length / 100, foam = p.foam / 100;
  const h = new Float32Array(n);
  for (let j = 0; j < W; j++) {
    const c = (j + 0.5 * v * rand(seed, j, 1)) * n / W + vary(seed, j, e, 2 * v);
    const wd = (6 + 5 * rand(seed, j, 2)) * lk * Math.min(1.5, 4 / W), amp = 0.65 + 0.3 * v * rand(seed, j, 3) + vary(seed, j + 40, e, 0.2 * v);
    for (let i = 0; i < n; i++) {
      const u = (((i - c) % n) + n) % n, x = u > n / 2 ? u - n : u;     // signed ring distance
      const s = x > 0 ? x / (0.5 * wd) : x / wd;                         // steep front, long back
      h[i] += amp * Math.exp(-s * s);
    }
  }
  const P8 = palOf(p.colors);
  for (let i = 0; i < n; i++) {
    const depth = ringNoise(seed, i, n, e, 3), a = sat(h[i]), b = sstep(1.1 - 0.6 * foam, 1.25 - 0.4 * foam, h[i]) * (0.3 + foam);
    paletteInto(P8, sat(0.2 * depth + 0.55 * a + 0.35 * b), out, i);
  }
}

function auroraTex(seed, n, e, out, p) {
  const P8 = palOf(p.colors), cur = Math.max(1, Math.round(p.curtains)), sh = p.shimmer / 100, v = V(p);
  const bg = rgb01(p.colors[0]);
  for (let i = 0; i < n; i++) {
    const A = ringNoise(seed, i, n, e, 1, cur), C = ringNoise(seed, i, n, e, 2, cur), Vv = ringNoise(seed, i, n, e, 4, cur + 1);
    const I = 0.12 + 0.88 * sstep(0.2, 0.85, A), edge = 4 * I * (1 - I), tip = sat(edge * 0.7 * sh + sstep(0.6, 0.85, Vv) * 0.6 * sh);
    // body runs along the middle of the palette, edges/tips toward its last stop
    const x = 0.34 + 0.33 * C * Math.min(1, v) + (0.95 - 0.34) * tip;
    paletteInto(P8, Math.min(1, x), out, i, I);
    add(out, i, bg[0], bg[1], bg[2]);
  }
}

function rainbowTex(seed, n, e, out, p) {
  for (let i = 0; i < n; i++) cycInto(p.colors, (i / n) * Math.max(1, Math.round(p.bands)), out, i, 0.95);
}

function lavaTex(seed, n, e, out, p) {
  const bg = rgb01(p.colors[0]), v = V(p), sz = 0.5 + p.size / 100;
  for (let i = 0; i < n; i++) add(out, i, bg[0], bg[1], bg[2]);
  const B = Math.max(1, Math.round(p.blobs * n / 73)), blobs = p.colors.length > 1 ? p.colors.slice(1) : p.colors;
  for (let j = 0; j < B; j++) {
    const c = (j + 0.6 * v * rand(seed, j, 1)) * n / B + vary(seed, j, e, 2 * v);
    const hw = (4 + 3 * rand(seed, j, 2)) * sz * Math.min(1.4, 5 / B) + vary(seed, j + 30, e, 1.5 * v);
    const x = (j / blobs.length + v * 0.5 * rand(seed, j, 7)) % 1;
    const tmp = [0, 0, 0];
    cycInto(blobs, x, tmp, 0, 0.95);
    for (let i = 0; i < n; i++) {
      const d = cdist(i, c, n) / Math.max(2, hw * 1.3);
      if (d < 1) { const w = 0.5 + 0.5 * Math.cos(Math.PI * d); add(out, i, tmp[0] * w, tmp[1] * w, tmp[2] * w); }
    }
  }
}

function forestTex(seed, n, e, out, p) {
  const P8 = palOf(p.colors.length > 2 ? p.colors.slice(0, -1) : p.colors), sun = rgb01(p.colors[p.colors.length - 1]);
  const dens = 0.6 + 1.2 * (p.leaves / 100), v = V(p);
  for (let i = 0; i < n; i++) {
    const a = sat(ringNoise(seed, i, n, e, 1, Math.max(1, Math.round(dens * 1.5))) * 1.4 - 0.2);
    paletteInto(P8, a, out, i);
  }
  const S = Math.round(p.beams * n / 73);
  for (let j = 0; j < S; j++) {
    const c = (j + 0.5 * v * rand(seed, j, 3)) * n / Math.max(1, S) + vary(seed, j, e, 3 * v), hw = 3 + 1.5 * rand(seed, j, 4);
    for (let i = 0; i < n; i++) { const q = cdist(i, c, n) / hw, w = 0.75 * Math.exp(-q * q); add(out, i, sun[0] * w, sun[1] * w, sun[2] * w); }
  }
}

function starsTex(seed, n, e, out, p) {
  const bg = rgb01(p.colors[0]), starCols = p.colors.length > 1 ? p.colors.slice(1) : [[255, 255, 255]], v = V(p);
  for (let i = 0; i < n; i++) { const m = 0.7 + 0.6 * ringNoise(seed, i, n, e, 1); add(out, i, bg[0] * m, bg[1] * m, bg[2] * m); }
  const S = Math.max(2, Math.round(n * (0.06 + 0.3 * p.density / 100)));
  for (let j = 0; j < S; j++) {
    const i = Math.min(n - 1, Math.floor((j + 0.15 + 0.7 * rand(seed, j, 1)) * n / S));
    const c = rgb01(starCols[Math.floor(rand(seed, j, 3) * starCols.length)]), b = 1 - 0.65 * Math.min(1, v * 0.6) * rand(seed, j, 2 + e * 7);
    out[i * 3] = c[0] * b; out[i * 3 + 1] = c[1] * b; out[i * 3 + 2] = c[2] * b;
  }
}

export const FLOW = {
  fire: { mode: 2, v50: 6, paint: fireTex },
  ocean: { mode: 2, v50: 5.5, paint: oceanTex },
  aurora: { mode: 2, v50: 3.3, paint: auroraTex },
  rainbow: { mode: 2, v50: 6, paint: rainbowTex },
  lava: { mode: 2, v50: 3.3, paint: lavaTex },
  forest: { mode: 2, v50: 3.3, paint: forestTex },
  stars: { mode: 6, v50: 0, paint: starsTex },
};
export const isFlow = id => Object.prototype.hasOwnProperty.call(FLOW, id);
/** Seconds over which a flow texture evolves into its next variation (p.change). */
export const flowPeriod = (id, p) => Math.max(4, +(p?.change) || 20);

// ---- motion scripts ----
// A flow scene's motion is a repeating script of segments { dir: +1 toward LED N / -1 / 0,
// byte: 59 speed byte, steps: whole LEDs } (or { dir: 0, hold: s } for twinkly). Each segment
// is one 59 send; the texture is rotated to where the previous segments left it, and a segment
// lasts (steps + 0.5) / v so the bar has made exactly `steps` steps when the next send lands
// (±half a step of timing slack). Speed bytes come only from the measured table, so the step
// counts are right. Sway = there and back with a slower last step at each end (eases the turn);
// tide = roll in fast, wash back slower; one-way = classic scroll in 4 s chunks.
const RUN_BYTES = [1, 25, 30, 50, 75, 80, 100];
function pickByte(v) {
  let best = 50, err = Infinity;
  for (const b of RUN_BYTES) { const e = Math.abs(Math.log(runSpeed(b) / v)); if (e < err) { err = e; best = b; } }
  return best;
}
// Random director (motion 'random'): every cycle draws one move - a long run one way, a run
// back, a short sway, a slow drift or a pause (static hold) - with random length, speed and
// direction, eased in and out with slow-byte steps, and never the same move twice in a row.
const MOVES = ['run', 'back', 'sway', 'drift', 'pause'];
const MOVE_W = [0.32, 0.2, 0.16, 0.2, 0.12];
function moveOf(seed, c, prevType = null) {
  for (let k = 0; k < 4; k++) {
    let u = rand(seed, c * 7 + k, 61), i = 0;
    while (i < MOVES.length - 1 && u >= MOVE_W[i]) { u -= MOVE_W[i]; i++; }
    if (MOVES[i] !== prevType) return MOVES[i];
  }
  return prevType === 'drift' ? 'run' : 'drift';
}
const sendCap = 0.45;   // s: segments (live.js segmentsInto) move between sends, so send at least this often
/** Split a segment into sends of at most sendCap seconds (whole steps each). */
function chunk(list) {
  const out = [];
  for (const g of list) {
    if (!g.steps) {
      const parts = Math.max(1, Math.ceil(g.hold / sendCap));
      for (let k = 0; k < parts; k++) out.push({ ...g, hold: g.hold / parts });
      continue;
    }
    const per = Math.max(1, Math.floor(sendCap * runSpeed(g.byte) - 0.5));
    for (let left = g.steps; left > 0; left -= per) out.push({ ...g, steps: Math.min(per, left) });
  }
  return out;
}
export function flowCycle(id, p, speed = 50, c = 0, seed = liveSeed(id)) {
  const f = FLOW[id];
  if (f.mode !== 2) return chunk([{ dir: 0, byte: Math.round(5 + 0.75 * (p?.twinkle ?? 40)), steps: 0, hold: 4 }]);
  const v = f.v50 * speedK(speed), fast = pickByte(v), slow = pickByte(v / 2.2), crawl = pickByte(v / 4);
  const motion = p?.motion || 'random';
  if (motion === 'up' || motion === 'down') {
    const dir = motion === 'up' ? 1 : -1;
    return chunk([{ dir, byte: fast, steps: Math.max(2, Math.round(runSpeed(fast) * 4)) }]);
  }
  if (motion === 'still') return chunk([{ dir: 0, still: true, byte: 0, steps: 0, hold: 4 }]);
  if (motion === 'tide') {
    const inn = Math.max(3, Math.round(runSpeed(fast) * (2.2 + 1.6 * rand(seed, c, 41))));
    const back = Math.max(1, Math.round(inn * (0.45 + 0.25 * rand(seed, c, 42))));
    const d = (p?.dir ? -1 : 1);
    return chunk([{ dir: d, byte: fast, steps: inn - 1 }, { dir: d, byte: slow, steps: 1 }, { dir: -d, byte: slow, steps: back }]);
  }
  const amt = (p?.sway ?? 45) / 100;
  const swing = (d, A) => (A >= 3 ? [{ dir: d, byte: fast, steps: A - 1 }, { dir: d, byte: slow, steps: 1 }] : [{ dir: d, byte: slow, steps: A }]);
  if (motion === 'sway') {
    const A = Math.max(1, Math.round((1 + 7 * amt) * (0.75 + 0.5 * rand(seed, c, 43))));
    const d0 = c % 2 ? -1 : 1;
    return chunk([...swing(d0, A), ...swing(-d0, A)]);
  }
  // random director
  const R = 0.3 + 1.4 * ((p?.randomness ?? 60) / 100);         // spread of lengths
  const r = j => rand(seed, c, 70 + j);
  const prev = c > 0 ? moveOf(seed, c - 1) : null, type = moveOf(seed, c, prev);
  const d = r(1) < 0.5 ? -1 : 1;
  const ease = (dir, byte, steps) => (steps >= 4
    ? [{ dir, byte: slow, steps: 1 }, { dir, byte, steps: steps - 2 }, { dir, byte: slow, steps: 1 }]
    : [{ dir, byte: slow, steps }]);
  switch (type) {
    case 'run': {
      const by = r(2) < 0.35 ? pickByte(v * 1.8) : fast;
      return chunk(ease(d, by, Math.max(4, Math.round(runSpeed(by) * (1.5 + 3 * R * r(3))))));
    }
    case 'back':
      return chunk(ease(-d, slow, Math.max(2, Math.round(runSpeed(slow) * (1 + 2 * R * r(3))))));
    case 'sway': {
      const A = Math.max(2, Math.round(2 + 4 * amt * (0.6 + 0.8 * r(4))));
      const out = [];
      for (let k = 0; k < 1 + Math.floor(r(5) * 2); k++) out.push(...swing(k % 2 ? -d : d, A), ...swing(k % 2 ? d : -d, A));
      return chunk(out);
    }
    case 'drift':
      return chunk([{ dir: d, byte: crawl, steps: Math.max(1, Math.round(runSpeed(crawl) * (1.5 + 2.5 * R * r(6)))) }]);
    default:
      return chunk([{ dir: 0, still: true, byte: 0, steps: 0, hold: 0.8 + 2.2 * R * r(7) }]);
  }
}
/** Segment length in seconds. */
export const segSeconds = seg => (seg.steps ? (seg.steps + 0.5) / runSpeed(seg.byte) : seg.hold || 4);

// ---- travelling segments ----
// Colour segments (tongues, crests, comets) that spawn at random spots, travel their own way
// at their own speed relative to the scrolling texture, grow and fade, and pass through each
// other (per-channel max). They are baked into every send, which happens at least every
// sendCap s, so a segment moves at most ~0.5 LED between sends; soft raised-cosine edges at
// least 4 LEDs wide keep that a small change. p.segments lanes, p.spawn rate, p.segSpeed
// (max LEDs/s relative), p.segLength (half-width), colours from the top half of the palette.
export function segmentsInto(seed, n, t, p, out) {
  const lanes = Math.round(p?.segments ?? 0);
  if (!lanes) return out;
  const cyc = p.cyclic, P8 = cyc ? null : palOf(p.colors);
  const slot = 9 - 7 * ((p.spawn ?? 40) / 100), vmax = 0.25 + 1.0 * ((p.segSpeed ?? 40) / 100), L = 4 + 8 * ((p.segLength ?? 40) / 100);
  const tmp = [0, 0, 0];
  for (let lane = 0; lane < lanes; lane++) {
    events(seed + 991, lane, t, slot, 0.75, 12, (age, k) => {
      const life = 5 + 6 * ev(seed + 991, lane, k, 0);
      if (age >= life) return;
      const dir = ev(seed + 991, lane, k, 1) < 0.5 ? -1 : 1, sp = vmax * (0.35 + 0.65 * ev(seed + 991, lane, k, 2));
      const c = ev(seed + 991, lane, k, 3) * n + dir * sp * age;
      const hw = L * (0.75 + 0.5 * ev(seed + 991, lane, k, 4)) * (0.55 + 0.45 * sstep(0, 1.5, age));
      const env = sstep(0, 1.6, age) * (1 - sstep(life - 2, life, age)) * (0.6 + 0.4 * ev(seed + 991, lane, k, 5));
      const x = 0.55 + 0.45 * ev(seed + 991, lane, k, 6);
      tmp[0] = tmp[1] = tmp[2] = 0;
      if (cyc) cycInto(p.colors, ev(seed + 991, lane, k, 6), tmp, 0); else paletteInto(P8, x, tmp, 0);
      for (let i = 0; i < n; i++) {
        const dd = cdist(i, c, n) / hw;
        if (dd >= 1) continue;
        const w = env * (0.5 + 0.5 * Math.cos(Math.PI * dd));
        const o = i * 3;
        out[o] = Math.max(out[o], tmp[0] * w); out[o + 1] = Math.max(out[o + 1], tmp[1] * w); out[o + 2] = Math.max(out[o + 2], tmp[2] * w);
      }
    });
  }
  return out;
}

/**
 * Texture for epoch position x (real): integer x = that epoch's texture; the fractional part
 * cross-fades to the next one. p = resolved scene params.
 */
export function flowTexture(id, x, { n = 73, seed = liveSeed(id), p = resolveParams(id), t = null } = {}, out = new Float32Array(n * 3)) {
  const f = FLOW[id], e = Math.floor(x), a = new Float32Array(n * 3);
  out.fill(0);
  f.paint(seed >>> 0, n, e, out, p);
  const w = x - e;
  if (w > 0) {
    f.paint(seed >>> 0, n, e + 1, a, p);
    for (let o = 0; o < out.length; o++) out[o] = lerp(out[o], a[o], smooth(w));
  }
  if (t != null && FLOW[id].mode === 2) segmentsInto(seed >>> 0, n, t, { ...p, cyclic: id === 'rainbow' }, out);
  // same 1-2-1 blur as streamed scenes (around the ring; not for single-LED stars), then contrast
  // two passes (≈ 1-4-6-4-1): every scroll step then changes each LED only a little
  if (f.mode === 2) for (let pass = 0; pass < 2; pass++) {
    for (let c = 0; c < 3; c++) {
      const first = out[c], lastV = out[(n - 1) * 3 + c];
      let prev = lastV;
      for (let i = 0; i < n; i++) {
        const o = i * 3 + c, cur = out[o], next = i < n - 1 ? out[o + 3] : first;
        out[o] = (prev + 2 * cur + next) / 4;
        prev = cur;
      }
    }
  }
  clampOut(out);
  applyDepth(out, p?.depth);
  return out;
}

/** Rotate a texture (LED order) by pos LEDs in the bar's running direction. */
export function flowRotate(tex, pos, dir, n, out) {
  for (let i = 0; i < n; i++) {
    const src = ((((dir ? i + pos : i - pos) % n) + n) % n) * 3;
    out[i * 3] = tex[src]; out[i * 3 + 1] = tex[src + 1]; out[i * 3 + 2] = tex[src + 2];
  }
  return out;
}

// ---------- frame pipeline (streamer and preview share it) ----------
// The bar applies streamed frames unevenly: camera footage of a 59 walk shows it showing most
// frames ~100-150 ms apart but now and then holding one for ~330 ms and skipping ahead. Any
// fast change therefore reads as a stutter. So every channel is filtered in perceived
// lightness (cube root of light output, like CIE L*), where equal steps look equal:
//   blur  - 1-2-1 spatial blur (soft scenes): no hard single-LED edges
//   up/down - EMA time constants (s) for rising / falling lightness; 0 = crisp (flashes)
//   slew  - max lightness change per second (0..1); a 330 ms hold then jumps at most slew/3
// Ambient scenes are tuned so a held-then-skipped frame changes no LED by more than ~5%
// lightness (see capture/analysis/live_sim/jank.mjs). A channel below the dim floor is off
// (WS2812 steps coarsely under a few /255), with hysteresis so it doesn't flicker across it.
export const POST = {
  fire: { blur: 1, up: 0.5, down: 0.7, slew: 0.13 },
  candle: { blur: 1, up: 0.5, down: 0.6, slew: 0.15 },
  ocean: { blur: 1, up: 0.4, down: 0.5, slew: 0.18 },
  aurora: { blur: 1, up: 0.7, down: 0.7, slew: 0.1 },
  sunset: { blur: 1, up: 0.6, down: 0.6, slew: 0.12 },
  forest: { blur: 1, up: 0.5, down: 0.6, slew: 0.15 },
  storm: { blur: 1, up: 0, down: 0.35, slew: 0 },
  rain: { blur: 1, up: 0.3, down: 0.5, slew: 0.2 },
  police: { blur: 1, up: 0, down: 0.12, slew: 0 },
  ambulance: { blur: 1, up: 0.15, down: 0.2, slew: 0 },
  party: { blur: 1, up: 0, down: 0.3, slew: 0 },
  neon: { blur: 0, up: 0, down: 0.15, slew: 0 },
  rainbow: { blur: 1, up: 0.5, down: 0.5, slew: 0.12 },
  daycycle: { blur: 1, up: 1, down: 1, slew: 0.1 },
  lava: { blur: 1, up: 0.6, down: 0.6, slew: 0.12 },
  stars: { blur: 0, up: 0.3, down: 0.5, slew: 0.3 },
};
/**
 * Whole-bar glow: one colour for every LED (the frame's mean hue, at a level between its mean
 * and its brightest LED). The driver sends uniform frames as the bar's own 36 colour fade.
 */
function wholeBar(raw, n) {
  let r = 0, g = 0, b = 0, peak = 0;
  for (let i = 0; i < n; i++) { const o = i * 3; r += raw[o]; g += raw[o + 1]; b += raw[o + 2]; peak = Math.max(peak, raw[o], raw[o + 1], raw[o + 2]); }
  r /= n; g /= n; b /= n;
  const m = Math.max(r, g, b);
  const k = m > 0 ? (0.55 * peak + 0.45 * m) / m : 0;
  for (let i = 0; i < n; i++) { const o = i * 3; raw[o] = Math.min(1, r * k); raw[o + 1] = Math.min(1, g * k); raw[o + 2] = Math.min(1, b * k); }
}
export const DIM_FLOOR = 3 / 255;
const DIM_OFF = 1.5 / 255;
const L = v => Math.cbrt(v > 0 ? v : 0), unL = l => l * l * l;

/**
 * Smoothed generator: (tReal seconds, tScene seconds, out) => void. tReal drives the filters
 * (they are about how the bar shows change, independent of the speed slider).
 */
export function createLiveStream(id, opts = {}) {
  opts = { ...opts, p: opts.p || resolveParams(id) };   // p is read live: mutate it to change settings
  if (isFlow(id)) return createFlowPreview(id, opts);
  const n = opts.n ?? 73, gen = createLive(id, opts), cfg = POST[id] || POST.fire, p = opts.p;
  const raw = new Float32Array(n * 3), sm = new Float32Array(n * 3), lit = new Uint8Array(n * 3);
  let last = NaN;
  return (tReal, tScene, out) => {
    gen(tScene, raw);
    applyDepth(raw, p.depth);
    if (p.whole) wholeBar(raw, n);
    if (cfg.blur) {
      for (let c = 0; c < 3; c++) {
        let prev = raw[c];
        for (let i = 0; i < n; i++) {
          const o = i * 3 + c, cur = raw[o], next = i < n - 1 ? raw[o + 3] : cur;
          raw[o] = (prev + 2 * cur + next) / 4;
          prev = cur;
        }
      }
    }
    let dt = tReal - last;
    const first = !(dt >= 0 && dt < 2);
    last = tReal;
    const aUp = cfg.up > 0 ? 1 - Math.exp(-dt / cfg.up) : 1, aDn = cfg.down > 0 ? 1 - Math.exp(-dt / cfg.down) : 1;
    const lim = cfg.slew > 0 ? cfg.slew * dt : Infinity;
    for (let o = 0; o < sm.length; o++) {
      const target = L(raw[o]);
      let v;
      if (first) v = target;
      else {
        const p = sm[o];
        v = p + (target - p) * (target > p ? aUp : aDn);
        const d = v - p;
        if (cfg.slew > 0 && !(cfg.up === 0 && d > 0)) { if (d > lim) v = p + lim; else if (d < -lim) v = p - lim; }
      }
      sm[o] = v;
      const lin = unL(v);
      // dim floor with hysteresis
      if (lin >= DIM_FLOOR) { lit[o] = 1; out[o] = lin; }
      else if (lin < DIM_OFF) { lit[o] = 0; out[o] = 0; }
      else out[o] = lit[o] ? DIM_FLOOR : 0;
    }
  };
}

/**
 * Linear frame -> bytes at brightness b (1-100): × (b/100)^2.2, lit channels ≥ 1, and ±1
 * hysteresis against the previous frame's bytes so values sitting on a rounding edge don't
 * oscillate. out/prev: Uint8Array(n*3); prev may be null (first frame).
 */
export function quantize(frame, b, out, prev = null) {
  const k = Math.pow(Math.max(1, Math.min(100, b)) / 100, 2.2);
  for (let o = 0; o < frame.length; o++) {
    const v = frame[o] * 255 * k;
    let q = v < 0.5 ? 0 : Math.max(1, Math.min(255, Math.round(v)));
    if (prev && q !== prev[o] && Math.abs(v - prev[o]) < 0.75) q = prev[o];
    out[o] = q;
  }
  return out;
}

/**
 * What the bar shows for a flow scene (preview): the texture stepped whole LEDs at the
 * running speed (tScene already carries the speed slider), twinkly blanking for mode 6.
 */
function createFlowPreview(id, opts = {}) {
  const n = opts.n ?? 73, f = FLOW[id], seed = opts.seed ?? liveSeed(id), tex = new Float32Array(n * 3), p = opts.p, speed = opts.speed ?? 50;
  let lastP = '', st = null, painted = '';
  return (tReal, tScene, out) => {
    const key = JSON.stringify(p) + speed;
    if (!st || tReal < st.t0 || key !== lastP) { st = { t0: tReal, c: 0, segs: flowCycle(id, p, speed, 0, seed), i: 0, pos: 0 }; lastP = key; painted = ''; }
    // walk the same script the bar runs
    for (let guard = 0; guard < 500; guard++) {
      const seg = st.segs[st.i], d = segSeconds(seg);
      if (tReal < st.t0 + d) break;
      st.pos += seg.dir * seg.steps; st.t0 += d;
      if (++st.i >= st.segs.length) { st.i = 0; st.segs = flowCycle(id, p, speed, ++st.c, seed); }
    }
    const seg = st.segs[st.i];
    // repaint once per send, as the bar gets it: texture evolution + segments at the send time
    const sendKey = `${st.c}:${st.i}`;
    if (sendKey !== painted) { flowTexture(id, st.t0 / flowPeriod(id, p), { n, seed, p, t: st.t0 }, tex); painted = sendKey; }
    if (f.mode === 2) {
      const done = seg.steps ? Math.min(seg.steps, Math.floor(runSpeed(seg.byte) * (tReal - st.t0))) : 0;
      flowRotate(tex, st.pos + seg.dir * done, 0, n, out);
    } else {
      out.set(tex);
      const tick = Math.floor(tReal / zoneTickS(seg.byte));
      for (let i = 0; i < n; i++) if (rand(seed, tick * 131 + i, 77) < 0.15) out[i * 3] = out[i * 3 + 1] = out[i * 3 + 2] = 0;
    }
  };
}

/** Twinkly blanking tick in seconds for a 59 speed byte (catalog.zoneTick, inlined to avoid data deps). */
const zoneTickS = speed => (3.4 + (2.6 - 3.4) * Math.min(1, Math.max(0, (speed - 30) / 50))) / runSpeed(speed);
