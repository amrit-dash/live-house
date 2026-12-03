// ZenggeBar: device driver for the ZENGGE LEDnetWF "Symphony" bar.
// Holds the desired state ({ on, brightness, mode }) and keeps the bar in step with it:
// latest-wins, at most one resend per 150 ms, power-on guard, scene engine, app-mic volume feed.
import { cmd, zonesForBar, parseStripConfig, parseMusic, parseSettled, parsePowerOn, rawReply, TRANSITION, hexToBytes } from './protocol.js';
import { ZenggeLink, requestDevice, findDevice, bluetoothSupported, hex } from './ble.js';
import { createSceneEngine, isLiveStyle } from './scenes.js';
import { createLiveStream, quantize, sceneClock, isFlow, flowCycle, segSeconds, flowTexture, flowRotate, flowPeriod, FLOW } from './live.js';
import { runSpeed } from './catalog.js';
import { resolveParams, assignParams } from './sceneparams.js';
import { audio, createVolumeFeed } from '../../core/audio.js';
import { buildTimersPacket, parseTimers, sameSlots } from './timers.js';
import { startScreenSync } from './screensync.js';

const THROTTLE_MS = 150;
const LOG_MAX = 200;
const DEFAULT_PIXELS = 73;
/** Live scenes: one steady frame clock (the bar applies ~7-18 frames/s; ticks that find a write in flight are skipped). */
// Live-scene frame rate: 16 fps when a frame needs two writes (browsers); 30 when the host can send a
// whole 237-byte frame in one write (see ble.js maxWrite). LiveHouseNative.liveFps() can override.
// The bar displays ~10 updates/s (camera-measured); sending more makes it drop frames unevenly (jank).
// Default 10, user-tunable per device (settings.liveFps); one-write frames (MTU ≥ 237) allow more.
/** Every LED the same colour (±1 per channel)? */
const isUniform = (bytes, n) => {
  for (let i = 1; i < n; i++) for (let c = 0; c < 3; c++) if (Math.abs(bytes[i * 3 + c] - bytes[c]) > 1) return false;
  return true;
};
const liveFps = (link, settings) => Number(globalThis.LiveHouseNative?.liveFps?.()) || Number(settings?.liveFps) || (link.maxWrite >= 237 ? 20 : 10);
const LIVE_REPORT_MS = 10000;

/**
 * Sleep that keeps its pace in a hidden tab: page timers get throttled to ≥1 s there, a
 * dedicated worker's timers don't. Falls back to setTimeout (the Mac app's WKWebView keeps
 * page timers running in the background anyway).
 */
let tickWorker, tickSeq = 0;
const tickWaits = new Map();
function sleep(ms) {
  if (tickWorker === undefined) {
    tickWorker = null;
    try {
      const src = 'onmessage = e => setTimeout(() => postMessage(e.data[0]), e.data[1]);';
      const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      w.onmessage = e => { const r = tickWaits.get(e.data); tickWaits.delete(e.data); r?.(); };
      w.onerror = () => { tickWorker = null; for (const r of tickWaits.values()) r(); tickWaits.clear(); };
      tickWorker = w;
    } catch { tickWorker = null; }
  }
  return new Promise(resolve => {
    if (!tickWorker) { setTimeout(resolve, ms); return; }
    const id = ++tickSeq;
    tickWaits.set(id, resolve);
    tickWorker.postMessage([id, ms]);
  });
}
const nowMs = () => (globalThis.performance ? performance.now() : Date.now());

const clone = o => (o == null ? o : JSON.parse(JSON.stringify(o)));
const keyOf = m => JSON.stringify(m ?? null);
const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(+v || 0)));
const isAppMusic = m => m?.kind === 'music' && m.source === 'app';
/** Fixed / DIY modes have no brightness byte: scale colours linearly (the app uses HSV value). */
const scaleRgb = (c = [0, 0, 0], b) => c.map(v => (v > 0 ? Math.max(1, Math.round(v * b / 100)) : 0));

function rgbToHsv([r, g, b]) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h: Math.round(h), s: max ? Math.round(d / max * 100) : 0, v: Math.round(max / 255 * 100) };
}

/** Turn a parsed 81 reply into { on, brightness?, mode } (mode null when it can't be expressed). */
function stateFromBar(s) {
  const out = { on: !!s.on, brightness: null, mode: null };
  if (s.mode === 'effect') {
    out.mode = { kind: 'effect', n: s.effect, speed: clampInt(s.speed, 1, 100) };
    out.brightness = clampInt(s.brightness, 1, 100);
  } else if (s.mode === 'settled') {
    // Fixed mode: colours carry the brightness (HSV value), so report full-value colours.
    const v = Math.max(1, ...s.fg, ...s.bg) / 255;
    const up = c => c.map(x => Math.round(x / v));
    out.mode = { kind: 'settled', mode: s.settled, fg: up(s.fg), bg: up(s.bg), speed: clampInt(s.speed, 1, 100), dir: 0 };
    out.brightness = clampInt(v * 100, 1, 100);
  } else if (s.mode === 'static' && s.rgb) {
    const { h, s: sat, v } = rgbToHsv(s.rgb);
    out.mode = { kind: 'colour', h, s: sat };
    out.brightness = clampInt(v, 1, 100);
  } else if (s.mode === 'music') {
    // The 81 reply doesn't say which mic: assume the bar's own (no feed needed).
    out.mode = { kind: 'music', source: 'bar', display: 'strip', pattern: s.effect === 0xff ? 'auto' : clampInt(s.effect, 1, 30), fg: s.fg || [255, 255, 255], bg: [0, 0, 0], sensitivity: 100 };
  }
  return out;
}

/** Default 'app closed' sensitivity as a share of the open one (user can set it exactly). */
const CLOSED_SENS_FACTOR = 0.8;

export class ZenggeBar extends EventTarget {
  static type = 'zengge-bar';
  static label = 'LED bar';
  static capabilities = { power: true, brightness: true, colour: true, effects: true, scenes: true, music: true, pixels: true, settled: true, diy: true, favcycle: true, stripConfig: true, clock: true };

  /** Picker (user gesture). hint = { mac, name, company } from a share link. Returns { deviceId, name, hint }. */
  static async pair(hint) {
    const d = await requestDevice(hint);
    const real = d.name && d.name !== 'undefined' ? d.name : null;
    return { deviceId: d.id, name: real || 'LED bar', hint: real ? { name: real } : {} };
  }
  static get supported() { return bluetoothSupported(); }

  status = 'disconnected';
  state;
  barState = null;
  pixels = DEFAULT_PIXELS;
  /** Last strip setup read from the bar (63 reply) or null. */
  config = null;
  log = [];
  /** Volume packets sent since the feed last started (not logged one by one). */
  volumeSent = 0;

  #link = new ZenggeLink();
  #engine;
  #feed;
  #sent = null;          // last state actually pushed to the bar ({on, brightness, mode}) or null = unknown
  #barOn = null;         // what we believe the bar's power is (from replies and our own sends)
  #dirty = false;
  #applying = false;
  #applyTimer = null;
  #lastApply = 0;
  #adopted = false;      // bar state was considered for adoption on this instance's first connect
  #idleTimer = null;
  #barReplies = 0;       // count of 81 replies, to wait for a fresh one after connecting
  #stream = null;        // live scene streamer { id, speed, b, gen, buf, frames, dropped, ... } or null
  #screen = null;        // screen sync session (screensync.js) or null

  constructor(record) {
    super();
    this.record = record;
    record.settings ||= {};
    record.ble ||= {};
    const st = record.state || {};
    this.state = {
      on: st.on ?? true,
      brightness: clampInt(st.brightness ?? 80, 1, 100),
      mode: clone(st.mode) ?? null,
    };

    this.#engine = createSceneEngine({ send: p => this.#sendForEngine(p), cmd, n: this.pixels });
    this.#feed = createVolumeFeed(audio, { send: v => this.#sendVolume(v) });

    this.#link.addEventListener('log', e => this.#log(e.detail.level, e.detail.text));
    // Identity from the bar's advert (MAC, company id): stored so share links can find this exact bar.
    this.#link.addEventListener('identity', e => {
      const { company, mac, name } = e.detail, h = this.record.ble.hint ||= {};
      if (h.mac === mac && h.company === company) return;
      Object.assign(h, { company, mac }, name && name !== 'undefined' ? { name } : {});
      this.#log('info', `bar identity ${mac}`);
      this.dispatchEvent(new CustomEvent('state', { detail: this.state }));
    });
    this.#link.addEventListener('status', e => this.#onLinkStatus(e.detail));
    this.#link.addEventListener('state', e => this.#onBarState(e.detail));
    this.#link.addEventListener('config', e => {
      this.config = e.detail;
      const px = e.detail?.pixels;
      if (px > 0 && px <= 2048 && px !== this.pixels) {
        this.pixels = px;
        this.#engine.stop?.();
        this.#engine = createSceneEngine({ send: p => this.#sendForEngine(p), cmd, n: px });
      }
      this.#log('info', `strip: ${e.detail.pixels} px, ${e.detail.ic}, ${e.detail.wiring}`);
    });
  }

  get name() { return this.record.name; }
  /** Live scene being streamed: { id, fps } or null. */
  get streaming() { const s = this.#stream; return s && !s.stopped ? { id: s.id, fps: s.fps } : null; }
  get connected() { return this.status === 'connected'; }

  // ---------------- connection ----------------

  /** Reconnect the known device, or show the picker when interactive and it isn't known. */
  async connect({ interactive = false } = {}) {
    if (this.status !== 'disconnected') return this.connected;
    if (!bluetoothSupported()) { this.#log('err', 'Web Bluetooth not available'); return false; }
    let device = await findDevice(this.record.ble.deviceId);
    if (!device && interactive) {
      device = await requestDevice(this.record.ble.hint);
      if (this.record.ble.deviceId !== device.id) {
        this.record.ble.deviceId = device.id;
        this.#log('info', `paired ${device.name || device.id}`);
      }
    }
    if (!device) { this.#log('info', 'bar not known to this browser yet: connect interactively'); return false; }
    this.#touch();
    try { await this.#link.open(device); }
    catch (err) { this.#emit('status', { status: this.status, reason: err.message }); return false; }
    return this.#link.connected;
  }

  async disconnect() {
    await this.prepareForClose().catch(() => {});
    this.#stopDynamic();
    this.#link.disconnect();
  }

  // Bar-mic music reacts far harder with nothing connected (measured: calm while any central
  // holds a connection, wild once it drops), so a sensitivity tuned with the app open is too
  // high once it closes. Just before letting go, hand the bar the "app closed" sensitivity; the
  // next connect finds it differs and puts the open value back.
  get closedSensitivity() {
    const set = this.record.settings?.closedSensitivity;
    return set ?? Math.max(1, Math.round((this.state.mode?.sensitivity ?? 100) * CLOSED_SENS_FACTOR));
  }

  async prepareForClose() {
    const m = this.state.mode;
    if (!this.connected || !this.state.on || m?.kind !== 'music' || m.source !== 'bar') return false;
    const sens = this.closedSensitivity;
    if (sens === (m.sensitivity ?? 100)) return false;
    await this.#send(this.#musicPayload({ ...m, sensitivity: sens }, this.state.brightness));
    this.#sent = null;
    this.#log('info', `app closing: bar keeps music at sensitivity ${sens}`);
    return true;
  }

  #onLinkStatus({ state, reason }) {
    const prev = this.status;
    this.status = state;
    if (state === 'connected') {
      this.#touch();
      this.syncClock().catch(() => {});
      // Wait for the post-connect refresh (link emits 'state' before resolving open()).
      const seen = this.#barReplies;
      queueMicrotask(() => this.#afterConnect(seen));
    } else if (state === 'disconnected') {
      this.#stopDynamic();
      this.#sent = null;
      this.#barOn = null;
      clearTimeout(this.#applyTimer); this.#applyTimer = null;
      clearTimeout(this.#idleTimer);
    }
    if (prev !== state || reason) this.#emit('status', { status: state, reason });
  }

  async #afterConnect(seen) {
    // Give the link's initial strip-config + state query a chance to land.
    const start = Date.now();
    while (this.connected && this.#barReplies === seen && Date.now() - start < 9000) await new Promise(r => setTimeout(r, 100));
    if (!this.connected) return;
    if (!this.#adopted) {
      this.#adopted = true;
      if (!this.state.mode && this.#barReplies !== seen) {
        const b = stateFromBar(this.barState);
        // The 81 reply lacks the music settings (mic, pattern set, colours, sensitivity): ask with 72.
        if (b.mode?.kind === 'music') {
          const mu = await this.#link.request(cmd.musicQuery(), parseMusic, 2500).catch(() => null);
          if (mu) {
            Object.assign(b.mode, { source: mu.source, display: mu.display, pattern: mu.pattern, fg: mu.fg, bg: mu.bg, sensitivity: mu.sensitivity || 100 });
            if (mu.brightness) b.brightness = mu.brightness;
          }
        }
        if (!this.connected) return;
        this.state = { on: b.on, brightness: b.brightness ?? this.state.brightness, mode: b.mode };
        this.#sent = clone(this.state);
        this.#log('info', 'adopted the bar\'s current state');
        this.#emit('state', this.state);
        return;
      }
    }
    // Bar-mic music already running with our settings: leave it alone. Re-sending 73 (and the
    // power-on before it) restarts the bar's music engine and resets its level tracking, so every
    // reconnect (e.g. after quitting the app) changed how it reacted to sound.
    if (await this.#musicAlreadyPlaying()) {
      this.#barOn = true;
      this.#sent = clone(this.state);
      this.#log('info', 'bar is already playing this music mode: left untouched');
      return;
    }
    // Make the bar match the desired state (also restarts the app-mic feed / scene engine).
    this.#sent = null;
    this.#want();
  }

  async #musicAlreadyPlaying() {
    const { on, mode: m, brightness } = this.state;
    if (!on || m?.kind !== 'music' || m.source !== 'bar' || this.barState?.mode !== 'music' || this.barState?.on === false) return false;
    const mu = await this.#link.request(cmd.musicQuery(), parseMusic, 2500).catch(() => null);
    if (!mu || !this.connected) return false;
    const same = mu.source === 'bar' && mu.display === (m.display === 'screen' ? 'screen' : 'strip')
      && String(mu.pattern) === String(m.pattern) && mu.sensitivity === (m.sensitivity ?? 100)
      && (!mu.brightness || mu.brightness === brightness);
    if (!same) this.#log('info', `bar's music settings differ (${JSON.stringify(mu)}): re-sending`);
    return same;
  }

  #onBarState(s) {
    this.barState = s;
    this.#barReplies++;
    this.#barOn = s.on;
    this.#emit('barstate', s);
  }

  // ---------------- desired state ----------------

  setPower(on) {
    on = !!on;
    if (this.state.on === on) return;
    this.state = { ...this.state, on };
    this.#changed();
  }

  setBrightness(b) {
    b = clampInt(b, 1, 100);
    if (this.state.brightness === b) return;
    this.state = { ...this.state, brightness: b };
    this.#changed();
  }

  /** Switch mode; also turns the bar on (choosing something to show implies on). */
  apply(mode) {
    this.state = { ...this.state, on: true, mode: clone(mode) };
    this.#changed();
  }

  #changed() {
    this.record.state = clone(this.state);
    this.#emit('state', this.state);
    this.#touch();
    this.#want();
  }

  // ---------------- sync engine ----------------

  #want() { this.#dirty = true; this.#kick(); }

  #kick() {
    if (this.#applying || this.#applyTimer || !this.connected) return;
    const wait = Math.max(0, this.#lastApply + THROTTLE_MS - Date.now());
    this.#applyTimer = setTimeout(() => { this.#applyTimer = null; this.#run(); }, wait);
  }

  async #run() {
    if (!this.#dirty || !this.connected) return;
    this.#dirty = false;
    this.#applying = true;
    this.#lastApply = Date.now();
    try { await this.#sync(clone(this.state)); }
    catch (err) { this.#log('err', `send failed: ${err.message}`); this.#emit('error', { message: err.message }); }
    this.#applying = false;
    if (this.#dirty) this.#kick();
  }

  async #sync(target) {
    const prev = this.#sent;
    if (!target.on) {
      this.#stopDynamic();
      if (this.#barOn !== false || prev?.on !== false) await this.#send(cmd.power(false));
      this.#barOn = false;
      this.#sent = target;
      return;
    }

    // Power-on guard: a switched-off bar ignores mode commands.
    const freshPower = this.#barOn !== true || prev?.on !== true;
    if (freshPower) { await this.#send(cmd.power(true)); this.#barOn = true; }

    const m = target.mode, b = target.brightness;
    const pm = freshPower ? null : prev?.mode;
    const sameMode = keyOf(pm) === keyOf(m);
    const bChanged = prev?.brightness !== b;

    if (!m) { this.#stopDynamic(); this.#sent = target; return; }

    if (m.kind !== 'screen') this.#stopScreen();
    else {
      // Screen sync: the session samples the screen and sends on its own clock; settings and
      // brightness change in place.
      this.#stopStream(); this.#stopFeed(); this.#engine.stop();
      if (this.#screen && !this.#screen.stopped) this.#screen.update(m, b);
      else this.#startScreen(m, b);
      this.#sent = target;
      return;
    }

    if (m.kind === 'scene' && isLiveStyle(m.id, m.style)) {
      // Live: the app renders every frame and streams it (keeps running until the mode changes).
      this.#stopFeed();
      this.#engine.stop();
      const s = this.#stream;
      if (s && !s.stopped && s.id === m.id && s.n === this.pixels) {
        // Same scene: speed, brightness and settings change in place (the generator reads s.p
        // every frame; a flow scene repaints at the bar's current scroll position) - no restart.
        const pKey = JSON.stringify(m.params || {});
        const changed = s.speed !== (m.speed ?? 50) || s.b !== b || s.pKey !== pKey;
        if (s.pKey !== pKey) { assignParams(s.p, m.id, m.params); s.pKey = pKey; }
        s.speed = m.speed ?? 50; s.b = b;
        if (s.flow && changed) this.#flowSend(s);
      } else this.#startStream(m, b);
      this.#sent = target;
      return;
    }

    if (m.kind === 'scene') {
      this.#stopStream();
      const live = this.#engine.current;
      const running = pm?.kind === 'scene' && pm.id === m.id && (pm.style ?? null) === (m.style ?? null) && (live === m.id || live?.id === m.id);
      this.#stopFeed();
      if (running) {
        if (pm.speed !== m.speed) this.#engine.setSpeed(m.speed);
        if (bChanged) this.#engine.setBrightness(b);
      } else {
        await this.#engine.play(m.id, { speed: m.speed, brightness: b, style: m.style });
      }
      this.#sent = target;
      return;
    }

    if (isAppMusic(m)) {
      // Slider-only changes resend 73 but never restart the feed.
      this.#stopStream();
      this.#engine.stop();
      if (typeof m.sensitivity === 'number') audio.sensitivity = m.sensitivity;
      if (!sameMode || bChanged || !this.#feed.running) await this.#send(this.#musicPayload(m, b));
      if (!this.#feed.running) this.#startFeed();
      this.#sent = target;
      return;
    }

    this.#stopDynamic();
    if (sameMode && !bChanged) { this.#sent = target; return; }
    switch (m.kind) {
      case 'colour': await this.#send(cmd.hsv(m.h, m.s, b)); break;
      case 'effect': await this.#send(cmd.effect(m.n, m.speed, b)); break;
      case 'music': await this.#send(this.#musicPayload(m, b)); break;
      case 'pixels': {
        const tr = m.transition ?? 1;   // running water is drawn mirrored: zonesForBar reverses it
        await this.#send(cmd.zones(zonesForBar(this.#scalePixels(m.colors, b), tr), tr, m.speed ?? 50, m.dir ? 1 : 0), 'frame');
        break;
      }
      case 'settled': {
        const mode = clampInt(m.mode, 1, 10), usesBg = ![1, 7].includes(mode);
        await this.#send(cmd.settled({
          mode, fg: scaleRgb(m.fg, b), bg: usesBg ? scaleRgb(m.bg, b) : [0, 0, 0],
          speed: mode === 1 ? 1 : (m.speed ?? 50), dir: m.dir ? 1 : 0,
        }));
        break;
      }
      case 'diy': {
        const steps = (m.steps || []).slice(0, 32).map(st => ({ ...st, fg: scaleRgb(st.fg, b), bg: scaleRgb(st.bg, b) }));
        if (!steps.length) { this.#log('err', 'DIY programme has no steps'); break; }
        await this.#send(cmd.diy(steps), 'diy');
        break;
      }
      case 'favcycle': {
        const ids = (m.ids || []).filter(n => n >= 1 && n <= 100);
        if (!ids.length) { this.#log('err', 'favourites playlist is empty'); break; }
        await this.#send(cmd.favCycle(ids, m.speed ?? 50, b));
        break;
      }
      default: this.#log('err', `unknown mode kind ${m.kind}`);
    }
    this.#sent = target;
  }

  #musicPayload(m, b) {
    return cmd.music({
      mic: m.source === 'app' ? 'app' : 'bar', display: m.display === 'screen' ? 'screen' : 'strip',
      effect: m.pattern ?? 1,   // 'auto' -> 0xFF
      // Light bar: the app sends the one colour in both slots. Light screen: fg = peak dots, bg = columns.
      fg: m.fg ?? [255, 0, 255], bg: m.display === 'screen' ? (m.bg ?? [255, 0, 0]) : (m.fg ?? [255, 0, 255]),
      sensitivity: m.sensitivity ?? 100, brightness: b,
    });
  }

  /** No brightness byte in 59: scale RGB by (b/100)^2.2, keeping lit channels ≥ 1. */
  #scalePixels(colors = [], b) {
    const k = Math.pow(b / 100, 2.2);
    const out = [];
    for (let i = 0; i < this.pixels; i++) {
      const c = colors[i] || [0, 0, 0];
      out.push(c.map(v => (v > 0 ? Math.max(1, Math.round(v * k)) : 0)));
    }
    return out;
  }

  // ---------------- dynamic helpers ----------------

  #startFeed() {
    if (!this.connected) return;
    this.volumeSent = 0;
    this.#link.pollPaused = true;
    this.#feed.start();
    this.#log('info', `app mic: streaming volume (audio ${audio.state})`);
  }

  #stopFeed() {
    if (!this.#feed.running) return;
    this.#feed.stop();
    this.#link.pollPaused = false;
    this.#log('info', `app mic: stopped after ${this.volumeSent} volume packets`);
  }

  // ---------------- live scene streamer ----------------
  // Even pacing: one fixed clock ticks at liveFps(); each tick renders the frame for that send
  // time (generator + smoothing pipeline from live.js), quantises it with ±1 hysteresis and
  // sends it as a static 59 (LED order, not mirrored: zonesForBar only reverses running water)
  // through the latest-wins 'frame' slot. A tick that finds the previous write still in flight
  // is skipped, never queued, so the bar never gets bursts.

  /** Restart the live stream (e.g. after the frame-rate setting changed). */
  restartStream() {
    const s = this.#stream, m = this.state.mode;
    if (s && !s.stopped && m?.kind === 'scene') this.#startStream(m, s.b);
  }

  #startStream(m, b) {
    this.#stopStream();
    if (!this.connected) return;
    if (isFlow(m.id)) { this.#startFlow(m, b); return; }
    const n = this.pixels;
    const pp = resolveParams(m.id, m.params);
    const s = {
      id: m.id, speed: m.speed ?? 50, b, n, p: pp, pKey: JSON.stringify(m.params || {}), src: createLiveStream(m.id, { n, audio, p: pp }), buf: new Float32Array(n * 3),
      bytes: new Uint8Array(n * 3), prev: null, inFlight: false,
      frames: 0, skipped: 0, dropped: 0, fps: 0, since: nowMs(), stopped: false,
    };
    this.#stream = s;
    this.#link.pollPaused = true;
    this.#log('info', `live ${m.id}: streaming at ${liveFps(this.#link, this.record.settings)} fps (max write ${this.#link.maxWrite} bytes)`);
    this.#streamLoop(s);
  }

  #sendLiveFrame(s, at) {
    s.src(at / 1000, sceneClock(s.id, at / 1000, s.speed), s.buf);
    quantize(s.buf, s.b, s.bytes, s.prev);
    s.prev ||= new Uint8Array(s.bytes.length);
    s.prev.set(s.bytes);
    const colors = new Array(s.n);
    for (let i = 0; i < s.n; i++) colors[i] = [s.bytes[i * 3], s.bytes[i * 3 + 1], s.bytes[i * 3 + 2]];
    s.inFlight = true;
    // A uniform frame (whole-bar glow settings, police/ambulance "Whole bar") goes out as the
    // bar's own colour fade, 36 D1 R G B 00 T_hi T_lo (vendor camera mode; verified on the bar:
    // accepted, switches it to solid colour 61 0b). The bar then glides from one target to the
    // next instead of jumping, and the 8-byte write is one packet instead of two. T is the fade
    // time (unit unconfirmed); the vendor camera mode pairs T 150/70/25/15 with sampling every
    // 400/200/100/60 ms, i.e. T ≈ 0.25-0.37 × the period in ms, so we use the same ratio.
    const uniform = isUniform(s.bytes, s.n);
    const fadeT = Math.max(1, Math.round(0.25 * 1000 / liveFps(this.#link, this.record.settings)));
    const payload = uniform
      ? cmd.fadeColour([s.bytes[0], s.bytes[1], s.bytes[2]], fadeT)
      : cmd.zones(zonesForBar(colors, TRANSITION.STATIC), TRANSITION.STATIC, 0, 0);
    if (uniform !== s.uniform) { s.uniform = uniform; this.#log('info', `live ${s.id}: ${uniform ? 'whole-bar colour, on-bar fades (36)' : 'per-LED frames (59)'}`); }
    this.#link.sendLatest('frame', payload).then(
      ok => { s.inFlight = false; if (ok) s.frames++; else s.dropped++; },
      () => { s.inFlight = false; if (!s.stopped && this.#stream === s) this.#stopStream(); },
    );
  }

  async #streamLoop(s) {
    const period = 1000 / liveFps(this.#link, this.record.settings);
    let next = nowMs(), mark = next, markFrames = 0;
    while (!s.stopped && this.#link.connected) {
      const at = nowMs();
      if (s.inFlight) s.skipped++;
      else {
        try { this.#sendLiveFrame(s, at); }
        catch (err) { this.#log('err', `live ${s.id}: ${err.message}`); break; }
      }
      if (at - mark >= LIVE_REPORT_MS) {
        s.fps = Math.round(((s.frames - markFrames) * 1000 / (at - mark)) * 10) / 10;
        this.#log('info', `live ${s.id}: ${s.fps} fps (${s.frames} sent, ${s.skipped} ticks skipped while a write was in flight)`);
        mark = at; markFrames = s.frames;
      }
      next += period;
      const t = nowMs();
      if (next < t - period) next = t + period;   // fell far behind (sleep/throttle): resync, no catch-up burst
      await sleep(Math.max(0, next - t));
    }
    if (this.#stream === s && !s.stopped) this.#stopStream();
  }

  // ---------- flow scenes (live.js FLOW): the bar animates a painted texture itself ----------
  // The scene's motion script (live.js flowCycle) is a list of segments - direction, speed
  // byte, whole-LED step count. Each segment is one 59 running-mode send of the texture,
  // rotated to where the previous segments left it, and lasts exactly long enough for the bar
  // to make its steps, so sway / tide / scroll carry on without a jump. Every send also paints
  // the texture a little further along its slow evolution (flowPeriod), so flames grow and
  // shrink as they sway. A settings change cuts the current segment short and restarts.
  #startFlow(m, b) {
    const n = this.pixels;
    const s = {
      id: m.id, flow: FLOW[m.id], speed: m.speed ?? 50, b, n, pos: 0, dirty: false,
      p: resolveParams(m.id, m.params), pKey: JSON.stringify(m.params || {}),
      tex: new Float32Array(n * 3), rot: new Float32Array(n * 3), bytes: new Uint8Array(n * 3),
      frames: 0, skipped: 0, dropped: 0, fps: 0, since: nowMs(), stopped: false,
    };
    this.#stream = s;
    this.#log('info', `live ${m.id}: on-bar flow, motion ${s.p.motion || (s.flow.mode === 6 ? 'twinkle' : 'sway')}`);
    this.#flowLoop(s);
  }

  #flowSend(s) { s.dirty = true; }   // settings / speed / brightness changed: restart the segment

  #flowPaint(s, seg) {
    if (s.stopped || !this.connected) return;
    const n = s.n, mode = seg.still ? TRANSITION.STATIC : s.flow.mode, t = (nowMs() - s.since) / 1000;
    flowTexture(s.id, t / flowPeriod(s.id, s.p), { n, p: s.p, t }, s.tex);
    flowRotate(s.tex, s.flow.mode === TRANSITION.RUNNING ? s.pos : 0, 0, n, s.rot);
    quantize(s.rot, s.b, s.bytes, null);
    const colors = new Array(n);
    for (let i = 0; i < n; i++) colors[i] = [s.bytes[i * 3], s.bytes[i * 3 + 1], s.bytes[i * 3 + 2]];
    const dir = seg.dir < 0 ? 1 : 0;
    this.#link.sendLatest('frame', cmd.zones(zonesForBar(colors, mode), mode, seg.still ? 0 : seg.byte, seg.still ? 0 : dir)).then(
      ok => { if (ok) s.frames++; else s.dropped++; },
      () => { if (!s.stopped && this.#stream === s) this.#stopStream(); },
    );
  }

  async #flowLoop(s) {
    let c = 0;
    while (!s.stopped && this.#link.connected) {
      const segs = flowCycle(s.id, s.p, s.speed, c++);
      for (const seg of segs) {
        if (s.stopped) return;
        s.dirty = false;
        this.#flowPaint(s, seg);
        const dur = segSeconds(seg) * 1000, t0 = nowMs();
        while (!s.stopped && !s.dirty && nowMs() - t0 < dur) await sleep(Math.min(100, Math.max(1, dur - (nowMs() - t0))));
        let done = seg.steps;
        if (s.dirty && seg.steps) done = Math.min(seg.steps, Math.max(0, Math.floor(runSpeed(seg.byte) * (nowMs() - t0) / 1000)));
        s.pos = (((s.pos + seg.dir * done) % s.n) + s.n) % s.n;
        if (s.dirty) break;   // new settings: start a fresh cycle from here
      }
    }
  }

  #stopStream() {
    const s = this.#stream;
    if (!s) return;
    s.stopped = true;
    this.#stream = null;
    if (!this.#feed.running) this.#link.pollPaused = false;
    const secs = (nowMs() - s.since) / 1000;
    this.#log('info', `live ${s.id}: stopped after ${s.frames} frames (${secs > 0 ? (s.frames / secs).toFixed(1) : 0} fps average, ${s.skipped} ticks skipped)`);
  }

  #startScreen(m, b) {
    if (!this.connected) return;
    this.#link.pollPaused = true;
    this.#screen = startScreenSync(m, b, {
      link: this.#link, n: this.pixels, flip: () => !!this.record.settings.flip,
      fps: () => liveFps(this.#link, this.record.settings), sleep, log: (l, t) => this.#log(l, t),
      onError: message => { this.#emit('error', { message }); if (!this.#feed.running && !this.#stream) this.#link.pollPaused = false; },
    });
  }

  #stopScreen() {
    if (!this.#screen) return;
    this.#screen.stop();
    this.#screen = null;
    if (!this.#feed.running && !this.#stream) this.#link.pollPaused = false;
  }

  #stopDynamic() {
    this.#stopScreen();
    this.#stopStream();
    this.#stopFeed();
    try { this.#engine.stop(); } catch { /* ignore */ }
  }

  #sendVolume(v) {
    if (!this.#link.connected) return Promise.resolve(false);
    const payload = Array.isArray(v) ? v : cmd.appVolume(v);
    this.volumeSent++;
    return this.#link.sendLatest('volume', payload);
  }

  /** Scene engine sends: zones frames go through the latest-wins 'frame' slot. */
  #sendForEngine(payload) {
    if (!this.#link.connected) return Promise.reject(new Error('Bar not connected'));
    return this.#send(payload, payload[0] === 0x59 ? 'frame' : null);
  }

  /** Every non-volume payload goes through here so it is logged as hex. */
  #send(payload, latestKey = null) {
    const n = payload.length;
    this.#log('tx', n > 40 ? `${hex(payload.slice(0, 16))} … (${n} bytes)` : hex(payload));
    return latestKey ? this.#link.sendLatest(latestKey, payload) : this.#link.send(payload);
  }

  // ---------------- settings ----------------

  /** Set the bar's clock from this device (the ZENGGE app does this on every connect). */
  async syncClock(date = new Date()) {
    if (!this.#link.connected) throw new Error('Bar not connected');
    await this.#send(cmd.clock(date));
    return date;
  }

  /** Strip setup from the bar (63): { pixels, segments, icId, ic, orderId, wiring, rgbw, musicPixels, musicSegments }. */
  async readConfig() {
    if (!this.#link.connected) throw new Error('Bar not connected');
    const c = await this.#link.request(cmd.stripConfigQuery(), parseStripConfig);
    this.config = c;
    return c;
  }

  /** Write strip setup (62). The bar only applies it after a reconnect / power cycle. */
  async writeConfig({ pixels, segments, ic, order, musicPixels, musicSegments }) {
    if (!this.#link.connected) throw new Error('Bar not connected');
    const payload = cmd.stripConfigSet({ pixels, segments, ic, order, musicPixels, musicSegments });
    this.#log('info', 'strip setup written: reconnect or power-cycle the bar to apply');
    await this.#send(payload);
    return payload;
  }

  /** Read-only queries whose replies are only partly decoded. Each resolves to parsed data or null. */
  async readExtras() {
    if (!this.#link.connected) throw new Error('Bar not connected');
    const ask = (p, m) => this.#link.request(p, m, 2500).catch(() => null);
    return {
      music: await ask(cmd.musicQuery(), parseMusic),
      settled: await ask(cmd.settledQuery(), parseSettled),
      powerOn: await ask(cmd.powerOnQuery(), parsePowerOn),
      remote: await ask(cmd.remoteQuery(), rawReply(0x2b)),
      timers: await ask(cmd.timersQuery(), rawReply(0x22)),
    };
  }

  /** On-bar schedule (timers.js): { slots: [6], raw }. The bar runs these from its own clock. */
  async readTimers() {
    if (!this.#link.connected) throw new Error('Bar not connected');
    return this.#link.request(cmd.timersQuery(), parseTimers, 3000);
  }

  /** Write all 6 slots (21 ...), then read them back. Resolves { slots, raw, verified }. */
  async writeTimers(slots) {
    if (!this.#link.connected) throw new Error('Bar not connected');
    const payload = buildTimersPacket(slots);
    await this.#send(payload);
    await new Promise(r => setTimeout(r, 300));
    const back = await this.readTimers();
    const verified = sameSlots(payload, back);
    this.#log(verified ? 'info' : 'err', verified ? 'schedule written and read back' : 'schedule read back differs from what was sent');
    return { ...back, verified };
  }

  // ---------------- experimental ----------------

  /** Send a researched-but-unverified command and log exactly what went out. */
  async probe(name, opts = {}) {
    if (!this.#link.connected) throw new Error('Bar not connected');
    if (!this.record.settings.experimental) this.#log('info', 'probe sent with the experimental flag off');
    let payload;
    switch (name) {
      case 'brightness3B01': payload = cmd.brightness(opts.b ?? this.state.brightness); break;
      case 'settled41': payload = cmd.settled({ mode: 2, fg: [255, 0, 0], bg: [0, 0, 255], speed: 50, dir: 0, ...opts }); break;
      case 'candle39': payload = cmd.candle({ rgb: [255, 120, 20], speed: 16, bright: this.state.brightness, extent: 2, ...opts }); break;
      // raw bytes (research): opts.hex = payload without checksum, e.g. '36 d1 ff 00 00 00 00 0a'
      case 'raw': payload = [...hexToBytes(String(opts.hex || '').replace(/[^0-9a-f]/gi, ''))]; if (!payload.length) throw new Error('raw probe needs opts.hex'); break;
      default: throw new Error(`unknown probe ${name}`);
    }
    this.#stopDynamic();
    this.#log('info', `probe ${name}: ${hex(payload)}`);
    await this.#send(payload);
    this.#sent = null;   // the bar no longer matches the desired state
    setTimeout(() => this.#link.refresh(), 400);
    return payload;
  }

  // ---------------- idle auto-disconnect ----------------

  #touch() {
    clearTimeout(this.#idleTimer);
    const min = +this.record.settings.idleDisconnectMin || 0;
    if (min <= 0) return;
    this.#idleTimer = setTimeout(() => {
      if (!this.connected) return;
      // Something is actively streaming from this device: not idle.
      if (this.#feed.running || this.#engine.current || this.#stream || this.#screen) { this.#touch(); return; }
      this.#log('info', `idle for ${min} min: disconnecting so others can use the bar`);
      this.disconnect();
    }, min * 60000);
  }

  // ---------------- events ----------------

  #log(level, text) {
    const entry = { t: Date.now(), level, text };
    this.log.push(entry);
    if (this.log.length > LOG_MAX) this.log.splice(0, this.log.length - LOG_MAX);
    this.#emit('log', entry);
  }

  #emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
}
