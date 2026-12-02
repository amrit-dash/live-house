"""From the full-view LED map (calibrate.py), choose a full-resolution crop around the bar."""
import json, os
HERE = os.path.dirname(os.path.abspath(__file__))
p = os.path.join(HERE, "ledmap.json")
m = json.load(open(p))
xs = [q[0] * 2 for q in m["points"]]; ys = [q[1] * 2 for q in m["points"]]
x0 = max(0, int(min(xs) - 40) // 2 * 2); x1 = min(1920, int(max(xs) + 40) // 2 * 2)
y0 = max(0, int(min(ys) - 50) // 2 * 2); y1 = min(1080, int(max(ys) + 50) // 2 * 2)
m["crop"] = [x0, y0, x1 - x0, y1 - y0]
m["points_crop"] = [[q[0] * 2 - x0, q[1] * 2 - y0] for q in m["points"]]
json.dump(m, open(p, "w"))
print("crop", m["crop"])
