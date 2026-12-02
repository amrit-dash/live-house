// Persistence for the whole household: devices, saved scenes, favourites, UI prefs.
// localStorage 'home.v1'. Migrates the old single-bar app ('ledbar.v1') on first run.
// Share links carry everything except BLE ids (each phone pairs its own bar).

const KEY = 'home.v1';
const OLD_KEY = 'ledbar.v1';
export const DEFAULT_ROOM = 'Living room';

function fresh() {
  return { version: 1, household: { name: 'Live House' }, devices: [], scenes: [], favourites: [], ui: { tabs: {}, drafts: {} } };
}

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

export function newId() {
  return crypto.randomUUID?.() ?? `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Build the LED bar device record the app uses everywhere. */
export function ledBarRecord({ ble = null, flip = true, name = 'LED bar', room = DEFAULT_ROOM } = {}) {
  return {
    id: newId(), type: 'zengge-bar', name, room,
    settings: { flip, experimental: false, idleDisconnectMin: 0 },
    ble,
  };
}

function migrateOld(data) {
  const old = read(OLD_KEY);
  if (!old || typeof old !== 'object') return false;
  const dev = ledBarRecord({ flip: old.flip === undefined ? true : !!old.flip });
  data.devices.push(dev);
  for (const s of Array.isArray(old.scenes) ? old.scenes : []) {
    if (!Array.isArray(s?.pixels)) continue;
    data.scenes.push({
      id: newId(), name: s.name || `Scene ${data.scenes.length + 1}`, deviceType: 'zengge-bar',
      mode: { kind: 'pixels', colors: s.pixels.map(c => [c[0] | 0, c[1] | 0, c[2] | 0]), transition: s.transition || 1, speed: s.speed || 50 },
    });
  }
  return true;
}

function load() {
  const saved = read(KEY);
  const data = Object.assign(fresh(), saved || {});
  data.household = Object.assign({ name: 'Live House' }, data.household);
  if (data.household.name === 'Home') data.household.name = 'Live House';   // pre-rename default
  data.ui = Object.assign({ tabs: {}, drafts: {} }, data.ui);
  for (const d of data.devices) d.settings = Object.assign({ flip: true, experimental: false, idleDisconnectMin: 0 }, d.settings);
  if (!saved) {
    migrateOld(data);
    persist(data);
  }
  return data;
}

function persist(data) {
  try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* private mode / quota: keep running in memory */ }
}

export const store = load();
export function save() { persist(store); }

/* ---------- helpers ---------- */
export const getDevice = id => store.devices.find(d => d.id === id) || null;
export const rooms = () => [...new Set(store.devices.map(d => d.room || DEFAULT_ROOM))];
export const modeKey = m => JSON.stringify(m);

export function addDevice(record) { store.devices.push(record); save(); return record; }
export function removeDevice(id) {
  store.devices = store.devices.filter(d => d.id !== id);
  store.favourites = store.favourites.filter(f => f.deviceId !== id);
  delete store.ui.drafts[id];
  delete store.ui.tabs[id];
  save();
}

export function isFavourite(deviceId, mode) {
  const k = modeKey(mode);
  return store.favourites.some(f => f.deviceId === deviceId && modeKey(f.mode) === k);
}
/** Toggle a favourite; returns the new starred state. */
export function toggleFavourite(deviceId, mode, name) {
  const k = modeKey(mode);
  const i = store.favourites.findIndex(f => f.deviceId === deviceId && modeKey(f.mode) === k);
  if (i >= 0) store.favourites.splice(i, 1);
  else store.favourites.push({ deviceId, mode: JSON.parse(JSON.stringify(mode)), name });
  save();
  return i < 0;
}

export function addScene(name, deviceType, mode) {
  const s = { id: newId(), name, deviceType, mode: JSON.parse(JSON.stringify(mode)) };
  store.scenes.push(s);
  save();
  return s;
}
export function removeScene(id) {
  const s = store.scenes.find(x => x.id === id);
  store.scenes = store.scenes.filter(x => x.id !== id);
  if (s) store.favourites = store.favourites.filter(f => modeKey(f.mode) !== modeKey(s.mode));
  save();
}

/* ---------- share links ---------- */
function b64urlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

/** Strip anything phone-specific (BLE ids, UI prefs) and return a shareable payload. */
export function sharePayload(obj = store) {
  return {
    v: 1,
    household: { name: obj.household?.name || 'Live House' },
    // hint = the bar's MAC / advertised name (not secret: it's broadcast over the air). It lets a
    // flatmate's picker show only this bar. Browser-specific BLE ids never leave the phone.
    devices: (obj.devices || []).map(d => ({ id: d.id, name: d.name, room: d.room, type: d.type, settings: { ...d.settings }, hint: d.ble?.hint || d.hint || null })),
    scenes: (obj.scenes || []).map(s => ({ id: s.id, name: s.name, deviceType: s.deviceType, mode: s.mode })),
    favourites: (obj.favourites || []).map(f => ({ deviceId: f.deviceId, mode: f.mode, name: f.name })),
  };
}

/** Returns a full URL that opens the import sheet. Pass a partial object (e.g. { scenes: [s] }) to share less. */
export function exportShare(obj = store) {
  return `${location.origin}${location.pathname}#import=${b64urlEncode(JSON.stringify(sharePayload(obj)))}`;
}

/** Parse `#import=...` (or a pasted link/raw code). Returns the payload or null. */
export function readShareFromHash(hash = location.hash) {
  const m = String(hash).match(/import=([A-Za-z0-9_-]+)/);
  if (!m) return null;
  try {
    const data = JSON.parse(b64urlDecode(m[1]));
    if (!data || typeof data !== 'object') return null;
    return sharePayload(data);
  } catch { return null; }
}

/** Merge an imported payload. Devices arrive without BLE ids (pair on this phone). Returns counts added. */
export function mergeImport(data) {
  const added = { devices: 0, scenes: 0, favourites: 0 };
  if (store.household.name === 'Live House' && data.household?.name) store.household.name = data.household.name;
  for (const d of data.devices) {
    const mine = getDevice(d.id);
    if (mine) {
      Object.assign(mine, { name: d.name, room: d.room });
      if (d.hint && !mine.ble?.hint?.mac) mine.ble = { ...mine.ble, hint: d.hint };
      continue;
    }
    store.devices.push({ id: d.id || newId(), type: d.type, name: d.name, room: d.room || DEFAULT_ROOM, settings: Object.assign({ flip: true, experimental: false, idleDisconnectMin: 0 }, d.settings), ble: d.hint ? { hint: d.hint } : null });
    added.devices++;
  }
  const sceneKeys = new Set(store.scenes.map(s => s.id));
  for (const s of data.scenes) {
    if (sceneKeys.has(s.id)) continue;
    store.scenes.push({ ...s, id: s.id || newId() });
    added.scenes++;
  }
  for (const f of data.favourites) {
    if (!getDevice(f.deviceId) || isFavourite(f.deviceId, f.mode)) continue;
    store.favourites.push(f);
    added.favourites++;
  }
  save();
  return added;
}
