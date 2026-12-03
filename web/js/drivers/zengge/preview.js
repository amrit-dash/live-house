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
// Approximations of the ZENGGE app's music previews, driven by the audio level (or a synthetic
// 120 BPM groove). Light bar (0x26) = 1-D level displays; light screen (0x27) = the bar is split
// into columns that act like spectrum bars.
const PAL = {
  sunset: [[0.45, 0, 1], [0, 0.2, 1], [0, 0.9, 1], [1, 0.9, 0], [1, 0.35, 0]],
  ryw: [[1, 0, 0], [1, 0.8, 0], [1, 1, 1]],
  bmr: [[0, 0, 1], [1, 0, 1], [1, 0, 0]],
  fire: [[1, 0.15, 0], [1, 0.5, 0], [1, 0.9, 0.1], [1, 1, 0.8]],
};
const BLOCKS = {
  ry: [[1, 0, 0], [1, 0.85, 0]], rwb: [[1, 0, 0], [1, 1, 1], [0, 0, 1]], yb: [[1, 0.85, 0], [0, 0.2, 1]],
  yg: [[1, 0.85, 0], [0, 1, 0]], warmdash: [[1, 0.55, 0.15], [1, 1, 1]], rgby: [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 0.85, 0]],
};
function palInto(out, o, pal, x) {
  const f = clamp01(x) * (pal.length - 1), k = Math.min(pal.length - 2, Math.floor(f)), w = f - k;
  const a = pal[k], b = pal[k + 1];
  out[o] = a[0] + (b[0] - a[0]) * w; out[o + 1] = a[1] + (b[1] - a[1]) * w; out[o + 2] = a[2] + (b[2] - a[2]) * w;
}

function levelInput(audio, t) {
  if (audio && audio.state === 'live') return { level: audio.level, beat: audio.beat };
  if (audio && typeof audio.synthetic === 'function') return audio.synthetic(t);
  const ph = (t * 2) % 1, bar = Math.floor(t * 2);
  return {
    beat: Math.max(0, 1 - ph / 0.2),
    level: 0.22 + 0.5 * Math.exp(-ph * 5) * (bar % 4 === 0 ? 1 : 0.75) + 0.12 * hash(Math.floor(t * 12)),
  };
}

function stripMusic(info, n, F) {
  const kind = info.kind;
  let peak = 0, hold = 0, pulsePos = 0;
  return (t, out, lvl, dt) => {
    out.fill(0);
    const lit = lvl * n;
    if (lit >= peak) { peak = lit; hold = 0.3; } else if (hold > 0) hold -= dt; else peak = Math.max(lit, peak - dt * 30);
    if (kind === 'cpulse' || kind === 'cpulse2' || kind === 'rpulse') {
      const gap = kind === 'cpulse2' ? 7 : 12;
      pulsePos += dt * (6 + 60 * lvl);
      for (let i = 0; i < n; i++) {
        const x = mod(pulsePos - i, gap), v = x < 4 ? (1 - x / 4) * (0.25 + 0.75 * lvl) : 0, o = i * 3;
        if (kind === 'rpulse') hsvInto(out, o, Math.floor((pulsePos - i) / gap) * 47, 1, v);
        else { out[o] = F[0] * v; out[o + 1] = F[1] * v; out[o + 2] = F[2] * v; }
      }
      return;
    }
    const mirror = kind === 'ryw' || kind === 'bmr';
    const mid = (n - 1) / 2;
    for (let i = 0; i < n; i++) {
      const pos = mirror ? Math.abs(i - mid) * 2 : i;           // distance from where the level starts
      const w = clamp01(lit - pos);
      if (w <= 0) continue;
      const o = i * 3, x = pos / n;
      if (kind === 'rainbow') hsvInto(out, o, x * 300, 1, 1);
      else if (kind === 'red') { out[o] = 1; out[o + 1] = 0; out[o + 2] = 0; }
      else if (kind === 'sunset' || mirror) palInto(out, o, PAL[kind], x);
      else if (kind === 'dashes' || kind === 'cdash') {
        const on = mod(i, 6) < 4;
        if (!on) continue;
        if (kind === 'dashes') hsvInto(out, o, Math.floor(i / 6) * 40, 1, 1); else { out[o] = F[0]; out[o + 1] = F[1]; out[o + 2] = F[2]; }
      } else if (BLOCKS[kind]) {
        const bl = BLOCKS[kind], size = kind === 'warmdash' ? 4 : 6, c = bl[Math.floor(i / size) % bl.length];
        const soft = kind === 'rgby' ? 0.55 + 0.45 * Math.sin(mod(i, size) / size * Math.PI) : (kind === 'warmdash' && mod(i, size) === size - 1 ? 0 : 1);
        out[o] = c[0] * soft; out[o + 1] = c[1] * soft; out[o + 2] = c[2] * soft;
      } else { out[o] = F[0]; out[o + 1] = F[1]; out[o + 2] = F[2]; }
      if (w < 1) { out[o] *= w; out[o + 1] *= w; out[o + 2] *= w; }
    }
    if (!mirror && kind !== 'red') {                              // peak marker
      const p = Math.min(n - 1, Math.floor(peak)), pi = p * 3;
      if (p > 0) { out[pi] = Math.max(out[pi], 0.9); out[pi + 1] = Math.max(out[pi + 1], 0.9); out[pi + 2] = Math.max(out[pi + 2], 0.9); }
    }
  };
}

function screenMusic(info, n, F, B) {
  const cols = 8, w = n / cols;
  const peaks = new Float32Array(cols), holds = new Float32Array(cols), hts = new Float32Array(cols);
  let shift = 0;
  return (t, out, lvl, dt) => {
    out.fill(0);
    shift += dt * info.scroll * 2.5;                                // scrolling variants move the columns
    for (let c = 0; c < cols; c++) {
      const band = Math.floor(c - shift);
      const wob = 0.55 + 0.45 * Math.sin(t * (3 + hash(mod(band, 64)) * 5) + band * 1.7);
      const target = clamp01(lvl * (0.6 + 0.6 * hash(mod(band, 64) * 3.1)) * wob * 1.3);
      hts[c] = target > hts[c] ? target : Math.max(target, hts[c] - dt * 2);
      if (hts[c] >= peaks[c]) { peaks[c] = hts[c]; holds[c] = 0.35; } else if (holds[c] > 0) holds[c] -= dt; else peaks[c] = Math.max(hts[c], peaks[c] - dt * 0.8);
      const start = Math.round(c * w), end = Math.round((c + 1) * w) - 1, len = end - start;   // last LED of a column = gap
      for (let k = 0; k < len; k++) {
        let y;                                                      // 0 = column base, 1 = top
        if (info.mirror) y = Math.abs(k - (len - 1) / 2) / ((len - 1) / 2 || 1);
        else y = info.hang ? 1 - k / (len - 1 || 1) : k / (len - 1 || 1);
        const o = (start + k) * 3;
        if (y <= hts[c] + 0.02) {
          if (info.palette === 'vrainbow') hsvInto(out, o, (1 - y) * 260, 1, 1);
          else if (info.palette === 'hrainbow') hsvInto(out, o, mod(band, cols) / cols * 300, 1, 1);
          else if (info.palette === 'fire') palInto(out, o, PAL.fire, y);
          else { out[o] = B[0]; out[o + 1] = B[1]; out[o + 2] = B[2]; }
        }
        if (Math.abs(y - peaks[c]) < 0.5 / len && peaks[c] > 0.05) { out[o] = F[0]; out[o + 1] = F[1]; out[o + 2] = F[2]; }
      }
    }
  };
}

function musicSource(mode, n, audio) {
  const { display = 'strip', pattern = 1, fg = [255, 0, 255], bg = [255, 0, 0], sensitivity = 100 } = mode;
  const set = display === 'screen' ? MUSIC.screen : MUSIC.strip;
  const F = [fg[0] / 255, fg[1] / 255, fg[2] / 255];
  const colourBg = display === 'screen' ? bg : fg;              // light bar: app sends the colour in both slots
  const B = [colourBg[0] / 255, colourBg[1] / 255, colourBg[2] / 255];
  const make = p => {
    const info = set[(p - 1) % set.length] || set[0];
    return info.kind === 'screen' ? screenMusic(info, n, F, B) : stripMusic(info, n, F);
  };
  const auto = pattern === 'auto';
  const renderers = auto ? set.map((_, i) => make(i + 1)) : [make(pattern)];
  const gain = 0.5 + sensitivity / 100;
  let lastT = -1, lvl = 0;
  return (t, out) => {
    const inp = levelInput(audio, t);
    const level = clamp01(inp.level * gain);
    const dt = lastT < 0 || t < lastT ? 0 : Math.min(0.1, t - lastT);
    lastT = t;
    lvl = level > lvl ? level : Math.max(level, lvl - dt * 1.6);
    const r = auto ? renderers[Math.floor(t / 6) % renderers.length] : renderers[0];
    r(t, out, lvl, dt);
  };
}

// ---------- pixels ----------
function pixelsSource({ colors = [], transition = 1, speed = 50, dir = 0 }, n) {
  const base = new Float32Array(n * 3);
  const len = colors.length || 1;
  for (let i = 0; i < n; i++) {
    const c = colors[Math.min(len - 1, Math.floor(i * len / n))] || [0, 0, 0];
    base[i * 3] = c[0] / 255; base[i * 3 + 1] = c[1] / 255; base[i * 3 + 2] = c[2] / 255;
  }
  const sgn = dir ? -1 : 1;
  if (transition === 2) {                    // running water: LED 1 -> LED n (dir 1 reverses)
    const v = runSpeed(speed);
    return (t, out) => {
      const off = t * v * sgn;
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
  if (transition === 4) {                    // jump: the pattern hops along in steps of 1/8 bar
    const p = strobePeriod(speed), hop = Math.max(1, Math.round(n / 8));
    return (t, out) => {
      const off = mod(Math.floor(t / p) * hop * sgn, n);
      for (let i = 0; i < n; i++) { const k = mod(i - off, n) * 3, o = i * 3; out[o] = base[k]; out[o + 1] = base[k + 1]; out[o + 2] = base[k + 2]; }
    };
  }
  if (transition === 5) {                    // breathing
    const p = strobePeriod(speed) * 2.2;
    return (t, out) => {
      const k = 0.05 + 0.95 * Math.pow(0.5 - 0.5 * Math.cos(t * Math.PI * 2 / p), 1.6);
      for (let o = 0; o < out.length; o++) out[o] = base[o] * k;
    };
  }
  if (transition === 6) {                    // twinkle: LEDs fade in and out at random
    const rate = 0.4 + 2.6 * effectSpeedScale(speed) / 4;
    return (t, out) => {
      for (let i = 0; i < n; i++) {
        const ph = t * rate + hash(i * 5.3) * 10, k = Math.floor(ph), f = ph - k;
        const v = hash(i * 9.1 + k) > 0.45 ? Math.sin(f * Math.PI) : 0.08;
        const o = i * 3; out[o] = base[o] * v; out[o + 1] = base[o + 1] * v; out[o + 2] = base[o + 2] * v;
      }
    };
  }
  return (t, out) => { out.set(base); };    // static
}

// ---------- two-colour (settled 0x41) ----------
// Ported from the behaviour of the app's 16-LED simulators, scaled up: geometry stays in LEDs,
// motion is ~1 LED per frame at the measured running speed.
function settledSource({ mode = 1, fg = [255, 255, 255], bg = [0, 0, 0], speed = 50, dir = 0 }, n) {
  const F = fg.map(v => v / 255), B = bg.map(v => v / 255);
  const rate = runSpeed(speed) * 1.6;                              // LEDs per second
  const put = (out, i, c, k = 1) => { const o = (dir ? n - 1 - i : i) * 3; out[o] = c[0] * k; out[o + 1] = c[1] * k; out[o + 2] = c[2] * k; };
  const mixPut = (out, i, k) => { const o = (dir ? n - 1 - i : i) * 3; out[o] = B[0] + (F[0] - B[0]) * k; out[o + 1] = B[1] + (F[1] - B[1]) * k; out[o + 2] = B[2] + (F[2] - B[2]) * k; };
  switch (mode) {
    case 2: return (t, out) => {                                   // stacking
      const u = Math.floor(t * rate * 2) % (n * (n + 1) / 2); let left = u, k = 0;
      while (k < n && left >= n - k) { left -= n - k; k++; }        // k = stacked count
      if (k >= n) k = 0, left = 0;
      for (let i = 0; i < n; i++) put(out, i, i >= n - k || i === left ? F : B);
    };
    case 3: return (t, out) => { const p = Math.floor(t * rate) % (n + 9); for (let i = 0; i < n; i++) put(out, i, i === p || i === p - 8 ? F : B); };
    case 4: return (t, out) => {                                   // comet
      const p = t * rate;
      for (let i = 0; i < n; i++) { const d = mod(p - i, n); mixPut(out, i, d < 8 ? 1 - d / 8 : 0); }
    };
    case 5: return (t, out) => { const p = mod(t * rate, n + 8); for (let i = 0; i < n; i++) put(out, i, i <= p && i > p - 8 ? F : B); };
    case 6: return (t, out) => {
      const p = Math.floor(mod(t * rate, n + 8));
      for (let i = 0; i < n; i++) { const d = p - i; put(out, i, d < 0 || d >= 8 ? [0, 0, 0] : d < 2 || d >= 6 ? F : B); }
    };
    case 7: { const per = strobePeriod(speed) * 2.5; return (t, out) => { const k = 0.05 + 0.95 * (0.5 - 0.5 * Math.cos(t * 2 * Math.PI / per)); for (let i = 0; i < n; i++) put(out, i, F, k); }; }
    case 8: { const per = strobePeriod(speed); return (t, out) => { const c = mod(t / per, 1) < 0.5 ? F : B; for (let i = 0; i < n; i++) put(out, i, c); }; }
    case 9: return (t, out) => { const p = Math.floor(t * rate / 2); for (let i = 0; i < n; i++) put(out, i, mod(i - p, 4) === 0 ? F : B); };
    case 10: return (t, out) => {
      const p = mod(t * rate, n + 16) - 8;
      for (let i = 0; i < n; i++) { const d = Math.abs(i - p); mixPut(out, i, d < 8 ? Math.pow(1 - d / 8, 1.5) : 0); }
    };
    default: return (t, out) => { for (let i = 0; i < n; i++) put(out, i, F); };
  }
}

// ---------- DIY programme steps (0x51) ----------
// Each step mode follows the app's step-editor simulator; one "frame" = the simulator's delay,
// scaled by speed. Steps run in order, each for at least one full cycle (≥ 3 s).
const RGB3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const RGBYMCW = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
const WRGBYCM = [[1, 1, 1], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [0, 1, 1], [1, 0, 1]];
const BREATH = [0.25, 0.355, 0.46, 0.565, 0.67, 0.775, 0.88, 1, 0.88, 0.775, 0.67, 0.565, 0.46, 0.355];
const BLACK = [0, 0, 0];
const SIX = [[1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1], [1, 0, 1], [1, 0, 0]];
const SEVEN_FADE = [[1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1], [1, 0, 1], [1, 1, 1], [1, 0, 0]];
const lerp3 = (pal, x) => { const f = mod(x, 1) * (pal.length - 1), k = Math.floor(f), w = f - k, a = pal[k], b = pal[Math.min(k + 1, pal.length - 1)]; return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w]; };
const mixC = (a, b, w) => [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
const scaleC = (c, k) => [c[0] * k, c[1] * k, c[2] * k];

/** Returns { ms, frames, at(f, i) -> rgb } for one step mode on n LEDs. i = 0 is the start end. */
function diyStepModel(mode, F, B, n) {
  const mid = (n - 1) / 2, half = Math.ceil(n / 2);
  switch (mode) {
    case 1: return { ms: 70, frames: 16, at: (f, i) => (mod(i - f, 16) < 8 ? F : B) };
    case 2: return { ms: 70, frames: 32, at: (f, i) => { const x = mod(i - f, 32); return x < 2 || (x >= 8 && x < 10) ? B : x < 8 ? F : BLACK; } };
    case 3: return { ms: 100, frames: 4, at: (f, i) => (mod(i - f, 4) === 0 ? F : B) };
    case 4: return { ms: 50, frames: 4 * n, at: (f, i) => {
      const ph = Math.floor(f / n), k = f % n, fill = ph % 2 === 0 ? k + 1 : n - k;
      const x = ph < 2 ? i : n - 1 - i; return x < fill ? F : B; } };
    case 5: return { ms: 50, frames: 2 * n + 2, at: (f, i) => { const p = f <= n - 1 ? f : f === n ? -1 : f <= 2 * n ? 2 * n - f : -1; return i === p ? F : B; } };
    case 6: return { ms: 150, frames: 2, at: (f, i) => ((i + f) % 2 ? B : F) };
    case 7: return { ms: 120, frames: 14, at: f => scaleC(F, BREATH[f]) };
    case 8: return { ms: 120, frames: 42, at: f => scaleC(RGB3[Math.floor(f / 14)], BREATH[f % 14]) };
    case 9: return { ms: 40, frames: 306, at: f => lerp3(SIX, f / 306) };
    case 10: return { ms: 100, frames: 12, at: f => RGB3[Math.floor(f / 4)] };
    case 11: return { ms: 120, frames: 98, at: f => scaleC(RGBYMCW[Math.floor(f / 14)], BREATH[f % 14]) };
    case 12: return { ms: 40, frames: 357, at: f => lerp3(SEVEN_FADE, f / 357) };
    case 13: return { ms: 100, frames: 28, at: f => RGBYMCW[Math.floor(f / 4)] };
    case 14: return { ms: 300, frames: 4, at: f => (f === 0 ? F : B) };
    case 15: return { ms: 100, frames: 12, at: f => (f % 4 === 0 ? RGB3[Math.floor(f / 4)] : BLACK) };
    case 16: return { ms: 100, frames: 28, at: f => (f % 4 === 0 ? RGBYMCW[Math.floor(f / 4)] : BLACK) };
    case 17: return { ms: 70, frames: 16, at: (f, i) => { const x = mod(f - i, 16); return x < 8 ? mixC(B, F, 1 - x / 8) : B; } };
    case 18: return { ms: 50, frames: 34, at: (f, i) => { const x = mod(i - f, 34); return x < 16 ? mixC(B, F, Math.max(1 / 16, 1 - Math.abs(x - 8) / 8)) : B; } };
    case 19: case 24: {
      const total = n * (n + 1) / 2;
      return { ms: 25, frames: total, at: (f, i) => {
        let left = f, k = 0; while (left >= n - k) { left -= n - k; k++; }
        const c = mode === 24 ? WRGBYCM[k % 7] : F;
        return i >= n - k || i === left ? c : B;
      } };
    }
    case 20: return { ms: 70, frames: 306, at: (f, i) => lerp3(SIX, (f - i * 0.5) / 306) };
    case 21: case 22: return { ms: 70, frames: 56, at: (f, i) => {
      const x = mod(i - f, 56), c = WRGBYCM[Math.floor(x / 8)], k = mode === 22 ? 1 : (48 + (x % 8) * 29.6) / 255;
      return scaleC(c, Math.min(1, k)); } };
    case 23: return { ms: 50, frames: 7 * n, at: (f, i) => { const k = Math.floor(f / n), p = f % n; return i <= p ? WRGBYCM[k] : (k ? WRGBYCM[k - 1] : BLACK); } };
    case 25: return { ms: 40, frames: 16, at: (f, i) => { const d = Math.min(mod(i - f, 16), 16 - mod(i - f, 16)); return mixC(F, B, Math.min(8, d) / 8); } };
    case 26: return { ms: 70, frames: 7 * 4 * half, at: (f, i) => {
      const seg = Math.floor(f / half), k = f % half, c = WRGBYCM[Math.floor(seg / 2) % 7];
      const r = seg % 2 === 0 ? k + 1 : half - k, d = Math.abs(i - mid);
      const fromEnds = Math.floor(seg / 2) % 2 === 0;
      return (fromEnds ? half - d <= r : d < r) ? c : B; } };
    case 27: return { ms: 40, frames: 42, at: (f, i) => lerp3(SIX, (Math.abs(i - mid) + f) / 42) };
    case 28: return { ms: 70, frames: 204, at: (f, i) => { const x = mod(f - i, 204); return x < 52 ? [1, 0, 0] : x < 103 ? [1, (x - 52) / 51, 0] : x < 154 ? [1, 1, (x - 103) / 51] : [1, 1, 1]; } };
    case 29: return { ms: 70, frames: 168, at: (f, i) => { const x = mod(i - f, 168); return x % 24 < 8 ? WRGBYCM[Math.floor(x / 24)] : B; } };
    case 30: return { ms: 70, frames: 3 * half * 4, at: (f, i) => {
      const ph = Math.floor(f / half), k = f % half + 1, pair = Math.floor(ph / 3), A = RGBYMCW[(pair * 2) % 7], C2 = RGBYMCW[(pair * 2 + 1) % 7], d = Math.abs(i - mid);
      if (ph % 3 === 0) return half - d <= k ? A : B;
      if (ph % 3 === 1) return d < k ? C2 : A;
      return d < k ? B : C2; } };
    case 31: return { ms: 150, frames: 32, at: (f, i) => { const x = mod(i - f, 32); return x === 0 || x === 4 ? F : x === 2 ? BLACK : B; } };
    case 32: return { ms: 150, frames: 4, at: (f, i) => (mod(i - f, 4) < 2 ? F : B) };
    case 33: return { ms: 150, frames: 14, at: (f, i) => { const x = mod(i - f, 14); return x % 2 ? B : WRGBYCM[x / 2]; } };
    default: return { ms: 100, frames: 20, at: f => scaleC(B, 0.5 + 0.5 * Math.sin(f / 20 * Math.PI)) };
  }
}

function diySource({ steps = [] }, n) {
  if (!steps.length) return (t, out) => out.fill(0);
  const plan = steps.slice(0, 32).map(st => {
    const F = (st.fg || [255, 255, 255]).map(v => v / 255), B = (st.bg || [0, 0, 0]).map(v => v / 255);
    const m = diyStepModel(st.mode | 0, F, B, n);
    const ms = m.ms * 50 / Math.max(1, st.speed ?? 50);
    const dur = Math.max(3, m.frames * ms / 1000);
    return { ...m, ms, dur, dir: !!st.dir };
  });
  const total = plan.reduce((a, p) => a + p.dur, 0);
  return (t, out) => {
    let x = mod(t, total), k = 0;
    while (k < plan.length - 1 && x >= plan[k].dur) { x -= plan[k].dur; k++; }
    const p = plan[k], f = Math.floor(x * 1000 / p.ms) % p.frames;
    for (let i = 0; i < n; i++) {
      const c = p.at(f, p.dir ? n - 1 - i : i), o = i * 3;
      out[o] = clamp01(c[0]); out[o + 1] = clamp01(c[1]); out[o + 2] = clamp01(c[2]);
    }
  };
}

/** One step on its own (for step tiles in the editor). */
export const diyStepSource = (step, n = 73) => diySource({ steps: [step] }, n);

// ---------- favourites playlist (0x43): the bar cycles the listed effects ----------
function favCycleSource({ ids = [], speed = 50 }, n) {
  const list = ids.filter(x => x >= 1 && x <= 100);
  if (!list.length) return (t, out) => out.fill(0);
  const srcs = list.map(id => effectSource({ n: id, speed }, n));
  return (t, out) => srcs[Math.floor(t / 8) % srcs.length](mod(t, 8), out);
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
    case 'settled': return settledSource(mode, n);
    case 'diy': return diySource(mode, n);
    case 'favcycle': return favCycleSource(mode, n);
    case 'scene': {
      let src = null;
      try { src = scenePreview(mode.id, { n, speed: mode.speed ?? 50 }); } catch { src = null; }
      return typeof src === 'function' ? src : (t, out) => out.fill(0);
    }
    default: return (t, out) => out.fill(0);
  }
}

