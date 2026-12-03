// Web Bluetooth transport for a ZENGGE bar: one serial write queue with per-write timeouts,
// latest-wins slots for streamed packets, request/reply matching, state polling and auto-reconnect.
import {
  SERVICE, WRITE_CHAR, NOTIFY_CHAR, FAMILY_REPLY, FAMILY_NO_REPLY, framePackets, cmd,
  unwrapNotification, parseState, parseStripConfig,
} from './protocol.js';

export const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join(' ');

const WRITE_TIMEOUT = 3000;
const REPLY_TIMEOUT = 4000;
const CONNECT_TIMEOUT = 12000;
const ADVERT_TIMEOUT = 4000;
const POLL_MS = 4000;
const BACKOFF = [1000, 2000, 4000, 8000, 15000, 30000];
const MAX_RECONNECTS = 8;

function withTimeout(promise, ms, what) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what} timed out`)), ms); }),
  ]).finally(() => clearTimeout(t));
}

/**
 * Picker filters. macOS sometimes gets an advert without the name and shows "undefined", so we
 * also match ZENGGE manufacturer data (company 0x5A00-0x5AFF). Its value is
 *   [sta, bleVersion, MAC×6, productHi, productLo, fw, ledVer, ..., state×11]
 * so a known bar can be matched by MAC even when its name is missing.
 */
const ZENGGE_COMPANIES = Array.from({ length: 16 }, (_, i) => 0x5a00 + i);
export const REQUEST_OPTIONS = {
  filters: [
    { namePrefix: 'LEDnet' }, { name: 'undefined' }, { services: [SERVICE] },
    ...ZENGGE_COMPANIES.map(c => ({ manufacturerData: [{ companyIdentifier: c }] })),
  ],
  optionalServices: [SERVICE],
  optionalManufacturerData: ZENGGE_COMPANIES,
};

const macBytes = mac => (mac || '').split(':').map(x => parseInt(x, 16)).filter(n => !Number.isNaN(n));

/**
 * Filters for one specific bar (share links): MAC inside the manufacturer data, or exact name.
 * hint = { company, mac: 'AA:BB:CC:DD:EE:FF', name }. A name like LEDnetWF0200A33B13CE ends in
 * the last 3 MAC bytes, so a name alone still narrows the MAC match.
 */
export function pickerOptions(hint) {
  if (!hint || (!hint.mac && !hint.name)) return REQUEST_OPTIONS;
  const filters = [];
  let mac = macBytes(hint.mac), mask;
  if (mac.length === 6) mask = [0, 0, 255, 255, 255, 255, 255, 255];
  else if (/[0-9A-F]{6}$/i.test(hint.name || '')) {           // last 3 MAC bytes from the name
    const t = hint.name.slice(-6);
    mac = [0, 0, 0, ...[0, 2, 4].map(i => parseInt(t.slice(i, i + 2), 16))];
    mask = [0, 0, 0, 0, 0, 255, 255, 255];
  }
  if (mask) {
    const companies = hint.company ? [hint.company] : ZENGGE_COMPANIES;
    for (const c of companies) filters.push({ manufacturerData: [{ companyIdentifier: c,
      dataPrefix: new Uint8Array([0, 0, ...mac]), mask: new Uint8Array(mask) }] });
  }
  if (hint.name && hint.name !== 'undefined') filters.push({ name: hint.name });
  return { filters, optionalServices: [SERVICE], optionalManufacturerData: ZENGGE_COMPANIES };
}

/** Read identity from an 'advertisementreceived' event: { company, mac, product, name, power }. */
export function identityFromAdvert(ev) {
  for (const [company, view] of ev.manufacturerData || []) {
    if ((company >> 8) !== 0x5a || view.byteLength < 10) continue;
    const b = i => view.getUint8(i);
    const mac = [2, 3, 4, 5, 6, 7].map(i => b(i).toString(16).padStart(2, '0').toUpperCase()).join(':');
    return { company, mac, product: (b(8) << 8) | b(9), name: ev.name || ev.device?.name || null,
      power: view.byteLength > 14 ? b(14) === 0x23 : null };
  }
  return null;
}

export const bluetoothSupported = () => typeof navigator !== 'undefined' && !!navigator.bluetooth;

/** Show the browser's device picker (needs a user gesture). hint narrows it to one bar. */
export async function requestDevice(hint) {
  if (!bluetoothSupported()) throw new Error('Web Bluetooth is not available in this browser');
  let device;
  try { device = await navigator.bluetooth.requestDevice(pickerOptions(hint)); }
  catch (err) {
    // A browser without manufacturerData filters (older Bluefy) rejects the options: retry by name.
    if (err?.name !== 'TypeError') throw err;
    device = await navigator.bluetooth.requestDevice({ filters: [{ namePrefix: 'LEDnet' }, { name: 'undefined' }], optionalServices: [SERVICE] });
  }
  known.set(device.id, device);
  return device;
}

/** Devices picked in this page session; getDevices() is missing in some browsers (e.g. Bluefy). */
const known = new Map();

/** Find a device the browser already has permission for, by its stored id only. */
export async function findDevice(deviceId) {
  if (!deviceId) return null;
  if (known.has(deviceId)) return known.get(deviceId);
  if (!navigator.bluetooth?.getDevices) return null;
  const list = await navigator.bluetooth.getDevices().catch(() => []);
  const d = list.find(x => x.id === deviceId) || null;
  if (d) known.set(d.id, d);
  return d;
}

/**
 * Events: 'status' {state: 'connecting'|'connected'|'disconnected', reason?},
 *         'state' (parsed 81 reply), 'config' (parsed strip config), 'log' {level, text}.
 */
export class ZenggeLink extends EventTarget {
  device = null;
  /** Set while something else owns the link (e.g. streaming): polling skips its turn. */
  pollPaused = false;

  #write = null;
  #notify = null;
  #seq = 0;
  #gen = 0;               // bumps on every connect/disconnect so stale async work can bail out
  #userClosed = true;
  #up = false;            // true between a completed connect and the matching teardown
  #retries = 0;
  #retryTimer = null;
  #pollTimer = null;
  #queue = [];            // [{ pkts, resolve, reject }]
  #slots = new Map();     // key -> { pkts, resolve }  (latest wins)
  #pumping = false;
  #waiters = [];          // [{ match, resolve, reject, timer }]
  #rx = [];
  #onValue = e => {
    const v = e.target.value;
    this.#onChunk(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  };
  #onGattDisconnect = () => { if (this.#up) this.#lost('link lost'); };
  #watched = new WeakSet();

  get connected() { return !!this.device?.gatt?.connected && !!this.#write; }
  get busy() { return this.#pumping || this.#queue.length > 0 || this.#slots.size > 0; }

  /** Connect to a BluetoothDevice and keep it connected until disconnect() is called. */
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

  /** User-initiated: no auto-reconnect afterwards. */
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
      if (gen !== this.#gen) { if (this.#userClosed) try { server.disconnect(); } catch { /* ignore */ } return; }
      const svc = await server.getPrimaryService(SERVICE);
      const write = await svc.getCharacteristic(WRITE_CHAR);
      const notify = await svc.getCharacteristic(NOTIFY_CHAR);
      if (gen !== this.#gen) return;
      if (this.#notify) this.#notify.removeEventListener('characteristicvaluechanged', this.#onValue);
      notify.removeEventListener('characteristicvaluechanged', this.#onValue);
      notify.addEventListener('characteristicvaluechanged', this.#onValue);
      await notify.startNotifications();
      if (gen !== this.#gen) return;
      this.#write = write;
      this.#notify = notify;
      this.#rx = [];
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

    const conf = await this.stripConfig().catch(() => null);
    if (conf) this.#emit('config', conf);
    await this.refresh();
    if (gen === this.#gen && this.connected) this.#schedulePoll(gen);
  }

  /** Chrome needs a fresh advertisement before gatt.connect() works on a remembered device. */
  async #waitForAdvert(device) {
    if (typeof device.watchAdvertisements !== 'function') return;
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    try {
      const seen = new Promise(res => device.addEventListener('advertisementreceived', ev => {
        const id = identityFromAdvert(ev);
        if (id) this.#emit('identity', id);
        res(ev);
      }, { once: true }));
      await device.watchAdvertisements(ac ? { signal: ac.signal } : undefined);
      await withTimeout(seen, ADVERT_TIMEOUT, 'advertisement').catch(() => {});
    } catch { /* not supported / not permitted: try connecting anyway */ }
    finally { try { ac?.abort(); } catch { /* ignore */ } }
  }

  /** The link went away without the user asking: clean up, then retry with backoff. */
  #lost(reason) {
    this.#teardown(true);
    this.log('err', `disconnected (${reason})`);
    this.#emit('status', { state: 'disconnected', reason });
    if (!this.#userClosed) this.#scheduleReconnect();
  }

  #scheduleReconnect() {
    clearTimeout(this.#retryTimer);
    if (this.#retries >= MAX_RECONNECTS) {
      this.log('err', 'giving up reconnecting (another phone may have the bar)');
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

  /** Drop everything tied to the current connection. */
  #teardown(closeGatt) {
    this.#gen++;
    this.#up = false;
    clearTimeout(this.#pollTimer);
    this.#pollTimer = null;
    this.#write = null;
    this.#rx = [];
    const err = new Error('Bar disconnected');
    for (const j of this.#queue.splice(0)) j.reject(err);
    for (const s of this.#slots.values()) s.resolve(false);
    this.#slots.clear();
    for (const w of this.#waiters.splice(0)) { clearTimeout(w.timer); w.reject(err); }
    if (closeGatt && this.device?.gatt?.connected) {
      try { this.device.gatt.disconnect(); } catch { /* ignore */ }
    }
  }

  // ---------- writing ----------

  /**
   * Largest single write. Web Bluetooth can't read the MTU, so browsers stay at 197 bytes (two-part
   * frames). A native host (the Mac app) can report its real write size via
   * globalThis.LiveHouseNative.maxWrite(); the ZENGGE app itself sends up to min(MTU, 255) in one write,
   * so a 237-byte per-LED frame then goes out in ONE write — about twice the frame rate.
   */
  get maxWrite() {
    const v = Number(globalThis.LiveHouseNative?.maxWrite?.());
    return Number.isFinite(v) && v >= 20 ? Math.min(255, Math.floor(v)) : MAX_WRITE;
  }
  #frame(payload, family) { return framePackets(++this.#seq, payload, family, this.maxWrite); }

  /** Queue a payload (without checksum). Resolves once every fragment is written. */
  send(payload, family = FAMILY_NO_REPLY) {
    if (!this.connected) return Promise.reject(new Error('Bar not connected'));
    const pkts = this.#frame(payload, family);
    return new Promise((resolve, reject) => {
      this.#queue.push({ pkts, resolve, reject });
      this.#pump();
    });
  }

  /**
   * Latest-wins slot for streamed packets ('volume', 'frame'): at most one pending per key, a newer
   * payload replaces the older one (whose promise resolves false). Resolves true when written.
   */
  sendLatest(key, payload, family = FAMILY_NO_REPLY) {
    if (!this.connected) return Promise.reject(new Error('Bar not connected'));
    const prev = this.#slots.get(key);
    return new Promise((resolve, reject) => {
      if (prev) { this.#slots.delete(key); prev.resolve(false); }
      this.#slots.set(key, { payload, family, resolve, reject });
      this.#pump();
    });
  }

  async #pump() {
    if (this.#pumping) return;
    this.#pumping = true;
    const gen = this.#gen;
    try {
      while (gen === this.#gen && this.#write) {
        let job = this.#queue.shift();
        if (!job) {
          const first = this.#slots.entries().next();
          if (first.done) break;
          const [key, s] = first.value;
          this.#slots.delete(key);
          job = { pkts: this.#frame(s.payload, s.family), resolve: () => s.resolve(true), reject: s.reject, key };
        }
        try {
          for (const pkt of job.pkts) await this.#writeOne(pkt);
          job.resolve(true);
        } catch (err) {
          job.reject(err);
          if (err.timeout) {
            this.log('err', 'write timed out: resetting link');
            this.#lost('write timeout');   // reset queue, disconnect, auto-reconnect
            break;
          }
        }
      }
    } finally {
      this.#pumping = false;
    }
  }

  async #writeOne(pkt) {
    const w = this.#write;
    if (!w) throw new Error('Bar not connected');
    const p = w.writeValueWithoutResponse ? w.writeValueWithoutResponse(pkt) : w.writeValue(pkt);
    try { await withTimeout(p, WRITE_TIMEOUT, 'write'); }
    catch (err) { if (/timed out/.test(err.message)) err.timeout = true; throw err; }
  }

  // ---------- request / reply ----------

  /** Send a reply-family payload; resolves with match(inner) of the first reply it accepts. */
  request(payload, match, timeout = REPLY_TIMEOUT) {
    return new Promise((resolve, reject) => {
      const w = { match, resolve, reject, timer: null };
      const drop = () => { const i = this.#waiters.indexOf(w); if (i >= 0) this.#waiters.splice(i, 1); };
      w.resolve = v => { drop(); clearTimeout(w.timer); resolve(v); };
      w.reject = e => { drop(); clearTimeout(w.timer); reject(e); };
      this.#waiters.push(w);
      this.send(payload, FAMILY_REPLY).then(
        () => {
          if (!this.#waiters.includes(w)) return;   // already answered or torn down
          w.timer = setTimeout(() => { this.log('err', 'no reply from bar'); w.reject(new Error('Bar did not reply')); }, timeout);
        },
        err => w.reject(err),
      );
    });
  }

  /** Replies carry an 8-byte header whose bytes 4-5 give the payload length. */
  /**
   * Big replies (e.g. the 88-byte timers reply) arrive split, mirroring how big writes are split:
   *   first: 4X SEQ 00 00 TOTAL_HI TOTAL_LO CHUNK+1 FAMILY <chunk>
   *   next : 4X SEQ 80|00 INDEX LEN <chunk>          (0x80 = last part)
   * (verified on the bar: `44 36 00 00 00 c7 be 0a`+189 then `44 36 80 01 0a`+10).
   * Each notification carries one part; rejoin them into a normal single message.
   */
  #frag = null;
  #onFragment(chunk) {
    const last = (chunk[2] & 0x80) !== 0, index = chunk[3];
    if (index === 0 && chunk.length >= 8) {
      this.#frag = { seq: chunk[1], total: (chunk[4] << 8) | chunk[5], family: chunk[7], data: [...chunk.slice(8)] };
    } else if (this.#frag && chunk[1] === this.#frag.seq && chunk.length >= 5) {
      this.#frag.data.push(...chunk.slice(5, 5 + chunk[4]));
    } else { this.#frag = null; return; }
    if (!last && this.#frag.data.length < this.#frag.total) return;
    const f = this.#frag; this.#frag = null;
    const n = f.data.length;
    this.#onMessage(new Uint8Array([0x00, f.seq, 0x80, 0x00, n >> 8, n & 0xff, (n + 1) & 0xff, f.family, ...f.data]));
  }

  #onChunk(chunk) {
    if (chunk.length >= 5 && (chunk[0] & 0xf0) === 0x40) { this.#onFragment(chunk); return; }
    const looksLikeHeader = chunk.length >= 8 && chunk[2] === 0x80 && chunk[3] === 0x00;
    if (looksLikeHeader && this.#rx.length && !this.#rxHeaderOk()) this.#rx = [];
    this.#rx.push(...chunk);
    while (this.#rx.length >= 8) {
      if (!this.#rxHeaderOk()) { this.#rx = []; return; }
      const need = 8 + ((this.#rx[4] << 8) | this.#rx[5]);
      if (need > 4096) { this.#rx = []; return; }
      if (this.#rx.length < need) return;
      const msg = new Uint8Array(this.#rx.slice(0, need));
      this.#rx = this.#rx.slice(need);   // keep bytes that belong to the next reply
      this.#onMessage(msg);
    }
  }
  #rxHeaderOk() { return this.#rx.length < 4 || (this.#rx[2] === 0x80 && this.#rx[3] === 0x00); }

  #onMessage(bytes) {
    const inner = unwrapNotification(bytes);
    this.log('rx', hex(inner));
    for (const w of [...this.#waiters]) {
      let v = null;
      try { v = w.match(inner); } catch { v = null; }
      if (v) { w.resolve(v); return; }
    }
    const s = parseState(inner);   // unsolicited state push
    if (s) this.#emit('state', s);
  }

  // ---------- polling ----------

  #schedulePoll(gen) {
    clearTimeout(this.#pollTimer);
    this.#pollTimer = setTimeout(async () => {
      if (gen !== this.#gen || !this.connected) return;
      if (!this.pollPaused && !this.busy && !this.#waiters.length) await this.refresh();
      if (gen === this.#gen && this.connected) this.#schedulePoll(gen);
    }, POLL_MS);
  }

  /** Ask the bar for its state; emits 'state'. Never throws. */
  async refresh() {
    if (!this.connected) return null;
    try {
      const s = await this.request(cmd.stateQuery(), parseState);
      this.#emit('state', s);
      return s;
    } catch { return null; }
  }

  stripConfig() { return this.request(cmd.stripConfigQuery(), parseStripConfig); }

  log(level, text) { this.#emit('log', { level, text }); }
  #emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
}
