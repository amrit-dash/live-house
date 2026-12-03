// Device screen for the Godrej aer Smart Matic air freshener (#/d/<id>).
// export render({ record, driver, ctx }) -> { el, destroy }
// Sections: spray now + power, interval, status (battery, can level), schedules; settings sheet.

import { h, icon, iconButton, segmented, chip, sheet, toast, confirmSheet, copyText, powerButton } from './components.js';
import { store, save, DEFAULT_ROOM } from '../core/store.js';

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const pad = n => String(n).padStart(2, '0');
const ago = t => {
  if (!t) return '—';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
};

// Only layout bits the shared stylesheet doesn't have; scoped to this screen.
const CSS = `
.aer { max-width: 760px; }
.aer-hero { display: flex; align-items: center; gap: var(--s4); }
.aer-spray { flex: 1; min-height: 64px; font-size: var(--fs-17); gap: var(--s2); }
.aer-meter-row { display: flex; align-items: center; gap: var(--s3); font-size: var(--fs-13); }
.aer-meter-row .meter { height: 8px; border-radius: 4px; }
.aer-meter-row .meter-fill { transform: scaleX(var(--v, 0)); }
.aer-meter-row[data-tone="warn"] .meter-fill { background: var(--warn); }
.aer-meter-row[data-tone="err"] .meter-fill { background: var(--err); }
.aer-meter-label { min-width: 5.5rem; color: var(--dim); }
.aer-meter-value { min-width: 6.5rem; text-align: right; font-variant-numeric: tabular-nums; }
.aer-times { display: flex; flex-wrap: wrap; gap: var(--s3); align-items: end; }
.aer-times .field-wrap { flex: 1; min-width: 8rem; }
`;
function ensureCss() {
  if (document.getElementById('aer-css')) return;
  document.head.append(h('style#aer-css', { text: CSS }));
}

export function render({ record, driver, ctx }) {
  ensureCss();
  const offs = [];
  const on = (target, ev, fn) => { target.addEventListener(ev, fn); offs.push(() => target.removeEventListener(ev, fn)); };
  const connected = () => driver.status === 'connected';
  /** Run a device action from a tap: connect first if needed (taps may open the picker). */
  const act = fn => async () => {
    if (!connected()) {
      const ok = await ctx.connect(record, { interactive: true });
      if (!ok) return;
    }
    try { await fn(); } catch { /* the driver already toasted via 'error' */ }
  };

  /* ---------- header ---------- */
  const title = h('h1.dev-name', record.name);
  const modeText = h('span.dev-mode');
  const connChip = h('button.conn-chip', { type: 'button', onclick: () => ctx.connect(record, { interactive: true }) });
  const header = h('header.dev-head', h('div.dev-top',
    iconButton('back', 'Back to home', () => ctx.navigate('#/'), 'back-btn'),
    h('div.dev-title', title, modeText),
    connChip,
    iconButton('gear', 'Device settings', () => openSettings())));

  /* ---------- spray now + power ---------- */
  const sprayBtn = h('button.btn.btn-primary.aer-spray', { type: 'button', onclick: act(async () => { await driver.spray(); toast('Sprayed'); }) },
    icon('spray', { size: 22 }), 'Spray now');
  const power = powerButton(!!driver.state.on, v => act(() => driver.setPower(v))(), { label: 'Interval spraying on or off' });
  const hero = h('section.card', h('div.aer-hero', sprayBtn, power),
    h('p.hint', 'Power turns interval spraying on or off. Spray now gives one extra spray either way.'));

  /* ---------- interval ---------- */
  const ivOptions = [{ id: 0, label: 'Off' }, ...driver.constructor.intervals.map(m => ({ id: m, label: `${m} min` }))];
  const ivSeg = segmented(ivOptions, driver.state.on ? driver.state.interval : 0, id => act(() => driver.setInterval(id))(), { label: 'Spray interval' });
  const ivNote = h('p.hint');
  const intervalCard = h('section.card', h('div.card-head', h('h2.card-title', 'Spray every')), ivSeg, ivNote);

  /* ---------- status ---------- */
  const meter = (label) => {
    const fill = h('span.meter-fill'), value = h('span.aer-meter-value');
    const row = h('div.aer-meter-row', h('span.aer-meter-label', label), h('span.meter', fill), value);
    row.set = (frac, text, tone) => { fill.style.setProperty('--v', frac == null ? 0 : Math.max(0, Math.min(1, frac))); value.textContent = text; row.dataset.tone = tone || ''; };
    return row;
  };
  const canRow = meter('Fragrance');
  const batRow = meter('Battery');
  const facts = h('dl.stack');
  const statusCard = h('section.card',
    h('div.card-head', h('h2.card-title', 'Status'),
      h('div.btn-row',
        h('button.btn.btn-small', { type: 'button', onclick: act(() => driver.refresh()) }, 'Refresh'),
        h('button.btn.btn-small', { type: 'button', onclick: act(async () => {
          if (await confirmSheet({ title: 'New can fitted?', text: 'This resets the spray count on the device to a full 2,200-spray can. Do it right after you put a new refill in.', ok: 'Reset count' })) {
            await driver.refillDone(); toast('Can level reset');
          }
        }) }, 'New can fitted'))),
    canRow, batRow, facts);

  /* ---------- schedules ---------- */
  let draft = (driver.state.schedules || []).map(s => ({ ...s }));
  let dirty = false;
  const schedList = h('div.sched-list');
  const schedStatus = h('span.hint');
  const saveBtn = h('button.btn.btn-primary.btn-small', { type: 'button', onclick: act(async () => {
    await driver.writeSchedules(draft);
    dirty = false; paintSched(); toast('Schedules saved to the air freshener');
  }) }, 'Save to device');
  const readBtn = h('button.btn.btn-small', { type: 'button', onclick: act(async () => {
    const list = await driver.readSchedules();
    draft = list.map(s => ({ ...s })); dirty = false; paintSched();
    toast(list.length ? `Read ${list.length} schedule${list.length === 1 ? '' : 's'}` : 'No schedules on the device');
  }) }, 'Read from device');
  const addBtn = h('button.btn.btn-small', { type: 'button', onclick: () => {
    if (draft.length >= driver.constructor.maxSchedules) { toast(`Up to ${driver.constructor.maxSchedules} schedules`); return; }
    draft.push({ days: [0, 1, 2, 3, 4, 5, 6], start: '08:00', end: '20:00', interval: 20 });
    dirty = true; paintSched();
  } }, icon('plus', { size: 16 }), 'Add');
  const schedCard = h('section.card',
    h('div.card-head', h('h2.card-title', 'Schedules'), h('div.btn-row', readBtn, addBtn)),
    h('p.hint', 'The device sprays on its own between the start and end times, using its clock (set when it connects). Windows past midnight are split in two.'),
    schedList,
    h('div.btn-row', saveBtn, schedStatus));

  function schedEl(s, i) {
    const touch = () => { dirty = true; paintStatus(); };
    const timeIn = (label, key) => {
      const inp = h('input.field.sched-time', { type: 'time', value: s[key], attrs: { 'aria-label': `Schedule ${i + 1} ${label}` } });
      inp.addEventListener('change', () => { if (inp.value) { s[key] = inp.value; touch(); } });
      return h('label.field-wrap', h('span.field-label', label), inp);
    };
    const days = h('div.chip-row', DAY_NAMES.map((name, k) => {
      const c = chip(name, { pressed: s.days.includes(k), onclick: () => {
        s.days = s.days.includes(k) ? s.days.filter(x => x !== k) : [...s.days, k].sort();
        c.setAttribute('aria-pressed', String(s.days.includes(k)));
        touch();
      } });
      return c;
    }));
    const iv = segmented(driver.constructor.intervals.map(m => ({ id: m, label: `${m} min` })), s.interval, id => { s.interval = id; touch(); }, { label: `Schedule ${i + 1} interval` });
    return h('div.sched-slot',
      h('div.card-head', h('span.sched-sum', `Schedule ${i + 1}`),
        h('button.btn.btn-small', { type: 'button', onclick: () => { draft.splice(i, 1); dirty = true; paintSched(); } }, 'Remove')),
      h('div.aer-times', timeIn('From', 'start'), timeIn('Until', 'end')),
      days, iv);
  }
  function paintStatus() {
    schedStatus.textContent = dirty ? 'Not saved to the device yet.' : (draft.length ? '' : 'No schedules.');
    saveBtn.disabled = !dirty;
  }
  function paintSched() {
    schedList.replaceChildren(...draft.map(schedEl));
    paintStatus();
  }

  /* ---------- painting ---------- */
  function paint() {
    const st = driver.state, info = ctx.connInfo(record);
    connChip.textContent = info.text;
    connChip.dataset.tone = info.tone;
    connChip.hidden = info.tone === 'ok';
    title.textContent = record.name;
    modeText.textContent = driver.summary;
    power.set(st.on);
    ivSeg.set(st.on ? st.interval : 0);
    const src = { schedule: 'Started by a schedule.', button: 'Started with the button on the device.', app: '' }[st.source] || '';
    ivNote.textContent = st.on ? `Spraying every ${st.interval} minutes. ${src}`.trim() : 'Interval spraying is off.';

    const left = driver.spraysLeft;
    canRow.set(st.refill == null ? null : st.refill / 100, st.refill == null ? '—' : `${st.refill}% · ${left} left`,
      st.refill != null && st.refill <= 5 ? 'err' : st.refill != null && st.refill <= 10 ? 'warn' : '');
    const bp = driver.batteryPercent;
    batRow.set(bp == null ? null : bp / 100, st.battery ? `${(st.battery / 1000).toFixed(2)} V` : '—',
      driver.batteryFlat ? 'err' : driver.batteryLow ? 'warn' : '');
    const row = (k, v) => h('div.info-row', h('dt', k), h('dd', v));
    facts.replaceChildren(
      row('Last spray', ago(st.lastSpray)),
      row('Checked', ago(st.checkedAt)),
      row('Firmware', st.firmware || '—'),
      ...(driver.batteryFlat ? [h('p.warn-text', 'Batteries are nearly flat: replace both AA cells.')] : []));
    el.dataset.on = String(!!st.on);
  }

  const main = h('div.stack-lg', hero, intervalCard, statusCard, schedCard);
  const el = h('div.screen.aer', header, main);
  paint();
  paintSched();
  on(driver, 'state', paint);
  on(driver, 'status', paint);
  on(ctx.app, 'change', paint);
  const tick = setInterval(paint, 30000);
  offs.push(() => clearInterval(tick));

  /* ---------- settings sheet ---------- */
  function openSettings() {
    const s = record.settings;
    const nameIn = h('input.field', { type: 'text', value: record.name, attrs: { autocomplete: 'off', 'aria-label': 'Name' } });
    nameIn.addEventListener('change', () => { record.name = nameIn.value.trim() || 'Air freshener'; save(); ctx.changed(); paint(); });
    const listId = `rooms-${record.id}`;
    const roomIn = h('input.field', { type: 'text', value: record.room || DEFAULT_ROOM, attrs: { list: listId, autocomplete: 'off', 'aria-label': 'Room' } });
    roomIn.addEventListener('change', () => { record.room = roomIn.value.trim() || DEFAULT_ROOM; save(); ctx.changed(); });
    const rooms = [...new Set(store.devices.map(d => d.room || DEFAULT_ROOM))];
    const idle = h('select.field', { attrs: { 'aria-label': 'Disconnect when idle' }, onchange: e => { s.idleDisconnectMin = Number(e.target.value); save(); } },
      [[0, 'Never'], [2, 'After 2 minutes'], [5, 'After 5 minutes'], [10, 'After 10 minutes']]
        .map(([v, l]) => h('option', { value: v, selected: Number(s.idleDisconnectMin || 0) === v }, l)));
    const logBox = h('pre.log');
    const paintLog = () => {
      logBox.textContent = (driver.log || []).map(l => `${new Date(l.t).toLocaleTimeString()} ${l.level === 'info' ? '' : `[${l.level}] `}${l.text}`).join('\n') || 'Nothing logged yet.';
      logBox.scrollTop = logBox.scrollHeight;
    };
    driver.addEventListener('log', paintLog);
    paintLog();
    const group = (t, ...kids) => h('section.group', h('h3.group-title', t), h('div.group-body', ...kids));
    const sh = sheet({
      title: `${record.name} settings`,
      onClose: () => driver.removeEventListener('log', paintLog),
      content: h('div.stack-lg',
        group('General',
          h('label.field-wrap', h('span.field-label', 'Name'), nameIn),
          h('label.field-wrap', h('span.field-label', 'Room'), roomIn, h('datalist', { id: listId }, rooms.map(r => h('option', { value: r }))))),
        group('Connection',
          h('label.field-wrap', h('span.field-label', 'Disconnect when idle'), idle,
            h('small.hint', 'Frees it for the Godrej app or a flatmate’s phone. Interval spraying and schedules keep running on the device.')),
          h('div.btn-row',
            h('button.btn', { type: 'button', onclick: act(async () => { const d = await driver.syncClock(); toast(`Clock set to ${pad(d.getHours())}:${pad(d.getMinutes())}`); }) }, icon('clock', { size: 18 }), 'Sync clock'),
            h('button.btn', { type: 'button', onclick: act(async () => { await driver.testLed(); toast('LED test sent'); }) }, 'Blink LED'),
            connected() ? h('button.btn', { type: 'button', onclick: () => { driver.disconnect(); sh.close(); } }, 'Disconnect') : null)),
        group('Log',
          h('details.advanced', h('summary', 'Bluetooth log'),
            h('div.stack',
              h('div.log-head', h('h3', 'Log'), h('button.btn.btn-small', { type: 'button', onclick: () => copyText(logBox.textContent) }, icon('copy', { size: 16 }), 'Copy')),
              logBox))),
        h('button.btn.btn-danger.wide', { type: 'button', onclick: async () => {
          sh.close();
          if (await confirmSheet({ title: `Forget ${record.name}?`, text: 'It will be removed from this app. The device keeps its schedules.', ok: 'Forget', danger: true })) {
            ctx.forget(record.id);
            ctx.navigate('#/');
          }
        } }, 'Forget device')),
    });
  }

  return {
    el,
    destroy() { offs.forEach(f => f()); },
  };
}

