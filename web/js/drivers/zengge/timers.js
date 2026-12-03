// On-bar timers ("schedule") for the 0xA3 bar: 6 slots the bar runs from its own clock.
//
// Get:  22 2A 2B 0F <cks>                    reply: HH 22 <6 x 14-byte slots> XX <cks>  (88 bytes)
// Set:  21 <6 x 14-byte slots> 00 F0 <cks>   (88 bytes, one BLE write)
//
// Slot (14 bytes):
//   0  F0 = enabled, 0F = disabled (an unused slot is 0F + 13 zero bytes)
//   1  year - 2000 \
//   2  month        > one-shot date; all 0 for a repeating slot
//   3  day         /
//   4  hour  5 minute  6 second (always 0 from the vendor app)
//   7  repeat days: Mon 02, Tue 04, Wed 08, Thu 10, Fri 20, Sat 40, Sun 80 (0 = once on the date)
//   8  action: 61 = colour, 25 = effect, 00 = power on only (last state)
//   9-12 colour: R G B 00     effect: speed(1-100) effect(1-100) brightness(0-100) 00
//   13 F0 = turn on (with the action), 0F = turn off (bytes 8-12 then 0)
// Layout from the vendor app's encoder and parser for this product; see docs/REDESIGN.md.

export const SLOT_COUNT = 6;
export const SLOT_LEN = 14;
export const ACTION = { ON: 0x00, COLOUR: 0x61, EFFECT: 0x25 };
const ON = 0xf0, OFF = 0x0f;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(+v || 0)));
const sum = a => a.reduce((s, b) => s + b, 0) & 0xff;

/** Days are 1-7 = Monday-Sunday (same numbering as the clock command); bit = 1 << day. */
export const daysToMask = days => (days || []).reduce((m, d) => (d >= 1 && d <= 7 ? m | (1 << d) : m), 0);
export const maskToDays = mask => [1, 2, 3, 4, 5, 6, 7].filter(d => mask & (1 << d));
export const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

/** A blank, unused slot. */
export const emptySlot = () => ({ used: false, enabled: false, hour: 0, minute: 0, second: 0, days: [], date: null, action: 'off' });

/** Next time hh:mm comes round after `now` (today or tomorrow), as {year, month, day}. Matches the vendor app. */
export function nextDate(hour, minute, now = new Date()) {
  const d = new Date(now);
  d.setHours(hour, minute, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
}

/**
 * Slot object -> 14 bytes.
 * { used, enabled, hour, minute, second?, days: [1-7], date?: {year, month, day},
 *   action: 'colour' | 'effect' | 'on' | 'off' | 'other', rgb?: [r,g,b], effect?, speed?, brightness?,
 *   actionBytes?: 6 raw bytes (8-13) kept for 'other' }
 * A once-only slot (no days) without a date gets the next occurrence of its time after `now`.
 */
export function encodeSlot(slot, now = new Date()) {
  const b = new Array(SLOT_LEN).fill(0);
  if (!slot || slot.used === false) { b[0] = OFF; return b; }
  b[0] = slot.enabled === false ? OFF : ON;
  const hour = clamp(slot.hour, 0, 23), minute = clamp(slot.minute, 0, 59);
  const mask = daysToMask(slot.days);
  if (!mask) {
    const d = slot.date || nextDate(hour, minute, now);
    b[1] = clamp(d.year - 2000, 0, 255); b[2] = clamp(d.month, 1, 12); b[3] = clamp(d.day, 1, 31);
  }
  b[4] = hour; b[5] = minute; b[6] = clamp(slot.second ?? 0, 0, 59); b[7] = mask;
  switch (slot.action) {
    case 'colour': {
      const [r, g, bl] = slot.rgb || [255, 255, 255];
      b[8] = ACTION.COLOUR; b[9] = clamp(r, 0, 255); b[10] = clamp(g, 0, 255); b[11] = clamp(bl, 0, 255); b[13] = ON;
      break;
    }
    case 'effect':
      b[8] = ACTION.EFFECT; b[9] = clamp(slot.speed ?? 50, 1, 100); b[10] = clamp(slot.effect ?? 1, 1, 255);
      b[11] = clamp(slot.brightness ?? 100, 0, 100); b[13] = ON;
      break;
    case 'on': b[8] = ACTION.ON; b[13] = ON; break;
    case 'other': (slot.actionBytes || []).slice(0, 6).forEach((v, i) => { b[8 + i] = v & 0xff; }); break;
    default: b[13] = OFF;   // 'off'
  }
  return b;
}

/** 14 bytes -> slot object (inverse of encodeSlot). */
export function decodeSlot(bytes) {
  const b = [...bytes].slice(0, SLOT_LEN);
  const raw = [...b];
  if (b[0] !== ON && b.slice(1).every(v => v === 0)) return { ...emptySlot(), raw };
  const days = maskToDays(b[7]);
  const s = {
    used: true, enabled: b[0] === ON, hour: b[4], minute: b[5], second: b[6], days,
    date: days.length ? null : { year: 2000 + b[1], month: b[2], day: b[3] }, raw,
  };
  if (b[13] !== ON) return { ...s, action: 'off' };
  if (b[8] === ACTION.COLOUR && !b[12]) return { ...s, action: 'colour', rgb: [b[9], b[10], b[11]] };
  if (b[8] === ACTION.EFFECT) return { ...s, action: 'effect', speed: b[9], effect: b[10], brightness: b[11] };
  if (b[8] === ACTION.ON && b.slice(9, 13).every(v => v === 0)) return { ...s, action: 'on' };
  return { ...s, action: 'other', actionBytes: b.slice(8, 14) };
}

/** The set-timers payload WITHOUT the trailing checksum (87 bytes; the BLE framing adds it). Pads to 6 slots. */
export function buildTimersPacket(slots, now = new Date()) {
  const list = [...(slots || [])].slice(0, SLOT_COUNT);
  while (list.length < SLOT_COUNT) list.push(null);
  return [0x21, ...list.flatMap(s => encodeSlot(s, now)), 0x00, 0xf0];
}

/**
 * Timer list reply -> { slots: [6 slot objects], raw } or null.
 * Accepts the full reply (HH 22 ... cks, 88 bytes; checksum checked) or one without the leading byte.
 */
export function parseTimers(reply) {
  const r = [...reply];
  let at;
  if (r[1] === 0x22 && r.length >= 2 + SLOT_COUNT * SLOT_LEN) {
    at = 2;
    if (r.length >= 88 && sum(r.slice(0, 87)) !== r[87]) return null;
  } else if (r[0] === 0x22 && r.length >= 1 + SLOT_COUNT * SLOT_LEN) {
    at = 1;
  } else return null;
  const slots = [];
  for (let i = 0; i < SLOT_COUNT; i++) slots.push(decodeSlot(r.slice(at + i * SLOT_LEN, at + (i + 1) * SLOT_LEN)));
  return { slots, raw: r };
}

/** True when a once-only slot's date and time are already past on `now` (the vendor app hides these). */
export function isPast(slot, now = new Date()) {
  if (!slot?.used || slot.days?.length || !slot.date) return false;
  const { year, month, day } = slot.date;
  return new Date(year, month - 1, day, slot.hour, slot.minute, slot.second || 0) <= now;
}

/** Bytes 1-84 of a set packet vs the slots region of a reply: did the bar store what was sent? */
export function sameSlots(sentPayload, parsed) {
  if (!parsed) return false;
  const sent = sentPayload.slice(1, 1 + SLOT_COUNT * SLOT_LEN);
  const got = parsed.slots.flatMap(s => s.raw);
  return sent.length === got.length && sent.every((v, i) => v === got[i]);
}

// ---- presets ----

const slot = (hour, minute, action, extra = {}) => ({ used: true, enabled: true, hour, minute, second: 0, days: EVERY_DAY, date: null, action, ...extra });

export const PRESETS = [
  {
    id: 'day-cycle', label: 'On-bar day cycle',
    blurb: 'Every day: sky blue 06:00, white 10:00, warm white 13:00, amber 17:00, lava 20:00, off 23:30.',
    slots: () => [
      slot(6, 0, 'colour', { rgb: [60, 150, 255] }),     // morning sky blue
      slot(10, 0, 'colour', { rgb: [255, 230, 190] }),   // white (WS2812 white is cold; pull blue down)
      slot(13, 0, 'colour', { rgb: [255, 150, 50] }),    // warm white
      slot(17, 0, 'colour', { rgb: [255, 100, 0] }),     // golden amber
      slot(20, 0, 'colour', { rgb: [255, 30, 0] }),      // lava red-orange
      slot(23, 30, 'off'),
    ],
  },
  {
    id: 'evening-fire', label: 'Evening fire',
    blurb: 'Every day: red-yellow flow (effect 8) at 19:00, off at midnight.',
    slots: () => [
      slot(19, 0, 'effect', { effect: 8, speed: 25, brightness: 80 }),
      slot(0, 0, 'off'),
    ],
  },
];
