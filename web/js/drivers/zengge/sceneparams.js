// Per-scene settings for Live scenes: one declarative schema per scene. The UI renders controls
// from it (ui/ledbar.js sceneControls), live.js generators and on-bar textures read the resolved
// values every frame / repaint, so a change applies without restarting the scene.
//
// A scene mode carries its settings as mode.params = { colors?, <key>: value, ... } (only what the
// user changed is needed; resolveParams fills in defaults). Stored with the mode, so it persists,
// goes into favourites, saved scenes and share links.
//
// Control kinds: slider { min, max, step?, unit? }, segmented { options: [{ id, label }] },
// toggle. `main: true` marks the 2-3 controls shown in the Now playing card.
// colors: default palette (2-5 [r,g,b] stops, darkest/first to brightest/last), editable;
// paletteLabels names what each stop is used for where that is fixed.

const VARIATION = { key: 'variation', label: 'Colour variation', kind: 'slider', min: 0, max: 100, def: 50, hint: 'How far each flame, wave or blob wanders across the palette' };
const DEPTH = { key: 'depth', label: 'Contrast', kind: 'slider', min: 0, max: 100, def: 50, hint: 'Low: even glow. High: deep darks, bright highlights' };
// Motion of on-bar flow scenes (live.js flowCycle): the bar's running mode, steered by the app.
const MOTION = (def, extra = []) => ({
  key: 'motion', label: 'Motion', kind: 'segmented', def, main: true,
  options: [{ id: 'random', label: 'Random' }, { id: 'sway', label: 'Sway' }, ...extra, { id: 'up', label: 'Flow to LED 73' }, { id: 'down', label: 'Flow to LED 1' }, { id: 'still', label: 'Still' }],
});
const RANDOMNESS = { key: 'randomness', label: 'Randomness', kind: 'slider', min: 0, max: 100, def: 60, hint: 'Random motion: how long and varied each run, drift, sway or pause is' };
// Travelling colour segments baked into the on-bar texture (live.js segmentsInto).
const SEGMENTS = (def, label = 'Travelling segments') => [
  { key: 'segments', label, kind: 'slider', min: 0, max: 8, def, main: true, hint: 'Patches that appear at random spots and travel their own way, passing through each other' },
  { key: 'spawn', label: 'New segments', kind: 'slider', min: 1, max: 100, def: 40, hint: 'How often a new one appears' },
  { key: 'segSpeed', label: 'Segment speed', kind: 'slider', min: 1, max: 100, def: 40 },
  { key: 'segLength', label: 'Segment length', kind: 'slider', min: 1, max: 100, def: 40 },
];
const SWAY = (def = 45) => ({ key: 'sway', label: 'Sway amount', kind: 'slider', min: 1, max: 100, def, hint: 'How far it rocks each way (Sway motion)' });
const CHANGE = (label, def) => ({ key: 'change', label, kind: 'slider', min: 4, max: 60, def, unit: 's', hint: 'How long the shapes take to morph into new ones' });

export const SCENE_PARAMS = {
  fire: {
    colors: [[20, 0, 0], [150, 0, 0], [255, 20, 0], [255, 60, 0], [255, 95, 5]],
    paletteLabels: ['Embers', 'Low flame', 'Flame', 'Hot', 'Tips'],
    controls: [
      { key: 'flames', label: 'Flames', kind: 'slider', min: 2, max: 10, def: 5, main: true },
      { key: 'size', label: 'Flame size', kind: 'slider', min: 1, max: 100, def: 50, main: true },
      { key: 'heat', label: 'Flame height', kind: 'slider', min: 1, max: 100, def: 55, hint: 'How far up the palette the tongues reach' },
      { key: 'embers', label: 'Ember glow', kind: 'slider', min: 0, max: 100, def: 40 },
      MOTION('random'), RANDOMNESS, SWAY(40), ...SEGMENTS(3, 'Wandering tongues'),
      CHANGE('Flames reshape over', 10),
      VARIATION, DEPTH,
    ],
  },
  ocean: {
    colors: [[0, 10, 40], [0, 70, 220], [0, 150, 255], [60, 210, 255]],
    paletteLabels: ['Deep', 'Water', 'Wave', 'Crest'],
    controls: [
      { key: 'waves', label: 'Waves', kind: 'slider', min: 1, max: 8, def: 4, main: true },
      { key: 'length', label: 'Wave length', kind: 'slider', min: 1, max: 100, def: 50, main: true },
      { key: 'foam', label: 'Foam', kind: 'slider', min: 0, max: 100, def: 35 },
      MOTION('random', [{ id: 'tide', label: 'Roll in and back' }]), RANDOMNESS, SWAY(60), ...SEGMENTS(2, 'Travelling crests'),
      { key: 'dir', label: 'Waves roll toward', kind: 'segmented', def: 1, options: [{ id: 0, label: 'LED 73' }, { id: 1, label: 'LED 1' }], hint: 'For Roll in and back' },
      CHANGE('Waves reshape over', 16),
      VARIATION, DEPTH,
    ],
  },
  aurora: {
    colors: [[0, 0, 20], [0, 255, 110], [0, 180, 170], [120, 0, 230]],
    paletteLabels: ['Sky', 'Curtain', 'Teal', 'Edges'],
    controls: [
      { key: 'curtains', label: 'Curtains', kind: 'slider', min: 1, max: 5, def: 2, main: true },
      { key: 'shimmer', label: 'Coloured edges', kind: 'slider', min: 0, max: 100, def: 55, main: true },
      MOTION('random'), RANDOMNESS, SWAY(70), ...SEGMENTS(2, 'Drifting glows'),
      CHANGE('Curtains reshape over', 24),
      VARIATION, DEPTH,
    ],
  },
  rainbow: {
    colors: [[255, 0, 0], [255, 200, 0], [0, 255, 40], [0, 60, 255], [230, 0, 255]],
    cyclic: true,
    controls: [
      { key: 'bands', label: 'Repeats', kind: 'slider', min: 1, max: 4, def: 1, main: true },
      MOTION('up'), RANDOMNESS, SWAY(80), ...SEGMENTS(0, 'Colour comets'), DEPTH,
    ],
  },
  lava: {
    colors: [[30, 0, 2], [255, 0, 0], [255, 50, 0], [230, 0, 105], [255, 0, 55]],
    paletteLabels: ['Glow', 'Blob', 'Blob', 'Blob', 'Blob'],
    controls: [
      { key: 'blobs', label: 'Blobs', kind: 'slider', min: 2, max: 10, def: 5, main: true },
      { key: 'size', label: 'Blob size', kind: 'slider', min: 1, max: 100, def: 50, main: true },
      MOTION('random'), RANDOMNESS, SWAY(55), ...SEGMENTS(3, 'Wandering blobs'),
      CHANGE('Blobs reshape over', 22),
      VARIATION, DEPTH,
    ],
  },
  forest: {
    colors: [[13, 20, 0], [15, 130, 0], [242, 158, 0]],
    paletteLabels: ['Shade', 'Leaves', 'Sunbeams'],
    controls: [
      { key: 'beams', label: 'Sunbeams', kind: 'slider', min: 0, max: 8, def: 4, main: true },
      { key: 'leaves', label: 'Leaf density', kind: 'slider', min: 1, max: 100, def: 50, main: true },
      MOTION('random'), RANDOMNESS, SWAY(30), ...SEGMENTS(2, 'Moving sunbeams'),
      CHANGE('Light shifts over', 20),
      VARIATION, DEPTH,
    ],
  },
  stars: {
    colors: [[0, 2, 18], [230, 230, 255], [150, 185, 255], [255, 205, 140]],
    paletteLabels: ['Night', 'Star', 'Star', 'Star'],
    controls: [
      { key: 'density', label: 'Stars', kind: 'slider', min: 1, max: 100, def: 50, main: true },
      { key: 'twinkle', label: 'Twinkle speed', kind: 'slider', min: 1, max: 100, def: 40, main: true },
      CHANGE('Stars change over', 30),
      VARIATION, DEPTH,
    ],
  },
  candle: {
    colors: [[120, 15, 0], [255, 60, 0], [255, 125, 12]],
    paletteLabels: ['Edge', 'Flame', 'Core'],
    controls: [
      { key: 'flames', label: 'Candles', kind: 'slider', min: 1, max: 6, def: 3, main: true },
      { key: 'flicker', label: 'Flicker', kind: 'slider', min: 0, max: 100, def: 45, main: true },
      { key: 'gusts', label: 'Draughts', kind: 'slider', min: 0, max: 100, def: 40, hint: 'How often a draught makes the flames dip' },
      { key: 'width', label: 'Flame width', kind: 'slider', min: 1, max: 100, def: 50 },
      { key: 'whole', label: 'Whole-bar glow', kind: 'toggle', def: false, hint: 'One colour across the bar; the bar fades between colours itself, so it is the smoothest' },
      DEPTH,
    ],
  },
  storm: {
    colors: [[0, 13, 31], [0, 30, 100], [217, 230, 255]],
    paletteLabels: ['Clouds', 'Cloud light', 'Lightning'],
    controls: [
      { key: 'lightning', label: 'Lightning', kind: 'slider', min: 0, max: 100, def: 50, main: true, hint: 'How often it strikes' },
      { key: 'strength', label: 'Flash strength', kind: 'slider', min: 1, max: 100, def: 80, main: true },
      { key: 'clouds', label: 'Cloud movement', kind: 'slider', min: 0, max: 100, def: 50 },
      { key: 'whole', label: 'Whole-bar glow', kind: 'toggle', def: false, hint: 'One colour across the bar; the bar fades between colours itself, so it is the smoothest' },
      DEPTH,
    ],
  },
  rain: {
    colors: [[0, 13, 28], [0, 128, 255], [77, 166, 255]],
    paletteLabels: ['Sky', 'Drops', 'Splash'],
    controls: [
      { key: 'drops', label: 'Rain', kind: 'slider', min: 1, max: 100, def: 50, main: true, hint: 'Drops per second' },
      { key: 'length', label: 'Drop length', kind: 'slider', min: 1, max: 100, def: 50, main: true },
      VARIATION, DEPTH,
    ],
  },
  police: {
    colors: [[255, 0, 0], [0, 25, 255], [255, 255, 255]],
    paletteLabels: ['Left', 'Right', 'Flash'],
    controls: [
      { key: 'pattern', label: 'Pattern', kind: 'segmented', def: 'mix', main: true, options: [{ id: 'single', label: 'Single' }, { id: 'double', label: 'Double' }, { id: 'white', label: 'With white' }, { id: 'mix', label: 'Mix' }] },
      { key: 'rate', label: 'Flash rate', kind: 'slider', min: 1, max: 100, def: 50, main: true },
      { key: 'split', label: 'Split', kind: 'segmented', def: 'halves', options: [{ id: 'halves', label: 'Halves' }, { id: 'thirds', label: 'Ends' }, { id: 'whole', label: 'Whole bar (smoothest)' }] },
    ],
  },
  ambulance: {
    colors: [[255, 0, 0], [255, 230, 215], [255, 0, 0]],
    paletteLabels: ['Beacon', 'Middle', 'Beacon'],
    controls: [
      { key: 'rate', label: 'Sweep rate', kind: 'slider', min: 1, max: 100, def: 50, main: true },
      { key: 'width', label: 'Beam width', kind: 'slider', min: 1, max: 100, def: 50, main: true },
      { key: 'whole', label: 'Whole-bar glow', kind: 'toggle', def: false, hint: 'One colour across the bar; the bar fades between colours itself, so it is the smoothest' },
    ],
  },
  party: {
    colors: [[255, 0, 80], [255, 140, 0], [0, 255, 80], [0, 120, 255], [180, 0, 255]],
    cyclic: true,
    controls: [
      { key: 'bursts', label: 'Bursts', kind: 'slider', min: 1, max: 100, def: 40, main: true, hint: 'Bursts per beat' },
      { key: 'size', label: 'Burst size', kind: 'slider', min: 1, max: 100, def: 50, main: true },
      { key: 'react', label: 'Follow the room’s sound', kind: 'toggle', def: true, hint: 'Uses this device’s microphone when it is on' },
      VARIATION,
    ],
  },
  neon: {
    colors: [[255, 0, 140], [0, 185, 255]],
    paletteLabels: ['Tube A', 'Tube B'],
    controls: [
      { key: 'tubes', label: 'Tubes', kind: 'slider', min: 2, max: 8, def: 4, main: true },
      { key: 'flicker', label: 'Hum and flicker', kind: 'slider', min: 0, max: 100, def: 40, main: true },
      DEPTH,
    ],
  },
  sunset: {
    colors: [[255, 82, 0], [255, 33, 0], [235, 8, 56], [140, 0, 128], [64, 0, 115]],
    paletteLabels: ['Sun glow', 'Orange', 'Rose', 'Violet', 'Dusk'],
    controls: [
      { key: 'sun', label: 'Sun size', kind: 'slider', min: 1, max: 100, def: 50, main: true },
      { key: 'drift', label: 'Sun drift', kind: 'slider', min: 0, max: 100, def: 50, main: true },
      { key: 'whole', label: 'Whole-bar glow', kind: 'toggle', def: false, hint: 'One colour across the bar; the bar fades between colours itself, so it is the smoothest' },
      DEPTH,
    ],
  },
  daycycle: {
    controls: [
      { key: 'clouds', label: 'Clouds', kind: 'slider', min: 0, max: 100, def: 50, main: true },
      { key: 'onbar', label: 'Keep going when the app is closed', kind: 'toggle', def: true, main: true, hint: 'Stores 6 colour changes on the bar (06:00, 09:00, 12:00, 16:00, 18:30, 21:00) that it runs from its own clock every day. Each change switches the bar on. Your previous Schedule comes back if you turn this off.' },
      { key: 'whole', label: 'Whole-bar glow', kind: 'toggle', def: false, hint: 'One colour across the bar; the bar fades between colours itself, so it is the smoothest' },
      DEPTH,
    ],
  },
};

export const hasParams = id => Object.prototype.hasOwnProperty.call(SCENE_PARAMS, id);

/** Defaults for a scene: { colors?, <key>: def }. */
export function defaultParams(id) {
  const s = SCENE_PARAMS[id];
  if (!s) return {};
  const p = {};
  if (s.colors) p.colors = s.colors.map(c => [...c]);
  for (const c of s.controls) p[c.key] = c.def;
  return p;
}

/** Resolved params (defaults overlaid with the mode's valid values). Fresh object. */
export function resolveParams(id, given = null) {
  const s = SCENE_PARAMS[id], p = defaultParams(id);
  if (!s || !given) return p;
  if (s.colors && Array.isArray(given.colors) && given.colors.length >= 2 && given.colors.length <= 5 &&
      given.colors.every(c => Array.isArray(c) && c.length === 3)) p.colors = given.colors.map(c => c.map(v => Math.max(0, Math.min(255, Math.round(+v || 0)))));
  for (const c of s.controls) {
    const v = given[c.key];
    if (v === undefined) continue;
    if (c.kind === 'slider' && Number.isFinite(+v)) p[c.key] = Math.max(c.min, Math.min(c.max, +v));
    else if (c.kind === 'toggle') p[c.key] = !!v;
    else if (c.kind === 'segmented' && c.options.some(o => o.id === v)) p[c.key] = v;
  }
  return p;
}

/** Copy resolved values into an existing params object in place (generators hold a reference). */
export function assignParams(target, id, given) {
  const p = resolveParams(id, given);
  for (const k of Object.keys(target)) if (!(k in p)) delete target[k];
  return Object.assign(target, p);
}

/** Just the values that differ from the defaults (what a mode needs to store). */
export function diffParams(id, p) {
  const d = defaultParams(id), out = {};
  for (const [k, v] of Object.entries(p || {})) if (JSON.stringify(v) !== JSON.stringify(d[k])) out[k] = v;
  return out;
}

/** 0..1 for a slider value. */
export const unit = (p, key, id) => {
  const c = SCENE_PARAMS[id]?.controls.find(x => x.key === key);
  return c ? (p[key] - c.min) / (c.max - c.min || 1) : 0;
};
