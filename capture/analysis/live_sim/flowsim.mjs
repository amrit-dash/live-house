const L = await import(process.argv[2]);
const n = 73, Y = (b, i) => Math.cbrt(0.2126 * b[i * 3] + 0.7152 * b[i * 3 + 1] + 0.0722 * b[i * 3 + 2]);
const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(q * (s.length - 1))]; };
for (const id of Object.keys(L.FLOW)) {
  const g = L.createLiveStream(id, { n, speed: 50 }), out = new Float32Array(n * 3);
  let prev = null; const steps = [], mean = [];
  for (let k = 0; k < 120 * 30; k++) {        // 120 s at 30 Hz
    g(k / 30, k / 30, out);
    if (prev) { let m = 0, s = 0; for (let i = 0; i < n; i++) { const d = Math.abs(Y(out, i) - Y(prev, i)); m = Math.max(m, d); s += d; } if (s > 0) { steps.push(m); mean.push(s / n); } }
    prev = Float32Array.from(out);
  }
  console.log(id.padEnd(8), 'changes/s', (steps.length / 120).toFixed(1), 'max-LED p50', pct(steps, 0.5).toFixed(3), 'p90', pct(steps, 0.9).toFixed(3), 'p99', pct(steps, 0.99).toFixed(3), 'mean', pct(mean, 0.5).toFixed(3));
}
