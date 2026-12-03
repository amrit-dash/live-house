// Simulate bar display: 10 fps stream, bar holds a frame ~330 ms every so often (from camera walk data).
// Metric: perceived step between consecutive displayed frames (L* style: v^(1/2.2) per channel), p99 and max over LEDs.
const live = await import(process.argv[2]);
const ids = Object.keys(live.LIVE);
const fps = 10, secs = 60, n = 73;
let rng = 12345; const rnd = () => ((rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(p * (s.length - 1))]; };
for (const id of ids) {
  const src = live.createLiveStream(id, { n, now: () => 0 });
  const buf = new Float32Array(n * 3), bytes = new Uint8Array(n * 3); let prev = null, shown = null;
  const steps = [], motion = [];
  let hold = 0;
  for (let f = 0; f < secs * fps; f++) {
    const t = f / fps; src(t, t, buf); live.quantize(buf, 100, bytes, prev); prev = Uint8Array.from(bytes);
    if (hold > 0) { hold--; continue; }           // bar busy: frame lost
    if (rnd() < 0.08) hold = 2;                   // ~every 1.2 s a 300 ms stall
    if (shown) { let m = 0, sum = 0; const Y = (b, i) => Math.cbrt((0.2126 * b[i * 3] + 0.7152 * b[i * 3 + 1] + 0.0722 * b[i * 3 + 2]) / 255); for (let i = 0; i < n; i++) { const d = Math.abs(Y(bytes, i) - Y(shown, i)); m = Math.max(m, d); sum += d; } steps.push(m); motion.push(sum / n); }
    shown = Uint8Array.from(bytes);
  }
  console.log(id.padEnd(10), 'p90', pct(steps, 0.9).toFixed(3), 'p99', pct(steps, 0.99).toFixed(3), 'mean', (motion.reduce((a, b) => a + b, 0) / motion.length).toFixed(4));
}
