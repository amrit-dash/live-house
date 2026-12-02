"""Train the colour reader on capture/train.npz and report blind (held-out) accuracy.

Features for LED i: camera RGB at LEDs i-2..i+2 (diffuser blending), the scene brightness
(auto-exposure state) and the LED's position. Target: the RGB actually sent to LED i.
Frames are split 80/20; the 20% are never seen in training (the blind test).
Saves capture/reader.pkl.
"""
import colorsys
import os
import pickle

import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.neighbors import KNeighborsRegressor

HERE = os.path.dirname(os.path.abspath(__file__))
parts = [np.load(os.path.join(HERE, f)) for f in ("train_a.npz", "train_b.npz") if os.path.exists(os.path.join(HERE, f))]
sent = np.concatenate([d["sent"] for d in parts]); seen = np.concatenate([d["seen"] for d in parts])
scene = np.concatenate([d["scene"] for d in parts]); maxv = float(parts[0]["maxv"])
print(f"training on {len(sent)} frames")
F, N, _ = seen.shape


def features(seen_f, scene_f):
    """(N,3) camera samples of one frame -> (N, 18) feature rows."""
    pad = np.pad(seen_f, ((2, 2), (0, 0)), mode="edge")
    neigh = np.concatenate([pad[k:k + N] for k in range(5)], 1) / 255.0       # 15
    pos = (np.arange(N) / (N - 1))[:, None]
    sc = np.full((N, 1), scene_f / 255.0)
    tot = seen_f.sum(1, keepdims=True) + 1e-3
    chroma = seen_f / tot                                                       # 3 (hue-ish ratios)
    return np.concatenate([neigh, chroma, pos, sc], 1)


X = np.concatenate([features(seen[f], scene[f]) for f in range(F)])
Y = sent.reshape(-1, 3)
frame_id = np.repeat(np.arange(F), N)
rng = np.random.default_rng(0)
test_frames = rng.choice(F, size=F // 5, replace=False)
te = np.isin(frame_id, test_frames)
tr = ~te


def evaluate(pred, true):
    herr, verr, ok, tot = [], [], 0, 0
    for p, s in zip(pred, true):
        if s.max() < 8:
            continue
        hs, ss, vs = colorsys.rgb_to_hsv(*(s / maxv))
        hp, sp, vp = colorsys.rgb_to_hsv(*(np.clip(p, 0, maxv) / maxv))
        dh = min(abs(hs - hp), 1 - abs(hs - hp)) * 360 if ss > 0.25 else 0.0
        dv = abs(vs - vp) / max(vs, 1e-3)
        herr.append(dh); verr.append(dv)
        ok += dh <= 15 and dv <= 0.3
        tot += 1
    herr, verr = np.array(herr), np.array(verr)
    return dict(hue_med=np.median(herr), hue_p90=np.percentile(herr, 90),
                bri_med=np.median(verr) * 100, bri_p90=np.percentile(verr, 90) * 100, ok=ok / tot * 100, n=tot)


models = {
    "gradient boosting": lambda: [HistGradientBoostingRegressor(max_iter=400, learning_rate=0.08) for _ in range(3)],
    "nearest neighbours": lambda: KNeighborsRegressor(n_neighbors=8, weights="distance"),
}
best, best_score = None, -1
for name, make in models.items():
    m = make()
    if isinstance(m, list):
        for c in range(3):
            m[c].fit(X[tr], Y[tr, c])
        pred = np.stack([m[c].predict(X[te]) for c in range(3)], 1)
    else:
        m.fit(X[tr], Y[tr])
        pred = m.predict(X[te])
    r = evaluate(pred, Y[te])
    print(f"{name:20s} blind: hue median {r['hue_med']:.1f} deg (90% within {r['hue_p90']:.1f}), "
          f"brightness median {r['bri_med']:.0f}% (90% within {r['bri_p90']:.0f}%), "
          f"LEDs right {r['ok']:.0f}% of {r['n']}")
    if r["ok"] > best_score:
        best, best_score = (name, m), r["ok"]

with open(os.path.join(HERE, "reader.pkl"), "wb") as f:
    pickle.dump({"name": best[0], "model": best[1], "maxv": maxv}, f)
print(f"saved capture/reader.pkl ({best[0]})")
