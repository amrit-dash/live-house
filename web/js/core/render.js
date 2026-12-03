// Canvas renderer for an addressable LED bar: aluminium housing, frosted diffuser with LED
// hot-spots, a tight halo and a soft wall-wash above and below the bar.
//
// Frames are LINEAR light 0..1 (byte/255 x brightness), LED 1 first, n*3 floats.
// Per frame the work is: tone-map n LEDs through a LUT into n x 1 ImageData, then a handful
// of drawImage calls that stretch those 1-px-tall strips with smoothing (the diffuser look).
// Every gradient, mask and the housing are baked once per resize.

const LUT_N = 1023;
const LUT = (() => {
  const lut = new Uint8ClampedArray(LUT_N + 1), W2 = 1.69, norm = (1 + 1 / W2) / 2;
  for (let i = 0; i <= LUT_N; i++) {
    const x = i / LUT_N;
    let y = (x * (1 + x / W2) / (1 + x)) / norm * 0.97;      // soft shoulder; lifts lows a little
    y = y <= 0.0031308 ? 12.92 * y : 1.055 * Math.pow(y, 1 / 2.4) - 0.055;   // linear -> sRGB
    lut[i] = Math.round(Math.min(1, y) * 255);
  }
  return lut;
})();
const enc = x => LUT[x <= 0 ? 0 : x >= 1 ? LUT_N : (x * LUT_N + 0.5) | 0];

const BINS = 24;               // horizontal resolution of the wall-wash

function mkCanvas(w = 1, h = 1) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
function pill(ctx, x, y, w, h, r = h / 2) {
  w = Math.max(0, w); h = Math.max(0, h);
  r = Math.max(0, Math.min(r, h / 2, w / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export class BarRenderer {
  /** true = draw LED 1 on the right (as mounted). */
  flip = false;

  constructor(canvas, { bloom = true, dots = true } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.bloom = bloom;
    this.dots = dots;
    this.n = 0;
    this.w = this.h = 0;
    this.last = null;
    this._amb = [0, 0, 0];
    // per-n strips
    this.strip = mkCanvas(); this.core = mkCanvas(); this.bins = mkCanvas(BINS, 1);
    this.binsCtx = this.bins.getContext('2d');
    this.binsImg = this.binsCtx.createImageData(BINS, 1);
    this.binAcc = new Float32Array(BINS * 4);
    // per-size layers
    this.housing = mkCanvas(); this.sheen = mkCanvas(); this.spots = mkCanvas(); this.hot = mkCanvas();
    this.washMask = mkCanvas(); this.wash = mkCanvas(); this.haloMask = mkCanvas(); this.halo = mkCanvas();
    this._resize();
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => { if (this._resize() && this.last) this.draw(this.last); });
      this.ro.observe(canvas);
    }
  }

  /** Average displayed sRGB colour [r,g,b] 0-255 of the last frame (for page tinting). Same array each call. */
  get ambient() { return this._amb; }

  destroy() { this.ro?.disconnect(); }

  _resize() {
    const dpr = Math.min(3, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (w === this.w && h === this.h && dpr === this.dpr) return false;
    this.dpr = dpr; this.w = w; this.h = h;
    this.canvas.width = w; this.canvas.height = h;
    this._layout();
    return true;
  }

  _setN(n) {
    this.n = n;
    this.strip.width = n; this.core.width = n;
    this.stripCtx = this.strip.getContext('2d'); this.coreCtx = this.core.getContext('2d');
    this.stripImg = this.stripCtx.createImageData(n, 1);
    this.coreImg = this.coreCtx.createImageData(n, 1);
    this._layout();
  }

  _layout() {
    const { w, h, dpr } = this, n = this.n || 73;
    // Bar geometry (device px)
    const barH = Math.max(10 * dpr, Math.min(h * 0.3, 44 * dpr, w * 0.07));
    const padX = Math.max(barH * 0.6, Math.min(w * 0.04, 28 * dpr));
    const bx = padX, by = (h - barH) / 2, bw = Math.max(1, w - padX * 2);
    const inset = Math.max(2 * dpr, barH * 0.2);
    const dx = bx + inset * 0.9, dy = by + inset, dw = Math.max(1, bw - inset * 1.8), dh = Math.max(1, barH - inset * 2);
    Object.assign(this, { bx, by, bw, barH, dx, dy, dw, dh, cell: dw / n });
    const r = Math.round;

    // Housing: brushed-aluminium body, end caps, diffuser channel, faint LED dies.
    const H = this.housing; H.width = w; H.height = h;
    let c = H.getContext('2d');
    const body = c.createLinearGradient(0, by, 0, by + barH);
    body.addColorStop(0, '#34312d'); body.addColorStop(0.12, '#24221f'); body.addColorStop(0.55, '#161513'); body.addColorStop(1, '#0b0a09');
    c.shadowColor = 'rgba(0,0,0,0.55)'; c.shadowBlur = barH * 0.35; c.shadowOffsetY = barH * 0.12;
    pill(c, bx, by, bw, barH, barH * 0.32); c.fillStyle = body; c.fill();
    c.shadowColor = 'transparent';
    c.lineWidth = Math.max(1, dpr * 0.75);
    c.strokeStyle = 'rgba(255,240,220,0.08)'; c.stroke();
    pill(c, bx + c.lineWidth, by + c.lineWidth, bw - c.lineWidth * 2, barH * 0.5, barH * 0.3);
    const top = c.createLinearGradient(0, by, 0, by + barH * 0.5);
    top.addColorStop(0, 'rgba(255,245,230,0.07)'); top.addColorStop(1, 'rgba(255,245,230,0)');
    c.fillStyle = top; c.fill();
    // end caps
    c.fillStyle = 'rgba(0,0,0,0.35)';
    c.fillRect(bx + barH * 0.32, by + barH * 0.1, Math.max(1, dpr), barH * 0.8);
    c.fillRect(bx + bw - barH * 0.32, by + barH * 0.1, Math.max(1, dpr), barH * 0.8);
    // channel
    pill(c, dx, dy, dw, dh); c.fillStyle = '#070706'; c.fill();
    c.strokeStyle = 'rgba(0,0,0,0.6)'; c.lineWidth = Math.max(1, dpr); c.stroke();
    if (this.dots) {
      c.fillStyle = 'rgba(255,248,235,0.045)';
      const s = Math.max(1, Math.min(this.cell * 0.32, dh * 0.4));
      for (let i = 0; i < n; i++) c.fillRect(r(dx + (i + 0.5) * this.cell - s / 2), r(dy + dh / 2 - s / 2), r(s), r(s));
    }
    this.channel = new Path2D();
    { const rr = Math.max(0, Math.min(dh, dw) / 2); const p = this.channel;
      p.moveTo(dx + rr, dy); p.arcTo(dx + dw, dy, dx + dw, dy + dh, rr); p.arcTo(dx + dw, dy + dh, dx, dy + dh, rr);
      p.arcTo(dx, dy + dh, dx, dy, rr); p.arcTo(dx, dy, dx + dw, dy, rr); p.closePath(); }

    // Sheen over the diffuser: darker top/bottom edges (curved lens), thin specular line.
    const S = this.sheen; S.width = Math.max(1, r(dw)); S.height = Math.max(1, r(dh));
    c = S.getContext('2d');
    const sh = c.createLinearGradient(0, 0, 0, S.height);
    sh.addColorStop(0, 'rgba(0,0,0,0.42)'); sh.addColorStop(0.28, 'rgba(0,0,0,0)');
    sh.addColorStop(0.7, 'rgba(0,0,0,0)'); sh.addColorStop(1, 'rgba(0,0,0,0.5)');
    c.fillStyle = sh; c.fillRect(0, 0, S.width, S.height);
    const spec = c.createLinearGradient(0, 0, 0, S.height * 0.35);
    spec.addColorStop(0, 'rgba(255,255,255,0)'); spec.addColorStop(0.45, 'rgba(255,255,255,0.07)'); spec.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = spec; c.fillRect(0, 0, S.width, S.height * 0.35);

    // Hot-spot mask: one soft ellipse per LED (alpha only).
    const P = this.spots; P.width = S.width; P.height = S.height;
    this.hot.width = S.width; this.hot.height = S.height;
    c = P.getContext('2d');
    const cell = S.width / n, ry = S.height * 0.62, rx = Math.max(cell * 0.62, 1);
    const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.25, 'rgba(255,255,255,0.75)');
    g.addColorStop(0.6, 'rgba(255,255,255,0.18)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    for (let i = 0; i < n; i++) {
      c.setTransform(rx, 0, 0, ry, (i + 0.5) * cell, S.height / 2);
      c.fillRect(-1, -1, 2, 2);
    }
    c.setTransform(1, 0, 0, 1, 0, 0);

    // Low-res glow buffers + their alpha masks.
    const gw = Math.max(8, Math.ceil(w / 6)), gh = Math.max(8, Math.ceil(h / 6));
    for (const k of ['wash', 'washMask', 'halo', 'haloMask']) { this[k].width = gw; this[k].height = gh; }
    this.gw = gw; this.gh = gh;
    const mask = (cv, reachY, reachX) => {
      const m = cv.getContext('2d'), cy = gh / 2;
      const v = m.createLinearGradient(0, 0, 0, gh);
      const span = Math.min(0.5, reachY / gh);
      v.addColorStop(0, 'rgba(255,255,255,0)');
      v.addColorStop(Math.max(0, 0.5 - span), 'rgba(255,255,255,0)');
      v.addColorStop(Math.max(0, 0.5 - span * 0.45), 'rgba(255,255,255,0.35)');
      v.addColorStop(0.5, 'rgba(255,255,255,1)');
      v.addColorStop(Math.min(1, 0.5 + span * 0.45), 'rgba(255,255,255,0.35)');
      v.addColorStop(Math.min(1, 0.5 + span), 'rgba(255,255,255,0)');
      v.addColorStop(1, 'rgba(255,255,255,0)');
      m.fillStyle = v; m.fillRect(0, 0, gw, gh);
      m.globalCompositeOperation = 'destination-in';
      const hz = m.createLinearGradient(0, 0, gw, 0), e = Math.min(0.45, reachX / gw);
      hz.addColorStop(0, 'rgba(255,255,255,0)'); hz.addColorStop(e, 'rgba(255,255,255,1)');
      hz.addColorStop(1 - e, 'rgba(255,255,255,1)'); hz.addColorStop(1, 'rgba(255,255,255,0)');
      m.fillStyle = hz; m.fillRect(0, 0, gw, gh);
      m.globalCompositeOperation = 'source-over';
      void cy;
    };
    mask(this.washMask, gh * 0.5, (padX + barH * 1.5) / 6 + 2);
    mask(this.haloMask, (barH / 6) * 1.5 + 1, (padX + barH * 0.5) / 6 + 1);
  }

  draw(frame) {
    this.last = frame;
    const n = (frame.length / 3) | 0;
    if (!n) return;
    if (n !== this.n) this._setN(n);
    const { ctx, w, h, flip } = this;

    // 1. tone-map into the n x 1 strips (+ whitened cores) and the wash bins
    const sd = this.stripImg.data, cd = this.coreImg.data, acc = this.binAcc;
    acc.fill(0);
    let sr = 0, sg = 0, sb = 0;
    for (let i = 0; i < n; i++) {
      const r = frame[i * 3], g = frame[i * 3 + 1], b = frame[i * 3 + 2];
      const j = flip ? n - 1 - i : i, o = j * 4;
      sd[o] = enc(r); sd[o + 1] = enc(g); sd[o + 2] = enc(b); sd[o + 3] = 255;
      const m = r > g ? (r > b ? r : b) : (g > b ? g : b), k = 0.3 * m * m;   // hot cores go towards white
      cd[o] = enc(r + (m - r) * k); cd[o + 1] = enc(g + (m - g) * k); cd[o + 2] = enc(b + (m - b) * k); cd[o + 3] = 255;
      const bi = ((j * BINS) / n) | 0;
      acc[bi * 4] += r; acc[bi * 4 + 1] += g; acc[bi * 4 + 2] += b; acc[bi * 4 + 3]++;
      sr += r; sg += g; sb += b;
    }
    this._amb[0] = enc(sr / n); this._amb[1] = enc(sg / n); this._amb[2] = enc(sb / n);
    this.stripCtx.putImageData(this.stripImg, 0, 0);
    this.coreCtx.putImageData(this.coreImg, 0, 0);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, w, h);

    // 2. wall-wash + halo (low-res, stretched up)
    if (this.bloom) {
      const bd = this.binsImg.data;
      for (let k = 0; k < BINS; k++) {
        const c = acc[k * 4 + 3] || 1;
        bd[k * 4] = enc(acc[k * 4] / c); bd[k * 4 + 1] = enc(acc[k * 4 + 1] / c); bd[k * 4 + 2] = enc(acc[k * 4 + 2] / c); bd[k * 4 + 3] = 255;
      }
      this.binsCtx.putImageData(this.binsImg, 0, 0);
      const { gw, gh } = this, sx = this.dx / 6, sw = this.dw / 6;
      this._glow(this.wash, this.bins, BINS, this.washMask, sx, sw, gw, gh);
      this._glow(this.halo, this.strip, n, this.haloMask, sx, sw, gw, gh);
      ctx.imageSmoothingEnabled = true;
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.42; ctx.drawImage(this.wash, 0, 0, w, h);
      ctx.globalAlpha = 0.55; ctx.drawImage(this.halo, 0, 0, w, h);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    }

    // 3. housing
    ctx.drawImage(this.housing, 0, 0);

    // 4. diffuser: smooth stretched strip, LED hot-spots, lens sheen
    const { dx, dy, dw, dh } = this;
    ctx.save();
    ctx.clip(this.channel);
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = 0.92;
    ctx.drawImage(this.strip, 0, 0, n, 1, dx, dy, dw, dh);
    ctx.globalAlpha = 1;
    if (this.dots) {
      const hc = this.hot.getContext('2d'), hw = this.hot.width, hh = this.hot.height;
      hc.globalCompositeOperation = 'copy';
      hc.imageSmoothingEnabled = false;
      hc.drawImage(this.core, 0, 0, n, 1, 0, 0, hw, hh);
      hc.globalCompositeOperation = 'destination-in';
      hc.drawImage(this.spots, 0, 0);
      hc.globalCompositeOperation = 'source-over';
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.55;
      ctx.drawImage(this.hot, dx, dy, dw, dh);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.drawImage(this.sheen, dx, dy, dw, dh);
    ctx.restore();
  }

  _glow(dst, src, srcW, mask, x, wdt, gw, gh) {
    const c = dst.getContext('2d');
    c.globalCompositeOperation = 'copy';
    c.imageSmoothingEnabled = true;
    c.drawImage(src, 0, 0, srcW, 1, x, 0, wdt, gh);
    c.globalCompositeOperation = 'source-over';
    c.drawImage(src, 0, 0, 1, 1, 0, 0, x + 0.5, gh);                    // spill the end colours outward;
    c.drawImage(src, srcW - 1, 0, 1, 1, x + wdt - 0.5, 0, gw - x - wdt + 0.5, gh);   // the mask fades them
    c.globalCompositeOperation = 'destination-in';
    c.drawImage(mask, 0, 0);
    c.globalCompositeOperation = 'source-over';
  }
}

// ---------- thumbnails ----------
// One n×1 scratch strip PER thumbnail canvas. WebKit (Safari, the Mac app's WKWebView) defers
// drawImage from a canvas, so a single shared strip got overwritten by the next tile before it was
// drawn and every tile showed its neighbour's animation.
const strips = new WeakMap();

/** Cheap static strip for cards: smooth diffused colours in a rounded pill. */
export function drawThumb(canvas, frame, flip = false) {
  const n = (frame.length / 3) | 0;
  if (!n) return;
  const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
  const r = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round((r.width || canvas.width / dpr) * dpr)), h = Math.max(1, Math.round((r.height || canvas.height / dpr) * dpr));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  let st = strips.get(canvas);
  if (!st || st.strip.width !== n) {
    const strip = mkCanvas(n, 1), sctx = strip.getContext('2d');
    st = { strip, sctx, img: sctx.createImageData(n, 1) };
    strips.set(canvas, st);
  }
  const { strip: thumbStrip, sctx: thumbCtx, img: thumbImg } = st;
  const d = thumbImg.data;
  for (let i = 0; i < n; i++) {
    const o = (flip ? n - 1 - i : i) * 4;
    d[o] = enc(frame[i * 3]); d[o + 1] = enc(frame[i * 3 + 1]); d[o + 2] = enc(frame[i * 3 + 2]); d[o + 3] = 255;
  }
  thumbCtx.putImageData(thumbImg, 0, 0);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  pill(ctx, 0, 0, w, h, Math.min(h / 2, 6 * dpr));
  ctx.clip();
  ctx.fillStyle = '#070706'; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(thumbStrip, 0, 0, n, 1, 0, 0, w, h);
  const g = ctx.createLinearGradient(0, 0, 0, h);   // per call, not per LED: thumbs are drawn rarely
  g.addColorStop(0, 'rgba(0,0,0,0.3)'); g.addColorStop(0.35, 'rgba(0,0,0,0)'); g.addColorStop(0.7, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  ctx.restore();
}
