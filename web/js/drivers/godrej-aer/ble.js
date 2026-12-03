// Web Bluetooth link for the Godrej aer Smart Matic: one serial write queue, notification
// reassembly (a reply can span several notifications at small MTUs), request/reply matching
// and auto-reconnect with backoff. Same shape as the ZENGGE link, kept separate on purpose.
import { SERVICE, RESPONSE_CHAR, ACTION_CHAR, SCHED_CHAR, NAME_HINT, REPLY, parseReply } from './protocol.js';
import { decode, Incomplete } from './cbor.js';

export const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join(' ');

const WRITE_TIMEOUT = 3000;
const REPLY_TIMEOUT = 5000;
const CONNECT_TIMEOUT = 12000;
const ADVERT_TIMEOUT = 4000;
const RX_GAP_MS = 400;          // flush a partial reply if nothing more arrives
const BACKOFF = [1000, 2000, 4000, 8000, 15000, 30000];
const MAX_RECONNECTS = 6;

function withTimeout(promise, ms, what) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what} timed out`)), ms); }),
  ]).finally(() => clearTimeout(t));
}

export const bluetoothSupported = () => typeof navigator !== 'undefined' && !!navigator.bluetooth;

/** It advertises as "Smart Matic"; the vendor app accepts any name containing "matic". */
export const REQUEST_OPTIONS = {
  filters: [{ namePrefix: 'Smart Matic' }, { namePrefix: 'Smart' }, { services: [SERVICE] }],
  optionalServices: [SERVICE],
};

const known = new Map();

/** Picker (needs a user gesture). */
export async function requestDevice(hint) {
  if (!bluetoothSupported()) throw new Error('Web Bluetooth is not available in this browser');
  const opts = hint?.name ? { filters: [{ name: hint.name }, ...REQUEST_OPTIONS.filters], optionalServices: [SERVICE] } : REQUEST_OPTIONS;
  const device = await navigator.bluetooth.requestDevice(opts);
  if (device.name && !device.name.toLowerCase().includes(NAME_HINT)) {
    // Not fatal (names can be missing on macOS), just worth knowing in the log.
    console.warn(`picked "${device.name}", which doesn't look like a Smart Matic`);
  }
  known.set(device.id, device);
  return device;
}

/** A device this browser already has permission for, by stored id. */
export async function findDevice(deviceId) {
  if (!deviceId) return null;
  if (known.has(deviceId)) return known.get(deviceId);
  if (!navigator.bluetooth?.getDevices) return null;
  const list = await navigator.bluetooth.getDevices().catch(() => []);
  const d = list.find(x => x.id === deviceId) || null;
  if (d) known.set(d.id, d);
  return d;
}

/** Events: 'status' {state, reason?}, 'reply' (parsed reply), 'log' {level, text}. */
export class AerLink extends EventTarget {
  device = null;
  #chars = null;           // { action, sched, response }
  #gen = 0;
  #userClosed = true;
  #up = false;
  #retries = 0;
  #retryTimer = null;
  #queue = [];
  #pumping = false;
  #waiters = [];
  #rx = new Uint8Array(0);
  #rxTimer = null;
  #watched = new WeakSet();
  #onValue = e => { const v = e.target.value; this.#onChunk(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)); };
  #onGattDisconnect = () => { if (this.#up) this.#lost('link lost'); };

  get connected() { return !!this.device?.gatt?.connected && !!this.#chars; }

  async open(device) {
    clearTimeout(this.#retryTimer);
    this.#userClosed = false;
    this.#retries = 0;
    if (this.device && this.device !== device) this.#teardown(true);
    this.device = device;
    if (!this.#watched.has(device)) {
      device.addEventListener('gattserverdisconnected', this.#onGattDisconnect);
      this.#watched.add(device);
    }
    await this.#connectOnce();
  }

  disconnect() {
    this.#userClosed = true;
    clearTimeout(this.#retryTimer);
    this.#teardown(true);
    this.log('info', 'disconnected');
    this.#emit('status', { state: 'disconnected', reason: 'user' });
  }

  async #connectOnce() {
    const gen = ++this.#gen;
    const device = this.device;
    this.#emit('status', { state: 'connecting' });
    try {
      await this.#waitForAdvert(device);
      if (gen !== this.#gen) return;
      const server = await withTimeout(device.gatt.connect(), CONNECT_TIMEOUT, 'connect');
      if (gen !== this.#gen) return;
      const svc = await server.getPrimaryService(SERVICE);
      const [response, action, sched] = await Promise.all([RESPONSE_CHAR, ACTION_CHAR, SCHED_CHAR].map(u => svc.getCharacteristic(u)));
      if (gen !== this.#gen) return;
      response.removeEventListener('characteristicvaluechanged', this.#onValue);
      response.addEventListener('characteristicvaluechanged', this.#onValue);
      // macOS (CoreBluetooth) rejects the subscribe on 0001 with "attribute could not be found"
      // (the device has no usable CCCD there), yet the device notifies on 0001 regardless and the
      // value still reaches the listener. So a failed subscribe is logged, not fatal.
      await response.startNotifications().catch(err => this.log('info', `reply channel: subscribe refused (${err.message}); listening anyway`));
      if (gen !== this.#gen) return;
      this.#chars = { response, action, sched };
      this.#rx = new Uint8Array(0);
      this.#up = true;
    } catch (err) {
      if (gen !== this.#gen) return;
      this.log('err', `connect failed: ${err.message}`);
      this.#teardown(true);
      this.#emit('status', { state: 'disconnected', reason: err.message });
      if (!this.#userClosed) this.#scheduleReconnect();
      throw err;
    }
    this.#retries = 0;
    this.log('info', `connected to ${device.name || device.id}`);
    this.#emit('status', { state: 'connected', name: device.name });
  }

  /** Chrome needs a fresh advertisement before gatt.connect() works on a remembered device. */
  async #waitForAdvert(device) {
    if (typeof device.watchAdvertisements !== 'function') return;
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    try {
      const seen = new Promise(res => device.addEventListener('advertisementreceived', res, { once: true }));
      await device.watchAdvertisements(ac ? { signal: ac.signal } : undefined);
      await withTimeout(seen, ADVERT_TIMEOUT, 'advertisement').catch(() => {});
    } catch { /* not supported: try anyway */ }
    finally { try { ac?.abort(); } catch { /* ignore */ } }
  }

  #lost(reason) {
    this.#teardown(true);
    this.log('err', `disconnected (${reason})`);
    this.#emit('status', { state: 'disconnected', reason });
    if (!this.#userClosed) this.#scheduleReconnect();
  }

  #scheduleReconnect() {
    clearTimeout(this.#retryTimer);
    if (this.#retries >= MAX_RECONNECTS) {
      this.log('err', 'giving up reconnecting (out of range, or the Godrej app is connected)');
      this.#emit('status', { state: 'disconnected', reason: 'unreachable' });
      return;
    }
    const delay = BACKOFF[Math.min(this.#retries, BACKOFF.length - 1)];
    this.#retries++;
    this.log('info', `reconnecting in ${delay / 1000}s (attempt ${this.#retries})`);
    this.#retryTimer = setTimeout(() => {
      if (this.#userClosed || this.connected || !this.device) return;
      this.#connectOnce().catch(() => {});
    }, delay);
  }

  #teardown(closeGatt) {
    this.#gen++;
    this.#up = false;
    this.#chars = null;
    clearTimeout(this.#rxTimer);
    this.#rx = new Uint8Array(0);
    const err = new Error('Air freshener disconnected');
    for (const j of this.#queue.splice(0)) j.reject(err);
    for (const w of this.#waiters.splice(0)) { clearTimeout(w.timer); w.reject(err); }
    if (closeGatt && this.device?.gatt?.connected) { try { this.device.gatt.disconnect(); } catch { /* ignore */ } }
  }

  // ---------- writing ----------

  /** Queue bytes for a characteristic ('action' or 'sched'). Resolves once written. */
  write(bytes, target = 'action') {
    if (!this.connected) return Promise.reject(new Error('Air freshener not connected'));
    return new Promise((resolve, reject) => {
      this.#queue.push({ bytes, target, resolve, reject });
      this.#pump();
    });
  }

  async #pump() {
    if (this.#pumping) return;
    this.#pumping = true;
    try {
      while (this.#queue.length) {
        const job = this.#queue.shift();
        try {
          const ch = this.#chars?.[job.target];
          if (!ch) throw new Error('Air freshener not connected');
          this.log('tx', `${job.target === 'sched' ? 'S ' : ''}${hex(job.bytes)}`);
          // The vendor app writes without response (WRITE_TYPE_NO_RESPONSE).
          const p = ch.writeValueWithoutResponse ? ch.writeValueWithoutResponse(job.bytes) : ch.writeValue(job.bytes);
          await withTimeout(p, WRITE_TIMEOUT, 'write');
          job.resolve(true);
        } catch (err) { job.reject(err); }
      }
    } finally { this.#pumping = false; }
  }

  /** Write a command and wait for its reply (mT + 50). Resolves with the parsed reply. */
  async request(bytes, { target = 'action', timeout = REPLY_TIMEOUT } = {}) {
    const mT = decode(bytes).value.mT;
    const want = mT + REPLY;
    const reply = new Promise((resolve, reject) => {
      const w = { want, resolve, reject, timer: setTimeout(() => {
        this.#waiters = this.#waiters.filter(x => x !== w);
        reject(new Error(`no reply to ${mT}`));
      }, timeout) };
      this.#waiters.push(w);
    });
    await this.write(bytes, target);
    return reply;
  }

  // ---------- reading ----------

  #onChunk(chunk) {
    const buf = new Uint8Array(this.#rx.length + chunk.length);
    buf.set(this.#rx); buf.set(chunk, this.#rx.length);
    this.#rx = buf;
    clearTimeout(this.#rxTimer);
    for (;;) {
      if (!this.#rx.length) return;
      let len;
      try { len = decode(this.#rx).length; }
      catch (err) {
        if (err instanceof Incomplete) { this.#rxTimer = setTimeout(() => this.#flush(), RX_GAP_MS); return; }
        len = this.#rx.length;   // not CBOR we understand: hand over as-is (offset parser may still read it)
      }
      const one = this.#rx.slice(0, len);
      this.#rx = this.#rx.slice(len);
      this.#deliver(one);
    }
  }

  #flush() { if (this.#rx.length) { const b = this.#rx; this.#rx = new Uint8Array(0); this.#deliver(b); } }

  #deliver(bytes) {
    this.log('rx', hex(bytes));
    const r = parseReply(bytes);
    if (!r) return;
    if (r.fields) this.log('rx', JSON.stringify(r.fields, (k, v) => (v instanceof Uint8Array ? hex(v) : v)));
    const i = this.#waiters.findIndex(w => w.want === r.mT);
    if (i >= 0) { const [w] = this.#waiters.splice(i, 1); clearTimeout(w.timer); w.resolve(r); }
    this.#emit('reply', r);
  }

  log(level, text) { this.#emit('log', { level, text }); }
  #emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
}
