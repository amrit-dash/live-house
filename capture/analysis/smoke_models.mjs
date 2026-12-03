// Smoke test for the preview models: every effect / music pattern / mode at several speeds and
// bar lengths -> values finite and within [0, 1].  node capture/analysis/smoke_models.mjs
import fs from 'fs';
const W = new URL('../../web/', import.meta.url).pathname;
const cat = await import(W + 'js/drivers/zengge/catalog.js');
const rd = f => JSON.parse(fs.readFileSync(W + 'data/' + f));
cat.setData({ effects: rd('effects.json'), music: rd('music.json'), modes: rd('modes.json'), musicBin: fs.readFileSync(W + 'data/music.bin') });
const m = await import(W + 'js/drivers/zengge/models.js');
let bad = 0, checked = 0;
const run = (label, f, n, ts) => {
  const out = new Float32Array(n * 3);
  for (const t of ts) {
    out.fill(0); f(t, out);
    for (let i = 0; i < out.length; i++) { checked++; if (!(out[i] >= 0 && out[i] <= 1)) { if (bad++ < 10) console.log('BAD', label, 't', t, 'i', i, out[i]); break; } }
  }
};
const ts = [0, 0.016, 0.5, 1.7, 3.3, 9.9, 37.2, 123.4, 999.9, 12345.6];
for (const id of [...Array(100).keys()].map(i => i + 1).concat(255))
  for (const sp of [1, 25, 50, 75, 100]) for (const n of [73, 30, 144]) run(`effect ${id} speed ${sp} n ${n}`, m.effectModel(id, sp, n), n, ts);
for (const display of ['strip', 'screen']) for (let p = 1; p <= (display === 'strip' ? 16 : 30); p++)
  run(`music ${display} ${p}`, m.musicModel({ display, pattern: p, fg: [255, 0, 255], bg: [0, 255, 255] }, 73), 73, Array.from({ length: 300 }, (_, k) => k / 30));
for (let mode = 1; mode <= 10; mode++) run(`settled ${mode}`, m.settledModel({ mode, speed: 40, fg: [255, 0, 0], bg: [0, 0, 255] }), 73, ts);
for (const tr of [1, 2, 3, 6]) run(`zones ${tr}`, m.zonesModel({ colors: [[255, 0, 0], [0, 255, 0]], transition: tr, speed: 60 }), 73, ts);
console.log(bad ? `FAILED: ${bad} bad frames` : 'smoke ok', `(${checked} values)`);
process.exit(bad ? 1 : 0);
