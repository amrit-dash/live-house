"""Shared capture rig: a live camera stream (ffmpeg -> numpy frames) plus the bar over BLE.

Camera frames arrive continuously in a background thread; `frame_after(t)` returns the first
frame captured after time t (plus the camera's latency), so a reading always reflects a command
that has already been sent.
"""
import asyncio
import json
import os
import subprocess
import sys
import threading
import time

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools"))
from bleak import BleakClient  # noqa: E402

from led import Bar, find_device  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
W, H = 960, 540
CAMERA = os.environ.get("LED_CAMERA", "iPhone Camera")  # avfoundation device name
WRITE = "0000ff01-0000-1000-8000-00805f9b34fb"
N = 73


class Camera:
    """crop=(x, y, w, h) in the 1920x1080 frame gives a full-resolution "zoom" on the bar."""

    def __init__(self, device=CAMERA, latency=0.7, crop=None):
        self.latency = latency
        self.w, self.h = (crop[2], crop[3]) if crop else (W, H)
        vf = f"crop={crop[2]}:{crop[3]}:{crop[0]}:{crop[1]}" if crop else f"scale={W}:{H}"
        self.proc = subprocess.Popen(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "avfoundation", "-framerate", "30",
             "-video_size", "1920x1080", "-pixel_format", "nv12", "-i", device,
             "-vf", vf, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.frame, self.t, self.count = None, 0.0, 0
        self.cv = threading.Condition()
        self.tape = None        # when a list: every frame's LED samples are appended (t, (N,3), scene)
        self.points = None
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        size = self.w * self.h * 3
        while True:
            buf = self.proc.stdout.read(size)
            if len(buf) < size:
                return
            f = np.frombuffer(buf, np.uint8).reshape(self.h, self.w, 3)
            now = time.time()
            tape = self.tape                     # local ref: stop_tape() may swap it out meanwhile
            if tape is not None and self.points is not None:
                ff = f.astype(np.float32)
                tape.append((now - self.latency_shift, sample(ff, self.points), float(ff.mean())))
            with self.cv:
                self.frame, self.t, self.count = f, now, self.count + 1
                self.cv.notify_all()

    latency_shift = 0.36   # measured camera delay: tape times are shifted back to when the light changed

    def start_tape(self):
        self.tape = []

    def stop_tape(self):
        tape, self.tape = self.tape, None
        return tape

    def frame_after(self, t):
        """First frame captured at least `latency` seconds after t."""
        with self.cv:
            self.cv.wait_for(lambda: self.frame is not None and self.t >= t + self.latency, timeout=5)
            return self.frame.astype(np.float32)

    def warmup(self, seconds=2.5):
        time.sleep(seconds)
        with self.cv:
            self.cv.wait_for(lambda: self.count > 30, timeout=10)

    def close(self):
        self.proc.terminate()


def zones_payload(colors, transition=1, speed=0):
    n = 9 + len(colors) * 3
    return [0x59, n >> 8, n & 0xFF, *[int(v) for c in colors for v in c], 0x00, 0x1E, transition, speed, 0x00]


def packets(seq, payload, family=0x0B):
    p = payload + [sum(payload) & 0xFF]
    if 8 + len(p) <= 197:
        return [bytes([0x00, seq, 0x80, 0x00, len(p) >> 8, len(p) & 0xFF, (len(p) + 1) & 0xFF, family, *p])]
    chunks = [p[:180]] + [p[i:i + 190] for i in range(180, len(p), 190)]
    return [bytes(([0x40, seq, 0x80 if k == len(chunks) - 1 else 0, 0, len(p) >> 8, len(p) & 0xFF, len(ch) + 1, family] if k == 0
                   else [0x40, seq, 0x80 if k == len(chunks) - 1 else 0, k, len(ch)]) + ch) for k, ch in enumerate(chunks)]


class Rig:
    """Bar + camera. Use: async with Rig() as rig: ..."""

    def __init__(self, zoom=True):
        self.zoom = zoom

    async def __aenter__(self):
        m = load_map() if self.zoom else None
        self.cam = Camera(crop=m["crop"] if m else None)
        self.points = m["points_crop"] if m else None
        self.cam.points = self.points
        self.client = BleakClient(await find_device(), timeout=20)
        await self.client.connect()
        self.bar = Bar(self.client)
        await self.bar.start()
        self.seq = 0
        self.cam.warmup()
        return self

    async def __aexit__(self, *exc):
        self.cam.close()
        await self.client.disconnect()

    async def raw(self, payload):
        self.seq = (self.seq + 1) & 0xFF
        for pkt in packets(self.seq, payload):
            await self.client.write_gatt_char(WRITE, pkt, response=False)
        return time.time()

    async def show(self, colors, transition=1, speed=0):
        """Send a per-LED frame; returns the time it was sent."""
        return await self.raw(zones_payload(colors, transition, speed))

    async def read(self, after):
        """Camera frame taken after `after` (blocking wait done off the event loop)."""
        return await asyncio.to_thread(self.cam.frame_after, after)


def load_map():
    with open(os.path.join(HERE, "ledmap.json")) as f:
        return json.load(f)


def sample(frame, points, radius=4):
    """Average RGB around each LED position -> (N,3) array (index 0 = LED 1)."""
    out = np.zeros((len(points), 3), np.float32)
    for i, (x, y) in enumerate(points):
        x, y = int(round(x)), int(round(y))
        patch = frame[max(0, y - radius):y + radius + 1, max(0, x - radius):x + radius + 1]
        out[i] = patch.reshape(-1, 3).mean(0)
    return out
