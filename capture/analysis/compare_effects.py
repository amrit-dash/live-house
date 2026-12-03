"""Side-by-side kymographs + metrics: camera footage vs the app's effect models.

  node dump_models.mjs 50 8 m50.bin; node dump_models.mjs 100 8 m100.bin
  python compare_effects.py m50.bin m100.bin [tag]
Sheets: compare50_<tag>_<k>.png / compare100_<tag>_<k>.png (left camera, right model; x = LED 1..73,
y = time 0..8 s). Metrics (fxmetrics): signed edge velocity over the whole bar and each half,
spatial autocorrelation period / half-width, temporal period; per-effect pass/fail ->
compare_<tag>.json."""
import json, os, sys
import numpy as np
from multiprocessing import Pool
import fxmetrics as fm
from fxmetrics import ref, zscore, velocity, spatial, temporal, FPS
from kymo import kymo, sheet
HERE = os.path.dirname(os.path.abspath(__file__))
fm.VGRID = np.concatenate([-np.geomspace(300, 0.5, 90), np.geomspace(0.5, 300, 90)])
E = json.load(open(os.path.join(HERE, '..', '..', 'web', 'data', 'effects.json')))['effects']
SECS = 8

def load_model(path, n_ids=100):
    a = np.fromfile(path, np.uint8).reshape(n_ids, -1, 73, 3).astype(np.float32) / 255
    return a

def halves(m):
    t = (m or {}).get('type')
    return t == 'phases' and any(s.get('from') in ('centre', 'ends') for s in m['steps'])

def metrics(K, both):
    Z = zscore(K)                      # K is display-encoded (gamma) for every source, see one()
    r = dict(v=velocity(Z))
    if both: r['vl'] = velocity(Z, 0, 36); r['vr'] = velocity(Z, 37, 73)
    s = spatial(Z); r['per'] = s['period']; r['hw'] = s['hw']; r['T'] = temporal(K, maxs=6)
    return r

def one(args):
    n, sp, Km = args
    Kc = ref(n, sp)[:int(SECS * FPS)]
    if sp == 100: Kc = Kc ** (1 / 2.2)          # clean decode is linear drive; speed-50 decode is display-like
    m = E[str(n)].get('model'); both = halves(m)
    return n, sp, metrics(Kc, both), metrics(Km ** (1 / 2.2), both)

def verdict(n, sp, c, p):
    """-> (ok, reasons). Direction identical, speed within 15 %, spatial size within 20 %."""
    why = []; m = E[str(n)].get('model') or {}; t = m.get('type')
    def chk_v(a, b, lab, both_dirs=False):
        if a['s'] < 0.3: return                                   # no measurable motion in the footage
        if both_dirs:                                             # curtain halves: edges move both ways in a cycle;
            sa = a['v'] > 0                                       # the footage's strongest edge direction must be
            sb, vb = (b['sp'], b['vp']) if sa else (b['sn'], b['vn'])   # present in the model at the same speed
            if sb < 0.3: why.append(f"{lab}: model has no {'+' if sa else '-'} edge (footage {a['v']:+.1f})"); return
            if abs(abs(vb) / abs(a['v']) - 1) > 0.15: why.append(f"{lab}: speed {abs(a['v']):.1f} vs {abs(vb):.1f} LEDs/s")
            return
        if b['s'] < 0.3: why.append(f'{lab}: model shows no motion'); return
        if np.sign(a['v']) != np.sign(b['v']) and t != 'bounce': why.append(f"{lab}: direction {a['v']:+.1f} vs {b['v']:+.1f}"); return
        if abs(abs(b['v']) / abs(a['v']) - 1) > 0.15: why.append(f"{lab}: speed {abs(a['v']):.1f} vs {abs(b['v']):.1f} LEDs/s")
    if t in ('shimmer',) or n == 255 or (n == 95 and sp == 100): return True, ['not scored (colour changes faster than the 30 fps camera)']
    if t == 'phases' and m['steps'][0].get('from') is None and not any(s.get('from') for s in m['steps']):
        if c['T'] and p['T'] and abs(p['T'] / c['T'] - 1) > 0.15: why.append(f"temporal period {c['T']:.2f} vs {p['T']:.2f} s")
    elif 'vl' in c:
        chk_v(c['vl'], p['vl'], 'left half', True); chk_v(c['vr'], p['vr'], 'right half', True)
    else:
        chk_v(c['v'], p['v'], 'motion', bool(m.get('alt')))
    if t == 'flow':
        a, b = c['per'] or c['hw'], p['per'] or p['hw']
        if (c['per'] is None) == (p['per'] is None) and abs(b / a - 1) > 0.2 and abs(b - a) > 1.0:
            why.append(f"spatial {'period' if c['per'] else 'half-width'} {a:.1f} vs {b:.1f} LEDs")
    return not why, why

if __name__ == '__main__':
    p50, p100 = sys.argv[1], sys.argv[2]; tag = sys.argv[3] if len(sys.argv) > 3 else 'final'
    M = {50: load_model(p50), 100: load_model(p100)}
    for sp in (50, 100):
        for k in range(4):
            P = []
            for n in range(k * 25 + 1, k * 25 + 26):
                P.append((f'#{n} camera@{sp} | model@{sp}', [kymo(ref(n, sp)[:SECS * 30], SECS, px_per_s=18, xs=3, gamma=sp == 100), kymo(M[sp][n - 1], SECS, px_per_s=18, xs=3)]))
            sheet(P, 5, os.path.join(HERE, f'compare{sp}_{tag}_{k}.png'))
    jobs = [(n, sp, M[sp][n - 1]) for sp in (50, 100) for n in range(1, 101)]
    with Pool(8) as pool: res = pool.map(one, jobs)
    out = {}; fails = []
    for n, sp, c, p in res:
        ok, why = verdict(n, sp, c, p)
        out[f'{n}@{sp}'] = dict(ok=ok, why=why, cam=c, model=p)
        if not ok: fails.append((n, sp, why))
    json.dump(out, open(os.path.join(HERE, f'compare_{tag}.json'), 'w'), indent=1, default=float)
    for n, sp, why in sorted(fails): print(f'FAIL #{n}@{sp}: ' + '; '.join(why))
    print(len(fails), 'failing of', len(res))
