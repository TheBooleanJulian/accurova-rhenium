#!/usr/bin/env python3
"""
montage_reel.py — template 3: post-event highlight montage.

A clean corporate slideshow of the event photos: each photo drifts with a slow
push, pull or pan, photos crossfade into each other, an optional event title
sits over the opening shot, and the last photo fades to white into an end card
with the event logo (or the event name as text).

    python montage_reel.py PHOTOS_DIR -o recap.mp4 --title "Event Name 2026"
    python montage_reel.py PHOTOS_DIR -o recap.mp4 -d 60 -m song.mp3 --logo logo.png \
        --subtitle "5 December 2026 | Singapore"
    python montage_reel.py PHOTOS_DIR -o draft.mp4 --preview

Built for landscape 3:2 camera photos in a 16:9 video (a light crop). Photos whose
shape is far from the frame (portrait shots, or landscape shots in a vertical
video) are shown whole over a blurred copy of themselves instead of being cropped.
Shares photo loading, ordering and encoding with polaroid_reel.py (template 1).
"""
from __future__ import annotations

import argparse
import math
import os
import random
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

import polaroid_reel as pr

SCRIPT_DIR = Path(__file__).resolve().parent
FONTS = SCRIPT_DIR.parent / "fonts"            # Chakra Petch + IBM Plex Sans, bundled (SIL OFL)
MARGIN = 1.14                                  # plate is this much larger than the frame: room to move
MOVES = ("in", "out", "pan_right", "pan_left", "in", "pan_up")


@dataclass
class Settings:
    width: int = 1920
    height: int = 1080
    fps: int = 30
    hold: float = 2.6           # seconds each photo is on screen, crossfades included
    xfade: float = 0.6          # crossfade length between photos (0 = hard cuts)
    zoom: float = 0.10          # how far each photo pushes / pulls (0.10 = 10 %)
    intro_title: bool = True    # event title over the first photo
    whiteout: float = 1.2       # last photo fades to white over this long
    end_hold: float = 3.4       # white end card length (logo / title)
    ink: tuple = (11, 16, 48)   # end-card text colour on white
    top_bias: float = 0.4       # vertical crops keep the upper part (heads) rather than dead centre
    seed: int = 7
    preset: str = "medium"
    crf: int = 18

    @property
    def step(self) -> float:
        return self.hold - self.xfade


# ─────────────────────────────── timing ──────────────────────────────────
def total_duration(n: int, s: Settings) -> float:
    """Photos overlap by `xfade`; the last one is cut short by the whiteout; then the end card."""
    if n <= 0:
        return s.end_hold
    return n * s.step + s.xfade + s.end_hold


def fit_timing(n: int, s: Settings, duration: float | None,
               min_hold: float = 1.4, max_hold: float = 5.0) -> tuple[Settings, int]:
    """Set the per-photo hold so the video lands on `duration`. Too many photos for
    the time: keep as many as fit at `min_hold` (the caller picks them evenly)."""
    if not duration or n <= 0:
        return s, n
    room = duration - s.end_hold - s.xfade
    if room <= 0:
        raise SystemExit(f"{duration:.0f}s is too short: the end card alone is {s.end_hold:.1f}s")
    step = room / n
    if step + s.xfade < min_hold:
        n = max(1, int(room // (min_hold - s.xfade)))
        step = room / n
    step = min(step, max_hold - s.xfade)        # few photos: cap the hold, the video ends early
    return replace(s, hold=step + s.xfade), n


@dataclass
class Shot:
    index: int
    path: Path
    start: float
    end: float
    move: str
    focus: tuple[float, float]   # where a push heads, as fractions of the plate (0.5 = centre)


def build_schedule(photos: list[Path], s: Settings) -> list[Shot]:
    rng = random.Random(s.seed)
    shots, prev = [], None
    for i, p in enumerate(photos):
        move = rng.choice([m for m in MOVES if m != prev])  # never the same move twice in a row
        prev = move
        focus = (0.5 + rng.uniform(-0.18, 0.18), 0.45 + rng.uniform(-0.12, 0.08))
        start = i * s.step
        shots.append(Shot(i, p, start, start + s.hold, move, focus))
    return shots


def ease(x: float) -> float:
    """Mostly linear drift (feels like a slow camera move) with soft ends."""
    x = min(1.0, max(0.0, x))
    return 0.75 * x + 0.25 * (0.5 - 0.5 * math.cos(math.pi * x))


def smoothstep(x: float) -> float:
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def view(shot: Shot, t: float, s: Settings, pw: int, ph: int) -> tuple[float, float, float]:
    """Visible window on the plate at time t: (centre x, centre y, width). Always inside the plate."""
    p = ease((t - shot.start) / max(1e-6, shot.end - shot.start))
    full = pw                                 # zp = 1: the whole plate
    tight = pw / (1 + s.zoom)
    m = shot.move
    if m == "in":
        vw = full + (tight - full) * p
    elif m == "out":
        vw = tight + (full - tight) * p
    else:                                     # pans hold a gentle zoom so there is room to travel
        vw = pw / (1 + s.zoom * 0.6)
    vh = vw * ph / pw
    fx, fy = shot.focus
    if m in ("in", "out"):
        cx, cy = fx * pw, fy * ph
    elif m in ("pan_right", "pan_left"):
        a, b = (0.15, 0.85) if m == "pan_right" else (0.85, 0.15)
        cx, cy = (a + (b - a) * p) * pw, fy * ph
    else:  # pan_up: drift from lower to upper part (crowd -> stage)
        cx, cy = fx * pw, (0.75 + (0.25 - 0.75) * p) * ph
    # clamp so the window never leaves the plate
    cx = min(max(cx, vw / 2), pw - vw / 2)
    cy = min(max(cy, vh / 2), ph - vh / 2)
    return cx, cy, vw


# ─────────────────────────────── photo plates ────────────────────────────
def make_plate(path: Path, s: Settings) -> np.ndarray:
    """The photo prepared at MARGIN x frame size, so the move never shows an edge.
    Similar shape to the frame -> cover crop. Very different -> whole photo over a blurred fill."""
    pw, ph = int(s.width * MARGIN), int(s.height * MARGIN)
    img = pr.load_photo(path, max(pw, ph))
    ih, iw = img.shape[:2]
    frame_aspect, aspect = pw / ph, iw / ih
    if max(aspect / frame_aspect, frame_aspect / aspect) < 1.35:
        img = pr.crop_to_aspect(img, frame_aspect, s.top_bias)
        return pr.cover_resize(img, pw, ph)
    # blurred fill: cheap blur at low resolution, darkened so the photo reads as the subject
    small = pr.cover_resize(img, max(16, pw // 16), max(16, ph // 16))
    small = cv2.GaussianBlur(small, (0, 0), 3)
    plate = cv2.resize(small, (pw, ph), interpolation=cv2.INTER_CUBIC)
    plate = (plate.astype(np.float32) * 0.55).astype(np.uint8)
    sc = min(pw * 0.94 / iw, ph * 0.94 / ih)
    nw, nh = int(iw * sc), int(ih * sc)
    fit = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_AREA if sc < 1 else cv2.INTER_CUBIC)
    x0, y0 = (pw - nw) // 2, (ph - nh) // 2
    plate[y0:y0 + nh, x0:x0 + nw] = fit
    return np.ascontiguousarray(plate)


def shot_frame(plate: np.ndarray, shot: Shot, t: float, s: Settings) -> np.ndarray:
    ph, pw = plate.shape[:2]
    cx, cy, vw = view(shot, t, s, pw, ph)
    k = s.width / vw
    vh = vw * s.height / s.width
    M = np.float32([[k, 0, -k * (cx - vw / 2)], [0, k, -k * (cy - vh / 2)]])
    return cv2.warpAffine(plate, M, (s.width, s.height), flags=cv2.INTER_LINEAR,
                          borderMode=cv2.BORDER_REPLICATE)


# ─────────────────────────────── text + logo layers ──────────────────────
def font(name: str, size: int) -> ImageFont.FreeTypeFont:
    try:
        return ImageFont.truetype(str(FONTS / name), size)
    except OSError:  # fonts folder missing: still render, in a plainer face
        return ImageFont.load_default(size)


def parse_hex(v: str) -> tuple[int, int, int]:
    v = v.strip().lstrip("#")
    if len(v) != 6:
        raise argparse.ArgumentTypeError("colour must look like #0b1030")
    return tuple(int(v[i:i + 2], 16) for i in (0, 2, 4))


def text_width(draw: ImageDraw.ImageDraw, text: str, f) -> int:
    l, _, r, _ = draw.textbbox((0, 0), text, font=f)
    return r - l


def fit_font(draw, text: str, name: str, size: int, max_w: int):
    f = font(name, size)
    while size > 12 and text_width(draw, text, f) > max_w:
        size = int(size * 0.92)
        f = font(name, size)
    return f


def intro_layer(title: str, subtitle: str, s: Settings) -> np.ndarray | None:
    """Event title, lower left, over the first photo: white text on a soft dark gradient."""
    if not title:
        return None
    W, H = s.width, s.height
    u = min(W, H) / 1080
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    # bottom gradient for legibility on any photo
    grad = np.zeros((H, W, 4), np.uint8)
    ramp = np.clip((np.arange(H) - H * 0.55) / (H * 0.45), 0, 1) ** 1.6
    grad[..., 3] = (ramp * 150).astype(np.uint8)[:, None]
    im = Image.alpha_composite(im, Image.fromarray(grad, "RGBA"))
    d = ImageDraw.Draw(im)
    x = int(W * 0.06)
    y_base = int(H * 0.86)
    tf = fit_font(d, title, "ChakraPetch-SemiBold.ttf", int(64 * u), int(W * 0.8))
    sf = font("IBMPlexSans-Regular.ttf", int(30 * u))
    th = tf.getbbox(title)[3]
    y_title = y_base - th - (int(48 * u) if subtitle else 0)
    d.rectangle([x, y_title - int(22 * u), x + int(64 * u), y_title - int(18 * u)], fill=(255, 255, 255, 235))
    d.text((x, y_title), title, font=tf, fill=(255, 255, 255, 255))
    if subtitle:
        d.text((x, y_base - int(36 * u)), subtitle, font=sf, fill=(255, 255, 255, 215))
    return np.asarray(im)


def end_layers(logo: Path | None, title: str, subtitle: str, credit: str,
               s: Settings) -> tuple[np.ndarray, np.ndarray | None]:
    """End card on white: (main layer = logo or title, text layer = subtitle + credit). RGBA, frame size."""
    W, H = s.width, s.height
    u = min(W, H) / 1080
    ink = tuple(s.ink)
    main = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(main)
    cy = H * 0.46
    if logo:
        lg = ImageOps.exif_transpose(Image.open(logo)).convert("RGBA")
        bbox = lg.getbbox()                         # trim empty margins around the mark
        if bbox:
            lg = lg.crop(bbox)
        sc = min(W * 0.42 / lg.width, H * 0.30 / lg.height)
        lg = lg.resize((max(1, int(lg.width * sc)), max(1, int(lg.height * sc))), Image.LANCZOS)
        main.alpha_composite(lg, (int((W - lg.width) / 2), int(cy - lg.height / 2)))
        below = cy + lg.height / 2
    else:
        f = fit_font(d, title or "Event", "ChakraPetch-SemiBold.ttf", int(84 * u), int(W * 0.8))
        l, t, r, b = d.textbbox((0, 0), title or "Event", font=f)
        d.text(((W - (r - l)) / 2 - l, cy - (b - t) / 2 - t), title or "Event", font=f, fill=ink + (255,))
        below = cy + (b - t) / 2
    if not (subtitle or credit):
        return np.asarray(main), None
    txt = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(txt)
    y = below + 44 * u
    if logo and title:          # with a logo, the title becomes the first text line
        f = fit_font(d, title, "ChakraPetch-SemiBold.ttf", int(40 * u), int(W * 0.8))
        d.text(((W - text_width(d, title, f)) / 2, y), title, font=f, fill=ink + (255,))
        y += 58 * u
    if subtitle:
        f = font("IBMPlexSans-Regular.ttf", int(30 * u))
        d.text(((W - text_width(d, subtitle, f)) / 2, y), subtitle, font=f, fill=ink + (200,))
    if credit:
        f = font("IBMPlexSans-Regular.ttf", int(22 * u))
        d.text(((W - text_width(d, credit, f)) / 2, H - 70 * u), credit, font=f, fill=ink + (150,))
    return np.asarray(main), np.asarray(txt)


def over(frame: np.ndarray, layer: np.ndarray, alpha: float, scale: float = 1.0) -> np.ndarray:
    """Composite an RGBA frame-size layer onto frame with an extra opacity (and optional centre scale)."""
    if alpha <= 0:
        return frame
    if scale != 1.0:
        h, w = layer.shape[:2]
        M = cv2.getRotationMatrix2D((w / 2, h / 2), 0, scale)
        layer = cv2.warpAffine(layer, M, (w, h), flags=cv2.INTER_LINEAR)
    a = layer[..., 3:4].astype(np.float32) * (alpha / 255.0)
    out = frame.astype(np.float32) * (1 - a) + layer[..., :3].astype(np.float32) * a
    return out.astype(np.uint8)


# ─────────────────────────────── render ──────────────────────────────────
def render(photos: list[Path], out: Path, s: Settings, title: str = "", subtitle: str = "",
           logo: Path | None = None, credit: str = "", music: Path | None = None,
           quiet: bool = False) -> float:
    shots = build_schedule(photos, s)
    duration = total_duration(len(shots), s)
    photo_end = len(shots) * s.step + s.xfade          # last photo leaves here (fully white)
    nframes = int(round(duration * s.fps))
    intro = intro_layer(title, subtitle, s) if s.intro_title else None
    end_main, end_text = end_layers(logo, title, subtitle, credit, s)
    white = np.full((s.height, s.width, 3), 255, np.uint8)

    tmp = out.with_name(out.stem + ".rendering" + out.suffix)
    enc = pr.open_encoder(tmp, s, duration, music)
    pool = ThreadPoolExecutor(max_workers=max(1, min(3, (os.cpu_count() or 2) - 1)))
    futures: dict[int, object] = {}
    plates: dict[int, np.ndarray | None] = {}
    started = time.time()

    def build(shot: Shot):
        try:
            return make_plate(shot.path, s)
        except Exception as exc:  # unreadable / half-copied file: show the neighbours longer instead of failing
            print(f"\n  ! skipping {shot.path.name}: {exc}", file=sys.stderr)
            return None

    def shot_at(sh: Shot, t: float):
        if sh.index not in plates:
            plates[sh.index] = futures[sh.index].result()
        pl = plates[sh.index]
        return None if pl is None else shot_frame(pl, sh, t, s)

    try:
        for fi in range(nframes):
            t = fi / s.fps
            for sh in shots:                                  # prefetch 3 s ahead, free finished plates
                if sh.start - 3.0 <= t <= sh.end and sh.index not in futures:
                    futures[sh.index] = pool.submit(build, sh)
                if sh.end < t and plates.get(sh.index) is not None:
                    plates[sh.index] = None

            if t < photo_end:
                live = [sh for sh in shots if sh.start <= t < sh.end]
                frame = None
                for sh in live:                                # older first; the newer one fades in on top
                    img = shot_at(sh, t)
                    if img is None:
                        continue
                    a = smoothstep((t - sh.start) / s.xfade) if s.xfade > 0 and sh.index > 0 else 1.0
                    frame = img if frame is None or a >= 1 else cv2.addWeighted(img, a, frame, 1 - a, 0)
                if frame is None:
                    frame = np.zeros((s.height, s.width, 3), np.uint8)
                if intro is not None and shots:
                    first = shots[0]
                    a = min(smoothstep((t - 0.35) / 0.6), smoothstep((first.end - s.xfade - 0.2 - t) / 0.5))
                    frame = over(frame, intro, a)
                w = smoothstep((t - (photo_end - s.whiteout)) / s.whiteout) if s.whiteout > 0 else 0.0
                if w > 0:
                    frame = cv2.addWeighted(white, w, frame, 1 - w, 0)
            else:
                te = t - photo_end                             # end card on white
                frame = over(white, end_main, smoothstep((te - 0.15) / 0.7),
                             scale=0.965 + 0.035 * ease(te / max(0.1, s.end_hold)))
                if end_text is not None:
                    frame = over(frame, end_text, smoothstep((te - 0.55) / 0.6))

            enc.stdin.write(np.ascontiguousarray(frame).tobytes())
            if not quiet and (fi % s.fps == 0 or fi == nframes - 1):
                el = time.time() - started
                rate = (fi + 1) / max(el, 1e-6)
                eta = (nframes - fi - 1) / max(rate, 1e-6)
                print(f"\r  rendering {fi + 1}/{nframes} frames  {rate:5.1f} fps  ETA {eta:5.0f}s ",
                      end="", flush=True)
        enc.stdin.close()
        if enc.wait() != 0:
            raise SystemExit("ffmpeg failed: see message above")
        os.replace(tmp, out)
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
        if enc.poll() is None:
            enc.kill()
        if tmp.exists():
            tmp.unlink(missing_ok=True)
    if not quiet:
        print(f"\n  done -> {out}  ({duration:.1f}s, {len(shots)} photos, {time.time() - started:.0f}s)")
    return duration


# ─────────────────────────────── CLI ─────────────────────────────────────
def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description="Template 3: photo montage with slow moves and crossfades, "
                                             "fading to white on the event logo.")
    ap.add_argument("photos", type=Path, help="folder of photos")
    ap.add_argument("-o", "--output", type=Path, default=Path("montage.mp4"))
    ap.add_argument("-d", "--duration", type=float, help="target length in seconds (fits photos to it)")
    ap.add_argument("-m", "--music", type=Path, help="audio track (looped/trimmed, faded out)")
    ap.add_argument("-t", "--title", default="", help="event name: opening title, and end card if no logo")
    ap.add_argument("-s", "--subtitle", default="", help="second line, e.g. '5 December 2026 | Singapore'")
    ap.add_argument("-l", "--logo", type=Path, help="event logo for the end card (PNG with transparency is best)")
    ap.add_argument("--credit", default="", help="small line at the bottom of the end card")
    ap.add_argument("--no-intro-title", action="store_true", help="no title over the first photo")
    ap.add_argument("--ink", type=parse_hex, default=(11, 16, 48), help="end-card text colour (default #0b1030)")
    ap.add_argument("--hold", type=float, default=2.6, help="seconds per photo (when no -d)")
    ap.add_argument("--xfade", type=float, default=0.6, help="crossfade seconds, 0 = hard cuts")
    ap.add_argument("--zoom", type=float, default=0.10, help="push/pull amount, 0 = still photos")
    ap.add_argument("--end-hold", type=float, default=3.4, help="seconds on the end card")
    ap.add_argument("--limit", type=int, help="use at most N photos, picked evenly across the day")
    ap.add_argument("--order", choices=["time", "name", "random"], default="time")
    ap.add_argument("--size", type=pr.parse_size, default=(1920, 1080), help="e.g. 1920x1080, 3840x2160, 1080x1920")
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--seed", type=int, default=7, help="change for a different set of moves")
    ap.add_argument("--preview", action="store_true", help="fast half-res draft")
    ap.add_argument("--best", action="store_true", help="slower encode, best quality")
    args = ap.parse_args(argv)

    if not args.photos.is_dir():
        ap.error(f"not a folder: {args.photos}")
    for label, p in (("logo", args.logo), ("music", args.music)):
        if p and not p.exists():
            ap.error(f"{label} not found: {p}")
    if not 0 <= args.xfade < args.hold:
        ap.error("--xfade must be at least 0 and shorter than --hold")

    w, h = args.size
    s = Settings(width=w, height=h, fps=args.fps, hold=args.hold, xfade=args.xfade, zoom=max(0.0, args.zoom),
                 end_hold=max(0.5, args.end_hold), intro_title=not args.no_intro_title, ink=args.ink,
                 seed=args.seed)
    if args.preview:
        s.width, s.height, s.fps, s.preset, s.crf = s.width // 4 * 2, s.height // 4 * 2, 24, "ultrafast", 23
    if args.best:
        s.preset, s.crf = "slow", 16
    args.output = pr.mp4_path(args.output)

    photos = pr.list_photos(args.photos, args.order, s.seed)
    if not photos:
        print(f"No photos found in {args.photos}")
        return
    if args.limit:
        photos = pr.evenly_pick(photos, args.limit)
    s, n = fit_timing(len(photos), s, args.duration)
    if n < len(photos):
        print(f"  {len(photos)} photos won't fit in {args.duration:.0f}s: using {n}, picked evenly across the day")
        photos = pr.evenly_pick(photos, n)
    print(f"  {len(photos)} photos | {s.hold:.2f}s each | {s.xfade:.1f}s crossfades | "
          f"{total_duration(len(photos), s):.1f}s video")
    try:
        render(photos, args.output, s, args.title, args.subtitle, args.logo, args.credit, args.music)
    except KeyboardInterrupt:
        print("\n  stopped")


if __name__ == "__main__":
    main()
