// Microphone loudness engine shared by music previews and the "app mic" music mode.
// The raw mic signal is measured in an AudioWorklet (RMS + ~150 Hz low-passed bass RMS, ~50 blocks/s),
// then auto-ranged so quiet rooms and loud parties both use the full 0..1 range.

const BLOCK_HZ = 50;

// Inline worklet so no extra file has to be served. One-pole low-pass for the bass band.
const WORKLET_SRC = `
class LevelProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.round(sampleRate / ${BLOCK_HZ});
    this.a = 1 - Math.exp(-2 * Math.PI * 150 / sampleRate);
    this.lp = 0; this.sum = 0; this.bass = 0; this.count = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      const x = ch[i];
      this.lp += this.a * (x - this.lp);
      this.sum += x * x; this.bass += this.lp * this.lp;
      if (++this.count >= this.size) {
        this.port.postMessage({ rms: Math.sqrt(this.sum / this.count), bass: Math.sqrt(this.bass / this.count), dt: this.count / sampleRate });
        this.sum = this.bass = this.count = 0;
      }
    }
    return true;
  }
}
registerProcessor('level-processor', LevelProcessor);`;

const db = (rms) => 20 * Math.log10(rms + 1e-9);
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

/**
 * Pure auto-ranging meter. Feed it one block at a time: process(rms, bassRms, dt seconds).
 * Floor follows the quiet parts slowly, ceiling jumps up to peaks and decays ~1.5 dB/s,
 * the window is kept ≥ 18 dB wide, and sensitivity (0..100) slides it ±9 dB.
 */
export function createMeter({ sensitivity = 50 } = {}) {
  const m = {
    sensitivity, level: 0, bass: 0, beat: 0, beats: 0,
    floor: -60, ceil: -30, time: 0,
    process(rms, bassRms, dt) {
      const d = db(rms);
      m.time += dt;
      // Floor: falls toward quieter input fast (0.5 s), rises slowly (3 s), so it sits in the quiet parts.
      m.floor += (d - m.floor) * (1 - Math.exp(-dt / (d < m.floor ? 0.5 : 3)));
      // Ceiling: instant attack, 1.5 dB/s decay.
      m.ceil = d > m.ceil ? d : m.ceil - 1.5 * dt;
      if (m.ceil < m.floor + 18) m.ceil = m.floor + 18;
      const shift = (m.sensitivity - 50) / 50 * 9;            // higher sensitivity → window lower → more level
      const lo = m.floor + 3 - shift, hi = m.ceil - shift;
      const raw = clamp01((d - lo) / (hi - lo));
      const rawBass = clamp01((db(bassRms) - lo) / (hi - lo));
      // Instant attack, ~180 ms exponential release (time-based, so block rate doesn't matter).
      const rel = Math.exp(-dt / 0.18);
      m.level = Math.max(raw, m.level * rel);
      m.bass = Math.max(rawBass, m.bass * rel);
      // Beat: bass energy > 1.4× its ~1 s average, 200 ms refractory, and audibly above the floor.
      const e = bassRms * bassRms;
      const isBeat = m.avgE !== undefined && e > 1.4 * m.avgE && db(bassRms) > m.floor && m.time - m.lastBeat > 0.2;
      m.avgE = m.avgE === undefined ? e : m.avgE + (e - m.avgE) * (1 - Math.exp(-dt / 1));
      if (isBeat) { m.lastBeat = m.time; m.beats++; }
      m.beat = Math.max(0, 1 - (m.time - m.lastBeat) / 0.2);
      return isBeat;
    },
    lastBeat: -1, avgE: undefined,
  };
  return m;
}

export class AudioEngine extends EventTarget {
  state = 'off';
  reason = '';
  #meter = createMeter();
  #ctx = null; #stream = null; #node = null; #timer = 0; #starting = null;

  get level() { return this.#meter.level; }
  get bass() { return this.#meter.bass; }
  get beat() { return this.#meter.beat; }
  get beats() { return this.#meter.beats; }
  get sensitivity() { return this.#meter.sensitivity; }
  set sensitivity(v) { this.#meter.sensitivity = Math.max(0, Math.min(100, +v || 0)); }

  #set(state, reason = '') {
    if (state === this.state && reason === this.reason) return;
    this.state = state; this.reason = reason;
    this.dispatchEvent(new Event('state'));
  }

  /** Call from a user tap. Resolves true once live. Idempotent: concurrent calls share one attempt. */
  start() {
    if (this.state === 'live') return Promise.resolve(true);
    if (this.#starting) return this.#starting;
    this.#starting = this.#start().finally(() => { this.#starting = null; });
    return this.#starting;
  }

  async #start() {
    if (!globalThis.navigator?.mediaDevices?.getUserMedia) {
      this.#set('unsupported', 'Microphone needs a secure (HTTPS) page and a browser that allows mic access.');
      return false;
    }
    if (this.#ctx) return this.#resume();                  // suspended: just resume inside this gesture
    this.#set('starting');
    try {
      // Raw mic: browser AGC/noise suppression would flatten loud and quiet into one level.
      this.#stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    } catch (e) {
      const denied = e?.name === 'NotAllowedError' || e?.name === 'SecurityError';
      this.#set(denied ? 'blocked' : 'unsupported', e?.message || String(e));
      return false;
    }
    this.#stream.getAudioTracks().forEach((t) => t.addEventListener('ended', () => this.stop()));
    const ctx = this.#ctx = new AudioContext({ latencyHint: 'interactive' });
    ctx.onstatechange = () => {
      if (this.#ctx !== ctx) return;
      this.#set(ctx.state === 'running' ? 'live' : ctx.state === 'closed' ? 'off' : 'suspended');
    };
    const src = ctx.createMediaStreamSource(this.#stream);
    const onBlock = (rms, bass, dt) => {
      this.#meter.process(rms, bass, dt);
      this.dispatchEvent(new Event('frame'));
    };
    if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
      try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      if (this.#ctx !== ctx) return false;                 // stopped while loading
      const node = this.#node = new AudioWorkletNode(ctx, 'level-processor');
      node.port.onmessage = ({ data }) => onBlock(data.rms, data.bass, data.dt);
      const mute = ctx.createGain(); mute.gain.value = 0;   // keep the node pulled by the graph
      src.connect(node).connect(mute).connect(ctx.destination);
    } else {
      // Older iOS Safari: two analysers (full band + 150 Hz low-pass) polled on a timer.
      const full = ctx.createAnalyser(), low = ctx.createAnalyser(), lp = ctx.createBiquadFilter();
      full.fftSize = low.fftSize = 1024; lp.type = 'lowpass'; lp.frequency.value = 150;
      src.connect(full); src.connect(lp).connect(low);
      const a = new Float32Array(1024), b = new Float32Array(1024);
      const rms = (buf) => { let s = 0; for (const v of buf) s += v * v; return Math.sqrt(s / buf.length); };
      let last = performance.now();
      this.#timer = setInterval(() => {
        if (ctx.state !== 'running') return;
        const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now;
        full.getFloatTimeDomainData(a); low.getFloatTimeDomainData(b);
        onBlock(rms(a), rms(b), dt);
      }, 1000 / BLOCK_HZ);
    }
    return this.#resume();
  }

  // Chrome/iOS may hand back a suspended context; resume can hang, so race it with 800 ms.
  async #resume() {
    const ctx = this.#ctx;
    if (ctx.state !== 'running') {
      await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 800))]);
    }
    if (this.#ctx !== ctx) return false;
    this.#set(ctx.state === 'running' ? 'live' : 'suspended');
    return this.state === 'live';
  }

  stop() {
    clearInterval(this.#timer); this.#timer = 0;
    if (this.#node) this.#node.port.onmessage = null;
    this.#stream?.getTracks().forEach((t) => t.stop());
    const ctx = this.#ctx;
    this.#ctx = this.#stream = this.#node = null;
    ctx?.close().catch(() => {});
    const s = this.#meter.sensitivity;
    this.#meter = createMeter({ sensitivity: s });
    if (this.state !== 'unsupported') this.#set('off');
  }

  /** Fake 120 BPM groove for previews when the mic is not live. No 'frame' events. */
  synthetic(t) {
    const phase = (t * 2) % 1;                             // 2 beats per second
    const kick = Math.exp(-phase * 7);
    const swell = Math.sin(t * 0.4) * 0.5 + 0.5;           // slow build / drop
    const level = Math.min(1, 0.15 + kick * (0.45 + swell * 0.4) + Math.abs(Math.sin(t * 13.7)) * 0.12);
    return { level, beat: Math.max(0, 1 - (phase * 0.5) / 0.2) }; // beat decays over 200 ms
  }
}

export const audio = new AudioEngine();

/**
 * Default level → `74 v` curve. GUESS from the measured bar response (v 25→15 LEDs, 50→15, 75→61, 100→73):
 * anything ≤50 lights the same ~15 LEDs and the steep part is 50..75, so we gate silence to 0 and
 * otherwise start just above the dead zone at 55. Tune on hardware; pass `curve` to override.
 */
export const defaultCurve = (level) => (level < 0.05 ? 0 : Math.round(55 + 45 * Math.pow(level, 0.9)));

/** Streams the engine's level to the bar as integers 0-100, paced by engine 'frame' events (≤25 Hz). */
export function createVolumeFeed(engine, { send, curve = defaultCurve }) {
  let running = false, inflight = false, lastAt = 0, lastV = -1;
  const push = (v, force = false) => {
    const now = performance.now();
    if (inflight || (!force && now - lastAt < 40)) return;   // ≤25 Hz, never queue behind a slow write
    if (!force && v === lastV && now - lastAt < 300) return; // dedupe, but keep-alive every 300 ms
    inflight = true; lastAt = now; lastV = v;
    Promise.resolve().then(() => send(v)).catch(() => {}).finally(() => { inflight = false; });
  };
  const onFrame = () => push(Math.max(0, Math.min(100, Math.round(curve(engine.level)))));
  const onState = () => { if (engine.state !== 'live') push(0, true); };
  return {
    get running() { return running; },
    start() {
      if (running) return;
      running = true; lastV = -1;
      engine.addEventListener('frame', onFrame);
      engine.addEventListener('state', onState);
    },
    stop() {
      if (!running) return;
      running = false;
      engine.removeEventListener('frame', onFrame);
      engine.removeEventListener('state', onState);
      inflight = false; push(0, true);                       // leave the bar dark, not frozen mid-level
    },
  };
}
