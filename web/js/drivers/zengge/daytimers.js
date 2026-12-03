// Day cycle without the app: the bar's own 6 timers, set from the same day colours the live
// scene uses (live.js DAY_KEYS). The bar keeps its clock (synced on every connect), so it walks
// through the day by itself with the app closed. Each timer switches the bar on with a colour.
import { dayColor } from './live.js';
import { EVERY_DAY, buildTimersPacket } from './timers.js';

/** Hours the bar changes colour, chosen at the day's turning points. */
export const DAY_TIMES = [[6, 0], [9, 0], [12, 0], [16, 0], [18, 30], [21, 0]];
const NIGHT_DIM = 0.55; // last slot runs all night: keep it softer

export function dayCycleSlots() {
  return DAY_TIMES.map(([hour, minute], i) => {
    const c = dayColor(hour + minute / 60 + 0.5);   // colour the live scene shows half an hour in
    const k = i === DAY_TIMES.length - 1 ? NIGHT_DIM : 1;
    return { used: true, enabled: true, hour, minute, second: 0, days: EVERY_DAY, date: null, action: 'colour', rgb: c.map(v => Math.round(v * k)) };
  });
}

const sig = () => buildTimersPacket(dayCycleSlots()).join(',');

/**
 * Make sure the bar's timers hold the day cycle. Writes only when they differ from what we last
 * wrote (record.settings.dayTimers), so reconnects cost nothing. Resolves 'written' | 'unchanged'.
 */
export async function ensureDayCycleTimers(driver, { force = false } = {}) {
  const s = driver.record.settings ||= {};
  const want = sig();
  if (!force && s.dayTimers === want) return 'unchanged';
  if (!s.dayTimers) {   // first time: keep whatever schedule the bar had, to put back later
    const cur = await driver.readTimers().catch(() => null);
    s.dayTimersBackup = cur ? cur.slots.filter(x => x.used).map(({ raw, ...x }) => x) : [];
  }
  const res = await driver.writeTimers(dayCycleSlots());
  if (!res.verified) throw new Error('the bar stored something different');
  s.dayTimers = want;
  return 'written';
}

/** Toggle turned off: put back the schedule the bar had before (leaves one the user saved since alone). */
export async function clearDayCycleTimers(driver) {
  const s = driver.record.settings ||= {};
  if (!s.dayTimers) return 'unchanged';
  const cur = await driver.readTimers().catch(() => null);
  const ours = cur && cur.raw && buildTimersPacket(dayCycleSlots()).slice(1, 85).every((v, i) => v === cur.slots.flatMap(x => x.raw)[i]);
  if (ours) await driver.writeTimers(s.dayTimersBackup || []);
  s.dayTimers = null; s.dayTimersBackup = null;
  return ours ? 'cleared' : 'unchanged';
}
