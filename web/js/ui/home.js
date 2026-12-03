// Home screen (#/) and household settings (#/settings).

import { h, icon, slider, powerButton, toast, copyText, throttle } from './components.js';
import { drawThumb } from '../core/render.js';
import { makeSource } from '../drivers/zengge/preview.js';
import { SCENES } from '../drivers/zengge/scenes.js';
import { SETTLED, musicName } from '../drivers/zengge/catalog.js';
import { audio } from '../core/audio.js';
import { store, save, exportShare, readShareFromHash, modeKey, DEFAULT_ROOM } from '../core/store.js';

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** Short human label for a mode ("Fire", "Effect #12", "Colour"). */
export function describeMode(mode) {
  if (!mode) return 'Ready';
  switch (mode.kind) {
    case 'colour': return mode.s < 8 ? 'White' : 'Colour';
    case 'effect': return mode.n === 255 ? 'Effect · cycle all' : `Effect #${mode.n}`;
    case 'music': return `Music · ${mode.source === 'app' ? 'device mic' : 'bar mic'} · ${musicName(mode.display, mode.pattern)}`;
    case 'settled': return `Two-colour · ${SETTLED[(mode.mode || 1) - 1]?.label ?? mode.mode}`;
    case 'favcycle': return `Favourites playlist · ${mode.ids?.length ?? 0}`;
    case 'diy': {
      const saved = store.scenes.find(s => modeKey(s.mode) === modeKey(mode));
      return saved ? saved.name : `Programme · ${mode.steps?.length ?? 0} steps`;
    }
    case 'scene': return SCENES.find(s => s.id === mode.id)?.name || 'Scene';
    case 'screen': return mode.style === 'ambient' ? 'Screen sync · ambient' : 'Screen sync';
    case 'pixels': {
      const saved = store.scenes.find(s => modeKey(s.mode) === modeKey(mode));
      return saved ? saved.name : 'Custom';
    }
    default: return 'Ready';
  }
}

export function stateLine(state) {
  if (!state) return '';
  if (!state.on) return 'Off';
  return `${describeMode(state.mode)} · ${state.brightness}%`;
}

/* ================= Home ================= */
export function renderHome(ctx) {
  const el = h('div.screen.home');
  const tiles = [];        // { record, driver, canvas, buf, srcKey, src, update }
  const offs = [];         // cleanup fns

  function build() {
    tiles.length = 0;
    offs.splice(0).forEach(f => f());
    el.replaceChildren(...[
      h('header.page-head.page-head-row',
        h('div', h('h1', store.household.name || 'Home'), h('p.page-sub', summary())),
        store.devices.length ? h('div.btn-row',
          h('button.btn', { type: 'button', onclick: allOff }, icon('power', { size: 18 }), 'All off'),
          h('button.btn', { type: 'button', onclick: async () => { const rec = await ctx.addDevice(); if (rec) ctx.navigate(`#/d/${rec.id}`); } }, icon('plus', { size: 18 }), 'Add device')) : null),
      favouritesRow(),
      ...roomSections(),
    ].filter(Boolean));
  }

  function allOff() {
    let k = 0;
    for (const d of store.devices) { const drv = ctx.driverFor(d); if (drv?.state?.on) { drv.setPower(false); k++; } }
    toast(k ? `Turned off ${k} device${k === 1 ? '' : 's'}` : 'Everything is already off');
  }

  function summary() {
    const n = store.devices.length;
    if (!n) return 'No devices yet';
    const on = store.devices.filter(d => ctx.driverFor(d)?.state?.on).length;
    return `${n} device${n === 1 ? '' : 's'} · ${on ? `${on} on` : 'all off'}`;
  }

  function favouritesRow() {
    const favs = store.favourites.filter(f => ctx.getDevice(f.deviceId));
    if (!store.devices.length) return null;
    if (!favs.length) {
      return h('section.favs', { attrs: { 'aria-label': 'Favourites' } },
        h('div.section-head', h('h2.section-title', 'Favourites')),
        h('p.fav-empty', icon('star', { size: 16 }), 'Star a scene, colour or effect on any device and it lands here for one-tap access.'));
    }
    return h('section.favs', { attrs: { 'aria-label': 'Favourites' } },
      h('div.section-head', h('h2.section-title', 'Favourites'), h('span.hint', 'Tap to play')),
      h('div.fav-row', favs.map(f => {
        const rec = ctx.getDevice(f.deviceId);
        const multi = store.devices.length > 1;
        return h('button.fav-chip', { type: 'button', onclick: () => applyFavourite(ctx, f) },
          h('span.fav-star', icon('star', { size: 14, filled: true })),
          h('span', f.name || describeMode(f.mode)),
          multi ? h('small', rec.name) : null);
      })));
  }

  function roomSections() {
    if (!store.devices.length) {
      return [h('section.empty',
        h('div.empty-art', icon('bar', { size: 40 })),
        h('h2', 'Add your first device'),
        h('p', 'Pick what you are adding. Bluetooth devices need to be switched on and close to this phone or laptop.'),
        addTile(true))];
    }
    const byRoom = new Map();
    for (const d of store.devices) {
      const r = d.room || DEFAULT_ROOM;
      if (!byRoom.has(r)) byRoom.set(r, []);
      byRoom.get(r).push(d);
    }
    const out = [];
    let i = 0;
    for (const [room, list] of byRoom) {
      const grid = h('div.tile-grid', list.map(deviceTile));
      if (++i === byRoom.size) grid.append(addTile());
      out.push(h('section.room', h('div.section-head', h('h2.section-title', room), h('span.hint', `${list.length} device${list.length === 1 ? '' : 's'}`)), grid));
    }
    return out;
  }

  function addTile(big = false) {
    return h('button.tile.tile-add', { type: 'button', class: big ? 'tile-add-big' : null, onclick: async () => {
      const rec = await ctx.addDevice();
      if (rec) ctx.navigate(`#/d/${rec.id}`);
    } }, icon('plus', { size: 22 }), h('span', 'Add device'));
  }

  function deviceTile(record) {
    const driver = ctx.driverFor(record);
    if (driver && driver.constructor.capabilities?.brightness === false) return actionTile(record, driver);
    const canvas = h('canvas.tile-strip', { attrs: { 'aria-hidden': 'true' } });
    const stateEl = h('p.tile-state');
    const chip = h('button.conn-chip', { type: 'button', onclick: () => ctx.connect(record, { interactive: true }) });
    const power = powerButton(false, on => { driver.setPower(on); ctx.ensureConnected(record); }, { label: `${record.name} power`, small: true });
    const setB = throttle(v => driver.setBrightness(v), 80);
    const bright = slider({
      label: `${record.name} brightness`, min: 1, max: 100, value: driver.state?.brightness ?? 100, cls: 'slider-tile',
      onInput: v => { setB(v); stateEl.textContent = stateLine({ ...driver.state, brightness: v }); },
    });
    const tile = h('article.tile.device-tile',
      h('a.tile-link', { href: `#/d/${record.id}`, attrs: { 'aria-label': `Open ${record.name}` } },
        h('h3.tile-name', record.name),
        h('div.tile-stage', canvas),
        stateEl),
      chip,
      h('div.tile-controls', power, bright));

    const t = { record, driver, canvas, buf: null, srcKey: '', src: null, tile };
    t.update = () => {
      const st = driver.state || {};
      const info = ctx.connInfo(record);
      chip.textContent = info.text;
      chip.dataset.tone = info.tone;
      chip.hidden = info.tone === 'ok';
      stateEl.textContent = stateLine(st);
      power.set(st.on);
      bright.set(st.brightness ?? 100);
      tile.dataset.on = String(!!st.on);
      tile.dataset.conn = info.tone;
    };
    t.update();
    tiles.push(t);
    for (const ev of ['state', 'status']) {
      const fn = () => { t.update(); if (ev === 'state') head(); };
      driver.addEventListener(ev, fn);
      offs.push(() => driver.removeEventListener(ev, fn));
    }
    return tile;
  }

  /** Devices without a light (air freshener): state line from driver.summary, power + quick spray. */
  function actionTile(record, driver) {
    const stateEl = h('p.tile-state');
    const chip = h('button.conn-chip', { type: 'button', onclick: () => ctx.connect(record, { interactive: true }) });
    const run = async fn => {
      if (driver.status !== 'connected' && !(await ctx.connect(record, { interactive: true }))) return;
      fn().catch(() => {});
    };
    const power = powerButton(false, on => run(() => driver.setPower(on)), { label: `${record.name} power`, small: true });
    const spray = driver.spray
      ? h('button.btn.btn-small', { type: 'button', onclick: () => run(async () => { await driver.spray(); toast(`${record.name}: sprayed`); }) }, icon('spray', { size: 16 }), 'Spray')
      : null;
    const tile = h('article.tile.device-tile',
      h('a.tile-link', { href: `#/d/${record.id}`, attrs: { 'aria-label': `Open ${record.name}` } },
        h('h3.tile-name', record.name),
        stateEl),
      chip,
      h('div.tile-controls', power, spray));
    const update = () => {
      const info = ctx.connInfo(record);
      chip.textContent = info.text;
      chip.dataset.tone = info.tone;
      chip.hidden = info.tone === 'ok';
      stateEl.textContent = driver.summary ?? (driver.state?.on ? 'On' : 'Off');
      power.set(driver.state?.on);
      tile.dataset.on = String(!!driver.state?.on);
      tile.dataset.conn = info.tone;
    };
    update();
    for (const ev of ['state', 'status']) {
      const fn = () => { update(); if (ev === 'state') head(); };
      driver.addEventListener(ev, fn);
      offs.push(() => driver.removeEventListener(ev, fn));
    }
    return tile;
  }

  function head() { const s = el.querySelector('.page-sub'); if (s) s.textContent = summary(); }

  // Live mini strips at ~10 fps (they're small; the device screen does full rate).
  let timer = 0;
  function tick() {
    const t = reduceMotion.matches ? 1 : performance.now() / 1000;
    for (const tl of tiles) {
      const st = tl.driver.state || {};
      const n = tl.driver.pixels || 73;
      const k = modeKey(st.mode) + n;
      if (k !== tl.srcKey) {
        tl.srcKey = k;
        tl.src = st.mode ? makeSource(st.mode, { n, audio }) : null;
        tl.buf = new Float32Array(n * 3);
      }
      if (tl.src) tl.src(t, tl.buf); else tl.buf.fill(0);
      const g = st.on ? (st.brightness ?? 100) / 100 : 0;
      let r = 0, gg = 0, b = 0;
      for (let i = 0; i < tl.buf.length; i += 3) {
        tl.buf[i] *= g; tl.buf[i + 1] *= g; tl.buf[i + 2] *= g;
        r += tl.buf[i]; gg += tl.buf[i + 1]; b += tl.buf[i + 2];
      }
      drawThumb(tl.canvas, tl.buf, !!tl.record.settings?.flip);
      // Tile accent = average live colour, normalised so dim scenes still tint the tile.
      const m = Math.max(r, gg, b);
      if (m > 0.001) tl.tile.style.setProperty('--device', `rgb(${[r, gg, b].map(v => Math.round((v / m) * 255)).join(' ')})`);
      else tl.tile.style.removeProperty('--device');
    }
  }
  function loop() { tick(); timer = setTimeout(loop, reduceMotion.matches ? 1000 : 100); }

  const onChange = () => build();
  ctx.app.addEventListener('change', onChange);
  build();
  loop();

  return {
    el,
    destroy() {
      clearTimeout(timer);
      offs.forEach(f => f());
      ctx.app.removeEventListener('change', onChange);
    },
  };
}

export function applyFavourite(ctx, fav) {
  const rec = ctx.getDevice(fav.deviceId);
  if (!rec) return;
  const d = ctx.driverFor(rec);
  d.apply(JSON.parse(JSON.stringify(fav.mode)));
  ctx.ensureConnected(rec);
  toast(`${fav.name || describeMode(fav.mode)} on ${rec.name}`);
}

/* ================= Household settings ================= */
/**
 * Chrome only remembers Bluetooth devices across reloads (so the app can reconnect without the
 * picker) when getDevices()/watchAdvertisements() exist. On desktop Chrome they sit behind a flag.
 * Pages can't open chrome:// links, so offer a copy button and the steps.
 */
function reconnectCard() {
  const bt = navigator.bluetooth;
  if (!bt || (bt.getDevices && 'watchAdvertisements' in (globalThis.BluetoothDevice?.prototype || {}))) return null;
  const isChrome = /Chrome\//.test(navigator.userAgent) && !/Edg\//.test(navigator.userAgent);
  const flag = isChrome ? 'chrome://flags/#enable-web-bluetooth-new-permissions-backend' : 'edge://flags/#enable-web-bluetooth-new-permissions-backend';
  return h('section.card',
    h('h2.card-title', 'Reconnect automatically'),
    h('p.hint', 'This browser forgets Bluetooth devices when the page reloads, so you tap Connect each time. Turn on one browser setting and the app reconnects by itself, like the ZENGGE app.'),
    h('ol.steps',
      h('li', 'Copy the setting link below and paste it into the address bar.'),
      h('li', 'Set "Use the new permissions backend for Web Bluetooth" to Enabled.'),
      h('li', 'Relaunch the browser, then connect each device once more.')),
    h('div.btn-row',
      h('button.btn.btn-primary', { type: 'button', onclick: () => copyText(flag) }, icon('copy', { size: 18 }), 'Copy setting link')));
}

export function renderSettings(ctx) {
  const el = h('div.screen.settings');

  const nameInput = h('input.field', { type: 'text', value: store.household.name, attrs: { 'aria-label': 'Household name', autocomplete: 'off' } });
  nameInput.addEventListener('change', () => {
    store.household.name = nameInput.value.trim() || 'Home';
    save();
    ctx.changed();
    refreshLink();
  });

  const linkBox = h('textarea.field.share-link', { readOnly: true, rows: 3, attrs: { 'aria-label': 'Share link' } });
  const refreshLink = () => { linkBox.value = exportShare(); };
  refreshLink();
  linkBox.addEventListener('focus', () => linkBox.select());

  const importInput = h('input.field', { type: 'url', placeholder: 'Paste a share link', attrs: { 'aria-label': 'Share link to import', autocomplete: 'off' } });
  const doImport = () => {
    const data = readShareFromHash(importInput.value);
    if (!data) { toast('That doesn’t look like a Home share link', { kind: 'err' }); return; }
    importInput.value = '';
    ctx.showImport(data);
  };

  el.append(
    h('header.page-head', h('h1', 'Settings'), h('p.page-sub', 'Household, sharing and help')),
    h('div.settings-grid',

    h('section.card',
      h('h2.card-title', 'Household'),
      h('label.field-wrap', h('span.field-label', 'Name'), nameInput),
      h('div.device-list',
        store.devices.length ? null : h('p.empty-note', 'No devices yet.'),
        store.devices.map(d => h('a.row.row-link', { href: `#/d/${d.id}` },
          h('span.dot', { dataset: { tone: ctx.connInfo(d).tone } }),
          h('span.row-text', h('span', d.name), h('small.hint', `${d.room || DEFAULT_ROOM} · ${ctx.connInfo(d).text}`)),
          icon('back', { size: 18 }))),
        h('button.btn', { type: 'button', onclick: async () => { const r = await ctx.addDevice(); if (r) ctx.navigate(`#/d/${r.id}`); } }, icon('plus', { size: 18 }), 'Add device'))),

    reconnectCard(),

    h('section.card',
      h('h2.card-title', 'Share with flatmates'),
      h('p.hint', 'This link carries device names, rooms, saved scenes and favourites, plus each Bluetooth device\'s broadcast name and address so their phone finds the right one. Each person still taps once to pair.'),
      linkBox,
      h('div.btn-row',
        h('button.btn.btn-primary', { type: 'button', onclick: () => copyText(linkBox.value) }, icon('copy', { size: 18 }), 'Copy link'),
        navigator.share ? h('button.btn', { type: 'button', onclick: () => navigator.share({ title: store.household.name, url: linkBox.value }).catch(() => {}) }, icon('share', { size: 18 }), 'Share…') : null)),

    h('section.card',
      h('h2.card-title', 'Import'),
      h('div.inline-form', importInput, h('button.btn', { type: 'button', onclick: doImport }, 'Import'))),

    h('section.card.help',
      h('h2.card-title', 'Help'),
      h('h3', 'Connecting'),
      h('p', 'Each person pairs the bar once on their own phone: open the device and tap “Tap to pair”. The browser remembers it after that.'),
      h('h3', 'iPhone'),
      h('p', 'Safari can’t talk to Bluetooth devices. Install the free Bluefy browser from the App Store and open this page in it. On a computer, use Chrome.'),
      h('h3', 'One phone at a time'),
      h('p', 'The bar accepts a single connection. If it says “Busy”, someone else (or the ZENGGE app) is connected. Set “Disconnect when idle” in a device’s settings so it frees itself for others.'),
      h('h3', 'Hosting'),
      h('p', 'Bluetooth only works over HTTPS (or localhost). GitHub Pages works well.'))),

    h('p.about', `Home · ${location.host || 'local'} · v1`),
  );

  return { el, destroy() {} };
}
