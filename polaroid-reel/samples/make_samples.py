#!/usr/bin/env python3
"""
Placeholder event photos and a sample logo for trying template 3 (montage_reel.py)
without real photos. Everything is drawn in code: no stock, no client material.

    python samples/make_samples.py              # -> samples/photos/*.jpg + samples/sample_logo.png
    python montage_reel.py samples/photos -o sample_montage.mp4 --order name \
        --logo samples/sample_logo.png -t "Horizon Leaders Summit 2026" -s "5 December 2026 | Singapore"

Photos are 3000x2000 (3:2, like a camera); one is portrait, to show the blurred-fill handling.
Each carries a small "PLACEHOLDER nn" label so nobody mistakes it for a real shot.
"""
from __future__ import annotations

import random
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
FONTS = HERE.parent.parent / "fonts"


def font(name: str, size: int):
    try:
        return ImageFont.truetype(str(FONTS / name), size)
    except OSError:
        return ImageFont.load_default(size)


def gradient(w, h, top, bottom):
    t = np.linspace(0, 1, h)[:, None, None]
    g = np.array(top, np.float32) * (1 - t) + np.array(bottom, np.float32) * t
    return Image.fromarray(np.repeat(g, w, axis=1).astype(np.uint8), "RGB")


def bokeh(im, rng, n, colours, rmin, rmax, y0=0.0, y1=1.0, blur=18):
    layer = Image.new("RGBA", im.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    w, h = im.size
    for _ in range(n):
        r = rng.uniform(rmin, rmax) * w
        x, y = rng.uniform(0, w), rng.uniform(y0, y1) * h
        c = rng.choice(colours)
        d.ellipse([x - r, y - r, x + r, y + r], fill=c + (int(rng.uniform(60, 150)),))
    im.paste(layer.filter(ImageFilter.GaussianBlur(blur)), (0, 0), layer.filter(ImageFilter.GaussianBlur(blur)))


def person(d, x, base, scale, colour, rng):
    """Simple silhouette: head + shoulders, standing at `base` (feet out of frame)."""
    hr = 34 * scale
    d.ellipse([x - hr, base - 6.2 * hr, x + hr, base - 4.2 * hr], fill=colour)
    d.rounded_rectangle([x - 2.0 * hr, base - 4.0 * hr, x + 2.0 * hr, base + 3 * hr], radius=int(1.4 * hr),
                        fill=colour)


def crowd(d, w, base, rng, rows=3, colour=(14, 14, 20), scale=2.2, density=1.0):
    for r in range(rows):
        sc = scale * (1 + 0.35 * r)
        y = base + r * 70 * sc
        x = rng.uniform(-60, 60)
        while x < w + 100:
            person(d, x + rng.uniform(-25, 25), y + rng.uniform(-20, 20), sc * rng.uniform(0.9, 1.1), colour, rng)
            x += 150 * sc / density * rng.uniform(0.8, 1.2)


def stage_keynote(rng, w, h):
    im = gradient(w, h, (18, 10, 40), (5, 4, 12))
    d = ImageDraw.Draw(im, "RGBA")
    # LED wall
    d.rectangle([w * 0.18, h * 0.12, w * 0.82, h * 0.52], fill=(20, 70, 160))
    for i in range(9):
        d.rectangle([w * 0.18, h * (0.12 + 0.045 * i), w * 0.82, h * (0.12 + 0.045 * i + 0.02)],
                    fill=(40 + 10 * i, 120, 220, 70))
    d.rectangle([w * 0.1, h * 0.58, w * 0.9, h * 0.62], fill=(30, 30, 40))
    # speaker + lectern
    person(d, w * 0.38, h * 0.56, 2.6, (25, 22, 30), rng)
    d.polygon([(w * 0.55, h * 0.58), (w * 0.61, h * 0.58), (w * 0.6, h * 0.45), (w * 0.56, h * 0.45)],
              fill=(230, 230, 235))
    for x in (0.25, 0.5, 0.75):
        d.polygon([(w * x - 40, 0), (w * x + 40, 0), (w * x + 260, h * 0.6), (w * x - 260, h * 0.6)],
                  fill=(255, 240, 220, 22))
    crowd(d, w, h * 0.86, rng, rows=2, colour=(8, 8, 12))
    return im


def networking(rng, w, h):
    im = gradient(w, h, (210, 170, 120), (90, 60, 40))
    bokeh(im, rng, 70, [(255, 220, 160), (255, 200, 120), (255, 255, 230)], 0.01, 0.04, 0, 0.55, 22)
    d = ImageDraw.Draw(im, "RGBA")
    cols = [(40, 45, 70), (60, 40, 40), (30, 50, 50), (70, 70, 80), (35, 35, 45)]
    for i, x in enumerate((0.2, 0.36, 0.62, 0.8)):
        person(d, w * x, h * 0.8, 4.2 * rng.uniform(0.9, 1.05), rng.choice(cols), rng)
    # name lanyards
    for x in (0.2, 0.36, 0.62, 0.8):
        d.rectangle([w * x - 40, h * 0.72, w * x + 40, h * 0.78], fill=(240, 240, 240, 220))
    return im


def panel(rng, w, h):
    im = gradient(w, h, (12, 30, 50), (6, 10, 18))
    d = ImageDraw.Draw(im, "RGBA")
    d.rectangle([0, h * 0.08, w, h * 0.42], fill=(0, 150, 180, 60))
    d.rectangle([w * 0.08, h * 0.62, w * 0.92, h * 0.64], fill=(200, 200, 210))
    for x in (0.2, 0.4, 0.6, 0.8):
        person(d, w * x, h * 0.66, 2.3, (28, 30, 40), rng)
        d.rectangle([w * x - 90, h * 0.53, w * x + 90, h * 0.6], fill=(240, 240, 245))
    d.rectangle([w * 0.08, h * 0.64, w * 0.92, h * 0.8], fill=(25, 25, 35))
    crowd(d, w, h * 0.95, rng, rows=1, colour=(5, 6, 10), scale=2.8)
    return im


def banquet(rng, w, h):
    im = gradient(w, h, (60, 20, 50), (20, 8, 20))
    bokeh(im, rng, 50, [(255, 120, 200), (160, 80, 255), (255, 210, 160)], 0.005, 0.02, 0, 0.4, 10)
    d = ImageDraw.Draw(im, "RGBA")
    for row, (y, sc) in enumerate(((0.55, 0.6), (0.72, 0.85), (0.92, 1.15))):
        for x in np.arange(0.1 + 0.08 * row, 1.0, 0.3):
            rx, ry = 260 * sc, 70 * sc
            d.ellipse([w * x - rx, h * y - ry, w * x + rx, h * y + ry], fill=(245, 240, 235))
            d.ellipse([w * x - 25 * sc, h * y - 160 * sc, w * x + 25 * sc, h * y - 10 * sc], fill=(250, 200, 220, 200))
    return im


def group_photo(rng, w, h):
    im = gradient(w, h, (235, 238, 245), (200, 205, 215))
    d = ImageDraw.Draw(im, "RGBA")
    d.rectangle([w * 0.05, h * 0.1, w * 0.95, h * 0.45], fill=(20, 40, 90))
    d.text((w * 0.5, h * 0.27), "SAMPLE BACKDROP", font=font("ChakraPetch-SemiBold.ttf", 120),
           fill=(255, 255, 255, 120), anchor="mm")
    cols = [(30, 35, 55), (50, 50, 60), (90, 30, 40), (30, 60, 70), (60, 60, 70)]
    for r, (y, n) in enumerate(((0.72, 9), (0.86, 8), (1.0, 7))):
        for i in range(n):
            x = w * (0.12 + 0.76 * i / (n - 1))
            person(d, x, h * y, 2.2 + 0.25 * r, rng.choice(cols), rng)
    return im


def handshake(rng, w, h):
    im = gradient(w, h, (30, 30, 36), (12, 12, 16))
    bokeh(im, rng, 40, [(120, 160, 255), (255, 255, 255)], 0.01, 0.05, 0, 1, 30)
    d = ImageDraw.Draw(im, "RGBA")
    person(d, w * 0.3, h * 0.85, 4.5, (40, 42, 55), rng)
    person(d, w * 0.7, h * 0.85, 4.5, (55, 40, 40), rng)
    d.rounded_rectangle([w * 0.38, h * 0.6, w * 0.62, h * 0.66], radius=30, fill=(210, 170, 140))
    return im


def award(rng, w, h):
    im = gradient(w, h, (40, 25, 5), (10, 6, 2))
    bokeh(im, rng, 80, [(255, 200, 80), (255, 230, 150)], 0.004, 0.02, 0, 0.7, 6)
    d = ImageDraw.Draw(im, "RGBA")
    person(d, w * 0.42, h * 0.95, 4.0, (25, 20, 18), rng)
    person(d, w * 0.62, h * 0.95, 4.0, (35, 28, 22), rng)
    d.polygon([(w * 0.52, h * 0.38), (w * 0.555, h * 0.38), (w * 0.57, h * 0.55), (w * 0.505, h * 0.55)],
              fill=(255, 205, 90))
    return im


def audience(rng, w, h):
    im = gradient(w, h, (10, 20, 35), (40, 60, 90))
    d = ImageDraw.Draw(im, "RGBA")
    d.ellipse([w * 0.35, -h * 0.4, w * 0.65, h * 0.2], fill=(180, 220, 255, 40))
    crowd(d, w, h * 0.45, rng, rows=5, colour=(15, 18, 28), scale=1.2, density=1.3)
    return im


def registration(rng, w, h):  # portrait
    im = gradient(w, h, (230, 232, 238), (180, 185, 195))
    d = ImageDraw.Draw(im, "RGBA")
    d.rectangle([w * 0.1, h * 0.08, w * 0.9, h * 0.32], fill=(0, 120, 160))
    d.text((w * 0.5, h * 0.2), "WELCOME", font=font("ChakraPetch-SemiBold.ttf", 200), fill=(255, 255, 255),
           anchor="mm")
    person(d, w * 0.5, h * 0.78, 5.0, (40, 45, 60), rng)
    d.rectangle([0, h * 0.68, w, h * 0.74], fill=(250, 250, 250))
    d.rectangle([0, h * 0.74, w, h], fill=(40, 60, 90))
    return im


SCENES = [("registration", registration, True), ("keynote", stage_keynote, False),
          ("audience", audience, False), ("networking", networking, False), ("panel", panel, False),
          ("handshake", handshake, False), ("networking-2", networking, False), ("award", award, False),
          ("banquet", banquet, False), ("keynote-2", stage_keynote, False), ("group-photo", group_photo, False)]


def label(im, text):
    d = ImageDraw.Draw(im, "RGBA")
    f = font("IBMPlexSans-SemiBold.ttf", 44)
    l, t, r, b = d.textbbox((0, 0), text, font=f)
    x, y = 40, im.height - (b - t) - 70
    d.rectangle([x - 16, y - 12, x + (r - l) + 16, y + (b - t) + 22], fill=(0, 0, 0, 140))
    d.text((x - l, y - t), text, font=f, fill=(255, 255, 255, 230))


def sample_logo(path: Path):
    """Fictional event mark: hexagon ring with a cyan-to-magenta sweep, and a wordmark."""
    W, H = 1600, 640
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    mask = Image.new("L", (W, H), 0)
    d = ImageDraw.Draw(mask)
    cx, cy, R = 300, 320, 230
    import math
    pts = [(cx + R * math.cos(math.radians(60 * i + 30)), cy + R * math.sin(math.radians(60 * i + 30)))
           for i in range(6)]
    d.polygon(pts, fill=255)
    inner = [(cx + 0.62 * (x - cx), cy + 0.62 * (y - cy)) for x, y in pts]
    d.polygon(inner, fill=0)
    d.rectangle([cx - 30, cy - 150, cx + 30, cy + 150], fill=255)
    t = np.linspace(0, 1, W)[None, :, None]
    grad = (np.array((0, 200, 232), np.float32) * (1 - t) + np.array((240, 31, 200), np.float32) * t)
    grad = np.repeat(grad, H, axis=0).astype(np.uint8)
    mark = Image.fromarray(grad, "RGB").convert("RGBA")
    mark.putalpha(mask)
    im.alpha_composite(mark)
    d = ImageDraw.Draw(im)
    ink = (11, 16, 48, 255)
    d.text((600, 190), "HORIZON", font=font("ChakraPetch-Bold.ttf", 170), fill=ink)
    d.text((606, 380), "LEADERS SUMMIT", font=font("ChakraPetch-Medium.ttf", 96), fill=ink)
    im.save(path)


def main(out_dir: Path = HERE / "photos") -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    rng = random.Random(3)
    for i, (name, fn, portrait) in enumerate(SCENES, 1):
        w, h = (2000, 3000) if portrait else (3000, 2000)
        im = fn(rng, w, h)
        im = im.filter(ImageFilter.GaussianBlur(1.2))
        label(im, f"PLACEHOLDER {i:02d}")
        im.save(out_dir / f"{i:02d}-{name}.jpg", quality=90)
    sample_logo(HERE / "sample_logo.png")
    print(f"  {len(SCENES)} placeholder photos -> {out_dir}\n  sample logo -> {HERE / 'sample_logo.png'}")


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "photos")
