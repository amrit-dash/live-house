// "Schedule" card for the LED bar settings sheet: the bar's 6 on-device timers (drivers/zengge/timers.js).
// export scheduleCard({ driver }) -> element

import { h, slider, segmented, chip, toggle, colourButton, toast, confirmSheet, rgbHex } from './components.js';
import { EFFECTS, effectName } from '../drivers/zengge/catalog.js';
import { SLOT_COUNT, PRESETS, EVERY_DAY, emptySlot, nextDate, isPast } from '../drivers/zengge/timers.js';

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const ACTIONS = [
  { id: 'colour', label: 'Colour' },
  { id: 'effect', label: 'Effect' },
  { id: 'on', label: 'On' },
  { id: 'off', label: 'Off' },
];
const pad = n => String(n).padStart(2, '0');
const clone = o => JSON.parse(JSON.stringify(o));

export function scheduleCard({ driver }) {
  let slots = Array.from({ length: SLOT_COUNT }, emptySlot);
  let loaded = false;
  const list = h('div.sched-list');
  const status = h('span.hint', 'Not read from the bar yet.');
  const connected = () => driver.status === 'connected';

  const summary = s => {
    if (!s.used) return 'Empty';
    const when = `${pad(s.hour)}:${pad(s.minute)}`;
    const days = !s.days.length ? (s.date ? `once on ${s.date.year}-${pad(s.date.month)}-${pad(s.date.day)}` : 'once')
      : s.days.length === 7 ? 'every day' : s.days.map(d => DAY_NAMES[d - 1]).join(' ');
    const what = { colour: `colour ${rgbHex(s.rgb || [0, 0, 0])}`, effect: `effect ${s.effect}`, on: 'turn on', off: 'turn off', other: 'other action' }[s.action];
    return `${when}, ${days}: ${what}`;
  };

  function slotEl(s, i) {
    if (!s.used) {
      return h('div.sched-slot.sched-empty',
        h('span.hint', `Slot ${i + 1} · empty`),
        h('button.btn.btn-small', { type: 'button', onclick: () => {
          slots[i] = { used: true, enabled: true, hour: 7, minute: 0, second: 0, days: [...EVERY_DAY], date: null, action: 'colour', rgb: [255, 150, 50] };
          paint();
        } }, 'Add'));
    }
    const time = h('input.field.sched-time', { type: 'time', value: `${pad(s.hour)}:${pad(s.minute)}`, attrs: { 'aria-label': `Slot ${i + 1} time` } });
    time.addEventListener('change', () => {
      const [hh, mm] = time.value.split(':').map(Number);
      if (Number.isFinite(hh) && Number.isFinite(mm)) { s.hour = hh; s.minute = mm; if (!s.days.length) s.date = nextDate(hh, mm); paintHead(); }
    });
    const head = h('span.sched-sum');
    const paintHead = () => { head.textContent = summary(s); };

    // days: repeat on chosen weekdays, or once on a date
    const dayChips = h('div.chip-row', DAY_NAMES.map((name, k) => {
      const c = chip(name, { pressed: s.days.includes(k + 1), onclick: () => {
        const d = k + 1;
        s.days = s.days.includes(d) ? s.days.filter(x => x !== d) : [...s.days, d].sort();
        c.setAttribute('aria-pressed', String(s.days.includes(d)));
        if (!s.days.length) { s.date = nextDate(s.hour, s.minute); repeatSeg.set('once'); showDays(); }
        paintHead();
      } });
      return c;
    }));
    const dateIn = h('input.field', { type: 'date', attrs: { 'aria-label': `Slot ${i + 1} date` } });
    dateIn.addEventListener('change', () => {
      const [y, m, d] = dateIn.value.split('-').map(Number);
      if (y && m && d) { s.date = { year: y, month: m, day: d }; paintHead(); }
    });
    const showDays = () => {
      const once = !s.days.length;
      dayChips.hidden = once; dateIn.hidden = !once;
      if (once) { s.date = s.date || nextDate(s.hour, s.minute); dateIn.value = `${s.date.year}-${pad(s.date.month)}-${pad(s.date.day)}`; }
    };
    const repeatSeg = segmented([{ id: 'repeat', label: 'Repeat' }, { id: 'once', label: 'Once' }], s.days.length ? 'repeat' : 'once', v => {
      if (v === 'once') { s.days = []; s.date = nextDate(s.hour, s.minute); }
      else { s.days = [...EVERY_DAY]; s.date = null; dayChips.querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', 'true')); }
      showDays(); paintHead();
    }, { label: `Slot ${i + 1} repeat` });

    // action
    const actionBox = h('div.stack');
    const paintAction = () => {
      if (s.action === 'colour') {
        s.rgb = s.rgb || [255, 150, 50];
        actionBox.replaceChildren(colourButton({ label: 'Colour', value: s.rgb, onChange: rgb => { s.rgb = rgb.map(Math.round); paintHead(); } }));
      } else if (s.action === 'effect') {
        s.effect = s.effect || 1; s.speed = s.speed || 50; s.brightness = s.brightness || 100;
        const sel = h('select.field', { attrs: { 'aria-label': 'Effect' }, onchange: e => { s.effect = +e.target.value; paintHead(); } },
          EFFECTS.filter(e => e.n <= 100).map(e => h('option', { value: e.n, selected: e.n === s.effect }, effectName(e.n))));
        actionBox.replaceChildren(
          h('label.field-wrap', h('span.field-label', 'Effect'), sel),
          slider({ label: 'Speed', min: 1, max: 100, value: s.speed, format: v => `${v}%`, onInput: v => { s.speed = v; } }),
          slider({ label: 'Brightness', min: 1, max: 100, value: s.brightness, format: v => `${v}%`, onInput: v => { s.brightness = v; } }));
      } else if (s.action === 'other') {
        actionBox.replaceChildren(h('p.hint', `Set by another app (bytes ${s.actionBytes.map(b => b.toString(16).padStart(2, '0')).join(' ')}); kept as is.`));
      } else {
        actionBox.replaceChildren(h('p.hint', s.action === 'on' ? 'Turns the bar on with whatever it showed last.' : 'Turns the bar off.'));
      }
    };
    const actionSeg = segmented(s.action === 'other' ? [...ACTIONS, { id: 'other', label: 'Other' }] : ACTIONS, s.action,
      v => { s.action = v; paintAction(); paintHead(); }, { label: `Slot ${i + 1} action` });

    const el = h('div.sched-slot',
      h('div.sel-row', h('strong', `Slot ${i + 1}`), head,
        h('button.btn.btn-small', { type: 'button', onclick: () => { slots[i] = emptySlot(); paint(); } }, 'Clear')),
      isPast(s) ? h('p.warn-text', 'This one-off time has passed; the bar won’t run it again. Pick a new date or clear it.') : null,
      toggle({ label: 'On', checked: s.enabled, onChange: v => { s.enabled = v; el.classList.toggle('sched-off', !v); } }),
      h('label.field-wrap', h('span.field-label', 'Time'), time),
      repeatSeg, dayChips, dateIn,
      actionSeg, actionBox);
    el.classList.toggle('sched-off', !s.enabled);
    showDays(); paintAction(); paintHead();
    return el;
  }

  function paint() { list.replaceChildren(...slots.map(slotEl)); }

  async function read() {
    if (!connected()) { toast('Connect the bar first'); return; }
    status.textContent = 'Reading…';
    try {
      const t = await driver.readTimers();
      if (!t) throw new Error('Unrecognised reply');
      slots = t.slots.map(clone);
      loaded = true;
      status.textContent = `Read ${slots.filter(s => s.used).length} of ${SLOT_COUNT} slots from the bar.`;
      paint();
    } catch (err) {
      status.textContent = 'Couldn’t read the schedule.';
      toast(`Couldn’t read: ${err?.message || err}`, { kind: 'err' });
    }
  }

  async function write() {
    if (!connected()) { toast('Connect the bar first'); return; }
    if (!loaded && !(await confirmSheet({ title: 'Replace the bar’s schedule?', text: 'You haven’t read the bar’s current timers. Saving replaces all 6 slots.', ok: 'Save' }))) return;
    status.textContent = 'Saving…';
    try {
      const back = await driver.writeTimers(slots);
      slots = back.slots.map(clone);
      loaded = true;
      paint();
      status.textContent = back.verified ? 'Saved and read back from the bar.' : 'Saved, but the bar read back something different.';
      toast(back.verified ? 'Schedule saved to the bar' : 'Saved; the read-back differs', { kind: back.verified ? 'info' : 'err' });
    } catch (err) {
      status.textContent = 'Couldn’t save the schedule.';
      toast(`Couldn’t save: ${err?.message || err}`, { kind: 'err' });
    }
  }

  async function usePreset(p) {
    if (slots.some(s => s.used) && !(await confirmSheet({ title: `Use “${p.label}”?`, text: `${p.blurb} This replaces the slots below; nothing changes on the bar until you save.`, ok: 'Use preset' }))) return;
    const next = p.slots();
    slots = Array.from({ length: SLOT_COUNT }, (_, k) => next[k] || emptySlot());
    paint();
    toast(`${p.label} loaded. Save to bar to keep it.`);
  }

  paint();
  if (connected()) read();

  return h('div.stack',
    h('p.hint', 'The bar runs these from its own clock, even with this app closed. The app sets the bar’s clock each time it connects.'),
    h('div.sel-row', status, h('button.btn.btn-small', { type: 'button', onclick: read }, 'Read from bar')),
    h('div.btn-row', PRESETS.map(p => h('button.btn.btn-small', { type: 'button', title: p.blurb, onclick: () => usePreset(p) }, p.label))),
    list,
    h('button.btn.btn-primary', { type: 'button', onclick: write }, 'Save to bar'));
}
