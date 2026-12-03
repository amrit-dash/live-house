// Frame models of what the bar really shows, built from camera measurements (web/data/*).
// Every model returns a (t seconds, out Float32Array(n*3)) => void closure writing LINEAR light
// 0..1 at full brightness, LED 1 first. Used by preview.js (live preview, thumbnails) and
// scenes.js (scene previews), so both draw the same thing.
//
//   effectModel   built-in effects (42): parametric per-effect models (effects.json `model`)
//   musicModel    music patterns (73): per-pattern model from music.json driven by a 0-100 level
//   settledModel  two-colour modes (41) per modes.json
//   zonesModel    per-LED colours (59): still / running (hard 1-LED steps) / strobe / sparkle
import { DATA, runSpeed, zoneTick, SETTLED, zoneMotion } from './catalog.js';

const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
const mod = (a, m) => ((a % m) + m) % m;
const hash = x => { const s = Math.sin(x * 12.9898 + 78.233) * 43758.5453; return s - Math.floor(s); };
export function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Chosen colour bytes -> linear drive (byte / 255, what BarRenderer expects). */
const lin3 = c => [(c?.[0] ?? 0) / 255, (c?.[1] ?? 0) / 255, (c?.[2] ?? 0) / 255];
const set = (out, i, c, k = 1) => { const o = i * 3; out[o] = c[0] * k; out[o + 1] = c[1] * k; out[o + 2] = c[2] * k; };
const mixSet = (out, i, a, b, w) => { const o = i * 3; out[o] = a[0] + (b[0] - a[0]) * w; out[o + 1] = a[1] + (b[1] - a[1]) * w; out[o + 2] = a[2] + (b[2] - a[2]) * w; };

export function hsvInto(out, o, h, s, v) {
  h = (((h % 360) + 360) % 360) / 60;
  const c = v * s, x = c * (1 - Math.abs((h % 2) - 1)), m = v - c;
  let r, g, b;
  if (h < 1) { r = c; g = x; b = 0; } else if (h < 2) { r = x; g = c; b = 0; } else if (h < 3) { r = 0; g = c; b = x; }
  else if (h < 4) { r = 0; g = x; b = c; } else if (h < 5) { r = x; g = 0; b = c; } else { r = c; g = 0; b = x; }
  out[o] = r + m; out[o + 1] = g + m; out[o + 2] = b + m;
}

// =====================================================================================
// Built-in effects: parametric models (effects.json effects[n].model, fitted to camera footage
// at speed 100 and 50 by capture/analysis/fxbuild.py). Positions are continuous (box-filtered
// over each LED), so slow speeds glide instead of jumping between recorded frames.
//   Every model's times / speeds are given at speed byte 100; `rate50` = how fast the effect's
//   clock runs at speed 50 relative to 100 (log-linear between, running-water shape below 50).
// =====================================================================================
const L73 = 73, DIM = 0.4;
const NAMED = { off: [0, 0, 0], R: [1, 0, 0], G: [0, 1, 0], B: [0, 0, 1], Y: [1, 1, 0], M: [1, 0, 1], C: [0, 1, 1], W: [1, 1, 1] };
/** 'R' full, 'R~' dim (~40 % drive), 'off', or [r,g,b] linear. */
function colOf(c) {
  if (Array.isArray(c)) return c;
  if (!c || c === 'off') return NAMED.off;
  const dim = c.endsWith('~'), b = NAMED[dim ? c.slice(0, -1) : c] || NAMED.W, k = dim ? DIM : 1;
  return [b[0] * k, b[1] * k, b[2] * k];
}
const dimOf = c => [c[0] * DIM, c[1] * DIM, c[2] * DIM];

/** Effect-clock multiplier for a speed byte (1 at speed 100). */
export function effectClock(model, speed) {
  const s = Math.max(1, Math.min(100, Number(speed) || 50));
  const r50 = model?.rate50 ?? runSpeed(50) / runSpeed(100);
  if (s >= 50) return Math.pow(r50, (100 - s) / 50);
  const a = Math.log(r50) / Math.log(runSpeed(50) / runSpeed(100));
  return r50 * Math.pow(runSpeed(s) / runSpeed(50), a);
}

/** Coverage of LED cell [x-0.5, x+0.5] by the interval [a, b]. */
const cover = (x, a, b) => Math.max(0, Math.min(x + 0.5, b) - Math.max(x - 0.5, a));

// ---------- flow: a periodic 1-D pattern scrolling at v LEDs/s ----------
function flowTable(m) {
  const P = m.period, R = 8, N = Math.max(8, Math.round(P * R));
  const prof = new Float32Array(N * 3);
  if (m.hue) {
    for (let k = 0; k < N; k++) hsvInto(prof, k * 3, m.hue[0] + m.hue[1] * 360 * k / N, 1, m.hue[2] ?? 1);
  } else if (m.grad) {                                          // cyclic colour stops [[u, colour], ...]
    const st = m.grad.map(([u, c]) => [u, colOf(c)]);
    for (let k = 0; k < N; k++) {
      const u = (k + 0.5) / R;
      let j = st.length - 1; while (j > 0 && st[j][0] > u) j--;
      const [u0, a] = st[j], [u1r, b] = st[(j + 1) % st.length], u1 = j + 1 < st.length ? u1r : u1r + P;
      const uu = u < u0 ? u + P : u, w = u1 > u0 ? clamp01((uu - u0) / (u1 - u0)) : 0;
      for (let c = 0; c < 3; c++) prof[k * 3 + c] = a[c] + (b[c] - a[c]) * w;
    }
  } else {                                                      // segments [[colour, width], ...]
    const segs = m.segs.map(([c, w]) => [colOf(c), w]), tot = segs.reduce((s, x) => s + x[1], 0);
    const soft = m.soft || 0;
    let k = 0, at = 0;
    segs.forEach(([c, w], j) => {
      const end = at + w * P / tot, nx = segs[(j + 1) % segs.length][0];
      for (; k < N && (k + 0.5) / R < end; k++) {
        const u = (k + 0.5) / R, d = end - u, f = soft > 0 && d < soft ? 0.5 * (1 - d / soft) : 0;
        const ds = u - at, pv = segs[(j + segs.length - 1) % segs.length][0], g = soft > 0 && ds < soft ? 0.5 * (1 - ds / soft) : 0;
        for (let q = 0; q < 3; q++) prof[k * 3 + q] = c[q] * (1 - f - g) + nx[q] * f + pv[q] * g;
      }
      at = end;
    });
  }
  const I = new Float32Array((N + 1) * 3);                     // running integral, units of LEDs
  for (let k = 0; k < N; k++) for (let c = 0; c < 3; c++) I[(k + 1) * 3 + c] = I[k * 3 + c] + prof[k * 3 + c] / R;
  return { P, R, N, I };
}
function flowAvg(T, a, b, out, o) {                            // mean of the profile over [a, b]
  const at = u => {
    const per = Math.floor(u / T.P), f = (u - per * T.P) * T.R, k = Math.min(T.N - 1, Math.floor(f)), w = f - k;
    return c => per * T.I[T.N * 3 + c] + T.I[k * 3 + c] + (T.I[(k + 1) * 3 + c] - T.I[k * 3 + c]) * w;
  };
  const A = at(a), B = at(b), L = b - a;
  for (let c = 0; c < 3; c++) out[o + c] = clamp01((B(c) - A(c)) / L);
}
function flowModel(m, n) {
  const T = flowTable(m), sc = n > 1 ? (L73 - 1) / (n - 1) : 1;
  return (u, out) => {
    const x0 = m.v * u + (m.phase || 0);
    for (let i = 0; i < n; i++) { const x = i * sc - x0; flowAvg(T, x - 0.5 * Math.max(1, sc), x + 0.5 * Math.max(1, sc), out, i * 3); }
  };
}

// ---------- dot stack: dots run to the far end and pile up ----------
function stackModel(m, n) {
  const N = L73, dots = m.dots.map(colOf), v = m.v, gap = m.gap || 0;
  const start = [0]; for (let k = 0; k < N; k++) start.push(start[k] + (N - 1 - k) / v + gap);
  const cyc = start[N] + (m.hold ?? 1);
  const sc = n > 1 ? (N - 1) / (n - 1) : 1, P = i => (m.from === 'LED73' ? N - 1 - i * sc : i * sc);
  return (u, out) => {
    out.fill(0);
    const t = mod(u, cyc);
    let k = 0; while (k < N && start[k + 1] <= t) k++;          // k dots have landed
    const pileC = k > 0 ? (m.pile === 'arrival' ? dots[(k - 1) % dots.length] : dots[0]) : null;
    const x = k < N ? Math.min(N - 1 - k, v * (t - start[k])) : -9, dc = dots[k % dots.length];
    for (let i = 0; i < n; i++) {
      const p = P(i), o = i * 3;
      const pile = pileC ? cover(p, N - 0.5 - k, N + 1) : 0, d = k < N ? cover(p, x - 0.5, x + 0.5) : 0;
      for (let c = 0; c < 3; c++) out[o + c] = clamp01((pileC ? pileC[c] * pile : 0) + dc[c] * d);
    }
  };
}

// ---------- bouncing dot (optionally over a background) ----------
function bounceAt(v, u, phase = 0) {
  const L = L73 - 1, p = mod(v * u + phase, 2 * L);
  return p < L ? p : 2 * L - p;
}
function bounceModel(m, n) {
  const fg = colOf(m.fg), bg = colOf(m.bg), w = m.width || 1, sc = n > 1 ? (L73 - 1) / (n - 1) : 1;
  return (u, out) => {
    const x = bounceAt(m.v, u);
    for (let i = 0; i < n; i++) { const k = cover(i * sc, x - w / 2, x + w / 2); mixSet(out, i, bg, fg, Math.min(1, k)); }
  };
}

// ---------- shimmer: alternate LEDs in two colours swapping ----------
function shimmerModel(m, n) {
  const A = colOf(m.a), B = colOf(m.b), mid = [0, 1, 2].map(c => (A[c] + B[c]) / 2);
  return (u, out, rate) => {
    const half = m.swapS / Math.max(rate, 1e-6);                // real seconds per swap
    if (half < 1 / 25) { for (let i = 0; i < n; i++) set(out, i, mid, 0.9 + 0.1 * Math.sin(u * 40 + i)); return; }
    const q = mod(u / (2 * m.swapS), 1), ph = q < (m.duty ?? 0.5) ? 0 : 1;
    for (let i = 0; i < n; i++) set(out, i, ((i + ph) & 1) ? B : A);
  };
}

// ---------- phases: timeline of whole-bar steps (curtains, wipes, fades, breathe, jumps) ----------
// step: { d, base, fill?, from?: centre|ends|start|end, a?: [a0,a1], mix?, env?: [k0,k1], dot? }
// colour tokens: c / p / n = current / previous / next colour of `seq`, or a colour.
function phasesModel(m, n) {
  const seq = (m.seq || ['W']).map(colOf), L = seq.length, iters = m.alt ? 2 * L : L;
  const steps = m.steps, per = steps.reduce((s, x) => s + x.d, 0), cyc = per * iters;
  const half = (L73 - 1) / 2 + 0.5, sc = n > 1 ? (L73 - 1) / (n - 1) : 1;
  const tok = (x, j) => {
    const d = x.endsWith('~'), b = d ? x.slice(0, -1) : x;
    const c = b === 'c' ? seq[j % L] : b === 'p' ? seq[(j + L - 1) % L] : b === 'n' ? seq[(j + 1) % L] : null;
    return c ? (d ? dimOf(c) : c) : colOf(x);
  };
  const tmp = [0, 0, 0];
  return (u, out) => {
    const t = mod(u + (m.t0 || 0), cyc), j = Math.floor(t / per);
    let r = t - j * per, s = 0; while (s < steps.length - 1 && r >= steps[s].d) { r -= steps[s].d; s++; }
    const st = steps[s], f = clamp01(r / st.d), flip = m.alt && (j & 1);
    let base = tok(st.base, j);
    if (st.mix) { const b = tok(st.mix, j); base = [0, 1, 2].map(c => base[c] + (b[c] - base[c]) * f); }
    const env = st.env ? st.env[0] + (st.env[1] - st.env[0]) * f : 1;
    const fc = st.fill ? tok(st.fill, j) : null, a = st.a ? st.a[0] + (st.a[1] - st.a[0]) * f : 1;
    let from = st.from; if (flip) from = from === 'start' ? 'end' : from === 'end' ? 'start' : from;
    const dotX = st.dot ? bounceAt(st.dot.v, r) : null, dotC = st.dot ? tok(st.dot.c, j) : null;
    for (let i = 0; i < n; i++) {
      const x = i * sc;
      let k = 0;
      if (fc) {
        if (from === 'centre') { const e = a * half; k = cover(x, L73 / 2 - 0.5 - e, L73 / 2 - 0.5 + e); }
        else if (from === 'ends') { const e = a * half; k = cover(x, -0.5, e - 0.5) + cover(x, L73 - 0.5 - e, L73 - 0.5); }
        else if (from === 'start') k = cover(x, -0.5, a * L73 - 0.5);
        else k = cover(x, L73 - 0.5 - a * L73, L73 - 0.5);
        k = clamp01(k);
      }
      for (let c = 0; c < 3; c++) tmp[c] = clamp01((base[c] * (1 - k) + (fc ? fc[c] * k : 0)) * env);
      if (dotC) { const d = Math.min(1, cover(x, dotX - st.dot.w / 2, dotX + st.dot.w / 2)); for (let c = 0; c < 3; c++) tmp[c] += (dotC[c] - tmp[c]) * d; }
      set(out, i, tmp);
    }
  };
}

/** Effect-clock seconds of one full cycle (for the demo sequencer). */
function cycleOf(m) {
  if (!m) return 10;
  if (m.type === 'stack') return 73 * 74 / 2 / m.v + 73 * (m.gap || 0) + (m.hold ?? 1);
  if (m.type === 'phases') return m.steps.reduce((s, x) => s + x.d, 0) * (m.seq?.length || 1) * (m.alt ? 2 : 1);
  return 0;
}

function buildEffect(id, n) {
  const m = DATA.effects?.effects?.[id]?.model;
  if (!m) return null;
  switch (m.type) {
    case 'flow': return flowModel(m, n);
    case 'stack': return stackModel(m, n);
    case 'bounce': return bounceModel(m, n);
    case 'shimmer': return shimmerModel(m, n);
    case 'phases': return phasesModel(m, n);
    default: return null;
  }
}

/** 255: every effect in turn — 10.2 s each, or one full cycle when that is longer (≤ 90 s). */
function demoModel(speed, n) {
  const seq = []; let total = 0;
  for (let id = 1; id <= 100; id++) {
    const m = DATA.effects.effects[id]?.model, k = effectClock(m, speed), r = buildEffect(id, n);
    if (!r) continue;
    const dur = Math.min(90, Math.max(m.demoS ?? 10.2, cycleOf(m) / k));
    seq.push({ start: total, dur, r, k }); total += dur;
  }
  return (t, out) => {
    const x = mod(t, total);
    let lo = 0, hi = seq.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (seq[mid].start <= x) lo = mid; else hi = mid - 1; }
    const s = seq[lo]; s.r((x - s.start) * s.k, out, s.k);
  };
}

/** Built-in effect `id` at speed byte `speed`. Before the data loads: a plain rainbow drift. */
export function effectModel(id, speed = 50, n = 73) {
  const v = runSpeed(speed);
  let r = null, k = 1;
  return (t, out) => {
    if (!r && DATA.ready) {
      if (id === 255) { r = demoModel(speed, n); k = 1; }
      else { r = buildEffect(id, n); k = effectClock(DATA.effects?.effects?.[id]?.model, speed); }
    }
    if (r) { r(t * k, out, k); return; }
    for (let i = 0; i < n; i++) hsvInto(out, i * 3, (i / n - t * v / n) * 360, 1, 0.6);
  };
}

// =====================================================================================
// Music patterns
// =====================================================================================
/** The level the reference clips were recorded with (120 BPM, v = 100·e^(-5·frac(2t))), plus a
 *  loud 6 s chorus every 16 s so the "whole bar when loud" behaviour shows up too. */
export function grooveLevel(t) {
  const ph = mod(2 * t, 1), beat = Math.floor(2 * t), sect = mod(t, 16);
  const chorus = sect >= 10;
  const amp = chorus ? 100 : beat % 4 === 0 ? 100 : 82;
  const floor = chorus ? 62 + 18 * Math.sin(t * 1.3) : 0;
  return Math.max(floor, amp * Math.exp(-5 * ph));
}

function palLerp(pal, x, cyclic) {
  const L = pal.length;
  if (L === 1) return pal[0];
  const f = cyclic ? mod(x, 1) * L : clamp01(x) * (L - 1);
  const k = Math.floor(f) % L, w = f - Math.floor(f), a = pal[k], b = pal[cyclic ? (k + 1) % L : Math.min(L - 1, k + 1)];
  return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
}

/** One pattern's renderer: (t, out, v, dt), stateful (smoothing, peaks, bursts). */
function patternRenderer(m, F, B, n, seed) {
  const rnd = mulberry32(seed);
  const tok = c => (c === 'bg' ? B : c === 'fg' ? F : lin3(c));
  const pal = (m.palette || ['bg']).map(tok), P = m.params || {}, curve = m.levelCurve || [];
  const pick = () => pal[Math.floor(rnd() * pal.length) % pal.length];
  const L = s => (curve.length ? curve[Math.max(0, Math.min(curve.length - 1, Math.round(s)))] : s / 160);
  const type = m.type, origin = m.origin, mode = m.paletteMode;
  const fall = typeof P.fallLedsPerS === 'number' ? P.fallLedsPerS : 15.1;
  const peakFall = m.peak?.fallLedsPerS ?? 5.2;
  const scrollV = m.scroll?.ledsPerS ?? 17, cycleS = P.cycleS || 8.8, drift = P.driftCycleS || 22;
  const c0 = Math.floor(n / 2), half = n - c0;
  const span = type === 'centre' ? half : n;
  const loudAt = P.loudThreshold ?? 101;
  let s = 0, sPrev = 0, lastTrig = -9, wasRising = false, lit = 0, peak = 0, jitK = 1, jitAt = -1;
  let flash = null;
  const events = [];
  const posOf = d => (origin === 'LED73' ? n - 1 - d : d);
  // 'layout': fixed colours along the bar as in the ZENGGE app's picture of the pattern.
  const lay = P.layout || null;
  const layColour = i => {                                   // i = LED distance from LED 1
    const x = i / n, L = pal.length;
    if (lay === 'gradient') return palLerp(pal, x, false);
    if (lay === 'soft') return palLerp(pal, x * L, true);
    const bl = P.blockLeds || Math.max(3, Math.round(n / (L * 2)));
    const k = Math.floor(i / bl);
    if (lay === 'dashes' && i % bl >= bl - 2) return null;     // gap between dashes
    return pal[k % L];
  };
  const colourAt = (d, t) => {
    if (mode === 'layout') return layColour(origin === 'LED73' ? n - 1 - d : d) || [0, 0, 0];
    if (mode === 'scroll') return palLerp(pal, (d + t * scrollV) / (m.scroll?.paletteLeds || 73), true);
    if (mode === 'along') return palLerp(pal, d / (P.paletteMeasuredLeds || 46), false);
    if (mode === 'timeCycle') return palLerp(pal, t / cycleS, true);
    return pal[0];
  };
  let vNow = 0;
  const beatColour = t => (mode === 'byLevel' ? pal[Math.min(pal.length - 1, Math.floor(vNow / 100 * pal.length))]
    : mode === 'drift' ? palLerp(pal, t / drift, true) : mode === 'solid' ? pal[0] : pick());
  const add = (i, c, k) => { if (i < 0 || i >= n) return; const o = i * 3; out_[o] = Math.min(1, out_[o] + c[0] * k); out_[o + 1] = Math.min(1, out_[o + 1] + c[1] * k); out_[o + 2] = Math.min(1, out_[o + 2] + c[2] * k); };
  let out_ = null;

  function trigger(t) {
    const loud = s > loudAt;
    if (type === 'flash') {
      const c1 = beatColour(t);
      flash = { t0: t, len: L(s) * n, c1, c2: P.secondSegmentColour === 'independent random colour' ? pick() : c1 };
    } else if (type === 'burst') {
      const bl = P.burstLeds || [5, 12, 18], c = beatColour(t);
      if (loud) { const [a, b] = P.loudSegment || [1, n]; events.push({ t0: t, a: a - 1, len: b - a + 1, c, life: P.burstS || 0.28, loud: true }); }
      else events.push({ t0: t, a: 0, len: bl[0] + Math.round(rnd() * (bl[bl.length - 1] - bl[0])), c, life: P.burstS || 0.28 });
    } else if (type === 'sparkle') {
      const [lo, hi] = P.sparkLeds || [2, 6];
      const count = Math.max(1, Math.round(L(s) * n / ((lo + hi) / 2)));
      for (let k = 0; k < count; k++) {
        const len = lo + Math.round(rnd() * (hi - lo));
        events.push({ t0: t, a: Math.floor(rnd() * (n - len)), len, c: pick(), life: P.sparkLifeS || 0.4, side: rnd() < 0.5 });
      }
    }
  }

  return (t, out, v, dt) => {
    out_ = out; vNow = v;
    out.fill(0);
    s += (v - s) * (1 - Math.exp(-dt / 0.3));                   // the bar smooths the level (EMA ~0.3 s)
    const rising = s > sPrev + 0.05;
    if (rising && (!wasRising || t - lastTrig >= 0.3)) { lastTrig = t; trigger(t); }
    wasRising = rising; sPrev = s;

    if (type === 'fill' || type === 'centre') {
      let target = L(s) * span;
      if (P.jitter) { if (t - jitAt > 2 / 15) { jitAt = t; jitK = 0.4 + 0.6 * rnd(); } target *= jitK; }
      lit = target >= lit ? target : Math.max(target, lit - fall * dt);
      if (m.peak) peak = Math.max(lit, peak - peakFall * dt);
      const showFill = P.fillMode !== 'intermittent' || t - lastTrig < 0.3;
      const nLit = Math.round(lit);
      if (showFill) for (let d = 0; d < nLit && d < span; d++) {
        const c = colourAt(d, t);
        if (type === 'centre') { set(out, c0 - d, c); if (c0 + d < n) set(out, c0 + d, c); } else set(out, posOf(d), c);
      }
      if (m.peak && peak > 0.3) {
        const pd = Math.round(peak);
        for (let d = pd; d < pd + (m.peak.widthLeds || 2) && d < span; d++) {
          if (type === 'centre') { set(out, c0 - d, F); if (c0 + d < n) set(out, c0 + d, F); } else set(out, posOf(d), F);
        }
      }
    } else if (type === 'flash') {
      if (flash) {
        const age = t - flash.t0, life = P.flashS || 0.3;
        if (age < life) {
          const g = age < life * 0.7 ? 1 : 1 - (age - life * 0.7) / (life * 0.3), seg = (P.segments?.[0]?.[1] ?? 37);
          for (let d = 0; d < Math.round(flash.len) && d < n; d++) {
            const c = mode === 'layout' ? layColour(d) : (d < seg ? flash.c1 : flash.c2);
            if (c) set(out, posOf(d), c, g);
          }
        } else flash = null;
      }
    } else if (type === 'burst' || type === 'sparkle') {
      for (let k = events.length - 1; k >= 0; k--) {
        const e = events[k], f = (t - e.t0) / e.life;
        if (f >= 1 || f < 0) { events.splice(k, 1); continue; }
        if (e.loud) { for (let d = e.a; d < e.a + e.len; d++) { const c = mode === 'layout' ? layColour(d) : e.c; if (c) add(d, c, 1 - f); } continue; }
        const keep = e.len * (1 - f);                            // erodes from one side while it fades
        const from = type === 'burst' || e.side ? e.a + e.len - keep : e.a;
        for (let d = Math.ceil(from); d < from + keep; d++) {
          const c = mode === 'layout' ? layColour(posOf(d)) : e.c;
          if (c) add(posOf(d), c, type === 'burst' ? 1 - 0.6 * f : 1);
        }
      }
    } else if (type === 'streak') {
      const sp = P.spawnEveryS || 0.93, vel = m.scroll?.ledsPerS || 10, len = P.streakLeds || 6;
      const k1 = Math.floor(t / sp), k0 = Math.max(0, Math.floor((t - (n + len) / vel) / sp));   // stream starts empty
      for (let k = k0; k <= k1; k++) {
        if (mode === 'randomPerStreak' && hash(k * 3.1 + seed) < 0.2) continue;
        const c = mode === 'randomPerStreak' ? pal[Math.floor(hash(k * 7.7 + seed) * pal.length) % pal.length] : pal[0];
        const head = (t - k * sp) * vel;
        for (let d = Math.floor(head); d > head - len; d--) if (d >= 0 && d < n) add(posOf(d), c, 0.15 + 0.85 * (1 - (head - d) / len));
      }
    }
  };
}

/** Live mic -> `74 v`, as core/audio.js defaultCurve does. */
export const micToVolume = level => (level < 0.05 ? 0 : 55 + 45 * Math.pow(level, 0.9));

/**
 * Music pattern preview. mode = { display, pattern (1-16 | 1-30 | 'auto'), fg, bg }.
 * level(t) -> 0..100 (the app-mic volume); default = grooveLevel. Light bar: the one chosen
 * colour (fg) fills both slots, as the app sends it.
 */
export function musicModel({ display = 'strip', pattern = 1, fg = [255, 0, 255], bg = null } = {}, n = 73, level = grooveLevel) {
  const setName = display === 'screen' ? 'screen' : 'strip', max = setName === 'screen' ? 30 : 16;
  const F = lin3(fg), B = lin3(bg ?? fg);   // light bar: the app sends the colour in both slots; the bar reads BG
  const auto = pattern === 'auto';
  let cur = -1, r = null, lastT = null, t0 = 0;
  return (t, out) => {
    const p = auto ? (Math.floor(t / 8) % max) + 1 : Math.max(1, Math.min(max, pattern | 0));
    if (lastT === null || t < lastT || t - lastT > 1 || p !== cur || (!r.data && DATA.music?.[setName]?.[p])) {
      const m = DATA.music?.[setName]?.[p];
      cur = p; t0 = t;
      r = m ? patternRenderer(m, F, B, n, p * 101 + 7) : patternRenderer({ type: 'fill', origin: 'LED1', palette: ['fg'], peak: null }, F, B, n, 1);
      r.data = !!m;
      lastT = t;
    }
    const dt = Math.min(0.1, Math.max(0, t - lastT));
    lastT = t;
    r(t - t0, out, Math.max(0, Math.min(100, level(t))), dt);
  };
}

// =====================================================================================
// Two-colour (settled 0x41)
// =====================================================================================
const RUN60 = () => runSpeed(60);

export function settledModel({ mode = 1, fg = [255, 255, 255], bg = [0, 0, 0], speed = 50, dir = 0 } = {}, n = 73) {
  const F = lin3(fg), B = lin3(bg), K = [0, 0, 0], info = SETTLED[mode - 1] || SETTLED[0];
  const v = runSpeed(speed) * (info.rate || 1), slow = RUN60() / runSpeed(speed);
  const P = i => (dir ? n - 1 - i : i);                       // logical 0 = start end (LED 1 for dir 0)
  switch (mode) {
    case 2: return (t, out) => {                                // dot runs to the end and parks
      let left = Math.floor(mod(t * v, n * (n + 1) / 2)), k = 0;
      while (k < n && left >= n - k) { left -= n - k; k++; }
      for (let i = 0; i < n; i++) set(out, P(i), i >= n - k || i === left ? F : B);
    };
    case 3: return (t, out) => { const p = Math.floor(t * v); for (let i = 0; i < n; i++) set(out, P(i), mod(i - p, 4) === 0 ? F : B); };
    case 4: return (t, out) => {                                // 11-LED comet, bright head leading
      const head = Math.floor(mod(t * v, n));
      for (let i = 0; i < n; i++) { const d = mod(head - i, n); if (d < 11) set(out, P(i), F, 1 - 0.88 * d / 10); else set(out, P(i), B); }
    };
    case 5: return (t, out) => { const p = Math.floor(mod(t * v, n + 37)); for (let i = 0; i < n; i++) set(out, P(i), i <= p && i > p - 37 ? F : B); };
    case 6: return (t, out) => {                                // capsule on black, ~40 % drive
      const head = Math.floor(mod(t * v, n));
      for (let i = 0; i < n; i++) { const d = mod(head - i, n); set(out, P(i), d >= 10 ? K : d < 2 || d >= 8 ? F : B, 0.4); }
    };
    case 7: { const T = 12.5 * slow; return (t, out) => { const k = clamp01(mod(t, T + 2) / T); for (let i = 0; i < n; i++) set(out, i, F, k); }; }
    case 8: { const per = 0.664 * slow; return (t, out) => { const c = mod(t, per) < per * 0.183 ? F : B; for (let i = 0; i < n; i++) set(out, i, c); }; }
    case 9: return (t, out) => { const p = Math.floor(mod(t * v, n)); for (let i = 0; i < n; i++) set(out, P(i), i === p ? F : B); };
    case 10: return (t, out) => {                               // 15-LED soft band
      const c = mod(t * v, n);
      for (let i = 0; i < n; i++) {
        const d0 = Math.abs(i - c), d = Math.min(d0, n - d0);
        mixSet(out, P(i), B, F, d <= 2.5 ? 1 : d < 7.5 ? 1 - (d - 2.5) / 5 : 0);
      }
    };
    default: return (t, out) => { for (let i = 0; i < n; i++) set(out, i, F); };
  }
}

// =====================================================================================
// Zones (59): colours in LED order (colors[0] = LED 1, as painted / as the bar shows at rest)
// =====================================================================================
export function zonesModel({ colors = [], transition = 1, speed = 50, dir = 0 } = {}, n = 73) {
  const base = new Float32Array(n * 3), len = colors.length || 1;
  for (let i = 0; i < n; i++) {
    const c = colors[Math.min(len - 1, Math.floor(i * len / n))] || [0, 0, 0];
    base[i * 3] = c[0] / 255; base[i * 3 + 1] = c[1] / 255; base[i * 3 + 2] = c[2] / 255;
  }
  const tr = zoneMotion(transition);
  if (tr === 2) {                                              // hard 1-LED steps; dir 0 -> toward LED 73
    const v = runSpeed(speed), sg = dir ? -1 : 1;
    return (t, out) => {
      const off = Math.floor(t * v);
      for (let i = 0; i < n; i++) { const k = mod(i - sg * off, n) * 3, o = i * 3; out[o] = base[k]; out[o + 1] = base[k + 1]; out[o + 2] = base[k + 2]; }
    };
  }
  if (tr === 3 || tr === 6) {                                  // strobe / sparkle: random LEDs blank each tick
    const tick = zoneTick(speed), mask = new Uint8Array(n), pStart = tr === 3 ? 0.075 : 0.05;
    let maskK = null;
    return (t, out) => {
      const k = Math.floor(t / tick);
      if (tr === 3 && mod(k, 2) === 1) { out.fill(0); return; }
      if (k !== maskK) {
        maskK = k; mask.fill(0);
        const r = mulberry32((k * 2654435761) ^ 0x5eed);
        for (let i = 0; i < n; i++) if (r() < pStart) { const L = 1 + Math.floor(r() * 3); for (let j = i; j < i + L && j < n; j++) mask[j] = 1; i += L; }
      }
      for (let i = 0, o = 0; i < n; i++, o += 3) { const g = mask[i] ? 0 : 1; out[o] = base[o] * g; out[o + 1] = base[o + 1] * g; out[o + 2] = base[o + 2] * g; }
    };
  }
  return (t, out) => out.set(base);
}
