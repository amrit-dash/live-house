// Small DOM helpers shared by every screen. No framework: h() builds elements,
// the rest are tiny widgets that return a real element plus a set() method.

/** h('button.chip#id', { onclick, attrs, style, dataset }, ...children) */
export function h(sel, props = {}, ...kids) {
  if (props == null || typeof props !== 'object' || props instanceof Node || Array.isArray(props)) {
    kids.unshift(props);
    props = {};
  }
  const [, tag = 'div', rest = ''] = sel.match(/^([a-z0-9-]*)(.*)$/i);
  const el = document.createElement(tag || 'div');
  for (const part of rest.match(/[.#][^.#]+/g) || []) {
    if (part[0] === '.') el.classList.add(part.slice(1));
    else el.id = part.slice(1);
  }
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className += (el.className ? ' ' : '') + v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'attrs') for (const [a, av] of Object.entries(v)) { if (av != null && av !== false) el.setAttribute(a, av === true ? '' : av); }
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, kids);
  return el;
}

function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const clear = el => { el.replaceChildren(); return el; };
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/* ---------- icons (inline SVG, 24px grid, 1.75 stroke) ---------- */
const ICONS = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  power: '<path d="M12 3v8"/><path d="M6.3 7.3a8 8 0 1 0 11.4 0"/>',
  home: '<path d="M4 10.5L12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6h-4v6H5a1 1 0 0 1-1-1z"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  bar: '<rect x="3" y="10" width="18" height="4" rx="2"/>',
  tv: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/>',
  plug: '<path d="M9 3v5M15 3v5"/><path d="M6 8h12v3a6 6 0 0 1-12 0z"/><path d="M12 17v4"/>',
  spray: '<rect x="7" y="9" width="10" height="12" rx="2"/><path d="M9 9V6h6v3"/><path d="M15 4h2M18 2.5l1 .5M18 5.5l1-.5"/>',
  up: '<path d="M6 15l6-6 6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6"/><path d="M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13M9 7V4h6v3"/>',
  swap: '<path d="M7 7h12l-3-3M17 17H5l3 3"/>',
  share: '<path d="M12 15V4M8 8l4-4 4 4"/><path d="M5 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  scenes: '<rect x="3" y="4" width="8" height="7" rx="2"/><rect x="13" y="4" width="8" height="7" rx="2"/><rect x="3" y="13" width="8" height="7" rx="2"/><rect x="13" y="13" width="8" height="7" rx="2"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.6-.8 1.3-1.7-.4-1 .2-2.3 1.4-2.3H17a4 4 0 0 0 4-4c0-5.5-4-10-9-10z"/><circle cx="7.5" cy="11" r="1.2"/><circle cx="10" cy="7" r="1.2"/><circle cx="14.5" cy="7" r="1.2"/>',
  sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z"/>',
  music: '<path d="M9 18V5l11-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  brush: '<path d="M14.5 4.5l5 5L11 18l-5-5z"/><path d="M6 13l-2.2 2.2a2.6 2.6 0 0 0 0 3.6l.4.4a2.6 2.6 0 0 0 3.6 0L10 17"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5M4 4v3.5h3.5"/><path d="M4 13a8 8 0 0 0 14.6 4.5M20 20v-3.5h-3.5"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 8v.01"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4"/><path d="M12 8v4.5l3 1.5"/>',
  play: '<path d="M8 5.5v13l10-6.5z"/>',
  bluetooth: '<path d="M7 7l10 10-5 4V3l5 4L7 17"/>',
};
export function icon(name, { size = 20, filled = false } = {}) {
  const span = document.createElement('span');
  span.className = 'icon';
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
  return span;
}

/** Icon-only button with an accessible label. */
export function iconButton(name, label, onclick, cls = '') {
  return h('button.icon-btn', { type: 'button', class: cls || null, onclick, attrs: { 'aria-label': label, title: label } }, icon(name));
}

/* ---------- slider ---------- */
/** Range input with label + value readout. Fill is drawn with --pct so the track shows the level. */
export function slider({ label, min = 0, max = 100, step = 1, value = 50, format = v => String(v), onInput, onChange, cls = '' }) {
  const out = h('output.slider-value', { text: format(value) });
  const input = h('input', { type: 'range', min, max, step, value, attrs: { 'aria-label': label } });
  const paint = () => {
    const pct = ((input.valueAsNumber - min) / (max - min)) * 100;
    input.style.setProperty('--pct', `${pct}%`);
    out.textContent = format(input.valueAsNumber);
  };
  input.addEventListener('input', () => { paint(); onInput?.(input.valueAsNumber); });
  input.addEventListener('change', () => onChange?.(input.valueAsNumber));
  const el = h('label.slider', { class: cls || null },
    label ? h('span.slider-head', h('span.slider-label', label), out) : null,
    input);
  paint();
  el.input = input;
  el.set = v => { if (document.activeElement === input && input.matches(':active')) return; input.value = v; paint(); };
  return el;
}

/* ---------- segmented control ---------- */
export function segmented(options, value, onChange, { label = '', cls = '' } = {}) {
  const el = h('div.segmented', { class: cls || null, attrs: { role: 'tablist', 'aria-label': label } });
  const btns = options.map(o => h('button.seg', {
    type: 'button',
    attrs: { role: 'tab', 'aria-selected': String(o.id === value) },
    onclick: () => { el.set(o.id); onChange(o.id); },
  }, o.label));
  el.append(...btns);
  el.set = v => btns.forEach((b, i) => b.setAttribute('aria-selected', String(options[i].id === v)));
  return el;
}

/* ---------- power button ---------- */
export function powerButton(on, onToggle, { label = 'Power', small = false } = {}) {
  const b = h('button.power', { type: 'button', class: small ? 'power-sm' : null, onclick: () => onToggle(!b.on), attrs: { 'aria-label': label } }, icon('power', { size: small ? 18 : 22 }));
  b.set = v => { b.on = !!v; b.setAttribute('aria-pressed', String(!!v)); };
  b.set(on);
  return b;
}

/* ---------- toggle switch ---------- */
export function toggle({ label, checked, onChange, hint }) {
  const input = h('input', { type: 'checkbox', checked: !!checked, attrs: { role: 'switch' }, onchange: e => onChange(e.target.checked) });
  return h('label.row.toggle-row', h('span.row-text', h('span', label), hint ? h('small.hint', hint) : null), h('span.switch', input, h('span.switch-ui')));
}

/* ---------- hue / saturation pad ---------- */
/** 2-D picker: x = hue 0-360, y = saturation (top 100 → bottom 0). onInput({h, s}) while dragging. */
export function hsPad({ h: hue = 0, s: sat = 100, onInput, label = 'Hue and saturation' }) {
  const canvas = h('canvas.hs-canvas', { attrs: { 'aria-hidden': 'true' } });
  const knob = h('span.hs-knob');
  const el = h('div.hs-pad', { tabIndex: 0, attrs: { role: 'slider', 'aria-label': label } }, canvas, knob);
  let cur = { h: hue, s: sat };
  const draw = () => {
    const r = el.getBoundingClientRect();
    const dpr = Math.min(2, devicePixelRatio || 1), w = Math.max(1, Math.round(r.width * dpr)), ht = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width === w && canvas.height === ht) return;
    canvas.width = w; canvas.height = ht;
    const c = canvas.getContext('2d');
    const gx = c.createLinearGradient(0, 0, w, 0);
    for (let i = 0; i <= 6; i++) gx.addColorStop(i / 6, `hsl(${i * 60} 100% 50%)`);
    c.fillStyle = gx; c.fillRect(0, 0, w, ht);
    const gy = c.createLinearGradient(0, 0, 0, ht);
    gy.addColorStop(0, 'rgba(255,255,255,0)'); gy.addColorStop(1, 'rgba(255,255,255,1)');
    c.fillStyle = gy; c.fillRect(0, 0, w, ht);
  };
  const paint = () => {
    knob.style.left = `${(cur.h / 360) * 100}%`;
    knob.style.top = `${(1 - cur.s / 100) * 100}%`;
    knob.style.setProperty('--c', rgbHex(hsvRgb(cur.h, cur.s)));
    el.setAttribute('aria-valuetext', `Hue ${Math.round(cur.h)}°, saturation ${Math.round(cur.s)}%`);
  };
  const fromEvent = e => {
    const r = el.getBoundingClientRect();
    cur = { h: Math.round(clamp((e.clientX - r.left) / r.width, 0, 1) * 359), s: Math.round((1 - clamp((e.clientY - r.top) / r.height, 0, 1)) * 100) };
    paint(); onInput?.(cur);
  };
  el.addEventListener('pointerdown', e => { e.preventDefault(); el.focus({ preventScroll: true }); el.setPointerCapture(e.pointerId); fromEvent(e); });
  el.addEventListener('pointermove', e => { if (el.hasPointerCapture(e.pointerId)) fromEvent(e); });
  el.addEventListener('keydown', e => {
    const step = e.shiftKey ? 10 : 2;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
    if (!d) return;
    e.preventDefault();
    cur = { h: (cur.h + d[0] + 360) % 360, s: clamp(cur.s + d[1], 0, 100) };
    paint(); onInput?.(cur);
  });
  new ResizeObserver(draw).observe(el);
  paint();
  el.set = (v) => { cur = { h: v.h, s: v.s }; paint(); };
  return el;
}

/* ---------- colour button + picker sheet ---------- */
// Our own picker (no <input type=color>: it is unreliable inside app web views).
export const PALETTE = [
  [255, 147, 41], [255, 255, 255], [255, 0, 0], [255, 70, 0], [255, 150, 0], [255, 230, 0],
  [120, 255, 0], [0, 255, 0], [0, 255, 140], [0, 220, 255], [0, 90, 255], [0, 0, 255],
  [120, 0, 255], [200, 0, 255], [255, 0, 200], [255, 0, 90], [255, 120, 150], [0, 0, 0],
];
export function rgbHsv([r, g, b]) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let hh = 0;
  if (d) {
    if (max === r) hh = ((g - b) / d) % 6; else if (max === g) hh = (b - r) / d + 2; else hh = (r - g) / d + 4;
    hh = (hh * 60 + 360) % 360;
  }
  return { h: Math.round(hh), s: max ? Math.round((d / max) * 100) : 0, v: Math.round((max / 255) * 100) };
}

/** Opens a picker sheet. onInput(rgb) fires live; resolves the final rgb (or null if cancelled). */
export function pickColour({ title = 'Colour', value = [255, 255, 255], onInput, allowDim = true }) {
  return new Promise(resolve => {
    const start = [...value];
    let hsv = rgbHsv(value);
    if (hsv.v === 0) hsv = { h: hsv.h, s: hsv.s, v: allowDim ? 0 : 100 };
    let done = false;
    const preview = h('span.pick-preview');
    const hexIn = h('input.field.hex-field', { type: 'text', value: rgbHex(value), attrs: { 'aria-label': 'Hex colour', spellcheck: 'false', autocomplete: 'off', inputmode: 'text', maxlength: 7 } });
    const current = () => hsvRgb(hsv.h, hsv.s, hsv.v);
    const emit = (fromHex = false) => {
      const rgb = current();
      preview.style.setProperty('--c', rgbHex(rgb));
      if (!fromHex) hexIn.value = rgbHex(rgb);
      onInput?.(rgb);
    };
    const pad = hsPad({ h: hsv.h, s: hsv.s, onInput: v => { hsv = { ...hsv, ...v, v: hsv.v || 100 }; val.set(hsv.v); emit(); } });
    const val = slider({ label: 'Level', min: 0, max: 100, value: hsv.v, format: v => `${v}%`, cls: 'slider-level', onInput: v => { hsv.v = v; emit(); } });
    hexIn.addEventListener('input', () => {
      const m = hexIn.value.trim().match(/^#?([0-9a-f]{6})$/i);
      if (!m) return;
      hsv = rgbHsv(hexRgb('#' + m[1])); pad.set(hsv); val.set(hsv.v); emit(true);
    });
    const sw = h('div.pick-swatches', PALETTE.map(c => h('button.swatch-btn', {
      type: 'button', style: { '--c': rgbHex(c) }, attrs: { 'aria-label': rgbHex(c) },
      onclick: () => { hsv = rgbHsv(c); pad.set(hsv); val.set(hsv.v); emit(); },
    })));
    const s = sheet({
      title,
      onClose: () => { if (!done) { onInput?.(start); resolve(null); } },
      content: h('div.stack.picker', h('div.pick-top', preview, hexIn), pad, allowDim ? val : null, sw),
      actions: [
        h('button.btn', { type: 'button', onclick: () => s.close() }, 'Cancel'),
        h('button.btn.btn-primary', { type: 'button', onclick: () => { done = true; resolve(current()); s.close(); } }, 'Done'),
      ],
    });
    emit();
  });
}

/** Button that shows a colour and opens the picker. onChange(rgb, final) fires live and on Done. */
export function colourButton({ label, value, onChange, allowDim = true, cls = '' }) {
  let cur = [...value];
  const sw = h('span.cb-swatch');
  const txt = h('span.cb-label', label);
  const b = h('button.colour-btn', { type: 'button', class: cls || null, attrs: { 'aria-label': `${label}: choose colour` } }, sw, txt);
  const paint = () => { sw.style.setProperty('--c', rgbHex(cur)); b.title = `${label} ${rgbHex(cur)}`; };
  b.addEventListener('click', async () => {
    const res = await pickColour({ title: label, value: cur, allowDim, onInput: rgb => { cur = rgb; paint(); onChange?.(rgb, false); } });
    if (res) { cur = res; paint(); onChange?.(res, true); }
  });
  b.set = v => { cur = [...v]; paint(); };
  b.get = () => [...cur];
  paint();
  return b;
}

/* ---------- chips ---------- */
export function chip(text, { onclick, pressed, cls = '' } = {}) {
  return h('button.chip', { type: 'button', class: cls || null, onclick, attrs: { 'aria-pressed': pressed == null ? null : String(!!pressed) } }, text);
}

/* ---------- sheet (bottom sheet on phones, centred dialog on desktop) ---------- */
export function sheet({ title, content, onClose, actions = [] }) {
  const dlg = h('dialog.sheet', { attrs: { 'aria-label': title } });
  const close = () => { if (dlg.open) dlg.close(); };
  dlg.append(h('div.sheet-inner',
    h('header.sheet-head', h('h2', title), iconButton('close', 'Close', close)),
    h('div.sheet-body', content),
    actions.length ? h('footer.sheet-actions', actions) : null));
  dlg.addEventListener('click', e => { if (e.target === dlg) close(); }); // backdrop
  dlg.addEventListener('close', () => { onClose?.(); dlg.remove(); });
  document.body.append(dlg);
  dlg.showModal();
  return { el: dlg, close };
}

/** Promise-based confirm built on sheet(). */
export function confirmSheet({ title, text, ok = 'OK', danger = false }) {
  return new Promise(resolve => {
    let result = false;
    const s = sheet({
      title, content: h('p.sheet-text', text), onClose: () => resolve(result),
      actions: [
        h('button.btn', { type: 'button', onclick: () => s.close() }, 'Cancel'),
        h('button.btn', { type: 'button', class: danger ? 'btn-danger' : 'btn-primary', onclick: () => { result = true; s.close(); } }, ok),
      ],
    });
  });
}

/** Promise-based text prompt built on sheet(). Resolves the trimmed string or null. */
export function promptSheet({ title, label, value = '', ok = 'Save' }) {
  return new Promise(resolve => {
    let result = null;
    const input = h('input.field', { type: 'text', value, attrs: { 'aria-label': label, enterkeyhint: 'done' } });
    const done = () => { result = input.value.trim() || null; s.close(); };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); done(); } });
    const s = sheet({
      title, content: h('label.field-wrap', h('span.field-label', label), input), onClose: () => resolve(result),
      actions: [h('button.btn', { type: 'button', onclick: () => s.close() }, 'Cancel'), h('button.btn.btn-primary', { type: 'button', onclick: done }, ok)],
    });
    setTimeout(() => input.focus(), 50);
  });
}

/** Small action menu (used for ⋯ buttons). items: [{label, onclick, danger}] */
export function menuSheet(title, items) {
  const s = sheet({
    title,
    content: h('div.menu', items.map(it => h('button.menu-item', { type: 'button', class: it.danger ? 'danger' : null, onclick: () => { s.close(); it.onclick(); } }, it.label))),
  });
  return s;
}

/* ---------- toast ---------- */
let toastHost;
export function toast(text, { kind = 'info', ms = 3600 } = {}) {
  if (!toastHost) {
    toastHost = h('div.toasts', { attrs: { role: 'status', 'aria-live': 'polite' } });
    document.body.append(toastHost);
  }
  const t = h('div.toast', { class: `toast-${kind}` }, text);
  toastHost.append(t);
  requestAnimationFrame(() => t.classList.add('in'));
  setTimeout(() => { t.classList.remove('in'); setTimeout(() => t.remove(), 300); }, ms);
}

/* ---------- misc ---------- */
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied'); return true; }
  catch { toast('Copy failed — select the text and copy it by hand', { kind: 'err' }); return false; }
}

/** Returns fn that runs at most once per `ms`, always delivering the latest args (trailing). */
export function throttle(fn, ms) {
  let last = 0, timer = null, args = null;
  return (...a) => {
    args = a;
    const wait = last + ms - performance.now();
    if (wait <= 0) { last = performance.now(); fn(...args); }
    else if (!timer) timer = setTimeout(() => { timer = null; last = performance.now(); fn(...args); }, wait);
  };
}

export const rgbHex = ([r, g, b]) => '#' + [r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
export const hexRgb = hex => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
export function hsvRgb(h, s, v = 100) {
  s /= 100; v /= 100;
  const f = n => { const k = (n + h / 60) % 6; return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)))); };
  return [f(5), f(3), f(1)];
}
