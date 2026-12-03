// Frame models of what the bar really shows, built from camera measurements (web/data/*).
// Every model returns a (t seconds, out Float32Array(n*3)) => void closure writing LINEAR light
// 0..1 at full brightness, LED 1 first. Used by preview.js (live preview, thumbnails) and
// scenes.js (scene previews), so both draw the same thing.
//
//   effectModel   built-in effects (42): replays the recorded clip, time-scaled by speed
//   musicModel    music patterns (73): per-pattern model from music.json driven by a 0-100 level
//   settledModel  two-colour modes (41) per modes.json
//   zonesModel    per-LED colours (59): still / running (hard 1-LED steps) / strobe / sparkle
import { DATA, runSpeed, zoneTick, effectRate, SETTLED, zoneMotion } from './catalog.js';

const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) LIN[i] = Math.pow(i / 255, 2.2);   // clip bytes are gamma-2.2 encoded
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
// Built-in effects: clip replay
// =====================================================================================
const FPS = 15, CLIP_LEDS = 73;
// Effects whose own recording stopped before the pile was full: they are effect 2's complete
// 38.6 s cycle recoloured (single-colour stacks) or mirrored (16 stacks at the LED 1 end).
const RECOLOUR = { 12: [1, 0, 0], 18: [1, 0, 0], 19: [0, 1, 0], 20: [0, 0, 1], 21: [1, 1, 0], 22: [1, 0, 1], 23: [0, 1, 1] };
const clipCache = new Map();

function clipInfo(id) {
  if (clipCache.has(id)) return clipCache.get(id);
  const meta = DATA.effects?.effects?.[id];
  if (!meta || !DATA.effectsBin) return null;
  let info;
  if (RECOLOUR[id] || id === 16) {
    const base = clipInfo(2);
    if (!base) return null;
    info = { ...base, recolour: RECOLOUR[id] || null, mirror: id === 16 };
  } else if (id === 255) {
    info = demoInfo();
  } else {
    const s = meta.dir === 'toward LED73' ? 1 : meta.dir === 'toward LED1' ? -1 : 0;
    const clipS = meta.frames / FPS;
    const period = !meta.loops && meta.cycleS > clipS ? meta.cycleS : clipS;   // 94: fade out the missing tail
    info = {
      off: meta.offset, frames: meta.frames, K: Math.max(meta.frames, Math.round(period * FPS)), s,
      d: (meta.ledsPerSec || 0) / FPS,
      // Hard colour changes stay hard; fades and both-way motion blend between frames.
      near: /strobe|shimmer|jump/.test(meta.family), recolour: null, mirror: false,
    };
  }
  clipCache.set(id, info);
  return info;
}

/** 255: the bar plays every effect in turn (~10 s each, or one full cycle of long effects). */
function demoInfo() {
  const seq = [];
  let total = 0;
  for (let id = 1; id <= 100; id++) {
    const m = DATA.effects.effects[id], c = RECOLOUR[id] || id === 16 ? DATA.effects.effects[2].cycleS : m?.cycleS || 10;
    const dur = c >= 10 ? c : Math.ceil(10 / c) * c;
    seq.push([id, total, dur]); total += dur;
  }
  return { demo: true, seq, total };
}

/** Write LED j of clip frame k (k ≥ frames = fading tail) into out at i, weighted. */
function addFrame(info, k, j, out, i, w) {
  const bin = DATA.effectsBin;
  let g = w;
  if (k >= info.frames) { g *= clamp01(1 - (k - info.frames + 1) / Math.max(1, info.K - info.frames)); k = info.frames - 1; }
  if (info.mirror) j = CLIP_LEDS - 1 - j;
  const b = info.off + (k * CLIP_LEDS + j) * 3, o = i * 3;
  if (info.recolour) {
    const v = LIN[Math.max(bin[b], bin[b + 1], bin[b + 2])] * g, c = info.recolour;
    out[o] += c[0] * v; out[o + 1] += c[1] * v; out[o + 2] += c[2] * v;
  } else {
    out[o] += LIN[bin[b]] * g; out[o + 1] += LIN[bin[b + 1]] * g; out[o + 2] += LIN[bin[b + 2]] * g;
  }
}

/** u = clip time (s, at the recorded speed 100). Between frames: motion-compensated for directional
 *  effects (shift the nearer frame by the measured LEDs/frame, whole-LED steps like the bar),
 *  nearest frame for hard cuts, linear blend for fades / curtains. */
function renderClip(info, u, out, n) {
  if (info.demo) {
    const x = mod(u, info.total);
    let k = 0; while (k < info.seq.length - 1 && x >= info.seq[k + 1][1]) k++;
    const [id, start] = info.seq[k];
    const sub = clipInfo(id);
    if (sub) renderClip(sub, x - start, out, n); else out.fill(0);
    return;
  }
  out.fill(0);
  const x = mod(u * FPS, info.K), k = Math.floor(x), fr = x - k, k1 = (k + 1) % info.K;
  const last = CLIP_LEDS - 1, sc = n > 1 ? last / (n - 1) : 0;
  const shA = Math.round(fr * info.d), shB = Math.round((1 - fr) * info.d);
  for (let i = 0; i < n; i++) {
    const j = Math.round(i * sc);
    if (info.s && info.d) {
      const ja = j - info.s * shA, jb = j + info.s * shB;
      const okA = ja >= 0 && ja <= last, okB = jb >= 0 && jb <= last;
      if (fr < 0.5 ? okA : !okB) addFrame(info, k, okA ? ja : j, out, i, 1);
      else addFrame(info, k1, okB ? jb : j, out, i, 1);
    } else if (info.near) {
      addFrame(info, fr < 0.5 ? k : k1, j, out, i, 1);
    } else {
      addFrame(info, k, j, out, i, 1 - fr);
      addFrame(info, k1, j, out, i, fr);
    }
  }
}

/** Built-in effect `id` at speed byte `speed`. Before the data loads: a plain rainbow drift. */
export function effectModel(id, speed = 50, n = 73) {
  const rate = effectRate(speed), v = runSpeed(speed);
  let info = null;
  return (t, out) => {
    if (!info && DATA.ready) info = clipInfo(id);
    if (info) { renderClip(info, t * rate, out, n); return; }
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
  const colourAt = (d, t) => {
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
          for (let d = 0; d < Math.round(flash.len) && d < n; d++) set(out, posOf(d), d < seg ? flash.c1 : flash.c2, g);
        } else flash = null;
      }
    } else if (type === 'burst' || type === 'sparkle') {
      for (let k = events.length - 1; k >= 0; k--) {
        const e = events[k], f = (t - e.t0) / e.life;
        if (f >= 1 || f < 0) { events.splice(k, 1); continue; }
        if (e.loud) { for (let d = e.a; d < e.a + e.len; d++) add(d, e.c, 1 - f); continue; }
        const keep = e.len * (1 - f);                            // erodes from one side while it fades
        const from = type === 'burst' || e.side ? e.a + e.len - keep : e.a;
        for (let d = Math.ceil(from); d < from + keep; d++) add(posOf(d), e.c, type === 'burst' ? 1 - 0.6 * f : 1);
      }
    } else if (type === 'streak') {
      const sp = P.spawnEveryS || 0.93, vel = m.scroll?.ledsPerS || 10, len = P.streakLeds || 6;
      const k1 = Math.floor(t / sp), k0 = Math.floor((t - (n + len) / vel) / sp);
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
  const F = lin3(fg), B = lin3(setName === 'screen' ? (bg ?? fg) : fg);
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
