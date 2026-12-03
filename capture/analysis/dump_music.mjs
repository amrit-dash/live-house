// Dump music-pattern previews driven by the capture's synthetic volume programme.
// node dump_music.mjs <out.bin> [seconds=12.5]  -> uint8 linear*255, [strip 1..16, screen 1..30] x frames(30 fps) x 73 x 3
import fs from 'fs';
const W = new URL('../../web/', import.meta.url).pathname;
const cat = await import(W + 'js/drivers/zengge/catalog.js');
const rd = f => JSON.parse(fs.readFileSync(W + 'data/' + f));
cat.setData({ effects: rd('effects.json'), music: rd('music.json'), modes: rd('modes.json'), musicBin: fs.readFileSync(W + 'data/music.bin') });
const m = await import(W + 'js/drivers/zengge/models.js');
/** Volume programme of capture session 20261203-070223 (see music_common.volume). */
export function programme(t, t0 = 0.2) {
  t -= t0;
  if (t < 0) return 0; if (t < 4) return 100 * t / 4; if (t < 5) return 100;
  if (t < 11) return 100 * Math.exp(-5 * (((2 * (t - 5)) % 1 + 1) % 1)); return 0;
}
const [outp, secs = '12.5'] = process.argv.slice(2);
const F = Math.round(+secs * 30), jobs = [];
for (let p = 1; p <= 16; p++) jobs.push(['strip', p]);
for (let p = 1; p <= 30; p++) jobs.push(['screen', p]);
const buf = Buffer.alloc(jobs.length * F * 219); let o = 0; const out = new Float32Array(219);
for (const [display, pattern] of jobs) {
  const f = m.musicModel({ display, pattern, fg: [255, 0, 255], bg: [0, 255, 255] }, 73, t => programme(t));
  for (let k = 0; k < F; k++) { out.fill(0); f(k / 30, out); for (let i = 0; i < 219; i++) buf[o++] = Math.round(255 * Math.min(1, Math.max(0, out[i]))); }
}
fs.writeFileSync(outp, buf); console.log('dumped', jobs.length, 'patterns', F, 'frames');
