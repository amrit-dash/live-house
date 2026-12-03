const L = await import(process.argv[2]);
const n = 73;
const Y = (b, i) => Math.cbrt(0.2126 * b[i * 3] + 0.7152 * b[i * 3 + 1] + 0.0722 * b[i * 3 + 2]);
for (const id of Object.keys(L.FLOW)) {
  const st = L.flowStep(id, 50);
  const tex = L.flowTexture(id, 0, { n });
  const rot = new Float32Array(n * 3);
  L.flowRotate(tex, 1, st.dir, n, rot);
  let m = 0, s = 0; for (let i = 0; i < n; i++) { const d = Math.abs(Y(tex, i) - Y(rot, i)); m = Math.max(m, d); s += d; }
  // refresh step change
  const t2 = L.flowTexture(id, 1 / L.FLOW_FADE_STEPS, { n }); let r = 0; for (let i = 0; i < n; i++) r = Math.max(r, Math.abs(Y(tex, i) - Y(t2, i)));
  const t3 = L.flowTexture(id, 1, { n }); let r3 = 0; for (let i = 0; i < n; i++) r3 = Math.max(r3, Math.abs(Y(tex, i) - Y(t3, i)));
  console.log(id.padEnd(8), 'mode', st.mode, 'speed', st.speed, 'v', st.v.toFixed(1), 'step: max', m.toFixed(3), 'mean', (s / n).toFixed(3), '| fade step max', r.toFixed(3), 'epoch total', r3.toFixed(3));
}
