// Screen sync: the bar follows what is on this computer's screen (like the ZENGGE app's camera
// mode, but reading the screen).
//
// Capture (one shared capture per page, 64x36 RGB frames):
//   - Mac app: native ScreenCaptureKit via LiveHouseNative.screen (screen-bridge.js), which
//     leaves the Live House window out of the picture.
//   - Browsers: getDisplayMedia. Needs a click to start; frames are read with
//     MediaStreamTrackProcessor where available so a background tab keeps its rate.
//
// Two output styles:
//   - single: the dominant colour of the region, sent with the bar's own fade (36 D1 R G B 00 T).
//     Mirrors the vendor camera mode (of/j + rf/c in ZENGGE 1.5.7): 8-level RGB palette, most
//     populous bucket's average; S and V rounded up to 0.1; skip colours in the same bucket at
//     the sensitivity's step; S < 0.1 -> 0 else 0.2..1 -> 0.8..1; V 0..1 -> 0.1..brightness.
//   - ambient: an edge band of the screen spread across the LEDs (left of screen = left end of
//     the bar, following the bar's "LED 1 on the right" setting), smoothed over time and sent as
//     static 59 frames at the live-scene rate.

import { cmd, zonesForBar, TRANSITION } from './protocol.js';

export const CAPTURE_W = 64, CAPTURE_H = 36;
const CAPTURE_FPS = 15;

// Vendor timings (rf/c m() / l() with the A3 fade flag): sample period ms, fade T, change step.
export const SENSITIVITY = {
  low: { label: 'Calm', period: 400, fade: 150, step: 0.08, alpha: 0.2 },
  mid: { label: 'Balanced', period: 200, fade: 70, step: 0.03, alpha: 0.4 },
  high: { label: 'Lively', period: 100, fade: 25, step: 0.01, alpha: 0.65 },
  max: { label: 'Instant', period: 60, fade: 15, step: 0, alpha: 0.9 },
};
export const REGIONS = [
  { id: 'full', label: 'Full screen' }, { id: 'centre', label: 'Centre' },
  { id: '16:9', label: '16:9' }, { id: '4:3', label: '4:3' },
];
export const STYLES = [{ id: 'single', label: 'One colour' }, { id: 'ambient', label: 'Ambient' }];
export const EDGES = [{ id: 'bottom', label: 'Bottom edge' }, { id: 'top', label: 'Top edge' }, { id: 'all', label: 'Whole height' }];
export const DEFAULT_SCREEN = { kind: 'screen', style: 'single', region: 'full', sensitivity: 'mid', boost: 40, edge: 'bottom' };

const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
const sens = m => SENSITIVITY[m?.sensitivity] || SENSITIVITY.mid;

// ---------------- capture ----------------

let cap = null;            // { native, frame, stop }
let starting = null;
const endWatchers = new Set();

function ended(why) {
  const c = cap;
  cap = null;
  try { c?.stop(); } catch { /* ignore */ }
  for (const f of endWatchers) f(why);
}

async function startNative() {
  const nat = globalThis.LiveHouseNative.screen;
  const c = { native: true, frame: null, frames: 0, stop: () => nat.stop() };
  await nat.start({ width: CAPTURE_W, height: CAPTURE_H, fps: CAPTURE_FPS },
    f => { c.frame = f; c.frames++; },
    why => { if (cap === c) ended(why || 'Screen capture stopped'); });
  return c;
}

async function startDisplay() {
  const md = navigator.mediaDevices;
  if (!md?.getDisplayMedia) throw new Error('Screen capture isn’t available in this browser');
  const stream = await md.getDisplayMedia({ video: { frameRate: CAPTURE_FPS }, audio: false, selfBrowserSurface: 'exclude', surfaceSwitching: 'include', monitorTypeSurfaces: 'include' });
  const track = stream.getVideoTracks()[0];
  const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(CAPTURE_W, CAPTURE_H) : Object.assign(document.createElement('canvas'), { width: CAPTURE_W, height: CAPTURE_H });
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const c = { native: false, frame: null, frames: 0, stopped: false };
  const grab = src => {
    g.drawImage(src, 0, 0, CAPTURE_W, CAPTURE_H);
    const rgba = g.getImageData(0, 0, CAPTURE_W, CAPTURE_H).data;
    const rgb = new Uint8Array(CAPTURE_W * CAPTURE_H * 3);
    for (let i = 0, o = 0; i < rgba.length; i += 4, o += 3) { rgb[o] = rgba[i]; rgb[o + 1] = rgba[i + 1]; rgb[o + 2] = rgba[i + 2]; }
    const st = track.getSettings?.() || {};
    c.frame = { w: CAPTURE_W, h: CAPTURE_H, data: rgb, aspect: st.width && st.height ? st.width / st.height : 0 };
    c.frames++;
  };
  let timer = 0;
  if (typeof MediaStreamTrackProcessor === 'function') {
    // Frames arrive as the screen changes and keep coming in a background tab.
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    let last = 0;
    (async () => {
      while (!c.stopped) {
        const { value: vf, done } = await reader.read().catch(() => ({ done: true }));
        if (done) break;
        try {
          const t = performance.now();
          if (t - last >= 1000 / CAPTURE_FPS - 5) { last = t; grab(vf); }
        } finally { vf.close(); }
      }
    })();
    c.stop = () => { c.stopped = true; reader.cancel().catch(() => {}); stream.getTracks().forEach(t => t.stop()); };
  } else {
    const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, srcObject: stream });
    await video.play();
    timer = setInterval(() => { if (video.readyState >= 2) grab(video); }, 1000 / CAPTURE_FPS);
    c.stop = () => { c.stopped = true; clearInterval(timer); stream.getTracks().forEach(t => t.stop()); video.srcObject = null; };
  }
  track.addEventListener('ended', () => { if (cap === c) ended('Screen sharing stopped'); });
  return c;
}

export const screenCapture = {
  get native() { return !!globalThis.LiveHouseNative?.screen; },
  get supported() { return this.native || !!globalThis.navigator?.mediaDevices?.getDisplayMedia; },
  get active() { return !!cap; },
  get frames() { return cap?.frames ?? 0; },
  latest() { return cap?.frame || null; },
  /** Start capturing (or reuse the running capture). In browsers call it from a click. */
  async acquire() {
    if (cap) return cap;
    if (!starting) {
      starting = (this.native ? startNative() : startDisplay())
        .then(c => { cap = c; return c; })
        .finally(() => { starting = null; });
    }
    return starting;
  },
  release() { if (cap) ended(null); },
  onEnded(f) { endWatchers.add(f); return () => endWatchers.delete(f); },
};

// ---------------- analysis ----------------

/** Pixel box of the region inside a w x h frame: [x0, y0, x1, y1). */
export function regionBox(region, w, h, aspect) {
  aspect ||= 16 / 10;
  // The 64x36 frame is the screen squashed; aspect maths uses the real screen shape.
  if (region === 'centre') return [Math.round(w * 0.25), Math.round(h * 0.25), Math.round(w * 0.75), Math.round(h * 0.75)];
  const want = region === '16:9' ? 16 / 9 : region === '4:3' ? 4 / 3 : 0;
  if (!want) return [0, 0, w, h];
  if (want < aspect) { const bw = Math.round(w * want / aspect); const x0 = Math.round((w - bw) / 2); return [x0, 0, x0 + bw, h]; }
  const bh = Math.round(h * aspect / want); const y0 = Math.round((h - bh) / 2); return [0, y0, w, y0 + bh];
}

function rgbToHsv(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 0) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return [h, mx > 0 ? d / mx : 0, mx];
}
function hsvToRgb(h, s, v) {
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m];
}

const counts = new Float32Array(512), sums = new Float64Array(512 * 3);
/**
 * Dominant colour of the box (vendor qf.d: 8 levels per channel, the fullest bucket's average),
 * 0..255. vivid 0..1 lets coloured buckets outweigh grey UI (0 = the vendor's plain count).
 */
export function dominantColour(frame, box, vivid = 0) {
  const { w, data } = frame;
  counts.fill(0); sums.fill(0);
  for (let y = box[1]; y < box[3]; y++) {
    for (let x = box[0], o = (y * w + box[0]) * 3; x < box[2]; x++, o += 3) {
      const r = data[o], g = data[o + 1], b = data[o + 2];
      const k = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
      counts[k]++; sums[k * 3] += r; sums[k * 3 + 1] += g; sums[k * 3 + 2] += b;
    }
  }
  let best = -1, bestScore = 0;
  for (let k = 0; k < 512; k++) {
    if (!counts[k]) continue;
    let score = counts[k];
    if (vivid > 0) {
      const n = counts[k], [, s, v] = rgbToHsv(sums[k * 3] / n / 255, sums[k * 3 + 1] / n / 255, sums[k * 3 + 2] / n / 255);
      score *= 1 + vivid * 6 * s * Math.sqrt(v);
    }
    if (score > bestScore) { bestScore = score; best = k; }
  }
  if (best < 0) return [0, 0, 0];
  const n = counts[best];
  return [sums[best * 3] / n, sums[best * 3 + 1] / n, sums[best * 3 + 2] / n];
}

/** Vendor colour shaping for the single style. rgb 0..255 in, 0..255 out (before the brightness byte). */
export function shapeSingle(rgb, brightness, boost) {
  let [h, s, v] = rgbToHsv(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
  s = Math.ceil(s * 10 - 1e-6) / 10; v = Math.ceil(v * 10 - 1e-6) / 10;   // vendor k(): round S, V up to 0.1
  const vendorS = s < 0.1 ? 0 : 0.8 + (s - 0.2) * 0.25;
  // boost 0..100: 0 keeps the screen's own saturation, 100 is the vendor curve and a bit more.
  const b = boost / 100;
  s = clamp01(s < 0.1 ? 0 : s + (vendorS - s) * Math.min(1, b * 1.25));
  v = 0.1 + v * (brightness / 100 - 0.1);
  return hsvToRgb(h, s, clamp01(v)).map(c => Math.round(c * 255));
}

/** Vendor change filter (m2.d.h): the colour's bucket at step*255. */
const bucketOf = (rgb, step) => {
  const q = Math.max(1, Math.round(step * 255));
  return `${Math.floor(rgb[0] / q)}-${Math.floor(rgb[1] / q)}-${Math.floor(rgb[2] / q)}`;
};

/**
 * Ambient: columns of an edge band averaged into n LED colours (linear 0..1), LED order.
 * LED 1 sits at the left of the screen unless flip (LED 1 on the right).
 */
export function edgeColours(frame, box, n, edge, flip, out) {
  const { w, data } = frame;
  const bh = box[3] - box[1];
  const band = edge === 'all' ? bh : Math.max(2, Math.round(bh * 0.3));
  const y0 = edge === 'top' ? box[1] : edge === 'all' ? box[1] : box[3] - band, y1 = y0 + band;
  const bw = box[2] - box[0];
  for (let i = 0; i < n; i++) {
    const pos = flip ? n - 1 - i : i;
    // Each LED averages a window of columns around its position (a bit wider than its share).
    const c = box[0] + ((pos + 0.5) / n) * bw, half = Math.max(1, bw / n);
    const xa = Math.max(box[0], Math.floor(c - half)), xb = Math.min(box[2], Math.ceil(c + half));
    let r = 0, g = 0, b = 0, cnt = 0;
    for (let y = y0; y < y1; y++) for (let x = xa, o = (y * w + xa) * 3; x < xb; x++, o += 3) {
      // sRGB-ish screen values to light: squaring keeps dark scenes dark on the LEDs.
      const R = data[o] / 255, G = data[o + 1] / 255, B = data[o + 2] / 255;
      r += R * R; g += G * G; b += B * B; cnt++;
    }
    out[i * 3] = cnt ? r / cnt : 0; out[i * 3 + 1] = cnt ? g / cnt : 0; out[i * 3 + 2] = cnt ? b / cnt : 0;
  }
  return out;
}

/** Push each LED's saturation up (boost 0..100) without changing its brightness. */
function boostSaturation(buf, boost) {
  const k = boost / 100 * 1.5;
  if (k <= 0) return;
  for (let o = 0; o < buf.length; o += 3) {
    const r = buf[o], g = buf[o + 1], b = buf[o + 2];
    const mx = Math.max(r, g, b);
    if (mx <= 0) continue;
    const mn = Math.min(r, g, b);
    const s = (mx - mn) / mx;
    if (s < 0.06) continue;   // greys stay grey
    const f = 1 + k;
    buf[o] = clamp01(mx - (mx - r) * f); buf[o + 1] = clamp01(mx - (mx - g) * f); buf[o + 2] = clamp01(mx - (mx - b) * f);
  }
}

// ---------------- session (owned by the driver) ----------------

/** What the stage preview shows: the last colours sent, linear 0..1 at full brightness, LED order. */
export const screenPreview = { buf: null, at: 0 };

/**
 * Runs screen sync on the bar until stop(). opts:
 *   link    ZenggeLink (sendLatest, connected, maxWrite)
 *   n       LED count; flip() -> LED 1 on the right; fps() -> ambient frame rate
 *   sleep   pacing sleep that survives background tabs; log(level, text); onError(message)
 */
export function startScreenSync(mode, brightness, { link, n, flip, fps, sleep, log, onError }) {
  const s = {
    mode: { ...mode }, b: brightness, stopped: false, sent: 0, skipped: 0, inFlight: false,
    lastBucket: null, smooth: new Float32Array(n * 3), cur: new Float32Array(n * 3), primed: false,
    since: performance.now(),
  };
  screenPreview.buf = new Float32Array(n * 3);
  const offEnded = screenCapture.onEnded(why => {
    if (s.stopped || !why) return;
    log('err', `screen sync: ${why}`);
    onError?.(why);
    stop();
  });

  const send = payload => {
    s.inFlight = true;
    link.sendLatest('frame', payload).then(
      ok => { s.inFlight = false; if (ok) s.sent++; },
      () => { s.inFlight = false; },
    );
  };

  const tickSingle = frame => {
    const m = s.mode, box = regionBox(m.region, frame.w, frame.h, frame.aspect);
    const dom = dominantColour(frame, box, (m.boost ?? 40) / 100);
    const sv = sens(m);
    const rgb = shapeSingle(dom, s.b, m.boost ?? 40);
    const bucket = sv.step ? bucketOf(rgb, sv.step) : rgb.join('-');
    const pv = screenPreview.buf, k = 100 / Math.max(1, s.b);
    for (let i = 0; i < n; i++) { pv[i * 3] = rgb[0] / 255 * k; pv[i * 3 + 1] = rgb[1] / 255 * k; pv[i * 3 + 2] = rgb[2] / 255 * k; }
    screenPreview.at = performance.now();
    if (bucket === s.lastBucket) { s.skipped++; return; }
    s.lastBucket = bucket;
    send(cmd.fadeColour(rgb, sv.fade));
  };

  const tickAmbient = frame => {
    const m = s.mode, box = regionBox(m.region, frame.w, frame.h, frame.aspect);
    edgeColours(frame, box, n, m.edge || 'bottom', flip(), s.cur);
    boostSaturation(s.cur, m.boost ?? 40);
    const a = s.primed ? sens(m).alpha : 1;
    for (let i = 0; i < s.cur.length; i++) s.smooth[i] += (s.cur[i] - s.smooth[i]) * a;
    s.primed = true;
    screenPreview.buf.set(s.smooth);
    screenPreview.at = performance.now();
    if (s.inFlight) { s.skipped++; return; }
    const g = Math.pow(Math.max(1, Math.min(100, s.b)) / 100, 2.2) * 255;
    const colors = new Array(n);
    for (let i = 0; i < n; i++) {
      colors[i] = [0, 1, 2].map(c => { const v = s.smooth[i * 3 + c] * g; return v < 0.5 ? 0 : Math.max(1, Math.min(255, Math.round(v))); });
    }
    send(cmd.zones(zonesForBar(colors, TRANSITION.STATIC), TRANSITION.STATIC, 0, 0));
  };

  async function loop() {
    try { await screenCapture.acquire(); }
    catch (err) {
      const msg = err?.name === 'NotAllowedError' && !screenCapture.native
        ? 'Screen sharing was blocked. Press Start in the Screen tab to share a screen.'
        : `Couldn’t capture the screen: ${err?.message || err}`;
      log('err', `screen sync: ${msg}`);
      onError?.(msg);
      stop();
      return;
    }
    log('info', `screen sync: ${s.mode.style} from ${screenCapture.native ? 'native capture' : 'shared screen'}`);
    let mark = performance.now(), markSent = 0;
    while (!s.stopped && link.connected) {
      const frame = screenCapture.latest();
      if (frame) {
        try { (s.mode.style === 'ambient' ? tickAmbient : tickSingle)(frame); }
        catch (err) { log('err', `screen sync: ${err.message}`); }
      }
      const t = performance.now();
      if (t - mark >= 10000) {
        log('info', `screen sync: ${((s.sent - markSent) * 1000 / (t - mark)).toFixed(1)} sends/s, ${screenCapture.frames} frames captured`);
        mark = t; markSent = s.sent;
      }
      const period = s.mode.style === 'ambient' ? 1000 / fps() : sens(s.mode).period;
      await sleep(period);
    }
    if (!s.stopped) stop();
  }

  function stop() {
    if (s.stopped) return;
    s.stopped = true;
    offEnded();
    screenCapture.release();
    screenPreview.buf = null;
    log('info', `screen sync: stopped after ${s.sent} sends`);
  }

  loop();
  return {
    get stopped() { return s.stopped; },
    get style() { return s.mode.style; },
    update(mode, brightness) {
      const restyled = mode.style !== s.mode.style;
      s.mode = { ...mode };
      if (brightness !== s.b || restyled) s.lastBucket = null;
      s.b = brightness;
      if (restyled) s.primed = false;
    },
    stop,
  };
}
