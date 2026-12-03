// Boot, device instances, hash router, sidebar/tab bar, import sheet.
//   #/            home
//   #/d/<id>      device screen (UI module comes from the driver registry)
//   #/settings    household settings
//   #import=...   import sheet (then lands on home)

import { drivers, deviceTypes } from './drivers/registry.js';
import { store, save, getDevice, addDevice, removeDevice, ledBarRecord, newId, readShareFromHash, mergeImport, DEFAULT_ROOM } from './core/store.js';
import { h, clear, sheet, toast, icon } from './ui/components.js';
import { renderHome, renderSettings } from './ui/home.js';

/* ---------- app-wide change bus ---------- */
// 'change' = device list / names / rooms / status changed (sidebar + home refresh).
const app = new EventTarget();
const changed = () => app.dispatchEvent(new Event('change'));

/* ---------- live driver instances (one per device record, for the session) ---------- */
// The driver keeps desired state in record.state and may update record.ble.deviceId,
// so we persist the store on its state/status events.
const instances = new Map();   // id -> driver
globalThis.__lhDrivers = instances;   // debugging hook (Mac app eval, devtools): driver per device id
/** Before the app goes away: let each device hand over to its own "app closed" settings
 * (the Mac app awaits this on quit; browsers get a best-effort try on pagehide). */
globalThis.__lhBeforeClose = () => Promise.all([...instances.values()].map(d => d.prepareForClose?.().catch(() => false)));
addEventListener('pagehide', () => { globalThis.__lhBeforeClose(); });
const busy = new Set();        // ids whose last connect failed because someone else holds the bar
const lastReason = new Map();  // id -> last disconnect/failure reason from the driver

function driverFor(record) {
  let d = instances.get(record.id);
  if (d) return d;
  const entry = drivers[record.type];
  if (!entry) return null;
  d = new entry.Driver(record);   // record object is shared: settings edits reach the driver directly
  instances.set(record.id, d);
  d.addEventListener('status', e => {
    const reason = e.detail?.reason;
    if (d.status === 'connected') { busy.delete(record.id); lastReason.delete(record.id); }
    else if (reason) lastReason.set(record.id, reason);
    save();
    changed();
  });
  d.addEventListener('state', () => save());
  d.addEventListener('error', e => toast(`${record.name}: ${e.detail?.message || 'send failed'}`, { kind: 'err' }));
  return d;
}

function isBusyError(err) {
  const s = typeof err === 'string' ? err : `${err?.name || ''} ${err?.message || ''}`;
  return /busy|in use|already|gatt|networkerror|connection (attempt )?failed|unreachable|timed? ?out|unknown reason/i.test(s);
}
function isCancel(err) {
  return err?.name === 'NotFoundError' || err?.name === 'AbortError' || /cancel/i.test(err?.message || '');
}

const BUSY_TEXT = 'Bar busy — is another phone or the ZENGGE app connected?';
const NO_BT_TEXT = 'This browser has no Bluetooth. On iPhone use Bluefy; on a computer use Chrome.';

/** Connect a device. interactive=true only from a user tap (may open the chooser). */
async function connect(record, { interactive = false, quiet = false } = {}) {
  const d = driverFor(record);
  if (!d || d.status !== 'disconnected') return d?.status === 'connected';
  if (!drivers[record.type].Driver.supported) {
    if (!quiet) toast(NO_BT_TEXT, { kind: 'err', ms: 6000 });
    return false;
  }
  lastReason.delete(record.id);
  try {
    const ok = await d.connect({ interactive });   // shows the picker itself when the bar isn't known yet
    save();
    if (ok) { busy.delete(record.id); return true; }
    const reason = lastReason.get(record.id);
    if (reason && !quiet) {
      if (isBusyError(reason)) { busy.add(record.id); toast(BUSY_TEXT, { kind: 'err', ms: 6000 }); }
      else toast(`Couldn't connect: ${reason}`, { kind: 'err', ms: 6000 });
    } else if (reason && isBusyError(reason)) busy.add(record.id);
    changed();
    return false;
  } catch (err) {
    if (isCancel(err)) return false;
    if (isBusyError(err)) busy.add(record.id);
    if (!quiet) toast(isBusyError(err) ? BUSY_TEXT : `Couldn't connect: ${err?.message || err}`, { kind: 'err', ms: 6000 });
    changed();
    return false;
  }
}

/** Called from taps that change the light: connect if we aren't already. */
function ensureConnected(record) {
  const d = driverFor(record);
  if (d && d.status === 'disconnected') connect(record, { interactive: true });
}

/** "Add device": pick a type, then pair it from the same tap (Bluetooth needs a user gesture). */
function addDeviceFlow() {
  return new Promise(resolve => {
    let picked = false;
    const s = sheet({
      title: 'Add device',
      onClose: () => { if (!picked) resolve(null); },
      content: h('div.menu.device-types', deviceTypes.map(t => h('button.menu-item.type-item', {
        type: 'button', disabled: !t.available,
        onclick: () => { picked = true; s.close(); resolve(pairers[t.type]()); },
      }, icon(t.icon, { size: 22 }),
        h('span.row-text', h('span', t.label), h('small.hint', t.available ? t.blurb : `${t.blurb} · coming soon`))))),
    });
  });
}

const pairers = { 'zengge-bar': () => addLedBar() };
for (const type of Object.keys(drivers)) pairers[type] ||= () => addBleDevice(type);

/** Any other Bluetooth device type: pair from the user gesture, then save + connect. */
async function addBleDevice(type) {
  const { Driver, defaults = {} } = drivers[type];
  if (!Driver.supported) { toast(NO_BT_TEXT, { kind: 'err', ms: 6000 }); return null; }
  let ble;
  try { ble = await Driver.pair(); }
  catch (err) { if (!isCancel(err)) toast(`Pairing failed: ${err?.message || err}`, { kind: 'err' }); return null; }
  const record = addDevice({
    id: newId(), type, name: defaults.name || Driver.label, room: DEFAULT_ROOM,
    settings: { idleDisconnectMin: 0 }, ble: { deviceId: ble.deviceId, name: ble.name, hint: ble.hint },
  });
  changed();
  await connect(record, { interactive: false });
  return record;
}

/** LED bar: pair from the user gesture, then save + connect. */
async function addLedBar() {
  const { Driver } = drivers['zengge-bar'];
  if (!Driver.supported) { toast(NO_BT_TEXT, { kind: 'err', ms: 6000 }); return null; }
  // Re-use a migrated/imported bar record that has never been paired on this phone; its share-link
  // hint (MAC/name) narrows the picker to exactly that bar.
  let record = store.devices.find(d => d.type === 'zengge-bar' && !d.ble?.deviceId);
  let ble;
  try { ble = await Driver.pair(record?.ble?.hint); }
  catch (err) { if (!isCancel(err)) toast(`Pairing failed: ${err?.message || err}`, { kind: 'err' }); return null; }
  if (record) { record.ble = { ...record.ble, deviceId: ble.deviceId, name: ble.name, hint: { ...record.ble?.hint, ...ble.hint } }; save(); }
  else record = addDevice(ledBarRecord({ ble: { deviceId: ble.deviceId, name: ble.name, hint: ble.hint } }));
  changed();
  await connect(record, { interactive: false });
  return record;
}

function forget(id) {
  const d = instances.get(id);
  try { d?.disconnect(); } catch { /* already gone */ }
  instances.delete(id);
  busy.delete(id);
  removeDevice(id);
  changed();
}

/** Connection chip text + tone for a device. */
function connInfo(record) {
  const d = driverFor(record);
  const st = d?.status || 'disconnected';
  if (st === 'connected') return { text: 'Connected', tone: 'ok' };
  if (st === 'connecting') return { text: 'Connecting…', tone: 'pending' };
  if (busy.has(record.id)) return { text: 'Busy — another phone?', tone: 'warn' };
  if (!record.ble?.deviceId) return { text: 'Tap to pair', tone: 'idle' };
  return { text: 'Tap to connect', tone: 'idle' };
}

const navigate = hash => { if (location.hash !== hash) location.hash = hash; else route(); };

const ctx = { app, store, save, changed, driverFor, connect, ensureConnected, addDevice: addDeviceFlow, addLedBar, forget, connInfo, navigate, getDevice };

/* ---------- shell: sidebar (desktop) + tab bar (mobile) ---------- */
const view = document.getElementById('view');
const sidebar = document.getElementById('sidebar');
const tabbar = document.getElementById('tabbar');

function renderSidebar() {
  const here = location.hash || '#/';
  const link = (href, label, extra = null, ico = null) => h('a.side-link', { href, attrs: { 'aria-current': here === href ? 'page' : null } }, ico ? icon(ico, { size: 18 }) : null, h('span.side-text', label), extra);
  const byRoom = new Map();
  for (const d of store.devices) {
    const r = d.room || DEFAULT_ROOM;
    if (!byRoom.has(r)) byRoom.set(r, []);
    byRoom.get(r).push(d);
  }
  clear(sidebar).append(
    h('div.side-brand', h('img', { src: 'icon.svg', alt: '', width: 24, height: 24 }), h('span', store.household.name || 'Live House')),
    h('nav.side-nav', { attrs: { 'aria-label': 'Main' } },
      link('#/', 'Home', null, 'home'),
      [...byRoom].map(([room, list]) => h('div.side-room',
        h('h3.side-room-name', room),
        list.map(d => link(`#/d/${d.id}`, d.name, h('span.dot', { dataset: { tone: connInfo(d).tone }, attrs: { 'aria-label': connInfo(d).text } })))))),
    h('div.side-foot', link('#/settings', 'Settings', null, 'sliders')),
  );
}

function renderTabbar() {
  const here = location.hash || '#/';
  const tab = (href, label, ico, active) => h('a.tab', { href, attrs: { 'aria-current': active ? 'page' : null } }, icon(ico, { size: 22 }), h('span', label));
  clear(tabbar).append(
    tab('#/', 'Home', 'home', here === '#/' || here.startsWith('#/d/')),
    tab('#/settings', 'Settings', 'sliders', here === '#/settings'),
  );
}

app.addEventListener('change', renderSidebar);

/* ---------- router ---------- */
let screen = null;
let routeSeq = 0;

async function route() {
  const seq = ++routeSeq;
  const hash = location.hash || '#/';

  if (hash.startsWith('#import=')) {
    const data = readShareFromHash(hash);
    history.replaceState(null, '', location.pathname + location.search + '#/');
    if (data) showImport(data); else toast('That share link looks broken', { kind: 'err' });
    return route();
  }

  screen?.destroy?.();
  screen = null;
  let next;
  const m = hash.match(/^#\/d\/([^/?]+)/);
  if (m) {
    const record = getDevice(decodeURIComponent(m[1]));
    if (!record || !drivers[record.type]) { history.replaceState(null, '', '#/'); return route(); }
    const mod = await drivers[record.type].ui();
    if (seq !== routeSeq) return;
    next = mod.render({ record, driver: driverFor(record), ctx });
  } else if (hash === '#/settings') {
    next = renderSettings(ctx);
  } else {
    next = renderHome(ctx);
  }
  screen = next;
  clear(view).append(next.el);
  view.scrollTop = 0;
  window.scrollTo(0, 0);
  document.body.dataset.route = m ? 'device' : hash === '#/settings' ? 'settings' : 'home';
  renderSidebar();
  renderTabbar();
}

/* ---------- import sheet ---------- */
function showImport(data) {
  const n = { devices: data.devices.length, scenes: data.scenes.length, favourites: data.favourites.length };
  const plural = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
  const s = sheet({
    title: `Import “${data.household.name}”`,
    content: h('div.stack',
      h('p.sheet-text', 'Someone shared their Home setup with you. Importing adds:'),
      h('ul.counts',
        h('li', h('strong', n.devices), ` device${n.devices === 1 ? '' : 's'}`),
        h('li', h('strong', n.scenes), ` saved scene${n.scenes === 1 ? '' : 's'}`),
        h('li', h('strong', n.favourites), ` favourite${n.favourites === 1 ? '' : 's'}`)),
      h('p.hint', 'Nothing gets overwritten. Bluetooth pairing isn’t shared: tap each device once on this phone to pair it.')),
    actions: [
      h('button.btn', { type: 'button', onclick: () => s.close() }, 'Not now'),
      h('button.btn.btn-primary', { type: 'button', onclick: () => {
        const added = mergeImport(data);
        s.close();
        toast(`Imported ${plural(added.devices, 'device')}, ${plural(added.scenes, 'scene')}, ${plural(added.favourites, 'favourite')}`);
        changed();
        route();
      } }, 'Import'),
    ],
  });
}
ctx.showImport = showImport;

/* ---------- boot ---------- */
window.addEventListener('hashchange', route);
route();

// Quietly reconnect bars this browser already has permission for (no chooser).
for (const record of store.devices) {
  if (record.ble?.deviceId && drivers[record.type]) connect(record, { interactive: false, quiet: true });
}

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => { /* offline cache is optional */ });
}
