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
// Lucide icons (https://lucide.dev, ISC licence), 24px grid, stroke icons.
const ICONS = {
  back: '<path d="m15 18-6-6 6-6" />',
  gear: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /> <circle cx="12" cy="12" r="3" />',
  power: '<path d="M12 2v10" /> <path d="M18.4 6.6a9 9 0 1 1-12.77.04" />',
  home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" /> <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />',
  sliders: '<line x1="21" x2="14" y1="4" y2="4" /> <line x1="10" x2="3" y1="4" y2="4" /> <line x1="21" x2="12" y1="12" y2="12" /> <line x1="8" x2="3" y1="12" y2="12" /> <line x1="21" x2="16" y1="20" y2="20" /> <line x1="12" x2="3" y1="20" y2="20" /> <line x1="14" x2="14" y1="2" y2="6" /> <line x1="8" x2="8" y1="10" y2="14" /> <line x1="16" x2="16" y1="18" y2="22" />',
  star: '<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z" />',
  plus: '<path d="M5 12h14" /> <path d="M12 5v14" />',
  more: '<circle cx="12" cy="12" r="1" /> <circle cx="19" cy="12" r="1" /> <circle cx="5" cy="12" r="1" />',
  close: '<path d="M18 6 6 18" /> <path d="m6 6 12 12" />',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2" /> <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />',
  mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" /> <path d="M19 10v2a7 7 0 0 1-14 0v-2" /> <line x1="12" x2="12" y1="19" y2="22" />',
  bar: '<rect width="20" height="12" x="2" y="6" rx="2" />',
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2" /> <line x1="8" x2="16" y1="21" y2="21" /> <line x1="12" x2="12" y1="17" y2="21" />',
  tv: '<rect width="20" height="15" x="2" y="7" rx="2" ry="2" /> <polyline points="17 2 12 7 7 2" />',
  plug: '<path d="M12 22v-5" /> <path d="M9 8V2" /> <path d="M15 8V2" /> <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />',
  spray: '<path d="M3 3h.01" /> <path d="M7 5h.01" /> <path d="M11 7h.01" /> <path d="M3 7h.01" /> <path d="M7 9h.01" /> <path d="M3 11h.01" /> <rect width="4" height="4" x="15" y="5" /> <path d="m19 9 2 2v10c0 .6-.4 1-1 1h-6c-.6 0-1-.4-1-1V11l2-2" /> <path d="m13 14 8-2" /> <path d="m13 19 8-2" />',
  up: '<path d="m18 15-6-6-6 6" />',
  down: '<path d="m6 9 6 6 6-6" />',
  trash: '<path d="M3 6h18" /> <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /> <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /> <line x1="10" x2="10" y1="11" y2="17" /> <line x1="14" x2="14" y1="11" y2="17" />',
  swap: '<path d="M8 3 4 7l4 4" /> <path d="M4 7h16" /> <path d="m16 21 4-4-4-4" /> <path d="M20 17H4" />',
  share: '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" /> <polyline points="16 6 12 2 8 6" /> <line x1="12" x2="12" y1="2" y2="15" />',
  search: '<circle cx="11" cy="11" r="8" /> <path d="m21 21-4.3-4.3" />',
  scenes: '<rect width="7" height="7" x="3" y="3" rx="1" /> <rect width="7" height="7" x="14" y="3" rx="1" /> <rect width="7" height="7" x="14" y="14" rx="1" /> <rect width="7" height="7" x="3" y="14" rx="1" />',
  palette: '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor" /> <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" /> <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" /> <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" /> <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />',
  sparkle: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" /> <path d="M20 3v4" /> <path d="M22 5h-4" /> <path d="M4 17v2" /> <path d="M5 18H3" />',
  music: '<path d="M9 18V5l12-2v13" /> <circle cx="6" cy="18" r="3" /> <circle cx="18" cy="16" r="3" />',
  brush: '<path d="m9.06 11.9 8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08" /> <path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z" />',
  clock: '<circle cx="12" cy="12" r="10" /> <polyline points="12 6 12 12 16 14" />',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /> <path d="M21 3v5h-5" /> <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /> <path d="M8 16H3v5" />',
  info: '<circle cx="12" cy="12" r="10" /> <path d="M12 16v-4" /> <path d="M12 8h.01" />',
  check: '<path d="M20 6 9 17l-5-5" />',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /> <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /> <path d="M3 3v5h5" /> <path d="M12 7v5l4 2" />',
  play: '<polygon points="6 3 20 12 6 21 6 3" />',
  bluetooth: '<path d="m7 7 10 10-5 5V2l5 5L7 17" />',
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
