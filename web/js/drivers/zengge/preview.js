// Procedural previews of what the bar shows for a mode. makeSource(mode) returns a
// (t seconds, out Float32Array(n*3)) => void closure that writes LINEAR light 0..1 at full
// brightness, LED 1 first. Closures allocate nothing per frame.
//
// Built-in effects are approximations by family (see catalog.js), shaped after camera
// recordings at speed 50 and time-scaled with the measured speed table. Effects cycle
// R,G,B,Y,M,C,W per pass; the real colour order beyond the first pass is unknown.
import { MUSIC, runSpeed, strobePeriod, effectSpeedScale } from './catalog.js';
import { scenePreview } from './scenes.js';

// ---------- colours ----------
// Indices 0-6 cycle (R,G,B,Y,M,C,W). K = black, W = white: fixed, never cycled.
const K = -1, W = -2;
const C7 = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
const rgbOf = c => c === K ? [0, 0, 0] : c === W ? [1, 1, 1] : Array.isArray(c) ? c : C7[((c % 7) + 7) % 7];

/** Build a flat colour sequence. Each entry: index (cycled by +pass), K, W or [r,g,b]. */
function seq(...steps) {
  const a = new Float32Array(steps.length * 3);
  steps.forEach((s, i) => a.set(rgbOf(s), i * 3));
  return a;
}
/** Alternating fg / bg passes cycled through the seven colours: fg0 bg0 fg1 bg1 ... */
function altSeq(fg, bg) {
  const s = [];
  for (let k = 0; k < 7; k++) { s.push(fg < 0 ? fg : fg + k); s.push(bg < 0 ? bg : bg + k); }
  return seq(...s);
}
/** fg cycling each pass. */
const cycSeq = (c, step = 1) => seq(...Array.from({ length: 7 }, (_, k) => c < 0 ? c : c + k * step));

export function hsvInto(out, o, h, s, v) {
  h = (((h % 360) + 360) % 360) / 60;
  const c = v * s, x = c * (1 - Math.abs((h % 2) - 1)), m = v - c;
  let r, g, b;
  if (h < 1) { r = c; g = x; b = 0; } else if (h < 2) { r = x; g = c; b = 0; } else if (h < 3) { r = 0; g = c; b = x; }
  else if (h < 4) { r = 0; g = x; b = c; } else if (h < 5) { r = x; g = 0; b = c; } else { r = c; g = 0; b = x; }
  out[o] = r + m; out[o + 1] = g + m; out[o + 2] = b + m;
}

const clamp01 = x => x < 0 ? 0 : x > 1 ? 1 : x;
const mod = (a, m) => ((a % m) + m) % m;
const hash = x => { const s = Math.sin(x * 12.9898 + 78.233) * 43758.5453; return s - Math.floor(s); };

/** out[i] = mix(seqA[ka], seqB[kb], w) */
function mixInto(out, o, A, ka, B, kb, w) {
  const a = (ka % (A.length / 3)) * 3, b = (kb % (B.length / 3)) * 3, u = 1 - w;
  out[o] = A[a] * u + B[b] * w; out[o + 1] = A[a + 1] * u + B[b + 1] * w; out[o + 2] = A[a + 2] * u + B[b + 2] * w;
}
const fill = (out, r, g, b) => { for (let o = 0; o < out.length; o += 3) { out[o] = r; out[o + 1] = g; out[o + 2] = b; } };

// ---------- effect families ----------
// Rates are at speed 50, read off the camera sheets (LEDs/s unless noted).

function rainbow(n, sc, { lambda, rate, steps = 0 }) {
  return (t, out) => {
    const shift = t * rate * sc;
    for (let i = 0; i < n; i++) {
      let x = mod((i + shift) / lambda, 1);              // pattern drifts toward LED 1 (as recorded)
      if (steps) { const f = x * steps, k = Math.floor(f), e = f - k; x = (k + (e < 0.7 ? 0 : (e - 0.7) / 0.3)) / steps; }
      hsvInto(out, i * 3, x * 360, 1, 1);
    }
  };
}

/** Generic mover: `count` blocks of `width` LEDs (+ fading tail) running LED1->LEDn over a background. */
function mover(n, sc, { fg, bg = seq(K), width = 1, tail = 0, count = 1, spacing = 3, rate, perCopy = false, gap = 0, cross = null }) {
  const span = width + tail + (count - 1) * spacing;
  const L = n + span + gap;
  const fgn = fg.length / 3;
  const level = (pos, i, c) => {
    const d = pos - c * spacing - i;
    if (d < -1) return 0;
    if (d < width) return d < 0 ? 1 + d : 1;
    const r = d - width;
    return tail > 0 ? (r < tail ? (1 - r / tail) * (1 - r / tail) : 0) : (r < 1 ? 1 - r : 0);
  };
  return (t, out) => {
    const u = t * rate * sc, k = Math.floor(u / L), pos = u - k * L;
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      mixInto(out, o, bg, k, bg, k, 0);
      for (let c = 0; c < count; c++) {
        const v = level(pos, i, c);
        if (v > 0) {
          const fi = ((perCopy ? k + c : k) % fgn) * 3;
          out[o] += (fg[fi] - out[o]) * v; out[o + 1] += (fg[fi + 1] - out[o + 1]) * v; out[o + 2] += (fg[fi + 2] - out[o + 2]) * v;
        }
      }
      if (cross) {                                         // second dot running the other way
        const v = level(pos, n - 1 - i, 0);
        if (v > 0) {
          const fi = (k % (cross.length / 3)) * 3;
          out[o] = Math.min(1, out[o] + cross[fi] * v); out[o + 1] = Math.min(1, out[o + 1] + cross[fi + 1] * v); out[o + 2] = Math.min(1, out[o + 2] + cross[fi + 2] * v);
        }
      }
    }
  };
}

/** Repeating dashes / comets; head leads toward LED n, colour changes per dash. */
function dashes(n, sc, { period, len, rate, power = 1 }) {
  return (t, out) => {
    const u = t * rate * sc;
    for (let i = 0; i < n; i++) {
      const p = u - i, m = Math.floor(p / period), x = p - m * period;   // x = distance behind head
      let v = x < len ? Math.pow(1 - x / len, power) : 0;
      if (x > period - 1) v = Math.max(v, x - (period - 1));            // anti-alias the leading edge
      const c = C7[mod(m, 7)], o = i * 3;
      out[o] = c[0] * v; out[o + 1] = c[1] * v; out[o + 2] = c[2] * v;
    }
  };
}

function stripes(n, sc, { a, b, period = 16, rate }) {
  const A = rgbOf(a), B = rgbOf(b);
  return (t, out) => {
    const u = t * rate * sc;
    for (let i = 0; i < n; i++) {
      const x = mod((i - u) / period, 1);
      const va = Math.pow(Math.max(0, Math.cos((x - 0.25) * 2 * Math.PI)), 1.6);
      const vb = Math.pow(Math.max(0, Math.cos((x - 0.75) * 2 * Math.PI)), 1.6);
      const o = i * 3, f = 0.05;
      out[o] = A[0] * (va + f) + B[0] * vb; out[o + 1] = A[1] * (va + f) + B[1] * vb; out[o + 2] = A[2] * (va + f) + B[2] * vb;
      out[o] = Math.min(1, out[o]); out[o + 1] = Math.min(1, out[o + 1]); out[o + 2] = Math.min(1, out[o + 2]);
    }
  };
}

/** Colours sweep along the bar one after another; a new edge starts every `period` LEDs. */
function wipe(n, sc, { s, rate, period = n, fromEnd = false, soft = 1 }) {
  const m = s.length / 3, off = m * period * 4;          // keep indices positive
  return (t, out) => {
    const u = t * rate * sc + off;
    for (let i = 0; i < n; i++) {
      const p = u - (fromEnd ? n - 1 - i : i), k = Math.floor(p / period), e = p - k * period;
      mixInto(out, i * 3, s, (k + m - 1) % m, s, k % m, clamp01(e / soft + 0.5));
    }
  };
}

/** Curtains around the centre. mode: 'out' | 'in' | 'alt' (in, then out) | 'bounce' (pairs fg,bg). */
function curtain(n, sc, { s, rate, mode, first = 'out', phase = 0 }) {
  const half = n / 2, mid = (n - 1) / 2;
  return (t, out) => {
    const u = t * rate * sc + phase * half, k = Math.floor(u / half), e = u - k * half;
    const m = s.length / 3;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(i - mid) + 0.5;                       // 0.5 .. half
      let w, a, b;
      if (mode === 'bounce') {
        const j = Math.floor(k / 2), grow = k % 2 === 0;
        const r = grow ? e : half - e;
        const inside = first === 'out' ? r - d : r - (half - d);
        w = clamp01(inside + 0.5); a = (2 * j + 1) % m; b = (2 * j) % m;
      } else {
        const dir = mode === 'alt' ? (k % 2 === 0 ? 'in' : 'out') : mode;
        w = clamp01((dir === 'out' ? e - d : e - (half - d)) + 0.5);
        a = (k + m - 1) % m; b = k % m;
      }
      mixInto(out, i * 3, s, a, s, b, w);
    }
  };
}

function twinkle(n, sc, { a, b, rate = 4 }) {
  const A = rgbOf(a), B = rgbOf(b);
  return (t, out) => {
    const u = t * rate * sc;
    for (let i = 0; i < n; i++) {
      const s = Math.floor(u + (hash(i * 1.7) > 0.8 ? 1 : 0));   // mostly a marching checkerboard
      const pick = ((i + s) & 1) ? A : B;
      const v = 0.8 + 0.2 * hash(i * 3.3 + s);
      const o = i * 3;
      out[o] = pick[0] * v; out[o + 1] = pick[1] * v; out[o + 2] = pick[2] * v;
    }
  };
}

function whole(n, sc, { kind }) {
  const s = cycSeq(0);
  return (t, out) => {
    if (kind === 'fade') {                    // ~2.7 s per colour at speed 50
      const u = t * sc / 2.7, k = Math.floor(u), f = u - k, w = f * f * (3 - 2 * f);
      mixInto(out, 0, s, k % 7, s, (k + 1) % 7, w);
    } else if (kind === 'breath') {           // ~2.2 s per breath, new colour each breath
      const u = t * sc / 2.2, k = Math.floor(u), f = u - k;
      const v = 0.03 + 0.97 * Math.pow(0.5 - 0.5 * Math.cos(f * 2 * Math.PI), 1.8);
      const o = (k % 7) * 3;
      out[0] = s[o] * v; out[1] = s[o + 1] * v; out[2] = s[o + 2] * v;
    } else {                                  // jump, ~0.4 s per colour
      const k = Math.floor(t * sc / 0.4) % 7;
      out[0] = s[k * 3]; out[1] = s[k * 3 + 1]; out[2] = s[k * 3 + 2];
    }
    for (let o = 3; o < out.length; o += 3) { out[o] = out[0]; out[o + 1] = out[1]; out[o + 2] = out[2]; }
  };
}

// Per-effect recipe: [familyFn, params]
const ORANGE = [1, 0.35, 0], AMBER = [1, 0.7, 0], VIOLET = [0.45, 0, 1];
const R = {};
const put = (ns, f) => ns.forEach((n, j) => { R[n] = f(n, j); });
put([1], () => [rainbow, { lambda: 52, rate: 13 }]);
put([3], () => [rainbow, { lambda: 80, rate: 16, steps: 7 }]);
put([255], () => [rainbow, { lambda: 60, rate: 14 }]);
put([2, 12], () => [mover, { fg: cycSeq(0), width: 1, tail: 2, rate: 13 }]);
put([18, 19, 20, 21, 22, 23], (n, j) => [mover, { fg: cycSeq(1 + j), width: 1, tail: 2, rate: 13 }]);
put([16], () => [mover, { fg: cycSeq(1), cross: cycSeq(2), width: 1, tail: 1, rate: 10 }]);
put([7], () => [mover, { fg: cycSeq(0), width: 1, count: 7, spacing: 2, perCopy: true, rate: 3, gap: -12 }]);
put([9], () => [dashes, { period: 14, len: 7, rate: 9, power: 1.2 }]);
put([13], () => [dashes, { period: 24, len: 14, rate: 9, power: 2.2 }]);
put([24, 25, 26, 27, 28], (n, j) => [stripes, { a: [1, 3, 4, 5, W][j], b: [2, 2, 3, 4, 5][j], rate: 9 }]);
put([6, 97], () => [wipe, { s: altSeq(0, W), rate: 9.5, period: 73 }]);
put([8], () => [wipe, { s: seq(0, ORANGE, 3, AMBER), rate: 9.5, period: 60 }]);
put([10], () => [wipe, { s: seq(1, 0, W), rate: 9.5, period: 45 }]);
put([11], () => [wipe, { s: seq(5, 1, W), rate: 9.5, period: 45 }]);
put([14], () => [wipe, { s: altSeq(0, K), rate: 9.5, fromEnd: true }]);
put([15], () => [wipe, { s: altSeq(0, K), rate: 9.5 }]);
put([36], () => [wipe, { s: altSeq(0, K), rate: 9.5, period: 40 }]);
put([17], () => [wipe, { s: seq(4, VIOLET, 2, VIOLET), rate: 9.5, period: 60, soft: 14 }]);
put([37, 38, 39, 40, 41, 42], (n, j) => [wipe, { s: altSeq(j, j + 1), rate: 9.5, period: 40 }]);
put([57, 58, 59, 60, 61, 62, 63], (n, j) => [wipe, { s: altSeq(j, K), rate: 9.5, period: 40 }]);
put([43], () => [mover, { fg: cycSeq(0), width: 2, rate: 9 }]);
put([44, 45, 46, 47, 48, 49], (n, j) => [mover, { fg: cycSeq(j + 1), bg: cycSeq(j), width: 2, rate: 9 }]);
put([50, 51, 52, 53, 54, 55, 56], (n, j) => [mover, { fg: cycSeq(j), width: 1, rate: 4 }]);
put([64, 65, 66, 67], (n, j) => [mover, { fg: cycSeq(j + 1), bg: cycSeq(j), width: 1, rate: 9 }]);
put([96], () => [mover, { fg: cycSeq(4), bg: seq(W), width: 1, rate: 9 }]);
put([68, 69, 70, 71, 72, 73], (n, j) => [mover, { fg: cycSeq(j + 1), width: 8, rate: 7.2 }]);
put([74, 75, 76, 77, 78, 79], (n, j) => [mover, { fg: cycSeq(j + 1), bg: cycSeq(j), width: 1, count: 2, spacing: 3, rate: 9 }]);
put([4], () => [curtain, { s: seq(0, K, 1, K, 2, K, 3, K, 4, K, 5, K, 6, K), rate: 9, mode: 'bounce', first: 'out' }]);
put([5], () => [curtain, { s: seq(1, K, 2, K, 3, K, 4, K, 5, K, 6, K, 0, K), rate: 9, mode: 'bounce', first: 'in' }]);
put([98], () => [curtain, { s: altSeq(0, W), rate: 9, mode: 'bounce', first: 'out' }]);
put([29, 30, 31, 32, 33, 34, 35], (n, j) => [curtain, { s: cycSeq(j), rate: 9, mode: 'alt' }]);
put([80, 81, 82, 83, 84, 85], (n, j) => [curtain, { s: altSeq(j, j + 1), rate: 9, mode: 'out', phase: 1 }]);
put([86], () => [curtain, { s: seq(W, K), rate: 9, mode: 'out' }]);
put([99], () => [curtain, { s: seq(K, 1, K, 2, K, 3, K, 4, K, 5, K, 6, K, 0), rate: 9, mode: 'alt' }]);
put([100], () => [curtain, { s: seq(K, 1, K, 2, K, 3, K, 4, K, 5, K, 6, K, 0), rate: 9, mode: 'in' }]);
put([87, 88, 89, 90, 91, 92], (n, j) => [twinkle, { a: [0, 1, 2, 3, 4, 5][j], b: [1, 2, 3, 4, W, W][j] }]);
put([93], () => [whole, { kind: 'fade' }]);
put([94], () => [whole, { kind: 'breath' }]);
put([95], () => [whole, { kind: 'jump' }]);

function effectSource({ n: id, speed = 50 }, n) {
  const recipe = R[id] || R[1];
  return recipe[0](n, effectSpeedScale(speed), recipe[1]);
}

// ---------- music ----------
function musicSource(mode, n, audio) {
  const { source = 'bar', pattern = 1, fg = [255, 0, 255], bg = [0, 0, 0], sensitivity = 50 } = mode;
  const info = (MUSIC[source] || MUSIC.bar)[(pattern - 1) & 15] || MUSIC.bar[0];
  const kind = info.kind;
  const F = [fg[0] / 255, fg[1] / 255, fg[2] / 255], B = [bg[0] / 255, bg[1] / 255, bg[2] / 255];
  const gain = 0.5 + sensitivity / 100;
  const spark = new Float32Array(n);
  let lastT = -1, lvl = 0, peak = 0, peakHold = 0, burst = 99, streakPos = 0, lastBeat = 0;

  return (t, out) => {
    // --- input ---
    let level, beat;
    if (audio && audio.state === 'live') { level = audio.level; beat = audio.beat; }
    else if (audio && typeof audio.synthetic === 'function') { const s = audio.synthetic(t); level = s.level; beat = s.beat; }
    else {                                                      // own 120 BPM groove
      const ph = (t * 2) % 1, bar = Math.floor(t * 2);
      beat = Math.max(0, 1 - ph / 0.2);
      level = 0.22 + 0.5 * Math.exp(-ph * 5) * (bar % 4 === 0 ? 1 : 0.75) + 0.12 * hash(Math.floor(t * 12));
    }
    level = clamp01(level * gain);
    const dt = lastT < 0 || t < lastT ? 0 : Math.min(0.1, t - lastT);
    lastT = t;
    lvl = level > lvl ? level : Math.max(level, lvl - dt * 1.6);     // fast attack, smooth release

    for (let o = 0; o < n * 3; o += 3) { out[o] = B[0]; out[o + 1] = B[1]; out[o + 2] = B[2]; }

    if (kind === 'bars' || kind === 'bars-far') {
      const lit = lvl * n;
      if (lit >= peak) { peak = lit; peakHold = 0.35; } else if (peakHold > 0) peakHold -= dt; else peak = Math.max(lit, peak - dt * 25);
      for (let i = 0; i < n; i++) {
        const x = kind === 'bars-far' ? n - 1 - i : i, w = clamp01(lit - x), o = i * 3;
        out[o] += (F[0] - out[o]) * w; out[o + 1] += (F[1] - out[o + 1]) * w; out[o + 2] += (F[2] - out[o + 2]) * w;
      }
      const p = Math.min(n - 1, Math.floor(peak)), pi = (kind === 'bars-far' ? n - 1 - p : p) * 3;
      out[pi] = Math.min(1, F[0] * 0.5 + 0.5); out[pi + 1] = Math.min(1, F[1] * 0.5 + 0.5); out[pi + 2] = Math.min(1, F[2] * 0.5 + 0.5);
    } else if (kind === 'sparkle') {
      const decay = Math.exp(-dt * 6), chance = dt * 40 * lvl;
      for (let i = 0; i < n; i++) {
        spark[i] *= decay;
        if (hash(i * 7.77 + t * 61.3) < chance / n * 8) spark[i] = 0.6 + 0.4 * lvl;
        const o = i * 3, w = spark[i];
        out[o] += (F[0] - out[o]) * w; out[o + 1] += (F[1] - out[o + 1]) * w; out[o + 2] += (F[2] - out[o + 2]) * w;
      }
    } else if (kind === 'burst') {
      if (beat > 0.9 && t - lastBeat > 0.25) { burst = 0; lastBeat = t; }
      burst += dt * 60;
      const mid = (n - 1) / 2, fade = Math.max(0, 1 - burst / (n * 0.6));
      for (let i = 0; i < n; i++) {
        const d = Math.abs(i - mid), o = i * 3;
        const w = clamp01(clamp01(1 - Math.abs(d - burst) / 4) * fade + (d < burst ? 0.25 * fade : 0) + 0.35 * lvl * clamp01(1 - d / 6));
        out[o] += (F[0] - out[o]) * w; out[o + 1] += (F[1] - out[o + 1]) * w; out[o + 2] += (F[2] - out[o + 2]) * w;
      }
    } else if (kind === 'streak') {
      streakPos += dt * (8 + 70 * lvl);
      for (let i = 0; i < n; i++) {
        const x = mod(streakPos - i, 18), w = x < 7 ? (1 - x / 7) * (0.35 + 0.65 * lvl) : 0, o = i * 3;
        hsvInto(out, o, Math.floor((streakPos - i) / 18) * 51, 1, w);
        out[o] += B[0] * (1 - w); out[o + 1] += B[1] * (1 - w); out[o + 2] += B[2] * (1 - w);
      }
    } else {                                                    // unknown: level spreads from the centre
      const mid = (n - 1) / 2, r = lvl * (mid + 1);
      for (let i = 0; i < n; i++) {
        const w = clamp01(r - Math.abs(i - mid)) * (0.55 + 0.45 * lvl), o = i * 3;
        out[o] += (F[0] - out[o]) * w; out[o + 1] += (F[1] - out[o + 1]) * w; out[o + 2] += (F[2] - out[o + 2]) * w;
      }
    }
  };
}

// ---------- pixels ----------
function pixelsSource({ colors = [], transition = 1, speed = 50 }, n) {
  const base = new Float32Array(n * 3);
  const len = colors.length || 1;
  for (let i = 0; i < n; i++) {
    const c = colors[Math.min(len - 1, Math.floor(i * len / n))] || [0, 0, 0];
    base[i * 3] = c[0] / 255; base[i * 3 + 1] = c[1] / 255; base[i * 3 + 2] = c[2] / 255;
  }
  if (transition === 2) {                    // running water: moves LED 1 -> LED n
    const v = runSpeed(speed);
    return (t, out) => {
      const off = t * v;
      for (let i = 0; i < n; i++) {
        const x = mod(i - off, n), k = Math.floor(x), f = x - k, a = k * 3, b = ((k + 1) % n) * 3, o = i * 3;
        out[o] = base[a] + (base[b] - base[a]) * f; out[o + 1] = base[a + 1] + (base[b + 1] - base[a + 1]) * f; out[o + 2] = base[a + 2] + (base[b + 2] - base[a + 2]) * f;
      }
    };
  }
  if (transition === 3) {                    // strobe: on for half the measured period
    const p = strobePeriod(speed);
    return (t, out) => { if (mod(t / p, 1) < 0.5) out.set(base); else out.fill(0); };
  }
  if (transition === 5) {                    // breathing: barely dims on the real bar
    return (t, out) => {
      const k = 0.87 + 0.13 * (0.5 + 0.5 * Math.cos(t * Math.PI * 2 / 2.2));
      for (let o = 0; o < out.length; o++) out[o] = base[o] * k;
    };
  }
  return (t, out) => { out.set(base); };    // static (and jump, which does nothing)
}

// ---------- entry ----------
export function makeSource(mode, { n = 73, audio = null } = {}) {
  switch (mode?.kind) {
    case 'colour': {
      const tmp = new Float32Array(3);
      hsvInto(tmp, 0, mode.h ?? 0, (mode.s ?? 100) / 100, 1);
      return (t, out) => fill(out, tmp[0], tmp[1], tmp[2]);
    }
    case 'effect': return effectSource(mode, n);
    case 'music': return musicSource(mode, n, audio);
    case 'pixels': return pixelsSource(mode, n);
    case 'scene': {
      let src = null;
      try { src = scenePreview(mode.id, { n, speed: mode.speed ?? 50 }); } catch { src = null; }
      return typeof src === 'function' ? src : (t, out) => out.fill(0);
    }
    default: return (t, out) => out.fill(0);
  }
}

