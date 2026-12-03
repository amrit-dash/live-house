"""Kymograph sheet helpers (x = LED 1..73 left->right, y = time downwards)."""
import numpy as np
from PIL import Image, ImageDraw

def kymo(K, secs, px_per_s=20, xs=3, fps=30.0, gamma=True):
    """K float (T,73,3) linear 0..1 -> PIL image (73*xs wide, secs*px_per_s tall)."""
    H = int(secs * px_per_s)
    idx = np.clip((np.arange(H) / px_per_s * fps).astype(int), 0, len(K) - 1)
    A = np.clip(K[idx], 0, 1)
    if gamma: A = A ** (1 / 2.2)
    if np.arange(H)[-1] / px_per_s * fps >= len(K):
        A[(np.arange(H) / px_per_s * fps) >= len(K)] = 0.15
    img = (A * 255).astype(np.uint8).repeat(xs, 1)
    return Image.fromarray(img)

def sheet(panels, cols, path, label_h=12, gap=8):
    """panels: list of (title, [PIL images side by side])."""
    w = max(sum(im.width for im in ims) + 4 * (len(ims) - 1) for _, ims in panels)
    h = max(max(im.height for im in ims) for _, ims in panels)
    rows = (len(panels) + cols - 1) // cols
    S = Image.new('RGB', (cols * (w + gap), rows * (h + label_h + gap)), (24, 24, 24))
    d = ImageDraw.Draw(S)
    for k, (title, ims) in enumerate(panels):
        x0 = (k % cols) * (w + gap); y0 = (k // cols) * (h + label_h + gap)
        d.text((x0 + 2, y0), title, fill=(230, 230, 230))
        x = x0
        for im in ims:
            S.paste(im, (x, y0 + label_h)); x += im.width + 4
    S.save(path)
