// Names, descriptions and measured timings for everything the bar can show, from camera
// recordings of the real bar (web/data/*.json, made by capture/analysis/*).
//
// The JSON + clip data is loaded lazily (loadData / setData). Everything here also has a small
// synchronous fallback so the UI can render before the data arrives; when it lands the objects
// below are updated in place and `catalogEvents` fires 'ready'.
// Directions: "toward LED73" = away from the controller end.

export const DATA = { ready: false, effects: null, effectsBin: null, music: null, musicBin: null, modes: null };
export const catalogEvents = new EventTarget();

// ---------- effect families (filter chips) ----------
// Data family -> chip id. Tiny families are folded into their nearest neighbour.
const FAMILY_OF_DATA = {
  'rainbow flow': 'rainbow', 'dot + pile-up': 'stack', curtain: 'curtain', 'wipe/fill': 'wipe',
  'colour-cycling bars': 'wipe', 'block runner': 'runner', 'chase dot': 'runner', 'gradient flow': 'gradient',
  'colour bands flow': 'bands', stripes: 'stripes', 'dot on solid': 'dotbg', bounce: 'bounce', comet: 'comet',
  'strobe/shimmer': 'shimmer', 'whole-bar fade': 'whole', 'whole-bar breathe': 'whole',
  'whole-bar jump/strobe': 'whole', 'whole-bar jump': 'whole', demo: 'demo',
};
export const FAMILIES = {
  rainbow: { label: 'Rainbow flow', desc: 'Rainbow colours scrolling along the bar.' },
  gradient: { label: 'Gradient flow', desc: 'A two-colour gradient flowing along the bar.' },
  bands: { label: 'Colour bands', desc: 'Bands of the seven colours flowing along the bar.' },
  stripes: { label: 'Stripes', desc: 'Two-colour stripes running along the bar.' },
  runner: { label: 'Runners', desc: 'Blocks or a dot running along on black.' },
  comet: { label: 'Comets', desc: 'Comets with a white head and fading tail.' },
  dotbg: { label: 'Dot on colour', desc: 'Dots running across a solid colour.' },
  bounce: { label: 'Bouncing dot', desc: 'One dot bouncing between the ends.' },
  stack: { label: 'Dot stack', desc: 'Dots run to the end and pile up until the bar is full.' },
  wipe: { label: 'Wipes', desc: 'Colour sweeping across, replacing the one before.' },
  curtain: { label: 'Curtains', desc: 'Colour opening from the centre or closing in from the ends.' },
  shimmer: { label: 'Shimmer', desc: 'Two colours swapping LED by LED.' },
  whole: { label: 'Whole bar', desc: 'The whole bar fades, breathes or jumps through colours.' },
  demo: { label: 'Demo', desc: 'Plays every effect in turn.' },
};

// Synchronous fallback, generated from effects.json: "name|family" for 1..100 then 255.
const FB_FAMS = ['rainbow', 'stack', 'curtain', 'wipe', 'runner', 'gradient', 'bands', 'wipe', 'stripes', 'runner', 'dotbg', 'bounce', 'comet', 'shimmer', 'whole', 'whole', 'whole', 'whole', 'demo'];
const FB = 'Rainbow flow|0;7-colour dot stack|1;Warm rainbow flow|0;7-colour curtain, layered|2;7-colour curtain, in & out|2;7-colour wipe|3;Rainbow block runner|4;Red-yellow gradient flow|5;7-colour soft bands|6;7-colour solid bands|6;Green-cyan gradient flow|5;Red dot stack|1;7-colour soft bands, wide|6;7-colour bars|7;7-colour bars|7;7-colour dot stack|1;Blue-magenta gradient flow|5;Red dot stack|1;Green dot stack|1;Blue dot stack|1;Yellow dot stack|1;Magenta dot stack|1;Cyan dot stack|1;Fine stripes G/B|8;Fine stripes B/Y|8;Fine stripes Y/M|8;Fine stripes M/C|8;Fine stripes C/W|8;Centre curtain G on R|2;Centre curtain B on G|2;Centre curtain Y on B|2;Centre curtain M on Y|2;Centre curtain C on M|2;Centre curtain W on C|2;Centre curtain R on W|2;Red half-bar blocks|4;Wide stripes R/G|8;Wide stripes G/B|8;Wide stripes B/Y|8;Wide stripes Y/M|8;Wide stripes M/C|8;Wide stripes C/W|8;Red dot runner|9;Green dot on red|10;Blue dot on green|10;Yellow dot on blue|10;Magenta dot on yellow|10;Cyan dot on magenta|10;White dot on cyan|10;Red bouncing dot|11;Green bouncing dot|11;Blue bouncing dot|11;Yellow bouncing dot|11;Magenta bouncing dot|11;Cyan bouncing dot|11;White bouncing dot|11;Red block on black|4;Green block on black|4;Blue block on black|4;Yellow block on black|4;Magenta block on black|4;Cyan block on black|4;White block on black|4;Slow thin dot on red|10;Slow thin dot on green|10;Slow thin dot on blue|10;Slow thin dot on yellow|10;Green comet|12;Blue comet|12;Yellow comet|12;Magenta comet|12;Cyan comet|12;White comet|12;Double dot on red|10;Double dot on green|10;Double dot on blue|10;Double dot on yellow|10;Double dot on magenta|10;Double dot on cyan|10;Bouncing curtain R/G|2;Bouncing curtain G/B|2;Bouncing curtain B/Y|2;Bouncing curtain Y/M|2;Bouncing curtain M/C|2;Bouncing curtain C/W|2;Bouncing curtain W/off|2;Pixel shimmer R/G|13;Pixel shimmer G/B|13;Pixel shimmer B/Y|13;Pixel shimmer Y/M|13;Pixel shimmer M/C|13;Pixel shimmer C/W|13;7-colour cross-fade|14;7-colour breathe|15;7-colour fast strobe|16;7-colour jump + runner dot|17;7-colour wipe, alternating|3;7-colour curtain criss-cross|2;7-colour wedge centre-out|2;7-colour wedge ends-in|2;Auto demo|18';
/** Effects that look identical on this bar: n -> the one to point at. */
export const EFFECT_DUPES = { 12: 18 };
const DIR_TEXT = { 'toward LED73': 'Runs away from the controller end.', 'toward LED1': 'Runs toward the controller end.' };
// Arrows in the data are relative to LED order, which is mirrored when LED 1 is mounted on the
// right, so they move into the description as words instead.
const cleanName = s => s.replace(/\s*\(=\d+\)/, '').replace(/ ↔ /, ', ').replace(/\s*[←→↔]/g, '').replace(/ \(cycles effects\)/, '').trim();
const dupLabel = (n, label) => (EFFECT_DUPES[n] ? `${label} (same as #${EFFECT_DUPES[n]})` : label);

export const EFFECTS = FB.split(';').map((s, i) => {
  const [label, f] = s.split('|');
  const n = i < 100 ? i + 1 : 255;
  return { n, label: dupLabel(n, label), family: FB_FAMS[+f], desc: '', dir: null, colours: [] };
});
export const EFFECT_BY_N = Object.fromEntries(EFFECTS.map(e => [e.n, e]));
/** "#12 · Red dot stack" */
export const effectName = n => `#${n} · ${EFFECT_BY_N[n]?.label ?? 'Effect'}`;

// ---------- music patterns ----------
// Light bar (0x26) 16 patterns; light screen (0x27) 30 = 10 looks x 3 variants. On a 1-D bar the
// three variants of a screen look are identical, and strip 6 = 8 = 9.
// Colour use (measured): strip 11, 14, 15 use the colour (the app sends it in both slots; the bar
// reads the BG slot). Screen: fg = peak dot everywhere, bg = column colour on 19-24 and 28-30.
const STRIP_NAMES = ['Half-bar colour flash', 'Loudness colour flash', 'Random colour dart', 'Multicolour sparkle', 'Green-gold sparkle', 'Yellow burst',
  'Two-tone colour burst', 'Yellow burst II', 'Yellow burst III', 'Hue-drift burst', 'Colour half-bar pulse', 'Gradient meter, far end',
  'Flow meter, far end', 'Colour jitter meter', 'Colour comets', 'Rainbow comets'];
const SCREEN_LOOKS = ['Flow VU far end', 'Flow VU near end', 'Gradient VU far end', 'Gradient VU near end', 'Hue-cycle VU far end',
  'Hue-cycle VU near end', 'Colour VU far end', 'Colour VU near end', 'Flow VU centre-out', 'Colour VU centre-out'];
const STRIP_SAME = { 8: 6, 9: 6 };
// Variant 3 of the centre looks (27, 30) hides the fill most of the time, so it stays distinct.
const screenSame = p => { const base = Math.floor((p - 1) / 3) * 3 + 1; return p === base || p === 27 || p === 30 ? null : base; };
const STRIP = STRIP_NAMES.map((label, i) => {
  const p = i + 1, colour = [11, 14, 15].includes(p);
  return { pattern: p, label, desc: '', colour, column: false, fg: colour, bg: false, sameAs: STRIP_SAME[p] ?? null };
});
const SCREEN = Array.from({ length: 30 }, (_, i) => {
  const p = i + 1, column = (p >= 19 && p <= 24) || p >= 28;
  return { pattern: p, label: `${SCREEN_LOOKS[Math.floor(i / 3)]} ${(i % 3) + 1}`, desc: '', colour: true, column, fg: true, bg: column, sameAs: screenSame(p) };
});
export const MUSIC = { strip: STRIP, screen: SCREEN, bar: STRIP, app: STRIP };
/** Does this pattern use fg / bg? Strip: fg = "the colour" (sent in both slots). 'auto' shows both. */
export function musicColours(display, pattern) {
  if (pattern === 'auto') return display === 'screen' ? { fg: true, bg: true } : { fg: true, bg: false };
  if (display === 'screen') { const p = SCREEN[pattern - 1]; return { fg: p ? p.fg : true, bg: !!p?.bg }; }
  return { fg: !!STRIP[pattern - 1]?.colour, bg: false };
}
export const musicName = (display, pattern) => pattern === 'auto' ? 'Auto-cycle' : (MUSIC[display === 'screen' ? 'screen' : 'strip'][pattern - 1]?.label ?? `Pattern ${pattern}`);

// ---------- two-colour ("settled", 0x41) modes ----------
// From camera captures (modes.json). dir 0 runs toward LED73. `rate` = LEDs/s relative to the
// running-water curve at the same speed byte (measured at speed 60).
export const SETTLED = [
  { mode: 1, label: 'Colour wipe', desc: 'The colour wipes across once, then stays solid.', bg: false, dir: false, speed: false },
  { mode: 2, label: 'Stacking dot', desc: 'A dot runs along the background and parks at the far end; the pile grows.', bg: true, dir: true, speed: true, rate: 1.84 },
  { mode: 3, label: 'Theatre chase', desc: 'Every fourth LED in the colour, marching along.', bg: true, dir: true, speed: true, rate: 0.68 },
  { mode: 4, label: 'Comet', desc: 'An 11-LED comet with a dim tail wraps around the background.', bg: true, dir: true, speed: true, rate: 0.94 },
  { mode: 5, label: 'Half-bar band', desc: 'A solid band half the bar long travels across the background.', bg: true, dir: true, speed: true, rate: 0.95 },
  { mode: 6, label: 'Capsule on black', desc: 'A dim 10-LED capsule (background core, coloured ends) runs on black.', bg: true, dir: true, speed: true, rate: 0.94 },
  { mode: 7, label: 'Slow fade-in', desc: 'The whole bar fades up slowly from black to the colour.', bg: false, dir: false, speed: true },
  { mode: 8, label: 'Flash on background', desc: 'Short flashes of the colour over the background.', bg: true, dir: false, speed: true },
  { mode: 9, label: 'Slow dot', desc: 'One dot crawls along the background.', bg: true, dir: true, speed: true, rate: 0.69 },
  { mode: 10, label: 'Soft band', desc: 'A 15-LED soft-edged band wraps around the background.', bg: true, dir: true, speed: true, rate: 0.94 },
];

// ---------- zones (0x59) motions that look distinct on the bar ----------
// 4 jump / 5 breathe / 6 twinkle all just blank a random 10-20 % of LEDs each tick: one option.
export const ZONE_MOTIONS = [
  { id: 1, label: 'Still', desc: 'Your colours, standing still.' },
  { id: 2, label: 'Flow', desc: 'The pattern runs along the bar.', speed: true, dir: true },
  { id: 3, label: 'Flash', desc: 'Strobes on and off; a few random LEDs drop out each flash.', speed: true },
  { id: 6, label: 'Sparkle', desc: 'Sparkle: random LEDs blink out.', speed: true },
];
/** Map any stored transition to the motion it really looks like. */
export const zoneMotion = tr => (tr === 4 || tr === 5 ? 6 : tr >= 1 && tr <= 6 ? tr : 1);

// ---------- DIY programme step modes (0x51) ----------
// Mode n = n-th preview in the app's step editor. fg/bg/dir = which controls the app shows.
const FG = new Set([1, 2, 3, 4, 5, 6, 7, 14, 17, 18, 19, 25, 31, 32]);
const BG = new Set([1, 2, 3, 4, 5, 6, 17, 18, 19, 25, 31, 32, 33, 34]);
const NODIR = new Set([4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 23, 26, 30]);
export const DIY_MODES = [
  'Two-colour blocks scroll', 'Bordered block runs', 'Dots chase (1 in 4)', 'Fill and unfill, both ends', 'Bouncing dot',
  'Alternating flash', 'Breathing colour', 'Breathing RGB', 'Smooth six-colour fade', 'RGB jump', 'Seven-colour breathing',
  'Smooth seven-colour fade', 'Seven-colour jump', 'Colour strobe', 'RGB strobe', 'Seven-colour strobe', 'Comet with tail',
  'Soft glow pulse runs', 'Dot runs, stacks up', 'Flowing rainbow', 'Seven-colour comets', 'Seven-colour blocks scroll',
  'Seven-colour wipe', 'Colour dot stacks', 'Gradient wave rolls', 'Seven-colour ends and middle', 'Rainbow flows to centre',
  'Red-yellow-white flow', 'Colour blocks with gaps', 'Seven-colour in, out, clear', 'Twin dots run', 'Pairs chase',
  'Seven-colour dots chase', 'Mode 34 (no preview)',
].map((label, i) => ({ mode: i + 1, label, fg: FG.has(i + 1), bg: BG.has(i + 1), dir: !NODIR.has(i + 1) }));

// ---------- measured timings (speed byte -> real motion) ----------
// Running water (0x59 mode 2), interpolated in ln(LEDs/s). Built-in effects follow it closely.
export let RUN_LEDS_PER_S = [[1, 1.9], [25, 3.16], [30, 3.331], [50, 5.91], [75, 16.12], [80, 17.958], [100, 55.43]];
/** Log-interpolate a measured [speed, value] table. */
export function measured(table, speed) {
  if (!(speed > table[0][0])) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [s0, v0] = table[i - 1], [s1, v1] = table[i];
    if (speed <= s1) return v0 * Math.pow(v1 / v0, (speed - s0) / (s1 - s0));
  }
  return table[table.length - 1][1];
}
/** Running-water speed in LEDs per second. */
export const runSpeed = speed => measured(RUN_LEDS_PER_S, speed);
/** Zones strobe / sparkle tick (s): 3.4 running steps at speed 30, 2.6 at speed 80. */
export const zoneTick = speed => {
  const k = 3.4 + (2.6 - 3.4) * Math.min(1, Math.max(0, (speed - 30) / 50));
  return k / runSpeed(speed);
};
/** Strobe on+off period in seconds (one lit tick, one dark tick). */
export const strobePeriod = speed => 2 * zoneTick(speed);
/** Built-in effect clips were recorded at speed 100: playback rate for another speed. */
export const effectRate = speed => runSpeed(speed) / runSpeed(100);

// ---------- data loading ----------
let loading = null;
const fail = err => { loading = null; console.warn('LED bar data not loaded:', err?.message || err); };

/** Fetch web/data/* once (JSON + .bin as ArrayBuffer). Resolves to DATA. */
export function loadData() {
  if (DATA.ready) return Promise.resolve(DATA);
  if (loading) return loading;
  const base = new URL('../../../data/', import.meta.url);
  const get = (f, bin) => fetch(new URL(f, base)).then(r => { if (!r.ok) throw new Error(`${f}: ${r.status}`); return bin ? r.arrayBuffer() : r.json(); });
  loading = Promise.all([get('effects.json'), get('effects.bin', true), get('music.json'), get('music.bin', true), get('modes.json')])
    .then(([effects, eb, music, mb, modes]) => setData({ effects, effectsBin: eb, music, musicBin: mb, modes }))
    .catch(fail);
  return loading;
}

const bytes = b => (!b ? null : b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength));

/** Install the data (also used by tests that read the files from disk). */
export function setData({ effects, effectsBin, music, musicBin, modes }) {
  Object.assign(DATA, { effects, music, modes, effectsBin: bytes(effectsBin), musicBin: bytes(musicBin) });
  for (const e of EFFECTS) {
    const d = effects?.effects?.[e.n];
    if (!d) continue;
    e.label = dupLabel(e.n, cleanName(d.name));
    e.family = FAMILY_OF_DATA[d.family] || e.family;
    e.dir = d.dir;
    e.colours = d.colours;
    e.desc = [EFFECT_DUPES[e.n] ? `Same look as #${EFFECT_DUPES[e.n]}.` : '', d.desc, DIR_TEXT[d.dir] && !/LED ?1|LED ?73/.test(d.desc) ? DIR_TEXT[d.dir] : ''].filter(Boolean).join(' ');
  }
  for (const set of ['strip', 'screen']) {
    for (const p of MUSIC[set]) {
      const d = music?.[set]?.[p.pattern];
      if (!d) continue;
      p.label = d.name;
      p.type = d.type;
      p.desc = (p.sameAs ? `Same look as #${p.sameAs} on this bar. ` : '') + d.desc;
      if (set === 'strip') { p.colour = !!(d.usesFg || d.usesBg); p.fg = p.colour; }
      else { p.fg = !!d.usesFg; p.bg = p.column = !!d.usesBg; }
    }
  }
  for (const s of SETTLED) { const d = modes?.settled?.[s.mode]; if (d?.name) s.label = d.name; }
  const pts = modes?.zones?.['2']?.speedCurve?.points;
  if (Array.isArray(pts) && pts.length > 2) RUN_LEDS_PER_S = pts;
  DATA.ready = true;
  catalogEvents.dispatchEvent(new Event('ready'));
  return DATA;
}

if (typeof window !== 'undefined' && typeof fetch === 'function') loadData();
