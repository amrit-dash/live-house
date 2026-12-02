"""Check the live camera stream: frames per second and brightness."""
import time

from rig import Camera

cam = Camera()
t0 = time.time()
last = 0
for _ in range(8):
    time.sleep(1)
    with cam.cv:
        n, f = cam.count, cam.frame
    mean = float(f.mean()) if f is not None else -1
    print(f"{time.time() - t0:4.1f}s frames={n} (+{n - last}/s) mean={mean:.1f}", flush=True)
    last = n
cam.close()
