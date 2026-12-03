// Previews of what the bar shows for a mode. makeSource(mode) returns a
// (t seconds, out Float32Array(n*3)) => void closure that writes LINEAR light 0..1 at full
// brightness, LED 1 first (the caller applies brightness).
//
// Effects, music, two-colour and zones previews come from the camera-measured models in
// models.js (effects are parametric models fitted to the footage); scenes delegate to scenes.js, which uses the
// same models, so a scene preview looks like the bar.
import { effectModel, musicModel, settledModel, zonesModel, grooveLevel, micToVolume, hsvInto } from './models.js';
import { scenePreview } from './scenes.js';

export { hsvInto };
const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
const mod = (a, m) => ((a % m) + m) % m;
const fill = (out, r, g, b) => { for (let o = 0; o < out.length; o += 3) { out[o] = r; out[o + 1] = g; out[o + 2] = b; } };

// ---------- music: live mic level when listening, else the recorded 120 BPM groove ----------
function musicSource(mode, n, audio) {
  const sens = (mode.sensitivity ?? 100) / 100;
  const level = t => {
    const v = audio && audio.state === 'live' ? micToVolume(audio.level || 0) : grooveLevel(t);
    return v * (0.4 + 0.6 * sens);
  };
  return musicModel(mode, n, level);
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
  const srcs = list.map(id => effectModel(id, speed, n));
  return (t, out) => srcs[Math.floor(t / 10) % srcs.length](mod(t, 10), out);
}

// ---------- entry ----------
export function makeSource(mode, { n = 73, audio = null } = {}) {
  switch (mode?.kind) {
    case 'colour': {
      const tmp = new Float32Array(3);
      hsvInto(tmp, 0, mode.h ?? 0, (mode.s ?? 100) / 100, 1);
      return (t, out) => fill(out, tmp[0], tmp[1], tmp[2]);
    }
    case 'effect': return effectModel(mode.n ?? 1, mode.speed ?? 50, n);
    case 'music': return musicSource(mode, n, audio);
    case 'pixels': return zonesModel(mode, n);
    case 'settled': return settledModel(mode, n);
    case 'diy': return diySource(mode, n);
    case 'favcycle': return favCycleSource(mode, n);
    case 'scene': {
      let src = null;
      try { src = scenePreview(mode.id, { n, speed: mode.speed ?? 50, style: mode.style, audio, params: mode.params }); } catch { src = null; }
      return typeof src === 'function' ? src : (t, out) => out.fill(0);
    }
    default: return (t, out) => out.fill(0);
  }
}
