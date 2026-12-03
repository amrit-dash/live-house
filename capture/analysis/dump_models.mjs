// Dump built-in effect previews: node dump_models.mjs <speed> <seconds> <out.bin> [ids...]
// -> uint8 linear drive*255, frames(30 fps) x 73 x 3 per effect, ids in order.
import fs from 'fs';
const W = new URL('../../web/', import.meta.url).pathname;
const cat = await import(W + 'js/drivers/zengge/catalog.js');
const rd = f => JSON.parse(fs.readFileSync(W + 'data/' + f));
cat.setData({ effects: rd('effects.json'), music: rd('music.json'), modes: rd('modes.json'), musicBin: fs.existsSync(W + 'data/music.bin') ? fs.readFileSync(W + 'data/music.bin') : null });
const m = await import(W + 'js/drivers/zengge/models.js');
const [speed, secs, outp, ...rest] = process.argv.slice(2);
const ids = rest.length ? rest.map(Number) : [...Array(100).keys()].map(i => i + 1);
const F = Math.round(+secs * 30), buf = Buffer.alloc(ids.length * F * 219); let o = 0;
const out = new Float32Array(219);
for (const id of ids) {
  const f = m.effectModel(id, +speed, 73);
  for (let k = 0; k < F; k++) {
    out.fill(0); f(k / 30, out);
    for (let i = 0; i < 219; i++) { const v = out[i]; if (!(v >= 0 && v <= 1.0001)) throw new Error(`bad value ${v} id ${id} t ${k / 30}`); buf[o++] = Math.round(255 * Math.min(1, v)); }
  }
}
fs.writeFileSync(outp, buf);
console.log('dumped', ids.length, 'effects', F, 'frames');
