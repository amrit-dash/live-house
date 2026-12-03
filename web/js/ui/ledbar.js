// LED bar device screen (#/d/<id>). Loaded lazily via drivers['zengge-bar'].ui().
// export render({ record, driver, ctx }) -> { el, destroy }
//
// Layout: header (title row) + section tabs + section content in the centre, and an inspector
// (live preview, power, brightness, now playing, favourites, recent, device) on the right when the
// window is wide. Narrower windows move the preview into the sticky header and the inspector
// cards below it (tablet) or below the section (phone, where the section tabs sit at the bottom).

import {
  h, icon, iconButton, slider, segmented, powerButton, chip, toggle, sheet, toast, menuSheet,
  confirmSheet, promptSheet, copyText, throttle, clamp, rgbHex, hsvRgb, hsPad, colourButton, PALETTE,
} from './components.js';
import { BarRenderer, drawThumb } from '../core/render.js';
import { makeSource } from '../drivers/zengge/preview.js';
import { EFFECTS, FAMILIES, MUSIC, SETTLED, DIY_MODES, ZONE_MOTIONS, zoneMotion, musicColours, catalogEvents } from '../drivers/zengge/catalog.js';
import { IC_RGB, IC_RGBW, ORDER_RGB, ORDER_RGBW, STRIP_LIMITS } from '../drivers/zengge/protocol.js';
import { SCENES, isLiveStyle } from '../drivers/zengge/scenes.js';
import { SCENE_PARAMS, resolveParams, defaultParams, diffParams } from '../drivers/zengge/sceneparams.js';
import { audio } from '../core/audio.js';
import { store, save, modeKey, isFavourite, toggleFavourite, addScene, removeScene, exportShare, rooms, DEFAULT_ROOM } from '../core/store.js';
import { describeMode, applyFavourite } from './home.js';
import { scheduleCard } from './schedule.js';
import { ensureDayCycleTimers, clearDayCycleTimers } from '../drivers/zengge/daytimers.js';
import { screenPanel } from './screensync.js';
import { screenPreview } from '../drivers/zengge/screensync.js';

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const WIDE = matchMedia('(min-width: 1000px)');
const TYPE = 'zengge-bar';
const TABS = [
  { id: 'scenes', label: 'Scenes', icon: 'scenes', help: 'Animated looks the app plays on the bar. Tap one to start it.' },
  { id: 'colour', label: 'Colour', icon: 'palette', help: 'One solid colour, or a two-colour effect that runs on the bar itself.' },
  { id: 'effects', label: 'Effects', icon: 'sparkle', help: 'The bar’s 100 built-in effects. Previews replay camera recordings of the real bar.' },
  { id: 'music', label: 'Music', icon: 'music', help: 'The bar reacts to sound, from its own microphone or from this device’s.' },
  { id: 'custom', label: 'Custom', icon: 'brush', help: 'Paint individual LEDs, or build a programme the bar plays by itself.' },
  { id: 'screen', label: 'Screen', icon: 'monitor', help: 'The bar follows what is on this computer’s screen.' },
];
const SWATCHES = [
  { name: 'Warm white', h: 32, s: 45 }, { name: 'White', h: 0, s: 0 }, { name: 'Red', h: 0, s: 100 },
  { name: 'Orange', h: 24, s: 100 }, { name: 'Amber', h: 40, s: 100 }, { name: 'Yellow', h: 56, s: 100 },
  { name: 'Lime', h: 90, s: 100 }, { name: 'Green', h: 120, s: 100 }, { name: 'Teal', h: 170, s: 100 },
  { name: 'Cyan', h: 190, s: 100 }, { name: 'Blue', h: 230, s: 100 }, { name: 'Violet', h: 270, s: 100 },
  { name: 'Magenta', h: 300, s: 100 }, { name: 'Pink', h: 330, s: 60 },
];
const PROBES = [
  { name: 'brightness3B01', label: 'Brightness only (3B 01)', what: 'Dims without changing the effect.' },
  { name: 'candle39', label: 'Candle flicker (39)', what: 'Built-in candle mode.' },
];
// Zones motions that look distinct on the bar (4 jump / 5 breathe / 6 twinkle are one look: Sparkle).
const MOTIONS = ZONE_MOTIONS.map(({ id, label }) => ({ id, label }));
const DIRS = [{ id: 0, label: 'Forward' }, { id: 1, label: 'Reverse' }];
const KIND_LABEL = {
  scene: 'Scene', colour: 'Solid colour', effect: 'Built-in effect', music: 'Music', settled: 'Two-colour effect',
  pixels: 'Custom paint', diy: 'Programme on the bar', favcycle: 'Favourites playlist', screen: 'Screen sync',
};
const TAB_OF = { scene: 'scenes', music: 'music', effect: 'effects', favcycle: 'effects', colour: 'colour', settled: 'colour', pixels: 'custom', diy: 'custom', screen: 'screen' };
const newStep = () => ({ mode: 1, speed: 50, fg: [255, 60, 0], bg: [0, 0, 0], dir: 0 });
const clone = o => JSON.parse(JSON.stringify(o));
const sameRgb = (a, b) => !!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

export function render({ record, driver, ctx }) {
  const offs = [];
  const on = (target, ev, fn) => { target.addEventListener(ev, fn); offs.push(() => target.removeEventListener(ev, fn)); };
  const n = () => driver.pixels || 73;
  const flip = () => !!record.settings.flip;

  /* ---------- per-device drafts (remember choices for modes that aren't active) ---------- */
  const draft = store.ui.drafts[record.id] = Object.assign({
    colour: { kind: 'colour', h: 32, s: 45 },
    effect: { kind: 'effect', n: 1, speed: 50 },
    music: { kind: 'music', source: 'bar', display: 'strip', pattern: 1, fg: [255, 0, 255], bg: [255, 0, 255], sensitivity: 100 },
    settled: { kind: 'settled', mode: 2, fg: [255, 60, 0], bg: [0, 0, 60], speed: 50, dir: 0 },
    diy: { kind: 'diy', steps: [newStep()] },
    favSpeed: 50,
    customTab: 'paint',
    sceneSpeed: 50,
    pixels: { kind: 'pixels', colors: Array.from({ length: 73 }, () => [255, 140, 40]), transition: 1, speed: 50 },
    filter: 'all',
  }, store.ui.drafts[record.id]);
  draft.music.display ||= 'strip';
  draft.settled ||= { kind: 'settled', mode: 2, fg: [255, 60, 0], bg: [0, 0, 60], speed: 50, dir: 0 };
  draft.diy ||= { kind: 'diy', steps: [newStep()] };
  draft.favSpeed ??= 50;
  draft.customTab ||= 'paint';
  draft.pixels.dir ??= 0;
  // Brush colours deliberately differ from the default paint so the first Fill visibly changes something.
  draft.brushA ||= [0, 140, 255];
  draft.brushB ||= [255, 0, 120];
  store.ui.recent ||= {};
  const recent = store.ui.recent[record.id] ||= [];
  const saveDraft = throttle(save, 500);
  // Update drafts IN PLACE: open panels hold references to these objects, and replacing them left a
  // panel editing a stale copy that then overwrote the live mode (e.g. an old sensitivity).
  const put = (key, value) => {
    const cur = draft[key];
    if (cur && typeof cur === 'object' && !Array.isArray(cur)) {
      for (const k of Object.keys(cur)) delete cur[k];
      Object.assign(cur, value);
    } else draft[key] = value;
  };
  const syncDraftFromState = () => {
    const m = driver.state?.mode;
    if (!m) return;
    if (m.kind === 'colour') put('colour', clone(m));
    if (m.kind === 'effect') put('effect', clone(m));
    if (m.kind === 'music') put('music', { display: 'strip', ...clone(m) });
    if (m.kind === 'scene') {
      draft.sceneSpeed = m.speed ?? draft.sceneSpeed;
      if (m.style) draft.sceneStyles = { ...(draft.sceneStyles || {}), [m.id]: m.style };
      (draft.sceneParams ||= {})[m.id] = m.params ? clone(m.params) : {};
    }
    if (m.kind === 'settled') put('settled', clone(m));
    if (m.kind === 'diy') put('diy', clone(m));
    if (m.kind === 'pixels') put('pixels', clone(m));
    if (m.kind === 'favcycle') draft.favSpeed = m.speed ?? draft.favSpeed;
    if (m.kind === 'screen') put('screen', clone(m));
  };
  syncDraftFromState();

  const current = () => driver.state?.mode || null;

  /* ---------- recent modes ---------- */
  const identity = m => {
    switch (m?.kind) {
      case 'scene': return `scene:${m.id}`;
      case 'effect': return `effect:${m.n}`;
      case 'colour': return `colour:${Math.round(m.h / 4)}:${Math.round(m.s / 5)}`;
      case 'settled': return `settled:${m.mode}`;
      case 'music': return `music:${m.source}:${m.display}:${m.pattern}`;
      default: return m?.kind || '';
    }
  };
  let recentTimer = 0;
  const noteRecent = mode => {
    clearTimeout(recentTimer);
    const m = clone(mode);
    recentTimer = setTimeout(() => {
      const id = identity(m);
      const i = recent.findIndex(r => identity(r) === id);
      if (i >= 0) recent.splice(i, 1);
      recent.unshift(m);
      recent.length = Math.min(recent.length, 8);
      save();
      paintRecent();
    }, 1200);
  };

  const applyNow = mode => {
    driver.apply(clone(mode));   // apply() also turns the bar on
    noteRecent(mode);
    ctx.ensureConnected(record);
  };
  const apply = throttle(applyNow, 120);

  /* ---------- stage: live preview + power + brightness ---------- */
  const canvas = h('canvas.stage-canvas', { attrs: { role: 'img', 'aria-label': 'Live preview of the bar' } });
  const renderer = new BarRenderer(canvas);
  renderer.flip = flip();
  const power = powerButton(!!driver.state?.on, v => { driver.setPower(v); ctx.ensureConnected(record); }, { label: 'Power' });
  const setB = throttle(v => driver.setBrightness(v), 80);
  const bright = slider({
    label: 'Brightness', min: 1, max: 100, value: driver.state?.brightness ?? 100, format: v => `${v}%`, cls: 'slider-main',
    onInput: v => setB(v),
  });
  const endLabel = h('div.stage-ends');
  const paintEnds = () => endLabel.replaceChildren(h('span', flip() ? 'LED 73' : 'LED 1'), h('span', 'Preview · approximate'), h('span', flip() ? 'LED 1' : 'LED 73'));
  paintEnds();
  const stage = h('section.stage', { attrs: { 'aria-label': 'Preview and power' } },
    h('div.stage-bar', canvas),
    endLabel,
    h('div.stage-controls', power, bright));

  /* ---------- header ---------- */
  const title = h('h1.dev-name', record.name);
  const modeText = h('span.dev-mode');
  const connChip = h('button.conn-chip', { type: 'button', onclick: () => ctx.connect(record, { interactive: true }) });
  const headTop = h('div.dev-top',
    iconButton('back', 'Back to home', () => ctx.navigate('#/'), 'back-btn'),
    h('div.dev-title', title, modeText),
    connChip,
    iconButton('gear', 'Device settings', () => openSettings()));
  const header = h('header.dev-head', headTop);

  /* ---------- section tabs ---------- */
  let tab = store.ui.tabs[record.id] || TAB_OF[current()?.kind] || 'scenes';
  const tabBtns = TABS.map(t => h('button.sec-tab', {
    type: 'button', title: t.label, attrs: { role: 'tab', 'aria-label': t.label, 'aria-selected': String(t.id === tab), 'aria-controls': 'dev-panel' },
    onclick: () => setTab(t.id),
  }, icon(t.icon, { size: 20 }), h('span', t.label)));
  const tabbar = h('nav.sec-tabs', { attrs: { role: 'tablist', 'aria-label': 'Sections' } }, tabBtns);
  tabbar.addEventListener('keydown', e => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    const i = TABS.findIndex(t => t.id === tab);
    const next = TABS[(i + d + TABS.length) % TABS.length].id;
    setTab(next);
    tabBtns[TABS.findIndex(t => t.id === next)].focus();
  });

  const secTitle = h('h2.sec-title');
  const secHelp = h('p.sec-help');
  const panelHost = h('section.panel#dev-panel', { attrs: { role: 'tabpanel' } });
  let panel = null;
  const main = h('div.dev-main', tabbar, h('div.sec-head', secTitle, secHelp), panelHost);

  function setTab(id) {
    if (id === tab && panel) return;
    tab = id; store.ui.tabs[record.id] = id; save();
    tabBtns.forEach((b, i) => b.setAttribute('aria-selected', String(TABS[i].id === id)));
    showPanel();
    paintNow(true);
    const top = main.getBoundingClientRect().top;
    if (top < 0) window.scrollBy({ top: top - (WIDE.matches ? 0 : header.offsetHeight), behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  }
  function showPanel() {
    panel?.destroy?.();
    const t = TABS.find(x => x.id === tab);
    secTitle.textContent = t.label;
    secHelp.textContent = t.help;
    const make = { scenes: scenesPanel, colour: colourPanel, effects: effectsPanel, music: musicPanel, custom: customPanel, screen: () => screenPanel({ draft, current, applyNow, apply, saveDraft }) }[tab];
    panel = make();
    panelHost.replaceChildren(panel.el);
  }

  /* ---------- inspector ---------- */
  const stageSlot = h('div.stage-slot');
  const nowCard = h('section.ins-card.now-card', { attrs: { 'aria-label': 'Now playing' } });
  const favCard = h('section.ins-card', { attrs: { 'aria-label': 'Favourites' } });
  const recentCard = h('section.ins-card', { attrs: { 'aria-label': 'Recent' } });
  const devCard = h('section.ins-card.dev-card', { attrs: { 'aria-label': 'Device' } });
  // Below the wide breakpoint the cards fold away behind one bar under the header.
  store.ui.insOpen ??= false;
  const insLabel = h('span.ins-toggle-text');
  const insToggle = h('button.ins-toggle', { type: 'button', attrs: { 'aria-expanded': String(store.ui.insOpen) }, onclick: () => {
    store.ui.insOpen = !store.ui.insOpen; save();
    insToggle.setAttribute('aria-expanded', String(store.ui.insOpen));
    inspector.dataset.open = String(store.ui.insOpen);
  } }, insLabel, h('span.ins-toggle-hint', 'Favourites · recent · device'), icon('down', { size: 18 }));
  const insCards = h('div.ins-cards', nowCard, favCard, recentCard, devCard);
  const inspector = h('aside.inspector', { attrs: { 'aria-label': 'Now playing and device' }, dataset: { open: String(store.ui.insOpen) } }, stageSlot, insToggle, insCards);

  const el = h('div.screen.device', header, main, inspector);

  const placeStage = () => { if (WIDE.matches) stageSlot.append(stage); else header.append(stage); };
  on(WIDE, 'change', placeStage);
  placeStage();

  /* ----- now playing ----- */
  let nowShape = '', nowUpdaters = [], nowThumb = null;
  const shapeOf = m => (m ? `${identity(m)}|${m.kind === 'pixels' ? m.transition : ''}|${m.kind === 'music' ? m.source + m.display : ''}|${m.kind === 'scene' ? m.style || '' : ''}` : 'none');
  function paintNow(force = false) {
    const st = driver.state || {};
    const m = st.mode;
    const shape = `${shapeOf(m)}|${!!st.on}|${tab}`;
    if (shape === nowShape && !force) { nowUpdaters.forEach(f => f(m)); return; }
    nowShape = shape;
    nowUpdaters = [];
    insLabel.textContent = m ? `Now playing: ${st.on ? describeMode(m) : 'off'}` : 'Now playing';
    nowThumb = null;
    const head = h('div.card-head', h('h2.card-title', 'Now playing'));
    if (!m) {
      nowCard.replaceChildren(head, h('p.empty-note', 'Nothing chosen yet. Pick a scene, colour or effect.'));
      return;
    }
    const star = starButton(() => current(), () => describeMode(current()), 'star-inline');
    const ctrls = h('div.now-controls');
    const add = (...xs) => ctrls.append(...xs.filter(Boolean));
    const speedSlider = (val, onv) => {
      const s = slider({ label: 'Speed', min: 1, max: 100, value: val ?? 50, onInput: onv });
      nowUpdaters.push(mm => s.set(mm?.speed ?? 50));
      return s;
    };
    const step = (label, fn) => h('button.btn.btn-small', { type: 'button', onclick: fn }, label);
    switch (m.kind) {
      case 'scene': {
        add(speedSlider(m.speed, v => { draft.sceneSpeed = v; apply({ ...current(), speed: v }); }));
        const set = isLiveStyle(m.id, m.style) ? sceneSettings(m.id, { compact: true }) : null;
        if (set) { add(set); nowUpdaters.push(() => set.set()); }
        break;
      }
      case 'effect': {
        const go = d => {
          const list = EFFECTS.map(e => e.n);
          const i = list.indexOf(current().n);
          applyNow({ ...current(), n: list[(i + d + list.length) % list.length] });
        };
        add(speedSlider(m.speed, v => { draft.effect.speed = v; apply({ ...current(), speed: v }); }),
          h('div.btn-row.split', step('Previous effect', () => go(-1)), step('Next effect', () => go(1))));
        break;
      }
      case 'favcycle':
        add(speedSlider(m.speed, v => { draft.favSpeed = v; apply({ ...current(), speed: v }); }));
        break;
      case 'colour': {
        const hue = slider({ label: 'Hue', min: 0, max: 359, value: m.h, format: v => `${v}°`, cls: 'slider-hue', onInput: v => apply({ ...current(), h: v }) });
        const sat = slider({ label: 'Saturation', min: 0, max: 100, value: m.s, format: v => `${v}%`, cls: 'slider-sat', onInput: v => apply({ ...current(), s: v }) });
        const paintSat = mm => sat.input.style.setProperty('--hue-c', rgbHex(hsvRgb(mm.h, 100)));
        paintSat(m);
        nowUpdaters.push(mm => { hue.set(mm.h); sat.set(mm.s); paintSat(mm); });
        add(hue, sat);
        break;
      }
      case 'settled': {
        const info = SETTLED[m.mode - 1] || SETTLED[0];
        const fg = colourButton({ label: 'Foreground', value: m.fg, allowDim: false, onChange: rgb => apply({ ...current(), fg: rgb }) });
        const bg = info.bg ? colourButton({ label: 'Background', value: m.bg, onChange: rgb => apply({ ...current(), bg: rgb }) }) : null;
        nowUpdaters.push(mm => { if (!sameRgb(fg.get(), mm.fg)) fg.set(mm.fg); if (bg && !sameRgb(bg.get(), mm.bg)) bg.set(mm.bg); });
        add(h('div.colour-pair', fg, bg));
        if (info.speed) add(speedSlider(m.speed, v => apply({ ...current(), speed: v })));
        if (info.dir) {
          const dir = segmented(DIRS, m.dir ? 1 : 0, id => applyNow({ ...current(), dir: id }), { label: 'Direction' });
          nowUpdaters.push(mm => dir.set(mm.dir ? 1 : 0));
          add(dir);
        }
        break;
      }
      case 'music': {
        const uses = musicColours(m.display, m.pattern);
        const sens = slider({ label: 'Sensitivity', min: 1, max: 100, value: m.sensitivity ?? 100, onInput: v => { audio.sensitivity = v; apply({ ...current(), sensitivity: v }); } });
        nowUpdaters.push(mm => sens.set(mm.sensitivity ?? 100));
        const max = m.display === 'screen' ? 30 : 16;
        const go = d => {
          const p = current().pattern === 'auto' ? 1 : current().pattern;
          applyNow({ ...current(), pattern: ((p - 1 + d + max) % max) + 1 });
        };
        const fg = uses.fg ? colourButton({ label: m.display === 'screen' ? 'Peak dots' : 'Colour', value: m.fg, allowDim: false, onChange: rgb => apply({ ...current(), fg: rgb, ...(current().display === 'screen' ? {} : { bg: rgb }) }) }) : null;
        const bg = uses.bg && m.display === 'screen' ? colourButton({ label: 'Columns', value: m.bg, allowDim: false, onChange: rgb => apply({ ...current(), bg: rgb }) }) : null;
        add(micChip(m.source === 'app' ? 'app' : 'preview'), sens, (fg || bg) ? h('div.colour-pair', fg, bg) : null,
          h('div.btn-row.split', step('Previous pattern', () => go(-1)), step('Next pattern', () => go(1))));
        break;
      }
      case 'pixels': {
        const tr = zoneMotion(m.transition ?? 1);
        const motion = segmented(MOTIONS, tr, id => { draft.pixels.transition = id; applyNow({ ...current(), transition: id }); }, { label: 'Motion', cls: 'seg-wrap' });
        add(motion);
        if (tr !== 1) add(speedSlider(m.speed, v => { draft.pixels.speed = v; apply({ ...current(), speed: v }); }));
        if (tr === 2) {
          const dir = segmented(DIRS, m.dir ? 1 : 0, id => { draft.pixels.dir = id; applyNow({ ...current(), dir: id }); }, { label: 'Direction' });
          nowUpdaters.push(mm => dir.set(mm.dir ? 1 : 0));
          add(dir);
        }
        break;
      }
      case 'diy':
        add(h('p.hint', `${m.steps?.length ?? 0} step${m.steps?.length === 1 ? '' : 's'}, stored and played by the bar.`));
        break;
    }
    const target = TAB_OF[m.kind];
    const open = target && target !== tab
      ? h('button.link-btn', { type: 'button', onclick: () => setTab(target) }, `Open in ${TABS.find(t => t.id === target).label}`)
      : null;
    nowCard.replaceChildren(...[
      head,
      h('div.now-main', h('div.now-text', h('p.now-name', describeMode(m)), h('p.now-kind', `${KIND_LABEL[m.kind] || 'Mode'}${st.on ? '' : ' · bar is off'}`)), star),
      ctrls.childElementCount ? ctrls : null,
      open].filter(Boolean));
  }

  /* ----- favourites + recent ----- */
  function modeChip(mode, label, onclick) {
    const c = h('canvas.chip-thumb', { attrs: { 'aria-hidden': 'true' } });
    requestAnimationFrame(() => drawThumb(c, stillFrame(mode, n()), flip()));
    return h('button.mode-chip', { type: 'button', onclick, title: label, dataset: { key: modeKey(mode) } }, c, h('span.mode-chip-text', label));
  }
  const markChips = () => {
    const k = current() ? modeKey(current()) : '';
    for (const b of inspector.querySelectorAll('.mode-chip')) b.dataset.active = String(b.dataset.key === k);
  };
  function paintFavs() {
    const favs = store.favourites.filter(f => f.deviceId === record.id);
    favCard.replaceChildren(
      h('div.card-head', h('h2.card-title', 'Favourites'), favs.length ? h('span.card-count', String(favs.length)) : ''),
      favs.length
        ? h('div.mode-chips', favs.map(f => modeChip(f.mode, f.name || describeMode(f.mode), () => { applyFavourite(ctx, f); noteRecent(f.mode); })))
        : h('p.empty-note', 'Tap the star on any scene, colour, effect or pattern to pin it here.'));
    markChips();
  }
  function paintRecent() {
    const list = recent.filter(Boolean).slice(0, 6);
    recentCard.replaceChildren(
      h('div.card-head', h('h2.card-title', 'Recent'), list.length ? h('button.link-btn', { type: 'button', onclick: () => { recent.length = 0; save(); paintRecent(); } }, 'Clear') : ''),
      list.length
        ? h('div.mode-chips', list.map(m => modeChip(m, describeMode(m), () => applyNow(m))))
        : h('p.empty-note', 'Modes you use show up here.'));
    markChips();
  }

  /* ----- device info + quick actions ----- */
  const devInfo = h('dl.dev-info');
  const connBtn = h('button.btn.btn-small', { type: 'button' });
  function paintDevice() {
    const st = driver.status;
    const info = ctx.connInfo(record);
    const cfg = driver.config;
    const bs = driver.barState;
    const rows = [
      ['Status', h('span.status-text', { dataset: { tone: info.tone } }, info.text)],
      ['LEDs', `${driver.pixels || 73}${cfg?.segments > 1 ? ` × ${cfg.segments}` : ''}`],
      ['Strip', cfg ? `${cfg.ic} · ${cfg.wiring}` : 'Read when connected'],
      ['Model', bs?.model != null ? `0x${bs.model.toString(16).toUpperCase().padStart(2, '0')} Symphony` : '0xA3 Symphony'],
      ['Firmware', bs?.raw?.length > 10 ? `v${bs.raw[10]}` : 'Read when connected'],
      ['LED 1', flip() ? 'Right end' : 'Left end'],
      ['Address', record.ble?.hint?.mac || '—'],
      ['Signal', st === 'connected' ? 'Linked · strength not exposed' : '—'],
    ];
    devInfo.replaceChildren(...rows.map(([k, v]) => h('div.info-row', h('dt', k), h('dd', v))));
    connBtn.textContent = st === 'connected' ? 'Disconnect' : st === 'connecting' ? 'Connecting…' : 'Connect';
    connBtn.disabled = st === 'connecting';
    connBtn.onclick = () => (st === 'connected' ? driver.disconnect() : ctx.connect(record, { interactive: true }));
  }
  const needConn = fn => async () => {
    if (driver.status !== 'connected') { toast('Connect the bar first'); return; }
    try { await fn(); } catch (err) { toast(`${err?.message || err}`, { kind: 'err' }); }
  };
  devCard.append(
    h('div.card-head', h('h2.card-title', 'Device'), connBtn),
    devInfo,
    h('div.quick-actions',
      h('button.btn.btn-small', { type: 'button', onclick: needConn(async () => { const d = await driver.syncClock(); toast(`Bar clock set to ${d.toLocaleTimeString()}`); }) }, icon('clock', { size: 16 }), 'Sync clock'),
      h('button.btn.btn-small', { type: 'button', onclick: needConn(async () => { await driver.readConfig(); paintDevice(); toast('Read strip setup from the bar'); }) }, icon('refresh', { size: 16 }), 'Read state'),
      h('button.btn.btn-small', { type: 'button', onclick: () => openSettings() }, icon('gear', { size: 16 }), 'Settings')));

  const updateHeader = () => {
    const st = driver.state || {};
    const info = ctx.connInfo(record);
    connChip.textContent = info.text;
    connChip.dataset.tone = info.tone;
    modeText.textContent = st.on ? describeMode(st.mode) : 'Off';
    power.set(st.on);
    bright.set(st.brightness ?? 100);
    el.dataset.on = String(!!st.on);
    paintDevice();
  };

  /* ---------- animated thumbnails (only those on screen, ~10 fps) ---------- */
  function thumbSet() {
    const items = new Set(), visible = new Set();
    const io = new IntersectionObserver(es => {
      for (const en of es) { const it = en.target._thumb; if (!it) continue; if (en.isIntersecting) visible.add(it); else visible.delete(it); }
    }, { rootMargin: '80px' });
    let timer = 0;
    const tick = () => {
      const t = reduceMotion.matches ? 1.3 : performance.now() / 1000;
      for (const it of visible) {
        if (!it.src) { it.src = makeSource(it.mode(), { n: n(), audio }); it.buf = new Float32Array(n() * 3); }
        it.src(t, it.buf);
        drawThumb(it.canvas, it.buf, flip());
      }
      timer = setTimeout(tick, reduceMotion.matches ? 1000 : 100);
    };
    tick();
    return {
      add(el, canvas, mode) { const it = { canvas, mode, src: null, buf: null }; el._thumb = it; items.add(it); io.observe(el); return it; },
      reset() { for (const it of items) it.src = null; },
      clear() { io.disconnect(); items.clear(); visible.clear(); },
      destroy() { clearTimeout(timer); io.disconnect(); },
    };
  }

  /* ---------- star button ---------- */
  function starButton(getMode, name, cls = '') {
    const b = h('button.star', { type: 'button', class: cls || null, onclick: e => {
      e.stopPropagation();
      const m = getMode();
      if (!m) return;
      const now = toggleFavourite(record.id, m, typeof name === 'function' ? name() : name);
      paint();
      paintFavs();
      panel?.sync?.();
      paintNow(true);
      toast(now ? 'Added to favourites' : 'Removed from favourites');
    } });
    const paint = () => {
      const m = getMode();
      const f = !!m && isFavourite(record.id, m);
      b.replaceChildren(icon('star', { size: 18, filled: f }));
      b.setAttribute('aria-pressed', String(f));
      b.setAttribute('aria-label', f ? 'Remove favourite' : 'Add to favourites');
    };
    paint();
    b.paint = paint;
    return b;
  }

  const empty = (ico, title2, text, action = null) => h('div.empty-state', h('span.empty-icon', icon(ico, { size: 26 })), h('p.empty-title', title2), h('p.hint', text), action);
  const subHead = (title2, text = '', extra = null) => h('div.sub-head', h('div.sub-text', h('h3.sub-title', title2), text ? h('p.hint', text) : null), extra);

  /* ================= Scenes ================= */
  /* ----- scene settings: controls rendered from the scene's schema (sceneparams.js) ----- */
  draft.sceneParams ||= {};
  const sceneParamsOf = id => {
    const m = current();
    return resolveParams(id, m?.kind === 'scene' && m.id === id ? m.params : draft.sceneParams[id]);
  };
  const settingsListeners = new Set();
  const setSceneParams = (id, p, now = false) => {
    const d = diffParams(id, p);
    draft.sceneParams[id] = d; saveDraft();
    const m = current();
    if (m?.kind === 'scene' && m.id === id) {
      const next = { ...m };
      if (Object.keys(d).length) next.params = d; else delete next.params;
      (now ? applyNow : apply)(next);
    }
    settingsListeners.forEach(f => f(id));
  };
  /**
   * Controls for one scene. compact: the "main" controls, with everything else (colours too)
   * behind "More settings". Returns an element with .set() to refresh from the current mode.
   */
  function sceneSettings(id, { compact = false } = {}) {
    const schema = SCENE_PARAMS[id];
    if (!schema) return null;
    let p = sceneParamsOf(id);
    const updaters = [];
    const change = (key, v, now = false) => { p = { ...p, [key]: v }; setSceneParams(id, p, now); };
    const fmt = c => v => (c.unit ? `${v} ${c.unit}` : String(v));
    const control = c => {
      if (c.kind === 'slider') {
        const s = slider({ label: c.label, min: c.min, max: c.max, step: c.step || 1, value: p[c.key], format: fmt(c), onInput: v => change(c.key, v) });
        if (c.hint) s.title = c.hint;
        updaters.push(pp => s.set(pp[c.key]));
        return s;
      }
      if (c.kind === 'segmented') {
        const sg = segmented(c.options, p[c.key], v => change(c.key, v, true), { label: c.label, cls: 'seg-wrap' });
        updaters.push(pp => sg.set(pp[c.key]));
        return h('div.param-field', h('span.slider-label', c.label), sg);
      }
      const t = toggle({ label: c.label, checked: p[c.key], hint: c.hint, onChange: v => change(c.key, v, true) });
      const box = t.querySelector('input');
      updaters.push(pp => { box.checked = !!pp[c.key]; });
      return t;
    };
    let palette = null;
    if (schema.colors) {
      const row = h('div.palette-row');
      let shown = '';
      const paint = () => {
        shown = JSON.stringify(p.colors);
        const cols = p.colors;
        row.replaceChildren(...[
          ...cols.map((c, k) => colourButton({
            label: schema.paletteLabels?.[k] || `Colour ${k + 1}`, value: c, allowDim: true,
            onChange: (rgb, done) => {
              const next = p.colors.map(x => [...x]); next[k] = rgb;
              change('colors', next, done); shown = JSON.stringify(p.colors);
            },
          })),
          cols.length < 5 ? h('button.btn.btn-small', { type: 'button', onclick: () => { change('colors', [...p.colors.map(x => [...x]), [...p.colors[p.colors.length - 1]]], true); paint(); } }, 'Add colour') : null,
          cols.length > 2 ? h('button.btn.btn-small', { type: 'button', onclick: () => { change('colors', p.colors.slice(0, -1).map(x => [...x]), true); paint(); } }, 'Remove last') : null,
          h('button.btn.btn-small', { type: 'button', onclick: () => { change('colors', defaultParams(id).colors, true); paint(); } }, 'Reset colours'),
        ].filter(Boolean));
      };
      paint();
      updaters.push(pp => { if (JSON.stringify(pp.colors) !== shown) paint(); });
      palette = h('div.param-field.param-palette', h('span.slider-label', 'Colours'), row);
    }
    const main = schema.controls.filter(c => c.main), rest = schema.controls.filter(c => !c.main);
    const reset = h('button.link-btn', { type: 'button', onclick: () => { p = defaultParams(id); setSceneParams(id, p, true); updaters.forEach(f => f(p)); } }, 'Reset all settings');
    let el;
    if (compact) {
      const more = h('details.param-more', h('summary', 'More settings'),
        h('div.param-grid', ...[palette, ...rest.map(control)].filter(Boolean)), reset);
      el = h('div.scene-settings', h('div.param-grid', ...main.map(control)), more);
    } else {
      el = h('div.scene-settings', ...[palette, h('div.param-grid', ...main.map(control), ...rest.map(control)), reset].filter(Boolean));
    }
    el.set = () => { p = sceneParamsOf(id); updaters.forEach(f => f(p)); };
    return el;
  }

  function scenesPanel() {
    const cards = [];
    const thumbs = thumbSet();
    const onParams = throttle(() => thumbs.reset(), 300);
    settingsListeners.add(onParams);
    const speed = slider({
      label: 'Scene speed', min: 1, max: 100, value: draft.sceneSpeed,
      onInput: v => {
        draft.sceneSpeed = v; saveDraft();
        if (current()?.kind === 'scene') apply({ ...current(), speed: v });
      },
    });
    // A scene is one continuous look; themes with alternatives offer styles to pick (never auto-switched).
    const styleRow = h('div.style-row', { attrs: { role: 'group', 'aria-label': 'Scene style' } });
    const styleNote = h('p.hint.style-note');
    const sceneMode = id => {
      const pr = draft.sceneParams?.[id];
      return { kind: 'scene', id, speed: draft.sceneSpeed, style: draft.sceneStyles?.[id], ...(pr && Object.keys(pr).length ? { params: pr } : {}) };
    };
    const paintStyles = m => {
      const def = m?.kind === 'scene' ? SCENES.find(s => s.id === m.id) : null;
      const styles = def?.styles || [];
      const cur = styles.find(x => x.id === m?.style) || styles[0];
      styleRow.replaceChildren(...(styles.length > 1 ? styles.map(st => chip(st.label, {
        pressed: st === cur,
        onclick: () => {
          draft.sceneStyles = { ...(draft.sceneStyles || {}), [def.id]: st.id }; saveDraft();
          apply({ ...current(), style: st.id });
        },
      })) : []));
      styleNote.textContent = cur?.note || '';
    };
    const settingsHost = h('div.scene-settings-host');
    let settingsFor = '';
    const paintSettings = m => {
      const want = m?.kind === 'scene' && isLiveStyle(m.id, m.style) && SCENE_PARAMS[m.id] ? m.id : '';
      if (want !== settingsFor) {
        settingsFor = want;
        settingsHost.replaceChildren(...(want ? [h('h3.sub-title', `${SCENES.find(s => s.id === want)?.name || 'Scene'} settings`), sceneSettings(want)] : []));
      } else if (want) settingsHost.lastChild?.set?.();
      settingsHost.hidden = !want;
    };
    const speedWrap = h('div.control-bar', styleRow, styleNote, speed, settingsHost);
    const card = (mode, name, blurb, { swatch = null, menu = null } = {}) => {
      const cv = h('canvas.tile-thumb.scene-thumb', { attrs: { 'aria-hidden': 'true' } });
      const st = starButton(mode, name);
      const el2 = h('div.tile.scene-tile',
        h('button.tile-main', { type: 'button', onclick: () => applyNow(mode()), attrs: { 'aria-label': `Play ${name}` } },
          cv,
          h('span.tile-body',
            h('span.tile-name', name),
            blurb ? h('span.tile-desc', blurb) : null,
            swatch ? h('span.swatch-dots', swatch.map(c => h('span', { style: { background: c } }))) : null),
          h('span.badge', 'Playing')),
        h('div.tile-actions', st, menu));
      thumbs.add(el2, cv, mode);
      cards.push({ el: el2, st, mode });
      return el2;
    };
    const grid = h('div.tile-grid.scene-grid', SCENES.map(s => card(() => sceneMode(s.id), s.name, s.blurb, { swatch: s.swatch })));

    const saved = store.scenes.filter(s => s.deviceType === TYPE);
    const savedGrid = h('div.tile-grid.scene-grid', saved.map(s => card(() => s.mode, s.name, KIND_LABEL[s.mode.kind], {
      menu: iconButton('more', `More for ${s.name}`, () => menuSheet(s.name, [
        { label: 'Rename', onclick: async () => {
          const name = await promptSheet({ title: 'Rename scene', label: 'Name', value: s.name });
          if (name) { s.name = name; for (const f of store.favourites) if (modeKey(f.mode) === modeKey(s.mode)) f.name = name; save(); showPanel(); paintFavs(); }
        } },
        ...(s.mode.kind === 'pixels' || s.mode.kind === 'diy' ? [{ label: 'Edit in Custom', onclick: () => {
          if (s.mode.kind === 'diy') { draft.diy = clone(s.mode); draft.customTab = 'programme'; } else { draft.pixels = clone(s.mode); draft.customTab = 'paint'; }
          save(); setTab('custom');
        } }] : []),
        { label: 'Copy share link', onclick: () => copyText(exportShare({ household: store.household, scenes: [s] })) },
        { label: 'Delete', danger: true, onclick: async () => {
          if (await confirmSheet({ title: 'Delete scene?', text: `“${s.name}” will be removed from this device.`, ok: 'Delete', danger: true })) { removeScene(s.id); showPanel(); paintFavs(); }
        } },
      ])),
    })));

    const sync = () => {
      const m = current();
      speedWrap.hidden = m?.kind !== 'scene';
      if (m?.kind === 'scene') speed.set(m.speed ?? draft.sceneSpeed);
      paintStyles(m);
      paintSettings(m);
      for (const c of cards) {
        const mm = c.mode();
        c.el.dataset.active = String(!!m && (m.kind === 'scene' ? mm.kind === 'scene' && mm.id === m.id : modeKey(m) === modeKey(mm)));
        c.st.paint();
      }
    };
    sync();
    return {
      el: h('div.stack-lg',
        speedWrap,
        grid,
        h('section.stack',
          subHead('Your scenes', 'Saved from Custom. Use ⋯ to rename, edit, share or delete.'),
          saved.length ? savedGrid : empty('brush', 'No saved scenes yet', 'Paint the LEDs or build a programme in Custom, then tap “Save as scene”.',
            h('button.btn', { type: 'button', onclick: () => setTab('custom') }, 'Open Custom')))),
      sync,
      destroy: () => { settingsListeners.delete(onParams); thumbs.destroy(); },
    };
  }

  /* ================= Colour ================= */
  function colourPanel() {
    const c = draft.colour;
    const big = h('div.colour-big');
    const nameEl = h('p.colour-name');
    const hexEl = h('p.colour-hex');
    const pad = hsPad({ h: c.h, s: c.s, onInput: v => set(v) });
    const star = starButton(() => draft.colour, () => colourName(draft.colour), 'star-inline');
    const swBtns = SWATCHES.map(sw => h('button.swatch-btn', {
      type: 'button', style: { '--c': rgbHex(hsvRgb(sw.h, sw.s)) }, attrs: { 'aria-label': sw.name, title: sw.name },
      onclick: () => { pad.set(sw); set({ h: sw.h, s: sw.s }, true); },
    }));
    const useBtn = h('button.btn.btn-primary', { type: 'button', onclick: () => applyNow(c) }, 'Use this colour');
    function set(patch, now = false) {
      Object.assign(c, patch);
      saveDraft();
      paint();
      star.paint();
      (now ? applyNow : apply)(c);
    }
    function paint() {
      const rgb = hsvRgb(c.h, c.s);
      big.style.setProperty('--c', rgbHex(rgb));
      nameEl.textContent = colourName(c);
      hexEl.textContent = `${rgbHex(rgb).toUpperCase()} · ${c.h}° · ${c.s}%`;
      const live = current()?.kind === 'colour' && modeKey(current()) === modeKey(c);
      useBtn.textContent = live ? 'On the bar now' : 'Use this colour';
      useBtn.disabled = live;
      swBtns.forEach((b, i) => b.setAttribute('aria-pressed', String(SWATCHES[i].h === c.h && SWATCHES[i].s === c.s)));
    }
    paint();
    const two = twoColourSection();
    const sync = () => {
      const m = current();
      if (m?.kind === 'colour' && modeKey(m) !== modeKey(c)) { Object.assign(c, m); pad.set(c); star.paint(); }
      paint();
      two.sync();
    };
    return {
      el: h('div.stack-lg',
        h('section.card.colour-layout',
          h('div.colour-pad-wrap', pad, h('p.hint', 'Across for hue, up and down for saturation. Brightness is the slider by the preview.')),
          h('div.colour-side',
            h('div.colour-head', big, h('div.colour-meta', nameEl, hexEl), star),
            useBtn,
            h('h3.sub-title', 'Swatches'),
            h('div.swatches', swBtns))),
        two.el),
      sync,
      destroy: two.destroy,
    };
  }

  /* Two-colour effects: the bar's "Fixed" modes (41), run on the bar with fg / bg. */
  function twoColourSection() {
    const st = draft.settled;
    const thumbs = thumbSet();
    const tiles = [];
    const live = () => { saveDraft(); thumbs.reset(); for (const t of tiles) t.star.paint(); if (current()?.kind === 'settled') apply(st); };
    const fg = colourButton({ label: 'Foreground', value: st.fg, allowDim: false, onChange: rgb => { st.fg = rgb; live(); } });
    const bg = colourButton({ label: 'Background', value: st.bg, onChange: rgb => { st.bg = rgb; live(); } });
    const swap = h('button.btn.btn-small', { type: 'button', onclick: () => { [st.fg, st.bg] = [st.bg, st.fg]; fg.set(st.fg); bg.set(st.bg); live(); } }, icon('swap', { size: 16 }), 'Swap');
    const speed = slider({ label: 'Speed', min: 1, max: 100, value: st.speed, onInput: v => { st.speed = v; live(); } });
    const dir = segmented(DIRS, st.dir ? 1 : 0, id => { st.dir = id; live(); }, { label: 'Direction' });
    const dirWrap = h('div.field-wrap', h('span.field-label', 'Direction'), dir);
    const grid = h('div.tile-grid.fx-grid', SETTLED.map(info => {
      const mode = () => ({ ...st, mode: info.mode });
      const thumb = h('canvas.tile-thumb', { attrs: { 'aria-hidden': 'true' } });
      const star = starButton(mode, () => `Two-colour · ${info.label}`);
      const wrap = h('div.tile.fx-tile',
        h('button.tile-main', { type: 'button', title: info.desc, onclick: () => { st.mode = info.mode; saveDraft(); applyNow(st); sync(); }, attrs: { 'aria-label': `Two-colour effect ${info.label}` } },
          thumb, h('span.tile-body', h('span.tile-name', info.label), h('span.tile-desc', info.desc)), h('span.badge', 'Playing')),
        h('div.tile-actions', star));
      thumbs.add(wrap, thumb, mode);
      tiles.push({ wrap, info, star });
      return wrap;
    }));
    const sync = () => {
      const m = current();
      if (m?.kind === 'settled' && modeKey(m) !== modeKey(st)) { Object.assign(st, clone(m)); fg.set(st.fg); bg.set(st.bg); speed.set(st.speed); dir.set(st.dir ? 1 : 0); thumbs.reset(); }
      for (const t of tiles) { t.wrap.dataset.active = String(m?.kind === 'settled' && m.mode === t.info.mode); t.star.paint(); }
    };
    sync();
    return {
      el: h('section.stack',
        subHead('Two-colour effects', 'Run on the bar itself with a foreground and background colour. Brightness scales both.'),
        h('div.control-bar.two-controls', h('div.colour-pair', fg, bg, swap), speed, dirWrap),
        grid,
        h('p.hint', 'Colour wipe ignores speed and background; Slow fade-in ignores the background; Slow fade-in and Flash have no direction.')),
      sync,
      destroy: thumbs.destroy,
    };
  }

  /* ================= Effects ================= */
  function effectsPanel() {
    const e = draft.effect;
    const tiles = [];
    const thumbs = thumbSet();
    const famIds = Object.keys(FAMILIES);
    let query = '';
    const chips = h('div.chip-row', { attrs: { role: 'toolbar', 'aria-label': 'Filter effects' } });
    const grid = h('div.tile-grid.fx-grid');
    const countEl = h('span.hint');
    const speed = slider({
      label: 'Effect speed', min: 1, max: 100, value: e.speed,
      onInput: v => {
        e.speed = v; saveDraft();
        thumbs.reset();
        if (current()?.kind === 'effect') apply({ ...current(), speed: v });
      },
    });
    const search = h('input.field.search-field', { type: 'search', placeholder: 'Search: 42, dot, curtain…', attrs: { 'aria-label': 'Search effects', autocomplete: 'off', enterkeyhint: 'search' } });
    search.addEventListener('input', () => { query = search.value.trim().toLowerCase().replace(/^#/, ''); buildGrid(); });

    // Favourites playlist: the bar cycles the starred effects itself (43).
    const isFavFx = n2 => store.favourites.some(x => x.deviceId === record.id && x.mode.kind === 'effect' && x.mode.n === n2);
    const favIds = () => [...new Set(store.favourites.filter(x => x.deviceId === record.id && x.mode.kind === 'effect' && x.mode.n >= 1 && x.mode.n <= 100).map(x => x.mode.n))].slice(0, 50);
    const playlistMode = () => ({ kind: 'favcycle', ids: favIds(), speed: draft.favSpeed });
    const favText = h('p.hint');
    const favBtn = h('button.btn.btn-primary.btn-small', { type: 'button', onclick: () => {
      const m = playlistMode();
      if (!m.ids.length) { toast('Star some effects first'); return; }
      applyNow(m);
      toast(`Playing ${m.ids.length} favourite effect${m.ids.length === 1 ? '' : 's'}`);
    } }, icon('play', { size: 16 }), 'Play playlist');
    const favSpeed = slider({ label: 'Playlist speed', min: 1, max: 100, value: draft.favSpeed, onInput: v => {
      draft.favSpeed = v; saveDraft();
      if (current()?.kind === 'favcycle') apply(playlistMode());
    } });
    const playlist = h('section.card.playlist',
      h('div.card-head', h('h3.sub-title', 'Favourites playlist'), favBtn),
      favText, favSpeed);
    const paintFav = () => {
      const ids = favIds();
      favText.textContent = ids.length
        ? `The bar cycles these by itself: ${ids.map(x => `#${x}`).join(', ')}.`
        : 'Star effects (up to 50) and the bar will cycle through them on its own.';
      favBtn.disabled = !ids.length;
    };

    function buildChips() {
      const count = id => (id === 'all' ? EFFECTS.length : id === 'fav' ? EFFECTS.filter(fx => isFavFx(fx.n)).length : EFFECTS.filter(fx => fx.family === id).length);
      const opts = [{ id: 'all', label: 'All' }, { id: 'fav', label: 'Favourites' }, ...famIds.map(id => ({ id, label: FAMILIES[id].label }))];
      chips.replaceChildren(...opts.map(o => chip(h('span.chip-in', o.label, h('span.chip-count', String(count(o.id)))), {
        pressed: draft.filter === o.id,
        onclick: () => { draft.filter = o.id; saveDraft(); buildChips(); buildGrid(); },
      })));
    }
    function buildGrid() {
      thumbs.clear();
      tiles.length = 0;
      const f = draft.filter;
      const list = EFFECTS.filter(fx => (f === 'all' ? true : f === 'fav' ? isFavFx(fx.n) : fx.family === f)
        && (!query || (/^\d+$/.test(query) ? String(fx.n).startsWith(query) : `${fx.label} ${FAMILIES[fx.family]?.label || ''}`.toLowerCase().includes(query))));
      grid.replaceChildren(...list.map(fx => {
        const mode = () => ({ kind: 'effect', n: fx.n, speed: e.speed });
        const thumb = h('canvas.tile-thumb', { attrs: { 'aria-hidden': 'true' } });
        const fam = fx.label || FAMILIES[fx.family]?.label || '';
        const star = starButton(mode, fx.n === 255 ? 'Cycle all effects' : `Effect #${fx.n}`);
        star.addEventListener('click', () => { paintFav(); buildChips(); if (draft.filter === 'fav') buildGrid(); });
        const wrap = h('div.tile.fx-tile',
          h('button.tile-main', { type: 'button', title: fx.desc || fam, onclick: () => applyNow(mode()), attrs: { 'aria-label': `Effect ${fx.n === 255 ? 'cycle all' : fx.n}, ${fam}` } },
            thumb,
            h('span.tile-body', h('span.tile-name', h('span.fx-num', fx.n === 255 ? 'All' : `#${fx.n}`), fam), h('span.tile-desc', FAMILIES[fx.family]?.label !== fam ? FAMILIES[fx.family]?.label : '')),
            h('span.badge', 'Playing')),
          h('div.tile-actions', star));
        thumbs.add(wrap, thumb, mode);
        tiles.push({ fx, wrap, star });
        return wrap;
      }));
      countEl.textContent = `${list.length} effect${list.length === 1 ? '' : 's'}`;
      if (!list.length) grid.append(f === 'fav' && !query
        ? empty('star', 'No favourite effects yet', 'Tap the star on any effect to add it here and to the playlist.')
        : empty('search', 'No matches', 'Try a number like 42 or a word like “dot”.'));
      sync();
    }

    const sync = () => {
      const m = current();
      if (m?.kind === 'effect') { e.n = m.n; if (m.speed !== e.speed) { e.speed = m.speed; speed.set(m.speed); thumbs.reset(); } }
      if (m?.kind === 'favcycle') favSpeed.set(m.speed ?? draft.favSpeed);
      playlist.dataset.active = String(m?.kind === 'favcycle');
      for (const t of tiles) { t.wrap.dataset.active = String(m?.kind === 'effect' && m.n === t.fx.n); t.star.paint(); }
    };
    buildChips();
    buildGrid();
    paintFav();
    return {
      el: h('div.stack-lg',
        h('div.control-bar.fx-controls', h('label.search-wrap', icon('search', { size: 18 }), search), speed),
        h('div.stack', chips, h('div.list-meta', countEl, h('span.hint', 'Tap to play · star to add to favourites'))),
        grid,
        playlist),
      sync,
      destroy() { thumbs.destroy(); },
    };
  }

  /* ================= Music ================= */
  function micChip(purpose = 'app') {
    const micText = h('span.mic-text');
    const meterFill = h('span.meter-fill');
    const b = h('button.mic-chip', { type: 'button', onclick: () => audio.start() }, icon('mic', { size: 18 }), micText, h('span.meter', { attrs: { 'aria-hidden': 'true' } }, meterFill));
    const paint = () => {
      const s = audio.state;
      b.dataset.state = s;
      micText.textContent = {
        off: purpose === 'preview' ? 'Sync preview with room' : 'Tap to enable mic', starting: 'Starting mic…', live: purpose === 'preview' ? 'Preview follows room' : 'Listening', suspended: 'Tap to resume mic',
        blocked: 'Mic blocked — allow it in the address bar',
        unsupported: window.isSecureContext ? 'Mic not available here' : 'Needs HTTPS',
      }[s] || 'Tap to enable mic';
      b.disabled = s === 'unsupported' || s === 'starting';
    };
    // Listeners drop themselves once the chip has left the page.
    let seen = false;
    const alive = () => {
      if (b.isConnected) { seen = true; return true; }
      if (seen) {
        audio.removeEventListener('state', onState); audio.removeEventListener('frame', onFrame);
        // Preview-only mic: release it when the chip leaves the page (macOS ducks other audio,
        // e.g. music playing on this Mac, while an app holds the mic).
        if (purpose === 'preview' && driver.state?.mode?.source !== 'app') audio.stop();
      }
      return false;
    };
    const onState = () => { if (alive()) paint(); };
    const onFrame = () => { if (alive()) meterFill.style.transform = `scaleX(${clamp(audio.level || 0, 0, 1)})`; };
    on(audio, 'state', onState);
    on(audio, 'frame', onFrame);
    paint();
    return b;
  }

  function musicPanel() {
    const m = draft.music;
    m.display = m.display === 'screen' ? 'screen' : 'strip';
    m.sensitivity ??= 100;
    if (m.display === 'strip') m.bg = [...m.fg];
    let lastPattern = m.pattern === 'auto' ? 1 : m.pattern;
    const body = h('div.stack-lg');
    const patterns = [];
    const thumbs = thumbSet();
    const colourBox = h('div.colour-pair');

    const update = (patch, now = false) => {
      Object.assign(m, patch);
      if (m.display === 'strip') m.bg = [...m.fg];          // the app sends the light-bar colour in both slots
      saveDraft();
      if (current()?.kind === 'music' || now) (now ? applyNow : apply)(m);
    };

    function paintColours() {
      const uses = musicColours(m.display, m.pattern);
      const kids = [];
      const pick = (key, label) => colourButton({ label, value: m[key], allowDim: false, onChange: rgb => { update({ [key]: rgb }); thumbs.reset(); } });
      if (m.display === 'strip') { if (uses.fg) kids.push(pick('fg', 'Colour')); }
      else { kids.push(pick('fg', 'Peak dots')); if (uses.bg) kids.push(pick('bg', 'Columns')); }
      kids.push(h('p.hint.colour-note', m.display === 'strip'
        ? (uses.fg ? 'This pattern uses your colour.' : 'This pattern has its own colours, so there is nothing to pick.')
        : (uses.bg ? 'Peak dots and column colour are yours.' : 'Columns have their own colours; peak dots use yours.')));
      colourBox.replaceChildren(...kids);
    }

    function build() {
      patterns.length = 0;
      thumbs.clear();
      audio.sensitivity = m.sensitivity;
      const max = m.display === 'screen' ? 30 : 16;
      const sourceSeg = segmented([{ id: 'bar', label: 'Bar’s mic' }, { id: 'app', label: 'This device' }], m.source, id => { update({ source: id }, current()?.kind === 'music'); build(); }, { label: 'Microphone' });
      const setSeg = segmented([{ id: 'strip', label: 'Light bar · 16' }, { id: 'screen', label: 'Light screen · 30' }], m.display, id => {
        const p = m.pattern === 'auto' ? 'auto' : Math.min(m.pattern, id === 'screen' ? 30 : 16);
        update({ display: id, pattern: p }, current()?.kind === 'music');
        build();
      }, { label: 'Pattern set' });
      const auto = toggle({ label: 'Auto-cycle patterns', hint: 'The bar steps through every pattern in this set.', checked: m.pattern === 'auto', onChange: v => {
        update({ pattern: v ? 'auto' : Math.min(lastPattern, max) }, true);
        build();
      } });
      const sens = slider({ label: 'Sensitivity', min: 1, max: 100, value: m.sensitivity, onInput: v => { audio.sensitivity = v; update({ sensitivity: v }); closedSens.set(driver.closedSensitivity); } });
      // The bar reacts much harder once nothing is connected to it, so it gets its own value for
      // when the app is closed (sent just before the app lets go of the bar).
      const closedSens = slider({ label: 'Sensitivity when the app is closed', min: 1, max: 100, value: driver.closedSensitivity,
        onInput: v => { record.settings.closedSensitivity = v; save(); } });
      const closedRow = m.source === 'app' ? null : h('div.field-wrap', closedSens,
        h('p.hint', 'With nothing connected the bar reacts much more strongly to the same sound, so it switches to this value when you close the app, and back when you open it.'));
      const list = MUSIC[m.display];
      const grid = h('div.tile-grid.fx-grid', list.map(p => {
        const mode = () => ({ ...m, pattern: p.pattern, bg: m.display === 'strip' ? [...m.fg] : m.bg });
        const thumb = h('canvas.tile-thumb', { attrs: { 'aria-hidden': 'true' } });
        const tag = p.sameAs ? `Same look as #${p.sameAs}` : m.display === 'strip' ? (p.colour ? 'Uses your colour' : 'Own colours') : (p.column ? 'Your column colour' : 'Own column colours');
        const star = starButton(mode, `${m.source === 'app' ? 'Device mic' : 'Bar mic'} · ${p.label}`);
        const wrap = h('div.tile.fx-tile',
          h('button.tile-main', { type: 'button', title: p.desc || p.label, onclick: () => { lastPattern = p.pattern; update({ pattern: p.pattern }, true); build(); } },
            thumb,
            h('span.tile-body', h('span.tile-name', h('span.fx-num', String(p.pattern)), p.label), h('span.tile-desc', tag)),
            h('span.badge', 'Playing')),
          h('div.tile-actions', star));
        thumbs.add(wrap, thumb, mode);
        patterns.push({ wrap, p, star });
        return wrap;
      }));
      paintColours();
      const playing = current()?.kind === 'music';
      body.replaceChildren(
        h('section.card.music-setup',
          h('div.music-grid',
            h('div.field-wrap', h('span.field-label', 'Listen with'), sourceSeg),
            h('div.field-wrap', h('span.field-label', 'Pattern set'), setSeg)),
          m.source === 'app' ? h('div.mic-row', micChip('app'), h('p.hint', 'This device listens and streams the level to the bar. Keep this page open.')) : h('div.mic-row', micChip('preview'), h('p.hint', 'The bar listens with its own microphone. Tap to let this device’s mic drive the preview so it moves with the room. It only affects the preview, and it’s off by default because macOS turns down other audio on this Mac while an app uses the mic.')),
          h('div.music-grid', sens, auto),
          closedRow,
          colourBox,
          h('div.btn-row', h('button.btn.btn-primary', { type: 'button', onclick: () => applyNow(m) }, icon('play', { size: 16 }), playing ? 'Restart music mode' : 'Start music mode'))),
        h('section.stack',
          subHead('Patterns', m.pattern === 'auto' ? 'Auto-cycle is on: tap a pattern to pin one instead.' : 'Previews are approximate and follow the music level.'),
          grid));
      sync();
    }
    const sync = () => {
      const cur = current();
      for (const t of patterns) {
        t.wrap.dataset.active = String(cur?.kind === 'music' && cur.source === m.source && (cur.display || 'strip') === m.display && cur.pattern === t.p.pattern);
        t.star.paint();
      }
    };
    build();
    return { el: body, sync, destroy: () => thumbs.destroy() };
  }

  /* ================= Custom: Paint + Programme ================= */
  function customPanel() {
    const host = h('div');
    let sub = null;
    const show = () => { sub?.destroy?.(); sub = draft.customTab === 'programme' ? programmePanel() : paintPanel(); host.replaceChildren(sub.el); };
    const tabs = segmented([{ id: 'paint', label: 'Paint LEDs' }, { id: 'programme', label: 'Programme' }], draft.customTab, id => { draft.customTab = id; saveDraft(); show(); }, { label: 'Custom mode', cls: 'seg-inline' });
    show();
    return {
      el: h('div.stack-lg', tabs, host),
      sync: () => sub?.sync?.(),
      destroy: () => sub?.destroy?.(),
    };
  }

  function paintPanel() {
    const px = draft.pixels;
    const count = n();
    while (px.colors.length < count) px.colors.push([0, 0, 0]);
    px.colors.length = count;
    let sel = null;            // [a, b] inclusive LED indexes (0 = LED 1), or null = nothing selected
    let anchor = -1, dragging = false, cursor = 0;

    // One straight row in the bar's physical order: LED 1 sits at the controller end.
    const order = Array.from({ length: count }, (_, k) => (flip() ? count - 1 - k : k));
    const cells = new Array(count);
    const row = h('div.led-row', { tabIndex: 0, attrs: { role: 'group', 'aria-label': `${count} LEDs. Drag to select, Shift-click to extend, arrow keys to move, Enter to fill.` } },
      order.map(i => {
        const c = h('span.led', { dataset: { i } }, i === 0 || (i + 1) % 5 === 0 ? h('span.led-num', String(i + 1)) : null);
        cells[i] = c;
        return c;
      }));
    const scroller = h('div.led-scroll', row);
    const mapCells = [];
    const map = h('div.led-map', { attrs: { 'aria-hidden': 'true' } });
    for (const i of order) { const m = h('span.map-led'); mapCells[i] = m; map.append(m); }
    const view = h('span.map-view');
    map.append(view);
    const selText = h('span.sel-text');
    const ends = h('div.led-ends', h('span', flip() ? `LED ${count}` : 'LED 1 · controller'), h('span', flip() ? 'LED 1 · controller' : `LED ${count}`));

    const quickColours = PALETTE.slice(0, 17);
    const quick = quickColours.map(c => h('button.swatch-btn.swatch-sm', {
      type: 'button', style: { '--c': rgbHex(c) }, attrs: { 'aria-label': `Brush ${rgbHex(c)}` },
      onclick: () => { draft.brushA = [...c]; brushA.set(c); saveDraft(); paintSwatchState(); },
    }));
    const paintSwatchState = () => quick.forEach((b, k) => b.setAttribute('aria-pressed', String(sameRgb(quickColours[k], draft.brushA))));
    const brushA = colourButton({ label: 'Colour', value: draft.brushA, allowDim: false, onChange: rgb => { draft.brushA = rgb; saveDraft(); paintSwatchState(); } });
    const brushB = colourButton({ label: 'Gradient to', value: draft.brushB, allowDim: false, onChange: rgb => { draft.brushB = rgb; saveDraft(); } });

    // Every tool writes the colours, repaints, then sends right away. The driver keeps only the
    // latest frame and throttles writes to the bar, so rapid taps can't queue up.
    const sendLive = throttle(() => applyNow(px), 150);
    const changedPx = label => {
      paintCells();
      saveDraft();
      applyNow(px);
      if (label) toast(driver.status === 'connected' ? label : `${label} · connect the bar to see it`);
    };
    const clearBtn = h('button.btn.btn-small', { type: 'button', onclick: () => { sel = null; anchor = -1; paintCells(); } }, 'Clear');
    const allBtn = h('button.btn.btn-small', { type: 'button', onclick: () => { anchor = 0; sel = [0, count - 1]; paintCells(); } }, 'Select all');

    function paintCells() {
      const [a, b] = sel || [-1, -2];
      const focused = document.activeElement === row;
      for (let i = 0; i < count; i++) {
        const hex = rgbHex(px.colors[i]);
        const inSel = i >= a && i <= b;
        cells[i].style.setProperty('--c', hex);
        cells[i].classList.toggle('sel', inSel);
        cells[i].classList.toggle('dark', px.colors[i].every(v => v < 10));
        cells[i].classList.toggle('cursor', focused && i === cursor);
        mapCells[i].style.background = hex;
        mapCells[i].classList.toggle('sel', inSel);
      }
      selText.textContent = sel
        ? `${b - a + 1} LED${b === a ? '' : 's'} selected (${a + 1}${b > a ? `–${b + 1}` : ''})`
        : `Nothing selected: tools paint all ${count} LEDs`;
      selText.dataset.has = String(!!sel);
      clearBtn.disabled = !sel;
    }
    const targets = () => { const [a, b] = sel || [0, count - 1]; return Array.from({ length: b - a + 1 }, (_, k) => a + k); };
    const scopeText = () => (sel ? `${sel[1] - sel[0] + 1} LED${sel[1] === sel[0] ? '' : 's'}` : 'the whole bar');

    // Nearest LED by x only, so gaps between pills and wobbly vertical drags still select.
    const idxAt = e => {
      let best = -1, bestD = Infinity;
      for (let i = 0; i < count; i++) {
        const r = cells[i].getBoundingClientRect();
        const d = e.clientX < r.left ? r.left - e.clientX : e.clientX > r.right ? e.clientX - r.right : 0;
        if (d < bestD) { bestD = d; best = i; if (!d) break; }
      }
      return best;
    };
    row.addEventListener('pointerdown', e => {
      const i = idxAt(e);
      if (i < 0) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      row.focus({ preventScroll: true });
      if (e.shiftKey && anchor >= 0) sel = [Math.min(anchor, i), Math.max(anchor, i)];
      else { anchor = i; sel = [i, i]; }
      cursor = i;
      dragging = true;
      row.setPointerCapture(e.pointerId);
      paintCells();
    });
    row.addEventListener('pointermove', e => {
      if (!dragging) return;
      const r = scroller.getBoundingClientRect();
      if (e.clientX > r.right - 28) scroller.scrollLeft += 10; else if (e.clientX < r.left + 28) scroller.scrollLeft -= 10;
      const i = idxAt(e);
      if (i < 0 || i === cursor) return;
      cursor = i;
      sel = [Math.min(anchor, i), Math.max(anchor, i)];
      paintCells();
    });
    const end = () => { dragging = false; };
    row.addEventListener('pointerup', end);
    row.addEventListener('pointercancel', end);
    row.addEventListener('focus', paintCells);
    row.addEventListener('blur', paintCells);
    row.addEventListener('keydown', e => {
      const visual = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (visual) {
        e.preventDefault();
        const d = flip() ? -visual : visual;
        const prev = cursor;
        cursor = clamp(cursor + d, 0, count - 1);
        if (e.shiftKey) { if (anchor < 0) anchor = prev; sel = [Math.min(anchor, cursor), Math.max(anchor, cursor)]; }
        else { anchor = cursor; sel = [cursor, cursor]; }
        cells[cursor].scrollIntoView({ block: 'nearest', inline: 'nearest' });
        paintCells();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault(); anchor = 0; sel = [0, count - 1]; paintCells();
      } else if (e.key === 'Escape') {
        sel = null; anchor = -1; paintCells();
      } else if (e.key === 'Enter') {
        e.preventDefault(); fill();
      }
    });

    // Overview map: the whole bar at a glance plus the visible window; drag it to scroll the row.
    const paintView = () => {
      const sw = scroller.scrollWidth, cw = scroller.clientWidth;
      map.classList.toggle('fits', sw <= cw + 1);
      view.style.left = `${(scroller.scrollLeft / sw) * 100}%`;
      view.style.width = `${(cw / sw) * 100}%`;
    };
    scroller.addEventListener('scroll', paintView, { passive: true });
    const ro = new ResizeObserver(paintView);
    ro.observe(scroller);
    const mapTo = e => {
      const r = map.getBoundingClientRect();
      const f = clamp((e.clientX - r.left) / r.width, 0, 1);
      scroller.scrollLeft = f * scroller.scrollWidth - scroller.clientWidth / 2;
    };
    map.addEventListener('pointerdown', e => { map.setPointerCapture(e.pointerId); mapTo(e); });
    map.addEventListener('pointermove', e => { if (map.hasPointerCapture(e.pointerId)) mapTo(e); });

    function fill() {
      const c = draft.brushA;
      for (const i of targets()) px.colors[i] = [...c];
      changedPx(`Filled ${scopeText()}`);
    }
    const gradient = () => {
      const a = draft.brushA, b = draft.brushB, r = targets(), L = Math.max(1, r.length - 1);
      r.forEach((i, k) => { const t = k / L; px.colors[i] = a.map((v, j) => Math.round(v + (b[j] - v) * t)); });
      changedPx(`Gradient across ${scopeText()}`);
    };
    const rainbow = () => { const r = targets(); r.forEach((i, k) => { px.colors[i] = hsvRgb((k / r.length) * 360, 100); }); changedPx(`Rainbow across ${scopeText()}`); };
    const off = () => { for (const i of targets()) px.colors[i] = [0, 0, 0]; changedPx(`Turned off ${scopeText()}`); };
    const pick = () => {
      if (!sel) { toast('Select an LED first'); return; }
      const c = px.colors[sel[0]];
      draft.brushA = [...c]; brushA.set(c); saveDraft(); paintSwatchState();
      toast(`Brush set to ${rgbHex(c).toUpperCase()}`);
    };

    const speed = slider({ label: 'Motion speed', min: 1, max: 100, value: px.speed, onInput: v => { px.speed = v; saveDraft(); sendLive(); } });
    const dirSeg = segmented(DIRS, px.dir ? 1 : 0, id => { px.dir = id; changedPx(); }, { label: 'Direction' });
    const dirWrap = h('div.field-wrap', h('span.field-label', 'Direction'), dirSeg, h('small.hint', 'Forward runs from LED 1 towards the far end.'));
    px.transition = zoneMotion(px.transition ?? 1);
    const motionHint = h('small.hint');
    const motion = segmented(MOTIONS, px.transition, id => { px.transition = id; paintMotion(); changedPx(); }, { label: 'Motion', cls: 'seg-wrap' });
    const paintMotion = () => {
      speed.hidden = px.transition === 1;
      dirWrap.hidden = px.transition !== 2;
      motionHint.textContent = ZONE_MOTIONS.find(x => x.id === px.transition)?.desc || '';
    };
    paintMotion();
    paintSwatchState();
    paintCells();
    requestAnimationFrame(() => {
      if (flip()) scroller.scrollLeft = scroller.scrollWidth;   // LED 1 (controller end) in view first
      paintView();
    });

    return {
      el: h('div.stack-lg',
        h('section.card.paint-card',
          h('div.card-head', h('div.sub-text', h('h3.sub-title', 'LEDs'), selText), h('div.btn-row', allBtn, clearBtn)),
          ends,
          scroller,
          map),
        h('div.paint-grid',
          h('section.card.paint-tools',
            h('div.card-head', h('h3.sub-title', 'Brush'), h('button.link-btn', { type: 'button', onclick: pick }, 'Pick from LED')),
            h('div.colour-pair', brushA, brushB),
            h('div.swatches.swatches-sm', quick),
            h('div.tool-row',
              h('button.btn.btn-primary', { type: 'button', onclick: fill }, 'Fill'),
              h('button.btn', { type: 'button', onclick: gradient }, 'Gradient'),
              h('button.btn', { type: 'button', onclick: rainbow }, 'Rainbow'),
              h('button.btn', { type: 'button', onclick: off }, 'Off'))),
          h('section.card',
            h('div.card-head', h('h3.sub-title', 'Motion'), h('span.hint', 'Runs on the bar')),
            motion,
            motionHint,
            speed,
            dirWrap,
            h('button.btn.wide', { type: 'button', onclick: async () => {
              const name = await promptSheet({ title: 'Save as scene', label: 'Name', value: `Scene ${store.scenes.filter(s => s.deviceType === TYPE).length + 1}` });
              if (!name) return;
              addScene(name, TYPE, px);
              toast(`Saved “${name}” to Scenes`);
            } }, 'Save as scene')))),
      sync() {},
      destroy() { ro.disconnect(); },
    };
  }

  /* Programme: DIY steps stored on the bar (51), run by the bar in order. */
  function programmePanel() {
    const prog = draft.diy;
    prog.steps ||= [];
    const thumbs = thumbSet();
    const list = h('div.step-list');
    const count = h('span.hint');
    const addBtn = h('button.btn', { type: 'button', onclick: () => {
      if (prog.steps.length >= 32) return;
      const last = prog.steps[prog.steps.length - 1];
      prog.steps.push(last ? clone(last) : newStep());
      changed(true);
    } }, icon('plus', { size: 18 }), 'Add step');
    const progThumb = h('canvas.tile-thumb.prog-thumb', { attrs: { 'aria-hidden': 'true' } });
    const progWrap = h('div.prog-preview', progThumb);
    const sendLive = throttle(() => { if (current()?.kind === 'diy') applyNow(prog); }, 600);

    function changed(rebuild = false) {
      saveDraft();
      thumbs.reset();
      if (rebuild) build();
      sendLive();
    }

    function stepRow(st, i) {
      const info = DIY_MODES[st.mode - 1] || DIY_MODES[0];
      const thumb = h('canvas.tile-thumb', { attrs: { 'aria-hidden': 'true' } });
      const sel = h('select.field', { attrs: { 'aria-label': `Step ${i + 1} effect` }, onchange: e => { st.mode = Number(e.target.value); changed(true); } },
        DIY_MODES.map(dm => h('option', { value: dm.mode, selected: dm.mode === st.mode }, `${dm.mode}. ${dm.label}`)));
      const speed = slider({ label: 'Speed', min: 1, max: 100, value: st.speed, onInput: v => { st.speed = v; changed(); } });
      const colour = (key, label) => colourButton({ label, value: st[key], onChange: rgb => { st[key] = rgb; changed(); } });
      const dirSeg = info.dir ? segmented(DIRS, st.dir ? 1 : 0, id => { st.dir = id; changed(); }, { label: `Step ${i + 1} direction` }) : null;
      const move = d => { const j = i + d; if (j < 0 || j >= prog.steps.length) return; [prog.steps[i], prog.steps[j]] = [prog.steps[j], prog.steps[i]]; changed(true); };
      const row = h('div.step-row',
        h('div.step-head',
          h('span.step-num', `Step ${i + 1}`),
          h('div.step-actions',
            iconButton('up', `Move step ${i + 1} up`, () => move(-1)),
            iconButton('down', `Move step ${i + 1} down`, () => move(1)),
            iconButton('trash', `Delete step ${i + 1}`, () => { prog.steps.splice(i, 1); changed(true); }))),
        thumb,
        h('label.field-wrap', h('span.field-label', 'Effect'), sel),
        speed,
        (info.fg || info.bg) ? h('div.colour-pair', info.fg ? colour('fg', 'Foreground') : null, info.bg ? colour('bg', 'Background') : null) : null,
        dirSeg);
      thumbs.add(row, thumb, () => ({ kind: 'diy', steps: [st] }));
      return row;
    }

    function build() {
      thumbs.clear();
      thumbs.add(progWrap, progThumb, () => prog);
      list.replaceChildren(...prog.steps.map(stepRow));
      if (!prog.steps.length) list.append(empty('plus', 'No steps yet', 'Add a step to start building a programme.'));
      count.textContent = `${prog.steps.length} of 32 steps`;
      addBtn.disabled = prog.steps.length >= 32;
    }
    build();
    return {
      el: h('div.stack-lg',
        h('section.card',
          h('div.card-head', h('div.sub-text', h('h3.sub-title', 'Programme'), count), addBtn),
          h('p.hint', '“Save to bar” stores the steps on the bar, which then plays them in order by itself, even with this app closed.'),
          progWrap,
          h('div.btn-row',
            h('button.btn.btn-primary', { type: 'button', onclick: () => {
              if (!prog.steps.length) { toast('Add a step first'); return; }
              applyNow(prog); toast('Programme sent to the bar');
            } }, 'Save to bar'),
            h('button.btn', { type: 'button', onclick: async () => {
              if (!prog.steps.length) { toast('Add a step first'); return; }
              const name = await promptSheet({ title: 'Save as scene', label: 'Name', value: `Programme ${store.scenes.filter(s => s.deviceType === TYPE && s.mode.kind === 'diy').length + 1}` });
              if (!name) return;
              addScene(name, TYPE, prog);
              toast(`Saved “${name}” to Scenes`);
            } }, 'Save as scene'))),
        list),
      sync() {},
      destroy: () => thumbs.destroy(),
    };
  }

  /* ================= Settings sheet ================= */
  function stripSetup() {
    const c = Object.assign({ pixels: 73, segments: 1, icId: 1, orderId: 2, rgbw: false, musicPixels: 73, musicSegments: 1 }, driver.config || {});
    const num = (label, key, max) => {
      const input = h('input.field', { type: 'number', inputmode: 'numeric', min: 1, max, value: c[key], attrs: { 'aria-label': label } });
      input.addEventListener('change', () => { c[key] = clamp(Math.round(+input.value || 1), 1, max); input.value = c[key]; check(); });
      return { input, el: h('label.field-wrap', h('span.field-label', label), input) };
    };
    const px = num('LEDs per segment', 'pixels', STRIP_LIMITS.pixels);
    const seg = num('Segments', 'segments', 64);
    const mpx = num('Music LEDs', 'musicPixels', STRIP_LIMITS.musicPixels);
    const mseg = num('Music segments', 'musicSegments', STRIP_LIMITS.musicSegments);
    const ic = h('select.field', { attrs: { 'aria-label': 'LED chip' }, onchange: e => { c.icId = +e.target.value; } });
    const order = h('select.field', { attrs: { 'aria-label': 'Colour order' }, onchange: e => { c.orderId = +e.target.value; } });
    const fillSelects = () => {
      ic.replaceChildren(...Object.entries(c.rgbw ? IC_RGBW : IC_RGB).map(([id, name]) => h('option', { value: id, selected: +id === c.icId }, name)));
      order.replaceChildren(...(c.rgbw ? ORDER_RGBW : ORDER_RGB).map((name, i) => h('option', { value: i, selected: i === c.orderId }, name)));
    };
    const note = h('p.hint');
    const writeBtn = h('button.btn', { type: 'button' }, 'Write to bar');
    const check = () => {
      const msgs = [];
      if (c.pixels * c.segments > STRIP_LIMITS.total) msgs.push(`LEDs × segments must be ≤ ${STRIP_LIMITS.total}.`);
      if (c.musicPixels * c.musicSegments > STRIP_LIMITS.musicTotal) msgs.push(`Music LEDs × segments must be ≤ ${STRIP_LIMITS.musicTotal}.`);
      note.textContent = msgs.join(' ') || `Total ${c.pixels * c.segments} LEDs. The bar applies new settings after it reconnects or is power-cycled.`;
      note.classList.toggle('warn-text', msgs.length > 0);
      writeBtn.disabled = msgs.length > 0;
      return !msgs.length;
    };
    const status = h('span.hint', driver.config ? 'Read from the bar.' : 'Not read from the bar yet.');
    const paint = () => { px.input.value = c.pixels; seg.input.value = c.segments; mpx.input.value = c.musicPixels; mseg.input.value = c.musicSegments; fillSelects(); check(); };
    const readBtn = h('button.btn.btn-small', { type: 'button', onclick: async () => {
      try { Object.assign(c, await driver.readConfig()); status.textContent = 'Read from the bar.'; paint(); paintDevice(); }
      catch (err) { toast(`Couldn’t read: ${err?.message || err}`, { kind: 'err' }); }
    } }, 'Read from bar');
    writeBtn.addEventListener('click', async () => {
      if (!check()) return;
      const ok = await confirmSheet({ title: 'Write strip setup?', text: `${c.pixels} LEDs × ${c.segments}, ${(c.rgbw ? IC_RGBW : IC_RGB)[c.icId] || 'chip ' + c.icId}, ${(c.rgbw ? ORDER_RGBW : ORDER_RGB)[c.orderId]}. Wrong values can make the bar show nothing or the wrong colours. Reconnect or power-cycle the bar afterwards.`, ok: 'Write' });
      if (!ok) return;
      try {
        await driver.writeConfig({ pixels: c.pixels, segments: c.segments, ic: c.icId, order: c.orderId, musicPixels: c.musicPixels, musicSegments: c.musicSegments });
        toast('Written. Reconnect or power-cycle the bar to apply.');
      } catch (err) { toast(`Couldn’t write: ${err?.message || err}`, { kind: 'err' }); }
    });
    paint();
    return {
      el: h('details.advanced',
        h('summary', 'Strip setup'),
        h('div.stack',
          h('div.sel-row', status, readBtn),
          h('div.form-grid', px.el, seg.el,
            h('label.field-wrap', h('span.field-label', 'LED chip'), ic),
            h('label.field-wrap', h('span.field-label', 'Colour order'), order),
            mpx.el, mseg.el),
          note,
          writeBtn)),
    };
  }

  function openSettings() {
    const s = record.settings;
    const nameIn = h('input.field', { type: 'text', value: record.name, attrs: { autocomplete: 'off', 'aria-label': 'Name' } });
    nameIn.addEventListener('change', () => { record.name = nameIn.value.trim() || 'LED bar'; title.textContent = record.name; save(); ctx.changed(); });
    const listId = `rooms-${record.id}`;
    const roomIn = h('input.field', { type: 'text', value: record.room || DEFAULT_ROOM, attrs: { list: listId, autocomplete: 'off', 'aria-label': 'Room' } });
    roomIn.addEventListener('change', () => { record.room = roomIn.value.trim() || DEFAULT_ROOM; save(); ctx.changed(); });
    const idle = h('select.field', { attrs: { 'aria-label': 'Disconnect when idle' }, onchange: e => { s.idleDisconnectMin = Number(e.target.value); save(); ctx.changed(); } },
      [[0, 'Never'], [2, 'After 2 minutes'], [5, 'After 5 minutes'], [10, 'After 10 minutes'], [30, 'After 30 minutes']]
        .map(([v, l]) => h('option', { value: v, selected: Number(s.idleDisconnectMin) === v }, l)));

    const fpsSel = h('select.field', { attrs: { 'aria-label': 'Live scene frame rate' }, onchange: e => { s.liveFps = Number(e.target.value); save(); driver.restartStream?.(); } },
      [[10, '10 per second — smoothest on this bar (default)'], [12, '12 per second'], [16, '16 per second — may skip frames']]
        .map(([v, l]) => h('option', { value: v, selected: Number(s.liveFps || 10) === v }, l)));

    // Advanced
    const logBox = h('pre.log');
    const stateBox = h('pre.readout');
    const paintLog = () => {
      logBox.textContent = (driver.log || []).map(l => `${new Date(l.t).toLocaleTimeString()} ${l.level === 'info' ? '' : `[${l.level}] `}${l.text}`).join('\n') || 'Nothing logged yet.';
      logBox.scrollTop = logBox.scrollHeight;
    };
    const paintState = () => {
      stateBox.textContent = [
        `status    ${driver.status}`,
        `pixels    ${driver.pixels}`,
        `desired   ${JSON.stringify(driver.state)}`,
        `bar says  ${driver.barState ? JSON.stringify(driver.barState) : '—'}`,
      ].join('\n');
    };
    const probeBox = h('div.probes');
    const paintProbes = () => {
      probeBox.replaceChildren(...(s.experimental ? [
        h('p.warn-text', 'These commands are unverified on this bar. They should be harmless, but if the bar stops responding, unplug it for a few seconds.'),
        ...PROBES.map(p => h('button.btn.probe', { type: 'button', onclick: async () => {
          try { await driver.probe(p.name); toast(`Sent ${p.label}`); } catch (err) { toast(`Probe failed: ${err?.message || err}`, { kind: 'err' }); }
        } }, h('span', p.label), h('small.hint', p.what))),
      ] : []));
    };
    const strip = stripSetup();
    const extrasBox = h('pre.readout', 'Not read yet.');
    const readExtras = async () => {
      extrasBox.textContent = 'Reading…';
      try {
        const x = await driver.readExtras();
        const hx = a => (a ? a.map(b => b.toString(16).padStart(2, '0')).join(' ') : 'no reply');
        extrasBox.textContent = [
          `music      ${x.music ? JSON.stringify(x.music) : 'no reply'}`,
          `two-colour ${x.settled ? JSON.stringify(x.settled) : 'no reply'}`,
          `power-on   ${x.powerOn ? hx(x.powerOn.codes) : 'no reply'}`,
          `remote     ${hx(x.remote?.raw)}`,
          `timers     ${hx(x.timers?.raw)}`,
        ].join('\n');
      } catch (err) { extrasBox.textContent = `Failed: ${err?.message || err}`; }
    };
    const sheetOffs = [];
    for (const [ev, fn] of [['log', paintLog], ['state', paintState], ['status', paintState]]) {
      driver.addEventListener(ev, fn);
      sheetOffs.push(() => driver.removeEventListener(ev, fn));
    }
    paintLog(); paintState(); paintProbes();

    const group = (title2, ...kids) => h('section.group', h('h3.group-title', title2), h('div.group-body', ...kids));
    const sh = sheet({
      title: `${record.name} settings`,
      onClose: () => { sheetOffs.forEach(f => f()); },
      content: h('div.stack-lg',
        group('General',
          h('label.field-wrap', h('span.field-label', 'Name'), nameIn),
          h('label.field-wrap', h('span.field-label', 'Room'), roomIn, h('datalist', { id: listId }, rooms().map(r => h('option', { value: r })))),
          toggle({ label: 'LED 1 on the right', hint: 'Turn on if the controller end of the bar is on your right. Previews and the painter follow this.', checked: s.flip, onChange: v => {
            s.flip = v; save(); renderer.flip = v; paintEnds(); showPanel(); paintDevice(); paintFavs(); paintRecent();
          } })),
        group('Connection',
          h('label.field-wrap', h('span.field-label', 'Disconnect when idle'), idle, h('small.hint', 'Frees the bar so a flatmate’s phone can connect.')),
          h('label.field-wrap', h('span.field-label', 'Live scene updates'), fpsSel, h('small.hint', 'The bar only shows about 10 updates a second; sending more makes it skip frames, which looks jumpy.')),
          h('div.btn-row',
            h('button.btn', { type: 'button', onclick: needConn(async () => { const d = await driver.syncClock(); toast(`Bar clock set to ${d.toLocaleTimeString()}`); }) }, icon('clock', { size: 18 }), 'Sync clock'),
            h('button.btn', { type: 'button', onclick: () => { sh.close(); ctx.navigate('#/settings'); } }, icon('share', { size: 18 }), 'Share with flatmates'),
            driver.status === 'connected' ? h('button.btn', { type: 'button', onclick: () => { driver.disconnect(); sh.close(); } }, 'Disconnect') : null)),
        group('Schedule', scheduleCard({ driver })),
        group('Hardware', strip.el,
          h('details.advanced',
            h('summary', 'Advanced'),
            h('div.stack',
              h('h3', 'Bar state'), stateBox,
              h('div.log-head', h('h3', 'Other bar settings'), h('button.btn.btn-small', { type: 'button', onclick: readExtras }, 'Read')),
              h('p.hint', 'Power-on behaviour and remote pairing are read-only here: their byte layouts aren’t fully known yet. Timers are raw here; edit them under Schedule.'),
              extrasBox,
              h('div.log-head', h('h3', 'Log'), h('button.btn.btn-small', { type: 'button', onclick: () => copyText(logBox.textContent) }, icon('copy', { size: 16 }), 'Copy')),
              logBox,
              toggle({ label: 'Experimental commands', hint: 'Show probe buttons for unverified commands.', checked: s.experimental, onChange: v => { s.experimental = v; save(); paintProbes(); } }),
              probeBox))),
        h('button.btn.btn-danger.wide', { type: 'button', onclick: async () => {
          sh.close();
          if (await confirmSheet({ title: `Forget ${record.name}?`, text: 'It will be removed from this device along with its favourites. Saved scenes stay.', ok: 'Forget', danger: true })) {
            ctx.forget(record.id);
            ctx.navigate('#/');
          }
        } }, 'Forget device')),
    });
  }

  /* ---------- live preview loop ---------- */
  let raf = 0, srcKey = '', src = null, buf = null, lastNow = 0;
  function frame(ts) {
    const st = driver.state || {};
    const count = n();
    // Nothing known on the bar yet (fresh record, or adopted from a mode we can't read back, e.g.
    // zones): while painting, preview the paint so the stage isn't black.
    const painting = tab === 'custom' && draft.customTab === 'paint';
    const mode = st.mode || (painting ? draft.pixels : null);
    const k = modeKey(mode) + count;
    if (k !== srcKey) { srcKey = k; src = mode ? makeSource(mode, { n: count, audio }) : null; buf = new Float32Array(count * 3); }
    const t = reduceMotion.matches ? 1.3 : ts / 1000;
    if (mode?.kind === 'screen') { if (screenPreview.buf?.length === buf.length) buf.set(screenPreview.buf); else buf.fill(0); }
    else if (src) src(t, buf); else buf.fill(0);
    const g = st.on || (!st.mode && painting) ? (st.brightness ?? 100) / 100 : 0;
    if (g !== 1) for (let i = 0; i < buf.length; i++) buf[i] *= g;
    renderer.draw(buf);
    if (nowThumb && nowThumb.isConnected && ts - lastNow > 100) { lastNow = ts; drawThumb(nowThumb, buf, flip()); }
    raf = requestAnimationFrame(frame);
  }

  /* ---------- wiring ---------- */
  on(driver, 'state', () => { syncDraftFromState(); updateHeader(); paintNow(); markChips(); panel?.sync?.(); syncDayTimers(); });
  on(driver, 'status', () => syncDayTimers());
  on(driver, 'status', updateHeader);

  /* Day cycle → the bar's own timers, so the day carries on with the app closed. */
  let dayBusy = false, dayAgain = false;
  async function syncDayTimers() {
    const m = driver.state?.mode;
    if (!driver.connected || m?.kind !== 'scene' || m.id !== 'daycycle' || !driver.state.on) return;
    if (dayBusy) { dayAgain = true; return; }
    dayBusy = true;
    try {
      const want = resolveParams('daycycle', m.params).onbar !== false;
      const r = want ? await ensureDayCycleTimers(driver) : await clearDayCycleTimers(driver);
      if (r === 'written') { save(); toast('Day cycle saved on the bar: it keeps going with the app closed'); }
      if (r === 'cleared') { save(); toast('Day cycle removed from the bar’s schedule'); }
    } catch (err) { toast(`Couldn’t save the day cycle on the bar: ${err.message}`, { kind: 'err' }); }
    finally { dayBusy = false; if (dayAgain) { dayAgain = false; syncDayTimers(); } }
  }
  on(driver, 'barstate', paintDevice);
  on(ctx.app, 'change', updateHeader);
  // Measured names / clips arrive after first paint: rebuild what shows them.
  on(catalogEvents, 'ready', () => { srcKey = ''; showPanel(); paintNow(true); paintFavs(); paintRecent(); });

  updateHeader();
  showPanel();
  paintNow();
  paintFavs();
  paintRecent();
  raf = requestAnimationFrame(frame);

  return {
    el,
    destroy() {
      cancelAnimationFrame(raf);
      clearTimeout(recentTimer);
      panel?.destroy?.();
      offs.forEach(f => f());
    },
  };
}

/* ---------- helpers ---------- */
/** A representative still of any mode, for chips and thumbnails. */
function stillFrame(mode, n = 73) {
  const out = new Float32Array(n * 3);
  try { makeSource(mode, { n })(1.3, out); } catch { /* leave dark */ }
  return out;
}

function colourName({ h, s }) {
  if (s < 8) return 'White';
  const names = [[15, 'Red'], [35, 'Orange'], [50, 'Amber'], [70, 'Yellow'], [150, 'Green'], [185, 'Teal'], [210, 'Cyan'], [255, 'Blue'], [285, 'Violet'], [320, 'Magenta'], [345, 'Pink'], [360, 'Red']];
  const base = names.find(([lim]) => h < lim)?.[1] || 'Colour';
  return s < 60 ? `Soft ${base.toLowerCase()}` : base;
}
