// Godrej aer Smart Matic driver (Bluetooth automatic air freshener). Same outer shape as ZenggeBar:
// EventTarget with status / state / log, static pair(), connect(), disconnect(), setPower().
// Events: 'status' {status, reason}, 'state' (this.state), 'log' (entry), 'error' {message}.
import { AerLink, requestDevice, findDevice, bluetoothSupported } from './ble.js';
import {
  cmd, INTERVALS, MAX_SCHEDULES, CAN_SPRAYS, BATTERY_LOW_MV, BATTERY_EMPTY_MV,
  describeStatus, refillPercent, batteryPercent,
} from './protocol.js';

const LOG_MAX = 200;
const POLL_MS = 60000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clone = o => JSON.parse(JSON.stringify(o));

export class AerSmartMatic extends EventTarget {
  static type = 'air-freshener';
  static label = 'Air freshener';
  static capabilities = { power: true, brightness: false, spray: true, interval: true, schedule: true, battery: true, refill: true, clock: true };
  static intervals = INTERVALS;
  static maxSchedules = MAX_SCHEDULES;

  /** Picker (user gesture). Returns { deviceId, name, hint }. */
  static async pair(hint) {
    const d = await requestDevice(hint);
    const real = d.name && d.name !== 'undefined' ? d.name : null;
    return { deviceId: d.id, name: real || 'Smart Matic', hint: real ? { name: real } : {} };
  }
  static get supported() { return bluetoothSupported(); }

  status = 'disconnected';
  /**
   * { on, interval (0 = off, else minutes), lastInterval, battery (mV), refill (%), sprays,
   *   firmware, source ('app'|'schedule'|'button'), lastSpray (ms), schedules ([] as last written/read),
   *   checkedAt (ms of the last status reply) }
   */
  state;
  log = [];
  pixels = 0;            // home screen draws no strip for this device

  #link = new AerLink();
  #pollTimer = null;
  #idleTimer = null;

  constructor(record) {
    super();
    this.record = record;
    record.settings ||= {};
    record.ble ||= {};
    const st = record.state || {};
    this.state = {
      on: !!st.on, interval: st.interval ?? 0, lastInterval: st.lastInterval ?? 20,
      battery: st.battery ?? null, refill: st.refill ?? null, sprays: st.sprays ?? null,
      firmware: st.firmware ?? null, source: st.source ?? null, lastSpray: st.lastSpray ?? null,
      schedules: Array.isArray(st.schedules) ? st.schedules : [], checkedAt: st.checkedAt ?? null,
    };
    this.#link.addEventListener('log', e => this.#log(e.detail.level, e.detail.text));
    this.#link.addEventListener('status', e => this.#onLinkStatus(e.detail));
    this.#link.addEventListener('reply', e => this.#onReply(e.detail));
  }

  get name() { return this.record.name; }
  get connected() { return this.status === 'connected'; }

  /** Derived bits for screens. */
  get batteryPercent() { return batteryPercent(this.state.battery); }
  get batteryLow() { return this.state.battery > 0 && this.state.battery < BATTERY_LOW_MV; }
  get batteryFlat() { return this.state.battery > 0 && this.state.battery < BATTERY_EMPTY_MV; }
  get spraysLeft() { return this.state.sprays == null ? null : Math.max(0, CAN_SPRAYS - this.state.sprays); }

  /** One-line summary for the home tile. */
  get summary() {
    const s = this.state, bits = [];
    bits.push(s.on && s.interval ? `Every ${s.interval} min` : 'Off');
    if (s.refill != null) bits.push(`can ${s.refill}%`);
    if (this.batteryFlat) bits.push('battery flat');
    else if (this.batteryLow) bits.push('battery low');
    return bits.join(' · ');
  }

  // ---------------- connection ----------------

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
    if (!device) { this.#log('info', 'air freshener not known to this browser yet: connect interactively'); return false; }
    try { await this.#link.open(device); }
    catch (err) { this.#emit('status', { status: this.status, reason: err.message }); return false; }
    return this.#link.connected;
  }

  disconnect() {
    clearTimeout(this.#pollTimer);
    clearTimeout(this.#idleTimer);
    this.#link.disconnect();
  }

  #onLinkStatus({ state, reason }) {
    const prev = this.status;
    this.status = state;
    if (state === 'connected') {
      this.#touch();
      this.#afterConnect();
    } else if (state === 'disconnected') {
      clearTimeout(this.#pollTimer);
      clearTimeout(this.#idleTimer);
    }
    if (prev !== state || reason) this.#emit('status', { status: state, reason });
  }

  async #afterConnect() {
    // Same order as the vendor app: status first, then the clock (it schedules from its own clock).
    await this.refresh().catch(err => this.#log('err', `status: ${err.message}`));
    if (!this.connected) return;
    await sleep(300);
    await this.syncClock().catch(err => this.#log('err', `clock: ${err.message}`));
    this.#schedulePoll();
  }

  #schedulePoll() {
    clearTimeout(this.#pollTimer);
    this.#pollTimer = setTimeout(async () => {
      if (!this.connected) return;
      await this.refresh().catch(() => {});
      this.#schedulePoll();
    }, POLL_MS);
  }

  /** Optional idle disconnect so the vendor app / another phone can connect. */
  #touch() {
    clearTimeout(this.#idleTimer);
    const min = +this.record.settings.idleDisconnectMin || 0;
    if (min <= 0) return;
    this.#idleTimer = setTimeout(() => { if (this.connected) { this.#log('info', `idle ${min} min: disconnecting`); this.disconnect(); } }, min * 60000);
  }

  // ---------------- commands ----------------

  async #do(bytes, what, opts) {
    this.#touch();
    try {
      const r = await this.#link.request(bytes, opts);
      if (!r.ok) throw new Error(`${what} refused (ack ${r.ack})`);
      return r;
    } catch (err) {
      this.#log('err', `${what}: ${err.message}`);
      this.#emit('error', { message: `${what} failed: ${err.message}` });
      throw err;
    }
  }

  /** One spray now. Doesn't change the interval mode. */
  async spray() {
    await this.#do(cmd.spray(0), 'Spray');
    this.#set({ lastSpray: Date.now() });
  }

  /** Spray every `minutes` (10/20/40), or 0 to stop. The device also sprays once on start. */
  async setInterval(minutes) {
    if (!minutes) return this.setPower(false);
    if (!INTERVALS.includes(minutes)) throw new Error(`interval must be one of ${INTERVALS.join(', ')}`);
    this.#set({ on: true, interval: minutes, lastInterval: minutes, source: 'app' });
    await this.#do(cmd.spray(minutes), 'Set interval');
    this.#set({ lastSpray: Date.now() });
  }

  /** Power = interval spraying on/off (what the vendor app's switch does). */
  async setPower(on) {
    if (on) return this.setInterval(this.state.lastInterval || 20);
    this.#set({ on: false, interval: 0 });
    await this.#do(cmd.stop(), 'Stop');
  }

  /** Home tiles call this for every device; there is no brightness here. */
  setBrightness() {}

  /** Ask for status: battery, spray counters, firmware, what it is doing. */
  async refresh() {
    const r = await this.#do(cmd.status(), 'Status');
    return r;
  }

  /** New can fitted: resets the device's spray counters. */
  async refillDone() {
    await this.#do(cmd.refill(), 'Refill reset');
    this.#set({ sprays: 0, refill: 100 });
    await sleep(300);
    await this.refresh().catch(() => {});
  }

  async syncClock(date = new Date()) {
    await this.#do(cmd.setTime(date), 'Clock sync');
    return date;
  }

  /** Read the schedule list stored on the device. */
  async readSchedules() {
    const r = await this.#do(cmd.readSchedules(), 'Read schedules');
    const list = r.schedules || [];
    this.#set({ schedules: list });
    return list;
  }

  /**
   * Replace the device's schedules. list = [{ days: [0-6, Mon = 0], start: 'HH:MM', end: 'HH:MM', interval }].
   * Like the vendor app: clear all, short pause, then write the new list (an empty list just clears).
   */
  async writeSchedules(list) {
    const clean = list.filter(s => s.days?.length && s.start && s.end).slice(0, MAX_SCHEDULES);
    await this.#do(cmd.removeSchedules(), 'Clear schedules');
    if (clean.length) {
      await sleep(800);
      await this.#do(cmd.schedules(clean), 'Write schedules', { target: 'sched' });
    }
    this.#set({ schedules: clone(clean) });
  }

  /** Blink the device's LED (find which one is which). */
  async testLed() { await this.#do(cmd.testLed(), 'Test LED'); }

  // ---------------- replies ----------------

  #onReply(r) {
    if (r.mT !== 157 || !r.ok) return;
    const st = {};
    if (r.battery > 0) st.battery = r.battery;
    if (r.firmware) st.firmware = r.firmware;
    if (r.currentStatus != null) {
      const d = describeStatus(r.currentStatus);
      st.on = d.interval > 0;
      st.interval = d.interval;
      if (d.interval > 0) st.lastInterval = d.interval;
      st.source = d.source;
    }
    if (r.totalSprays != null) { st.sprays = r.totalSprays; st.refill = refillPercent(r.totalSprays); }
    st.checkedAt = Date.now();
    this.#set(st);
  }

  #set(patch) {
    Object.assign(this.state, patch);
    this.record.state = clone(this.state);
    this.#emit('state', this.state);
  }

  #log(level, text) {
    const entry = { t: Date.now(), level, text };
    this.log.push(entry);
    if (this.log.length > LOG_MAX) this.log.splice(0, this.log.length - LOG_MAX);
    this.#emit('log', entry);
  }

  #emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
}
