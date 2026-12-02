// LED bar device screen (#/d/<id>). Loaded lazily via drivers['zengge-bar'].ui().
// export render({ record, driver, ctx }) -> { el, destroy }

import {
  h, icon, iconButton, slider, segmented, powerButton, chip, toggle, sheet, toast, menuSheet,
  confirmSheet, promptSheet, copyText, throttle, clamp, rgbHex, hexRgb, hsvRgb,
} from './components.js';
import { BarRenderer, drawThumb } from '../core/render.js';
import { makeSource } from '../drivers/zengge/preview.js';
import { EFFECTS, FAMILIES, MUSIC } from '../drivers/zengge/catalog.js';
import { SCENES } from '../drivers/zengge/scenes.js';
import { audio } from '../core/audio.js';
import { store, save, modeKey, isFavourite, toggleFavourite, addScene, removeScene, exportShare, rooms, DEFAULT_ROOM } from '../core/store.js';
import { describeMode } from './home.js';

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const TYPE = 'zengge-bar';
const TABS = [
  { id: 'scenes', label: 'Scenes' },
  { id: 'colour', label: 'Colour' },
  { id: 'effects', label: 'Effects' },
  { id: 'music', label: 'Music' },
  { id: 'custom', label: 'Custom' },
];
const SWATCHES = [
  { name: 'Warm white', h: 32, s: 45 }, { name: 'White', h: 0, s: 0 }, { name: 'Red', h: 0, s: 100 },
  { name: 'Orange', h: 24, s: 100 }, { name: 'Amber', h: 40, s: 100 }, { name: 'Yellow', h: 56, s: 100 },
  { name: 'Green', h: 120, s: 100 }, { name: 'Teal', h: 170, s: 100 }, { name: 'Cyan', h: 190, s: 100 },
  { name: 'Blue', h: 230, s: 100 }, { name: 'Violet', h: 270, s: 100 }, { name: 'Magenta', h: 300, s: 100 },
  { name: 'Pink', h: 330, s: 60 },
];
const PROBES = [
  { name: 'brightness3B01', label: 'Brightness only (3B 01)', what: 'Dims without changing the effect.' },
  { name: 'settled41', label: 'Two-colour effect (41)', what: '“Settled” effects with a background colour.' },
  { name: 'candle39', label: 'Candle flicker (39)', what: 'Built-in candle mode.' },
];
const clone = o => JSON.parse(JSON.stringify(o));

export function render({ record, driver, ctx }) {
  const offs = [];
  const on = (target, ev, fn) => { target.addEventListener(ev, fn); offs.push(() => target.removeEventListener(ev, fn)); };
  const n = () => driver.pixels || 73;

  /* ---------- per-device drafts (remember choices for modes that aren't active) ---------- */
  const draft = store.ui.drafts[record.id] = Object.assign({
    colour: { kind: 'colour', h: 32, s: 45 },
    effect: { kind: 'effect', n: 1, speed: 50 },
    music: { kind: 'music', source: 'bar', display: 'strip', pattern: 1, fg: [255, 0, 255], bg: [0, 0, 0], sensitivity: 50 },
    sceneSpeed: 50,
    pixels: { kind: 'pixels', colors: Array.from({ length: 73 }, () => [255, 140, 40]), transition: 1, speed: 50 },
    filter: 'all',
  }, store.ui.drafts[record.id]);
  draft.music.display ||= 'strip';
  const saveDraft = throttle(save, 500);
  const syncDraftFromState = () => {
    const m = driver.state?.mode;
    if (!m) return;
    if (m.kind === 'colour') draft.colour = clone(m);
    if (m.kind === 'effect') draft.effect = clone(m);
    if (m.kind === 'music') draft.music = { display: 'strip', ...clone(m) };
    if (m.kind === 'scene') draft.sceneSpeed = m.speed ?? draft.sceneSpeed;
  };
  syncDraftFromState();

  const current = () => driver.state?.mode || null;
  const isActive = m => !!current() && modeKey(current()) === modeKey(m);
  const applyNow = mode => {
    driver.apply(clone(mode));   // apply() also turns the bar on
    ctx.ensureConnected(record);
  };
  const apply = throttle(applyNow, 120);

  /* ---------- header ---------- */
  const title = h('h1.dev-name', record.name);
  const connChip = h('button.conn-chip', { type: 'button', onclick: () => ctx.connect(record, { interactive: true }) });
  const canvas = h('canvas.dev-preview', { attrs: { role: 'img', 'aria-label': 'Live preview of the bar' } });
  const renderer = new BarRenderer(canvas);
  renderer.flip = !!record.settings.flip;
  const modeText = h('span.dev-mode');
  const power = powerButton(!!driver.state?.on, v => { driver.setPower(v); ctx.ensureConnected(record); }, { label: 'Power' });
  const setB = throttle(v => driver.setBrightness(v), 80);
  const bright = slider({
    label: 'Brightness', min: 1, max: 100, value: driver.state?.brightness ?? 100, format: v => `${v}%`, cls: 'slider-main',
    onInput: v => setB(v),
  });

  const header = h('header.dev-head',
    h('div.dev-top',
      iconButton('back', 'Back to home', () => ctx.navigate('#/'), 'back-btn'),
      h('div.dev-title', title, modeText),
      connChip,
      iconButton('gear', 'Device settings', openSettings)),
    h('div.dev-stage', canvas, h('span.preview-note', 'Preview · approximate')),
    h('div.dev-controls', power, bright));

  const updateHeader = () => {
    const st = driver.state || {};
    const info = ctx.connInfo(record);
    connChip.textContent = info.text;
    connChip.dataset.tone = info.tone;
    modeText.textContent = st.on ? describeMode(st.mode) : 'Off';
    power.set(st.on);
    bright.set(st.brightness ?? 100);
    el.dataset.on = String(!!st.on);
  };

  /* ---------- tabs ---------- */
  let tab = store.ui.tabs[record.id] || (current()?.kind === 'music' ? 'music' : current()?.kind === 'effect' ? 'effects' : current()?.kind === 'colour' ? 'colour' : current()?.kind === 'pixels' ? 'custom' : 'scenes');
  const panelHost = h('section.panel', { attrs: { role: 'tabpanel' } });
  let panel = null;
  const seg = segmented(TABS, tab, id => { tab = id; store.ui.tabs[record.id] = id; save(); showPanel(); }, { label: 'Controls', cls: 'dev-tabs' });

  function showPanel() {
    panel?.destroy?.();
    const make = { scenes: scenesPanel, colour: colourPanel, effects: effectsPanel, music: musicPanel, custom: customPanel }[tab];
    panel = make();
    panelHost.replaceChildren(panel.el);
  }

  const el = h('div.screen.device', header, h('div.dev-tabs-wrap', seg), panelHost);

  /* ---------- star button ---------- */
  function starButton(getMode, name) {
    const b = h('button.star', { type: 'button', onclick: e => {
      e.stopPropagation();
      const now = toggleFavourite(record.id, getMode(), typeof name === 'function' ? name() : name);
      paint();
      toast(now ? 'Added to favourites' : 'Removed from favourites');
    } });
    const paint = () => {
      const f = isFavourite(record.id, getMode());
      b.replaceChildren(icon('star', { size: 18, filled: f }));
      b.setAttribute('aria-pressed', String(f));
      b.setAttribute('aria-label', f ? 'Remove favourite' : 'Add to favourites');
    };
    paint();
    b.paint = paint;
    return b;
  }

  /* ================= Scenes ================= */
  function scenesPanel() {
    const cards = [];
    const speed = slider({
      label: 'Scene speed', min: 1, max: 100, value: draft.sceneSpeed,
      onInput: v => {
        draft.sceneSpeed = v; saveDraft();
        if (current()?.kind === 'scene') apply({ ...current(), speed: v });
      },
    });
    const speedWrap = h('div.panel-controls', speed);
    const grid = h('div.scene-grid', SCENES.map(s => {
      const mode = () => ({ kind: 'scene', id: s.id, speed: draft.sceneSpeed });
      const card = h('div.scene-card',
        h('button.scene-main', { type: 'button', onclick: () => applyNow(mode()) },
          h('span.swatch', { style: { background: swatchBg(s.swatch) } }),
          h('span.scene-name', s.name),
          s.blurb ? h('span.scene-blurb', s.blurb) : null),
        starButton(mode, s.name));
      cards.push({ card, match: m => m?.kind === 'scene' && m.id === s.id });
      return card;
    }));

    const saved = store.scenes.filter(s => s.deviceType === TYPE);
    const savedList = h('div.saved-grid', saved.map(s => {
      const thumb = h('canvas.saved-thumb', { attrs: { 'aria-hidden': 'true' } });
      requestAnimationFrame(() => drawThumb(thumb, pixelsFrame(s.mode.colors), !!record.settings.flip));
      const card = h('div.scene-card.saved-card',
        h('button.scene-main', { type: 'button', onclick: () => applyNow(s.mode) }, thumb, h('span.scene-name', s.name)),
        starButton(() => s.mode, s.name),
        iconButton('more', `More for ${s.name}`, () => menuSheet(s.name, [
          { label: 'Rename', onclick: async () => {
            const name = await promptSheet({ title: 'Rename scene', label: 'Name', value: s.name });
            if (name) { s.name = name; for (const f of store.favourites) if (modeKey(f.mode) === modeKey(s.mode)) f.name = name; save(); showPanel(); }
          } },
          { label: 'Edit in Custom', onclick: () => { draft.pixels = clone(s.mode); save(); seg.set('custom'); tab = 'custom'; showPanel(); } },
          { label: 'Copy share link', onclick: () => copyText(exportShare({ household: store.household, scenes: [s] })) },
          { label: 'Delete', danger: true, onclick: async () => {
            if (await confirmSheet({ title: 'Delete scene?', text: `“${s.name}” will be removed from this phone.`, ok: 'Delete', danger: true })) { removeScene(s.id); showPanel(); }
          } },
        ]), 'more-btn'));
      cards.push({ card, match: m => m && modeKey(m) === modeKey(s.mode) });
      return card;
    }));

    const sync = () => {
      const m = current();
      speedWrap.hidden = m?.kind !== 'scene';
      if (m?.kind === 'scene') speed.set(m.speed ?? draft.sceneSpeed);
      for (const c of cards) c.card.setAttribute('data-active', String(!!c.match(m)));
    };
    sync();
    return {
      el: h('div.stack',
        speedWrap,
        grid,
        h('h2.section-title', 'Saved scenes'),
        saved.length ? savedList : h('p.empty-note', 'Paint something in Custom and tap “Save as scene”.')),
      sync,
    };
  }

  /* ================= Colour ================= */
  function colourPanel() {
    const c = draft.colour;
    const big = h('div.colour-big');
    const hue = slider({ label: 'Hue', min: 0, max: 359, value: c.h, format: v => `${v}°`, cls: 'slider-hue', onInput: v => set({ h: v }) });
    const sat = slider({ label: 'Saturation', min: 0, max: 100, value: c.s, format: v => `${v}%`, cls: 'slider-sat', onInput: v => set({ s: v }) });
    const star = starButton(() => draft.colour, () => colourName(draft.colour));
    const swatches = h('div.swatches', SWATCHES.map(sw => h('button.swatch-btn', {
      type: 'button', style: { '--c': rgbHex(hsvRgb(sw.h, sw.s)) }, attrs: { 'aria-label': sw.name, title: sw.name },
      onclick: () => { hue.set(sw.h); sat.set(sw.s); set({ h: sw.h, s: sw.s }, true); },
    })));
    function set(patch, now = false) {
      Object.assign(c, patch);
      saveDraft();
      paint();
      star.paint();
      (now ? applyNow : apply)(c);
    }
    function paint() {
      big.style.setProperty('--c', rgbHex(hsvRgb(c.h, c.s)));
      sat.input.style.setProperty('--hue-c', rgbHex(hsvRgb(c.h, 100)));
    }
    paint();
    const sync = () => {
      const m = current();
      if (m?.kind === 'colour' && modeKey(m) !== modeKey(c)) { Object.assign(c, m); hue.set(c.h); sat.set(c.s); paint(); star.paint(); }
    };
    return {
      el: h('div.stack',
        h('div.colour-head', big, h('div.colour-actions', h('button.btn', { type: 'button', onclick: () => applyNow(c) }, 'Use this colour'), star)),
        hue, sat,
        h('h2.section-title', 'Swatches'),
        swatches),
      sync,
    };
  }

  /* ================= Effects ================= */
  function effectsPanel() {
    const e = draft.effect;
    const tiles = [];
    const visible = new Set();
    const famIds = Object.keys(FAMILIES);
    const chips = h('div.chip-row', { attrs: { role: 'toolbar', 'aria-label': 'Filter effects' } });
    const grid = h('div.fx-grid');
    const speed = slider({
      label: 'Effect speed', min: 1, max: 100, value: e.speed,
      onInput: v => {
        e.speed = v; saveDraft();
        for (const t of tiles) t.src = null;
        if (current()?.kind === 'effect') apply({ ...current(), speed: v });
      },
    });

    const io = new IntersectionObserver(entries => {
      for (const en of entries) {
        const t = en.target._fx;
        if (en.isIntersecting) visible.add(t); else visible.delete(t);
      }
    }, { rootMargin: '80px' });

    function buildChips() {
      const opts = [{ id: 'all', label: 'All' }, { id: 'fav', label: 'Favourites' }, ...famIds.map(id => ({ id, label: FAMILIES[id].label }))];
      chips.replaceChildren(...opts.map(o => chip(o.label, { pressed: draft.filter === o.id, onclick: () => { draft.filter = o.id; saveDraft(); buildChips(); buildGrid(); } })));
    }
    function buildGrid() {
      io.disconnect();
      visible.clear();
      tiles.length = 0;
      const f = draft.filter;
      const list = EFFECTS.filter(fx => f === 'all' ? true : f === 'fav' ? store.favourites.some(x => x.deviceId === record.id && x.mode.kind === 'effect' && x.mode.n === fx.n) : fx.family === f);
      grid.replaceChildren(...list.map(fx => {
        const mode = () => ({ kind: 'effect', n: fx.n, speed: e.speed });
        const thumb = h('canvas.fx-thumb', { attrs: { 'aria-hidden': 'true' } });
        const fam = fx.label || FAMILIES[fx.family]?.label || '';
        const wrap = h('div.fx-tile',
          h('button.fx-main', { type: 'button', title: fx.desc || fam, onclick: () => applyNow(mode()), attrs: { 'aria-label': `Effect ${fx.n === 255 ? 'cycle all' : fx.n}, ${fam}` } },
            thumb,
            h('span.fx-num', fx.n === 255 ? 'All' : `#${fx.n}`),
            h('span.fx-fam', fam)),
          starButton(mode, fx.n === 255 ? 'Cycle all effects' : `Effect #${fx.n}`));
        const t = { fx, wrap, thumb, src: null, buf: null };
        wrap._fx = t;
        tiles.push(t);
        io.observe(wrap);
        return wrap;
      }));
      if (!list.length) grid.append(h('p.empty-note', 'No favourite effects yet. Tap the star on any effect.'));
      sync();
    }

    // Thumbnails: only those on screen, ~10 fps.
    let timer = 0;
    function tick() {
      const t = reduceMotion.matches ? 1 : performance.now() / 1000;
      for (const tl of visible) {
        if (!tl.src) { tl.src = makeSource({ kind: 'effect', n: tl.fx.n, speed: e.speed }, { n: n() }); tl.buf = new Float32Array(n() * 3); }
        tl.src(t, tl.buf);
        drawThumb(tl.thumb, tl.buf, !!record.settings.flip);
      }
      timer = setTimeout(tick, reduceMotion.matches ? 1000 : 100);
    }

    const sync = () => {
      const m = current();
      if (m?.kind === 'effect') { e.n = m.n; if (m.speed !== e.speed) { e.speed = m.speed; speed.set(m.speed); for (const t of tiles) t.src = null; } }
      for (const t of tiles) t.wrap.dataset.active = String(m?.kind === 'effect' && m.n === t.fx.n);
    };
    buildChips();
    buildGrid();
    tick();
    return {
      el: h('div.stack', h('div.panel-controls', speed), chips, grid, h('p.hint', 'Previews are approximate: each effect cycles through colours on the bar.')),
      sync,
      destroy() { clearTimeout(timer); io.disconnect(); },
    };
  }

  /* ================= Music ================= */
  function musicPanel() {
    const m = draft.music;
    const body = h('div.stack');
    const micText = h('span.mic-text');
    const meterFill = h('span.meter-fill');
    const micChip = h('button.mic-chip', { type: 'button', onclick: () => audio.start() }, icon('mic', { size: 18 }), micText, h('span.meter', { attrs: { 'aria-hidden': 'true' } }, meterFill));
    const patterns = [];

    const update = (patch, now = false) => {
      Object.assign(m, patch);
      saveDraft();
      if (current()?.kind === 'music' || now) (now ? applyNow : apply)(m);
    };

    function micState() {
      const s = audio.state;
      micChip.dataset.state = s;
      micText.textContent = {
        off: 'Tap to enable mic', starting: 'Starting mic…', live: 'Listening', suspended: 'Tap to resume mic',
        blocked: 'Mic blocked — allow it in the address bar',
        unsupported: window.isSecureContext ? 'Mic not available in this browser' : 'Needs HTTPS',
      }[s] || 'Tap to enable mic';
      micChip.disabled = s === 'unsupported' || s === 'starting';
    }
    on(audio, 'state', micState);
    on(audio, 'frame', () => { meterFill.style.transform = `scaleX(${clamp(audio.level || 0, 0, 1)})`; });

    function build() {
      patterns.length = 0;
      audio.sensitivity = m.sensitivity;
      const sourceSeg = segmented([{ id: 'bar', label: 'Bar’s mic' }, { id: 'app', label: 'This phone/laptop' }], m.source, id => { update({ source: id, pattern: Math.min(m.pattern, 16) }, current()?.kind === 'music'); build(); }, { label: 'Microphone' });
      const setSeg = segmented([{ id: 'strip', label: 'Light bar' }, { id: 'screen', label: 'Light screen' }], m.display, id => { update({ display: id }, current()?.kind === 'music'); build(); }, { label: 'Pattern set' });
      const sens = slider({ label: 'Sensitivity', min: 1, max: 100, value: m.sensitivity, onInput: v => { audio.sensitivity = v; update({ sensitivity: v }); } });
      const fg = h('input.colour-input', { type: 'color', value: rgbHex(m.fg), attrs: { 'aria-label': 'Colour' }, oninput: e => update({ fg: hexRgb(e.target.value) }) });
      const bg = h('input.colour-input', { type: 'color', value: rgbHex(m.bg), attrs: { 'aria-label': 'Background' }, oninput: e => update({ bg: hexRgb(e.target.value) }) });
      // Hints come from earlier recordings: bar-mic ones were the screen set (0x27), app-mic ones the strip set (0x26).
      const list = MUSIC[m.display] || MUSIC[m.display === 'screen' ? 'bar' : 'app'] || [];
      const grid = h('div.pattern-grid', list.map(p => {
        const mode = () => ({ ...m, pattern: p.pattern });
        const wrap = h('div.pattern-tile',
          h('button.pattern-main', { type: 'button', onclick: () => update({ pattern: p.pattern }, true) },
            h('span.fx-num', `Pattern ${p.pattern}`),
            p.hint ? h('span.fx-fam', p.hint) : null),
          starButton(mode, `${m.source === 'app' ? 'Phone mic' : 'Bar mic'} · ${m.display === 'screen' ? 'screen' : 'bar'} ${p.pattern}`));
        patterns.push({ wrap, p });
        return wrap;
      }));
      body.replaceChildren(
        h('div.field-wrap', h('span.field-label', 'Microphone'), sourceSeg),
        m.source === 'app' ? h('div.mic-row', micChip, h('p.hint', 'Your phone listens and streams the level to the bar. Keep this page open.')) : h('p.hint', 'The bar listens with its own microphone.'),
        sens,
        h('div.colour-pair',
          h('label.colour-field', fg, h('span', 'Colour')),
          h('label.colour-field', bg, h('span', 'Background')),
          h('small.hint', 'Some patterns ignore colours.')),
        h('h2.section-title', 'Patterns'),
        h('div.field-wrap', h('span.field-label', 'Pattern set'), setSeg),
        grid,
        h('button.btn.btn-primary.wide', { type: 'button', onclick: () => applyNow(m) }, 'Start music mode'));
      micState();
      sync();
    }
    const sync = () => {
      const cur = current();
      for (const t of patterns) t.wrap.dataset.active = String(cur?.kind === 'music' && cur.source === m.source && (cur.display || 'strip') === m.display && cur.pattern === t.p.pattern);
    };
    build();
    return { el: body, sync };
  }

  /* ================= Custom (pixel painter) ================= */
  function customPanel() {
    const px = draft.pixels;
    const count = n();
    while (px.colors.length < count) px.colors.push([0, 0, 0]);
    px.colors.length = count;
    let sel = null;            // [a, b] inclusive, or null = whole bar
    let anchor = -1;

    const cells = px.colors.map((_, i) => h('span.px', { dataset: { i } }));
    const grid = h('div.px-grid', { attrs: { 'aria-label': 'LEDs. Drag to select.', role: 'group' } }, cells);
    grid.style.direction = record.settings.flip ? 'rtl' : 'ltr';
    const selText = h('span.sel-text');
    const colA = h('input.colour-input', { type: 'color', value: '#ff8c28', attrs: { 'aria-label': 'Colour' } });
    const colB = h('input.colour-input', { type: 'color', value: '#2848ff', attrs: { 'aria-label': 'Second colour (gradient)' } });

    const sendLive = throttle(() => applyNow(px), 150);
    const changedPx = () => { paintCells(); saveDraft(); sendLive(); };

    function paintCells() {
      const [a, b] = sel || [-1, -1];
      cells.forEach((c, i) => {
        c.style.setProperty('--c', rgbHex(px.colors[i]));
        c.classList.toggle('sel', i >= a && i <= b);
      });
      selText.textContent = sel ? `LEDs ${sel[0] + 1}–${sel[1] + 1} selected` : 'Whole bar';
    }
    const range = () => { const [a, b] = sel || [0, count - 1]; return Array.from({ length: b - a + 1 }, (_, k) => a + k); };

    const idxAt = e => {
      const t = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.px');
      return t && grid.contains(t) ? Number(t.dataset.i) : -1;
    };
    grid.addEventListener('pointerdown', e => {
      const i = idxAt(e);
      if (i < 0) return;
      e.preventDefault();
      grid.setPointerCapture(e.pointerId);
      anchor = i;
      sel = [i, i];
      paintCells();
    });
    grid.addEventListener('pointermove', e => {
      if (anchor < 0) return;
      const i = idxAt(e);
      if (i < 0) return;
      sel = [Math.min(anchor, i), Math.max(anchor, i)];
      paintCells();
    });
    const end = () => { anchor = -1; };
    grid.addEventListener('pointerup', end);
    grid.addEventListener('pointercancel', end);

    const fill = () => { const c = hexRgb(colA.value); for (const i of range()) px.colors[i] = [...c]; changedPx(); };
    const gradient = () => {
      const a = hexRgb(colA.value), b = hexRgb(colB.value), r = range(), L = Math.max(1, r.length - 1);
      r.forEach((i, k) => { const t = k / L; px.colors[i] = a.map((v, j) => Math.round(v + (b[j] - v) * t)); });
      changedPx();
    };
    const rainbow = () => { const r = range(); r.forEach((i, k) => { px.colors[i] = hsvRgb((k / r.length) * 360, 100); }); changedPx(); };
    const off = () => { for (const i of range()) px.colors[i] = [0, 0, 0]; changedPx(); };

    const motion = segmented([{ id: 1, label: 'Still' }, { id: 2, label: 'Flow' }, { id: 3, label: 'Flash' }], px.transition, id => { px.transition = id; speedWrap.hidden = id === 1; changedPx(); }, { label: 'Motion' });
    const speed = slider({ label: 'Motion speed', min: 1, max: 100, value: px.speed, onInput: v => { px.speed = v; saveDraft(); sendLive(); } });
    const speedWrap = h('div', speed);
    speedWrap.hidden = px.transition === 1;

    paintCells();
    return {
      el: h('div.stack',
        h('p.hint', 'Drag across the LEDs to select a stretch. With nothing selected, tools paint the whole bar. Changes show on the bar as you go.'),
        grid,
        h('div.sel-row', selText, h('button.btn.btn-small', { type: 'button', onclick: () => { sel = null; paintCells(); } }, 'Select whole bar')),
        h('div.paint-tools',
          h('label.colour-field', colA, h('span', 'Colour')),
          h('label.colour-field', colB, h('span', 'Second')),
          h('div.btn-row',
            h('button.btn', { type: 'button', onclick: fill }, 'Fill'),
            h('button.btn', { type: 'button', onclick: gradient }, 'Gradient'),
            h('button.btn', { type: 'button', onclick: rainbow }, 'Rainbow'),
            h('button.btn', { type: 'button', onclick: off }, 'Off'))),
        h('h2.section-title', 'Motion'),
        motion,
        speedWrap,
        h('p.hint', 'Flow moves from LED 1 towards LED 73 only.'),
        h('button.btn.btn-primary.wide', { type: 'button', onclick: async () => {
          const name = await promptSheet({ title: 'Save as scene', label: 'Name', value: `Scene ${store.scenes.filter(s => s.deviceType === TYPE).length + 1}` });
          if (!name) return;
          addScene(name, TYPE, px);
          toast(`Saved “${name}” to Scenes`);
        } }, 'Save as scene')),
      sync() {},
    };
  }

  /* ================= Settings sheet ================= */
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
    const sheetOffs = [];
    for (const [ev, fn] of [['log', paintLog], ['state', paintState], ['status', paintState]]) {
      driver.addEventListener(ev, fn);
      sheetOffs.push(() => driver.removeEventListener(ev, fn));
    }
    paintLog(); paintState(); paintProbes();

    const sh = sheet({
      title: 'Device settings',
      onClose: () => sheetOffs.forEach(f => f()),
      content: h('div.stack',
        h('label.field-wrap', h('span.field-label', 'Name'), nameIn),
        h('label.field-wrap', h('span.field-label', 'Room'), roomIn, h('datalist', { id: listId }, rooms().map(r => h('option', { value: r })))),
        toggle({ label: 'LED 1 on the right', hint: 'Turn on if the controller end of the bar is on your right.', checked: s.flip, onChange: v => {
          s.flip = v; save(); renderer.flip = v; showPanel();
        } }),
        h('label.field-wrap', h('span.field-label', 'Disconnect when idle'), idle, h('small.hint', 'Frees the bar so a flatmate’s phone can connect.')),
        h('div.btn-row',
          h('button.btn', { type: 'button', onclick: () => { sh.close(); ctx.navigate('#/settings'); } }, icon('share', { size: 18 }), 'Share with flatmates'),
          driver.status === 'connected' ? h('button.btn', { type: 'button', onclick: () => { driver.disconnect(); sh.close(); } }, 'Disconnect') : null),
        h('details.advanced',
          h('summary', 'Advanced'),
          h('div.stack',
            h('h3', 'Bar state'), stateBox,
            h('div.log-head', h('h3', 'Log'), h('button.btn.btn-small', { type: 'button', onclick: () => copyText(logBox.textContent) }, icon('copy', { size: 16 }), 'Copy')),
            logBox,
            toggle({ label: 'Experimental commands', hint: 'Show probe buttons for unverified commands.', checked: s.experimental, onChange: v => { s.experimental = v; save(); paintProbes(); } }),
            probeBox)),
        h('button.btn.btn-danger.wide', { type: 'button', onclick: async () => {
          sh.close();
          if (await confirmSheet({ title: `Forget ${record.name}?`, text: 'It will be removed from this phone along with its favourites. Saved scenes stay.', ok: 'Forget', danger: true })) {
            ctx.forget(record.id);
            ctx.navigate('#/');
          }
        } }, 'Forget device')),
    });
  }

  /* ---------- live preview loop ---------- */
  let raf = 0, srcKey = '', src = null, buf = null;
  function frame(ts) {
    const st = driver.state || {};
    const count = n();
    const k = modeKey(st.mode) + count;
    if (k !== srcKey) { srcKey = k; src = st.mode ? makeSource(st.mode, { n: count, audio }) : null; buf = new Float32Array(count * 3); }
    if (src) src(ts / 1000, buf); else buf.fill(0);
    const g = st.on ? (st.brightness ?? 100) / 100 : 0;
    if (g !== 1) for (let i = 0; i < buf.length; i++) buf[i] *= g;
    renderer.draw(buf);
    raf = requestAnimationFrame(frame);
  }

  /* ---------- wiring ---------- */
  on(driver, 'state', () => { syncDraftFromState(); updateHeader(); panel?.sync?.(); });
  on(driver, 'status', updateHeader);
  on(ctx.app, 'change', updateHeader);

  updateHeader();
  showPanel();
  raf = requestAnimationFrame(frame);

  return {
    el,
    destroy() {
      cancelAnimationFrame(raf);
      panel?.destroy?.();
      offs.forEach(f => f());
    },
  };
}

/* ---------- helpers ---------- */
function swatchBg(sw = []) {
  if (!sw.length) return 'var(--raised)';
  if (sw.length === 1) return sw[0];
  return `linear-gradient(90deg, ${sw.map((c, i) => `${c} ${Math.round((i / (sw.length - 1)) * 100)}%`).join(', ')})`;
}

function pixelsFrame(colors) {
  const out = new Float32Array(colors.length * 3);
  colors.forEach((c, i) => { out[i * 3] = srgbToLinear(c[0]); out[i * 3 + 1] = srgbToLinear(c[1]); out[i * 3 + 2] = srgbToLinear(c[2]); });
  return out;
}
// Frames are "byte/255" per spec (the LED byte is already linear PWM), so no gamma here.
function srgbToLinear(v) { return v / 255; }

function colourName({ h, s }) {
  if (s < 8) return 'White';
  const names = [[15, 'Red'], [35, 'Orange'], [50, 'Amber'], [70, 'Yellow'], [150, 'Green'], [185, 'Teal'], [210, 'Cyan'], [255, 'Blue'], [285, 'Violet'], [320, 'Magenta'], [345, 'Pink'], [360, 'Red']];
  const base = names.find(([lim]) => h < lim)?.[1] || 'Colour';
  return s < 60 ? `Soft ${base.toLowerCase()}` : base;
}
