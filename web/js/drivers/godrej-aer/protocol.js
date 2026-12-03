// Godrej aer Smart Matic protocol (CWD firmware on a Telink BLE chip). See docs/devices/godrej-aer.md.
// Messages are CBOR maps { mT: type, mN: number, ...fields }. Replies come back as notifications on
// RESPONSE_CHAR with mT = request type + 50, mN echoed and ack = 200 on success.
import { encode, decode, u64 } from './cbor.js';

export const SERVICE = '6e400000-b5a3-f393-e0a9-e50e24dcca9e';
export const RESPONSE_CHAR = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';   // notify: all replies
export const PROVISION_CHAR = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';  // provisioning (unused by the app)
export const ACTION_CHAR = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';     // write without response: commands
export const SCHED_CHAR = '6e400004-b5a3-f393-e0a9-e50e24dcca9e';      // write without response: schedule list
export const NAME_HINT = 'matic';      // the vendor app lists any device whose name contains "matic"

export const MT = {
  provision: 101, setTime: 102, schedule: 103, sprayNow: 104, refill: 105, stop: 106,
  status: 107, removeSchedules: 108, readSchedules: 109, setUid: 110, getUid: 111,
  restartSchedule: 112, testLed: 113, getTime: 114,
};
export const REPLY = 50;               // reply mT = request mT + 50
export const ACK_OK = 200;

export const INTERVALS = [10, 20, 40]; // minutes between sprays (the only values the app sends)
export const MAX_SCHEDULES = 10;       // firmware slots 0-9 (the transcoder knows ten)
export const CAN_SPRAYS = 2200;        // sprays per 225 ml can (vendor app constant)
export const BATTERY_LOW_MV = 2800;    // app warns from 2.70-2.79 V
export const BATTERY_EMPTY_MV = 2700;  // app shows "danger" below 2.7 V

/** The vendor app sets mN to the reply type it expects; the device echoes it. We do the same. */
const msg = (mT, fields = {}) => encode({ mT, mN: mT + REPLY, ...fields });

export const cmd = {
  /** One spray now (rI 0), or start spraying every `interval` minutes (10/20/40). */
  spray: (interval = 0) => msg(MT.sprayNow, { rI: interval }),
  /** Stop interval spraying ("off" in the app). */
  stop: () => msg(MT.stop, { sS: true }),
  /** Stop schedule slot n (0-9), 255 = all, 128 = the running one. Not used by the app's UI. */
  stopSchedule: n => msg(MT.stop, { sS: n }),
  /** Restart schedule slot n (0-9), 255 = all, 128 = current. Not used by the app's UI. */
  restartSchedule: n => msg(MT.restartSchedule, { rS: n }),
  /** New can fitted: the device resets its spray counters. */
  refill: () => msg(MT.refill, { rR: true }),
  status: () => msg(MT.status),
  getTime: () => msg(MT.getTime),
  getUid: () => msg(MT.getUid),
  readSchedules: () => msg(MT.readSchedules),
  removeSchedules: () => msg(MT.removeSchedules),
  testLed: () => msg(MT.testLed),
  /**
   * Clock: eP = Unix seconds (always 8-byte uint), tZ = standard-time offset in minutes WEST of UTC
   * (Java rawOffset / -60000, so India = -330), tD = DST saving in ms (0 where there is no DST).
   */
  setTime: (date = new Date()) => {
    const y = date.getFullYear();
    const jan = new Date(y, 0, 1).getTimezoneOffset(), jul = new Date(y, 6, 1).getTimezoneOffset();
    return msg(MT.setTime, { eP: u64(Math.floor(date.getTime() / 1000)), tZ: Math.max(jan, jul), tD: Math.abs(jan - jul) * 60000 });
  },
  /** Replace the whole schedule list (goes to SCHED_CHAR; send removeSchedules first, like the app). */
  schedules: list => encode({ mT: MT.schedule, mN: MT.schedule + REPLY, S: list.flatMap(encodeSlot).map(s => ({ s })) }),
};

/* ---------- schedules ---------- */
// One slot on the wire: s = [days, startHour, startMinute, repeatCount, interval].
// days bits: Mon 0x40 Tue 0x20 Wed 0x10 Thu 0x08 Fri 0x04 Sat 0x02 Sun 0x01.
// The device sprays every `interval` minutes from the start time, repeatCount times.
// A window must end after it starts on the same day; overnight windows are split in two here.
export const DAY_BITS = [0x40, 0x20, 0x10, 0x08, 0x04, 0x02, 0x01];   // index 0 = Monday

/** Schedule as the UI keeps it: { days: [0..6 Mon-based], start: 'HH:MM', end: 'HH:MM', interval: 10|20|40 } */
export function encodeSlot(s) {
  const mins = t => { const [hh, mm] = String(t).split(':').map(Number); return hh * 60 + mm; };
  const a = mins(s.start), b = mins(s.end), iv = INTERVALS.includes(s.interval) ? s.interval : 20;
  const mask = days => days.reduce((m, d) => m | DAY_BITS[((d % 7) + 7) % 7], 0);
  const slot = (dayMask, from, to) => {
    const repeat = Math.floor((to - from) / iv);
    return repeat > 0 && dayMask ? [new Uint8Array([dayMask, Math.floor(from / 60), from % 60, Math.min(repeat, 255), iv])] : [];
  };
  if (b > a) return slot(mask(s.days), a, b);
  // Overnight: start→24:00 on the chosen days, 00:00→end on the following days.
  return [...slot(mask(s.days), a, 24 * 60 - 1), ...slot(mask(s.days.map(d => d + 1)), 0, b)];
}

export function decodeSlot(bytes) {
  const [mask, hh, mm, repeat, iv] = bytes;
  const startMin = hh * 60 + mm, endMin = Math.min(startMin + repeat * iv, 24 * 60 - 1);
  const t = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return { days: DAY_BITS.map((bit, i) => (mask & bit ? i : -1)).filter(i => i >= 0), start: t(startMin), end: t(endMin), interval: iv, repeat };
}

/* ---------- replies ---------- */
// The vendor app reads replies at fixed byte offsets (the firmware sends a fixed layout, and the map
// keys of the status reply are not named anywhere in the app). We do the same, and also keep the
// generic CBOR decode in `fields` so the first hardware test shows the real key names in the log.

const u16 = (b, i) => (i + 1 < b.length ? (b[i] << 8) | b[i + 1] : 0);
const u32 = (b, i) => (i + 3 < b.length ? ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3] : 0);
const u64at = (b, i) => { let n = 0; for (let k = 0; k < 8 && i + k < b.length; k++) n = n * 256 + b[i + k]; return n; };
const ascii = (b, i, n) => String.fromCharCode(...b.slice(i, i + n)).replace(/\0/g, '').trim();

/** Status reply (157) at the offsets the vendor app uses. Two firmware layouts: < 83 bytes and ≥ 83. */
export function parseStatus(b) {
  const out = { battery: b.length > 24 ? u32(b, 21) : null };
  if (b.length <= 20) return out;
  const long = b.length >= 83;
  const at = long ? [51, 54, 57, 60, 67, 70, 73, 80, 83, 86] : [44, 47, 50, 53, 60, 63, 66, 73, 76, 79];
  const c = at.map(i => u16(b, i));
  if (long) out.firmware = ascii(b, 29, 8);
  else { const d = String(b[29] ?? ''); out.firmware = d.length > 1 ? `${d[0]}.${d.slice(1)}` : d; }
  out.currentStatus = long ? b[41] : b[34];
  out.counts = {
    sprayNow: { 0: c[0], 10: c[1], 20: c[2], 40: c[3] },   // app "spray now" / interval sprays
    schedule: { 10: c[4], 20: c[5], 40: c[6] },            // sprays run by a schedule
    button: { 10: c[7], 20: c[8], 40: c[9] },              // sprays started with the device's button
  };
  out.totalSprays = c.reduce((a, x) => a + x, 0);
  if (long) out.structure = ascii(b, 92, 6);
  return out;
}

/**
 * currentStatus → what the device is doing. 111 = idle; 11x / 12x / 13x = spraying every 10/20/40 min.
 * The vendor app only maps these to an interval; the tens digit lining up with the three counter groups
 * (app, schedule, button) is our reading, unverified.
 */
export function describeStatus(code) {
  if (code == null) return { interval: null, source: null };
  if (code === 111) return { interval: 0, source: null };
  const iv = { 12: 10, 13: 20, 14: 40, 21: 10, 22: 20, 23: 40, 31: 10, 32: 20, 33: 40 }[code - 100] ?? 0;
  const source = code >= 131 ? 'button' : code >= 121 ? 'schedule' : code >= 112 ? 'app' : null;
  return { interval: iv, source };
}

export const refillPercent = total => Math.round(((CAN_SPRAYS - Math.min(total, CAN_SPRAYS)) / CAN_SPRAYS) * 100);
/** Battery millivolts → rough percent for display (2 × AA: ~3.2 V fresh, app calls < 2.7 V flat). */
export const batteryPercent = mv => (mv > 0 ? Math.max(0, Math.min(100, Math.round(((mv - 2600) / (3200 - 2600)) * 100))) : null);

/** Parse any reply. Returns { mT, mN, ack, fields, ...typed } or null if it isn't one of ours. */
export function parseReply(bytes) {
  let fields = null;
  try { fields = decode(bytes).value; } catch { /* fall back to offsets */ }
  const isMap = fields && typeof fields === 'object' && !Array.isArray(fields);
  const mT = isMap && Number.isInteger(fields.mT) ? fields.mT : bytes[5];
  const mN = isMap && Number.isInteger(fields.mN) ? fields.mN : bytes[10];
  const ack = isMap && Number.isInteger(fields.ack) ? fields.ack : bytes[16];
  if (!(mT > 150 && mT < 170)) return null;
  const r = { mT, mN, ack, ok: ack === ACK_OK, fields: isMap ? fields : null };
  if (mT === MT.status + REPLY) Object.assign(r, parseStatus(bytes));
  if (mT === MT.getTime + REPLY) r.epoch = u64at(bytes, 22);
  if (mT === MT.getUid + REPLY) r.uid = u64at(bytes, 22);
  if (mT === MT.readSchedules + REPLY && isMap && Array.isArray(fields.S)) {
    r.schedules = fields.S.map(x => x?.s).filter(s => s instanceof Uint8Array && s.length >= 5).map(decodeSlot);
  }
  return r;
}
