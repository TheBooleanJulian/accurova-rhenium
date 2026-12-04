#!/usr/bin/env python3
"""
cinematic_reel.py — template 4: cinematic event montage (the fancy sibling of montage_reel.py).

Same input (a folder of event photos) and the same white end card, but the photos stop being flat slides:

  * 3D camera moves: every photo gets a depth map, so the camera can dolly in, orbit or crane and the
    foreground moves against the background (2.5D parallax).
  * Title behind the subject: the event name sits between the people and the room on the opening shot.
  * Depth transitions: the next photo arrives far-to-near (room first, people last), or replaces the
    current one background-first so its people linger for a beat; zoom-through into the subject; match cuts
    between similar shots, with the subjects lined up.
  * Cuts on the beat: with music, every cut lands on a beat (Rhenium's beats.py).
  * Depth whiteout: the last photo turns white from the back to the front before the logo.

All of it comes from analysing the photos (vision.py: depth + people, run locally); nothing is generated,
every pixel is still the photographer's. Without the AI models it falls back to flat moves and dissolves.

    python cinematic_reel.py PHOTOS_DIR -o recap.mp4 -t "Event Name 2026" -s "5 December 2026 | Singapore" \
        -l logo.png -m song.mp3
    python cinematic_reel.py PHOTOS_DIR -o draft.mp4 --preview       # half size
    python cinematic_reel.py PHOTOS_DIR -o recap.mp4 --stills        # contact sheet of key frames, no video
"""
from __future__ import annotations

import argparse
import math
import os
import random
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, replace
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

import montage_reel as mr
import polaroid_reel as pr
import vision

ROOT = Path(__file__).resolve().parent.parent
MARGIN = 1.16
MOVES = ("dolly_in", "orbit_right", "dolly_out", "orbit_left", "crane_up", "dolly_in")
TRANSITIONS = ("depth_swap", "depth_reveal", "zoom_through", "dissolve")


@dataclass
class Settings:
    width: int = 1920
    height: int = 1080
    fps: int = 30
    hold: float = 2.8           # seconds per photo (between cut centres) without music
    trans: float = 0.8          # transition length
    parallax: float = 0.028     # sideways travel of near vs far, as a fraction of the frame width
    dolly: float = 0.16         # how much nearer things grow on a dolly-in
    zoom: float = 0.08          # plain camera zoom on top of the depth move
    beats_per_shot: int = 0     # with music: 0 = pick so a shot is ~hold seconds
    whiteout: float = 1.3
    end_hold: float = 3.4
    intro_title: bool = True
    ink: tuple = (11, 16, 48)
    seed: int = 7
    preset: str = "medium"
    crf: int = 18


# ─────────────────────────────── photo prep ──────────────────────────────
@dataclass
class Prepared:
    plate: np.ndarray            # RGB, MARGIN x frame
    depth: np.ndarray            # float32 0 far .. 1 near, same size, smoothed for warping
    occluder: np.ndarray         # float32 0..1: what can stand in front of a title (people, or the nearest layer)
    subject: tuple               # plate px
    ai: bool
    spread: float
    sig: np.ndarray
    occluder_score: float = 0.0  # how good this photo is for the title-behind-subject shot


def _crop_rect(iw: int, ih: int, aspect: float, top_bias: float = 0.4) -> tuple[float, float, float, float]:
    """Same crop as polaroid_reel.crop_to_aspect, as fractions (x0, y0, x1, y1)."""
    if iw / ih > aspect:
        nw = ih * aspect
        x0 = (iw - nw) / 2
        return x0 / iw, 0.0, (x0 + nw) / iw, 1.0
    nh = iw / aspect
    y0 = (ih - nh) * top_bias
    return 0.0, y0 / ih, 1.0, (y0 + nh) / ih


def _resize_frac(m: np.ndarray, rect, w: int, h: int, interp=cv2.INTER_LINEAR) -> np.ndarray:
    mh, mw = m.shape[:2]
    x0, y0, x1, y1 = rect
    sub = m[int(round(y0 * mh)):max(int(round(y0 * mh)) + 1, int(round(y1 * mh))),
            int(round(x0 * mw)):max(int(round(x0 * mw)) + 1, int(round(x1 * mw)))]
    return cv2.resize(sub, (w, h), interpolation=interp)


def rigid_depth(depth: np.ndarray, people: np.ndarray, pw: int) -> np.ndarray:
    """Depth for warping, made of rigid layers: faces and bodies must never bend.
    Small detail (a nose nearer than the ears) is removed with a large median filter, and every person
    becomes one flat layer at their own median depth, so they move as a whole against the room."""
    k = max(5, int(pw * 0.03) | 1)
    d = cv2.medianBlur((depth * 255).astype(np.uint8), k).astype(np.float32) / 255
    on = (people > 0.5).astype(np.uint8)
    if on.any():
        n, lab, stats, _ = cv2.connectedComponentsWithStats(on)
        flat = d.copy()
        weight = np.zeros_like(d)
        grow = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (max(3, pw // 150),) * 2)
        for i in range(1, n):
            if stats[i, cv2.CC_STAT_AREA] < on.size * 0.002:
                continue
            comp = lab == i
            med = float(np.median(d[comp]))
            region = cv2.dilate(comp.astype(np.uint8), grow).astype(bool)
            flat[region] = med
            weight[region] = 1.0
        weight = cv2.GaussianBlur(weight, (0, 0), max(1.0, pw / 400))
        d = d * (1 - weight) + flat * weight
    return cv2.GaussianBlur(d, (0, 0), max(1.0, pw * 0.002))


def prepare(path: Path, s: Settings) -> Prepared:
    a = vision.analyse(path)
    pw, ph = int(s.width * MARGIN), int(s.height * MARGIN)
    img = pr.load_photo(path, max(pw, ph))
    ih, iw = img.shape[:2]
    fa = pw / ph
    if max((iw / ih) / fa, fa / (iw / ih)) < 1.35:                       # similar shape: cover crop
        rect = _crop_rect(iw, ih, fa)
        plate = pr.cover_resize(pr.crop_to_aspect(img, fa), pw, ph)
        depth = _resize_frac(a.depth, rect, pw, ph)
        people = _resize_frac(a.people, rect, pw, ph)
        sx, sy = (a.subject[0] - rect[0]) / (rect[2] - rect[0]), (a.subject[1] - rect[1]) / (rect[3] - rect[1])
    else:                                                                 # portrait etc: whole photo over blur, set back
        plate = mr.make_plate(path, replace(mr.Settings(), width=s.width, height=s.height))
        plate = cv2.resize(plate, (pw, ph))
        sc = min(pw * 0.94 / iw, ph * 0.94 / ih)
        nw, nh = int(iw * sc), int(ih * sc)
        x0, y0 = (pw - nw) // 2, (ph - nh) // 2
        depth = np.zeros((ph, pw), np.float32)
        people = np.zeros((ph, pw), np.float32)
        depth[y0:y0 + nh, x0:x0 + nw] = 0.25 + 0.75 * cv2.resize(a.depth, (nw, nh))
        people[y0:y0 + nh, x0:x0 + nw] = cv2.resize(a.people, (nw, nh))
        sx, sy = (x0 + a.subject[0] * nw) / pw, (y0 + a.subject[1] * nh) / ph
    sx, sy = float(np.clip(sx, 0.05, 0.95)), float(np.clip(sy, 0.05, 0.95))
    depth_w = rigid_depth(depth, people, pw)
    # occluder: people if found, otherwise the nearest layer when it is a clear band (crowd heads, a lectern)
    occ, score = people, 0.0
    area = float((people > 0.5).mean())
    if a.ai and 0.04 <= area <= 0.6:
        score = 1.0 + min(area, 0.3)
    elif a.ai and a.depth_spread > 0.18:
        near = np.clip((depth - np.percentile(depth, 72)) / 0.08, 0, 1).astype(np.float32)
        na = float((near > 0.5).mean())
        if 0.08 <= na <= 0.45:
            occ, score = near, 0.6
    occ = cv2.GaussianBlur(occ, (0, 0), max(1.0, pw / 900))
    return Prepared(plate, depth_w, occ, (sx * pw, sy * ph), a.ai, a.depth_spread, a.signature, score)


# ─────────────────────────────── camera ──────────────────────────────────
@dataclass
class Shot:
    index: int
    path: Path
    start: float
    end: float
    move: str
    amp: float = 1.0
    t_in: str = "cut"            # transition into this shot
    entry: tuple = (0.0, 0.0)    # match cut: screen offset (px) the shot starts at, eased to 0
    title: bool = False


def ease(x: float) -> float:
    x = min(1.0, max(0.0, x))
    return 0.7 * x + 0.3 * (0.5 - 0.5 * math.cos(math.pi * x))


def smooth(x):
    x = np.clip(x, 0.0, 1.0)
    return x * x * (3 - 2 * x)


@dataclass
class Cam:
    cx: float
    cy: float
    vw: float
    kd: float                    # depth zoom: near things scale by (1 + kd * rel)
    sx: float                    # parallax shift (plate px per unit depth difference)
    sy: float
    dref: float                  # depth that stays locked (the subject)
    extra: float = 1.0           # extra zoom toward the subject (zoom-through)
    off: tuple = (0.0, 0.0)      # screen-space offset in output px


def camera(shot: Shot, prep: Prepared, t: float, s: Settings) -> Cam:
    ph, pw = prep.plate.shape[:2]
    p = ease((t - shot.start) / max(1e-6, shot.end - shot.start))
    m, a = shot.move, shot.amp
    use_depth = prep.ai and prep.spread > 0.1
    par = s.parallax * s.width * a * (1.0 if use_depth else 0.0)
    kd_full = s.dolly * a if use_depth else 0.0
    base_vw = pw / (1 + s.zoom)
    subx, suby = prep.subject
    kd, sx, sy = 0.0, 0.0, 0.0
    if m == "dolly_in":
        vw = pw / (1 + s.zoom * (0.3 + 0.7 * p))
        kd = kd_full * p
        cx, cy = pw / 2 + (subx - pw / 2) * 0.35 * p, ph / 2 + (suby - ph / 2) * 0.25 * p
    elif m == "dolly_out":
        vw = pw / (1 + s.zoom * (1 - 0.7 * p))
        kd = kd_full * (1 - p)
        cx, cy = pw / 2 + (subx - pw / 2) * 0.35 * (1 - p), ph / 2 + (suby - ph / 2) * 0.25 * (1 - p)
    elif m in ("orbit_right", "orbit_left"):
        vw = base_vw
        d = 1 if m == "orbit_right" else -1
        sx = d * par * (p - 0.5) * 2                     # near layer slides across, far layer nearly still
        cx, cy = pw / 2 - d * pw * 0.02 * (p - 0.5), ph / 2
        kd = kd_full * 0.25
    else:  # crane_up
        vw = base_vw
        sy = par * 0.7 * (0.5 - p) * 2
        cx, cy = pw / 2, ph / 2 + ph * 0.025 * (0.5 - p)
        kd = kd_full * 0.2
    vh = vw * ph / pw
    cx = min(max(cx, vw / 2), pw - vw / 2)
    cy = min(max(cy, vh / 2), ph - vh / 2)
    # match cut: start where the previous subject was, settle into place over the transition
    q = 1 - float(smooth((t - shot.start) / max(1e-6, s.trans * 1.4)))
    off = (shot.entry[0] * q, shot.entry[1] * q)
    dref = float(prep.depth[int(np.clip(suby, 0, ph - 1)), int(np.clip(subx, 0, pw - 1))])
    return Cam(cx, cy, vw, kd, sx, sy, dref, 1.0, off)


class Warper:
    """Renders a plate through a camera with per-pixel depth parallax (cv2.remap)."""

    def __init__(self, s: Settings):
        self.s = s
        self.u = (np.arange(s.width, dtype=np.float32) + 0.5) / s.width - 0.5
        self.v = (np.arange(s.height, dtype=np.float32) + 0.5) / s.height - 0.5

    def maps(self, prep: Prepared, cam: Cam):
        s = self.s
        ph, pw = prep.plate.shape[:2]
        vw = cam.vw / cam.extra
        vh = vw * s.height / s.width
        # zoom-through scales about the subject, not the frame centre
        if cam.extra != 1.0:
            cx = prep.subject[0] + (cam.cx - prep.subject[0]) / cam.extra
            cy = prep.subject[1] + (cam.cy - prep.subject[1]) / cam.extra
        else:
            cx, cy = cam.cx, cam.cy
        k = vw / s.width
        X0 = cx + self.u[None, :] * vw - cam.off[0] * k
        Y0 = cy + self.v[:, None] * vh - cam.off[1] * k
        X0 = np.broadcast_to(X0, (s.height, s.width)).astype(np.float32)
        Y0 = np.broadcast_to(Y0, (s.height, s.width)).astype(np.float32)
        if cam.kd == 0 and cam.sx == 0 and cam.sy == 0:
            return X0, Y0, None
        def warp(D):
            rel = D - cam.dref
            scale = 1.0 / (1.0 + cam.kd * rel)
            return cx + (X0 - cx) * scale - cam.sx * rel, cy + (Y0 - cy) * scale - cam.sy * rel

        # depth is known where pixels come FROM, not where they land: look it up twice and let the nearer
        # layer win, so a person's edge stays on the person instead of leaving a ghost copy on the wall
        D = cv2.remap(prep.depth, X0, Y0, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        X1, Y1 = warp(D)
        D = np.maximum(D, cv2.remap(prep.depth, X1, Y1, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE))
        X, Y = warp(D)
        return X, Y, D

    def render(self, prep: Prepared, cam: Cam, want=()):
        X, Y, D = self.maps(prep, cam)
        img = cv2.remap(prep.plate, X, Y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
        out = {"img": img}
        if "depth" in want:
            out["depth"] = D if D is not None else cv2.remap(prep.depth, X, Y, cv2.INTER_LINEAR,
                                                             borderMode=cv2.BORDER_REPLICATE)
        if "occ" in want:
            out["occ"] = cv2.remap(prep.occluder, X, Y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
        return out

    def screen_pos(self, prep: Prepared, cam: Cam, px: float, py: float) -> tuple[float, float]:
        """Where a plate point lands on screen (ignoring parallax; good enough to line up match cuts)."""
        s = self.s
        k = s.width / cam.vw
        return (px - cam.cx) * k + s.width / 2 + cam.off[0], (py - cam.cy) * k + s.height / 2 + cam.off[1]


# ─────────────────────────────── timeline ────────────────────────────────
def cut_times(n: int, s: Settings, beats: list[float] | None) -> list[float]:
    """Times of the n-1 cuts between n photos, plus the end of the last photo (n values).
    With beats, every cut lands on a beat."""
    first = s.hold * 1.15                                          # opening shot breathes a little longer
    if not beats or len(beats) < 4:
        return [first + i * s.hold for i in range(n)]
    period = float(np.median(np.diff(beats)))
    k = s.beats_per_shot or max(1, round(s.hold / period))
    if k > 2 and k % 2:
        k += 1                                                      # even beat groups feel like phrases
    start = int(np.searchsorted(beats, first - period * 0.5))
    idx = [start + i * k for i in range(n)]
    if idx[-1] < len(beats):
        return [float(beats[i]) for i in idx]
    # track shorter than the edit: carry on at the same tempo past the last beat
    last = float(beats[-1])
    return [float(beats[i]) if i < len(beats) else last + (i - len(beats) + 1) * period for i in idx]


def total_duration(cuts: list[float], s: Settings) -> float:
    return cuts[-1] + s.trans / 2 + s.end_hold


def fit_count(n: int, s: Settings, duration: float | None) -> tuple[Settings, int]:
    """Fit the hold so n photos fill `duration` (without music; with music cuts follow the beat at ~hold)."""
    if not duration or n <= 0:
        return s, n
    room = duration - s.end_hold - s.trans / 2
    hold = room / (n + 0.15)
    if hold < 1.6:
        n = max(1, int(room / 1.6 - 0.15))
        hold = room / (n + 0.15)
    return replace(s, hold=min(hold, 5.0)), n


def plan(photos: list[Path], preps: dict[int, Prepared], s: Settings, beats: list[float] | None,
         warper: Warper) -> tuple[list[Shot], list[float]]:
    rng = random.Random(s.seed)
    n = len(photos)
    cuts = cut_times(n, s, beats)
    shots: list[Shot] = []
    prev_move, prev_tr = None, None
    since_zoom = 9
    for i, p in enumerate(photos):
        start = 0.0 if i == 0 else cuts[i - 1] - s.trans / 2
        end = cuts[i] + s.trans / 2
        pr_ = preps[i]
        move = rng.choice([m for m in MOVES if m != prev_move])
        if not (pr_.ai and pr_.spread > 0.1) and move.startswith("orbit"):
            move = "dolly_in"                                         # flat photo: orbit has nothing to show
        prev_move = move
        amp = float(np.clip(0.6 + pr_.spread * 1.2, 0.6, 1.0))
        tr = "cut"
        if i > 0:
            a, b = preps[i - 1], pr_
            sim = vision.similarity(a.sig, b.sig)
            both_depth = a.ai and b.ai and a.spread > 0.1 and b.spread > 0.1
            if sim > 0.72:
                tr = "match"
            else:
                options = [t for t in TRANSITIONS if t != prev_tr]
                if not both_depth:
                    options = [t for t in options if not t.startswith("depth")] or ["dissolve"]
                if since_zoom < 3:
                    options = [t for t in options if t != "zoom_through"] or ["dissolve"]
                weights = {"depth_swap": 3, "depth_reveal": 3, "zoom_through": 2, "dissolve": 1}
                tr = rng.choices(options, [weights[o] for o in options])[0]
            since_zoom = 0 if tr == "zoom_through" else since_zoom + 1
            prev_tr = tr
        shots.append(Shot(i, p, start, end, move, amp, tr, title=(i == 0 and s.intro_title)))
    # match cuts: start the new shot with its subject where the previous one's was
    for i in range(1, n):
        if shots[i].t_in != "match":
            continue
        a, b = shots[i - 1], shots[i]
        tc = b.start
        pa = warper.screen_pos(preps[i - 1], camera(a, preps[i - 1], tc, s), *preps[i - 1].subject)
        pb = warper.screen_pos(preps[i], camera(b, preps[i], tc, s), *preps[i].subject)
        lim = s.width * 0.12
        b.entry = (float(np.clip(pa[0] - pb[0], -lim, lim)), float(np.clip(pa[1] - pb[1], -lim, lim)))
    return shots, cuts


# ─────────────────────────────── title layers ────────────────────────────
def title_centre(occ: np.ndarray | None, th: int, H: int, subject_y: float | None = None) -> float:
    """Vertical centre for the title: where the people cover about a fifth of the letters (heads and
    shoulders cut into them), so it reads as behind them but stays legible."""
    lo, hi = H * 0.16 + th / 2, H * 0.74
    if occ is None:
        return float(np.clip((subject_y or H * 0.4) + th * 0.55, lo, hi))
    rows = occ.mean(axis=1)
    best, best_cost = lo, 9.0
    for yc in np.linspace(lo, hi, 40):
        cov = float(rows[int(yc - th / 2):int(yc + th / 2)].mean())
        cost = abs(cov - 0.2) + 0.15 * (yc - lo) / (hi - lo)         # nearest to 20 %, prefer higher
        if cov < 0.04:
            cost += 0.5                                              # nobody in front: no point
        if cost < best_cost:
            best, best_cost = yc, cost
    return float(best)


def behind_title_layer(title: str, subtitle: str, s: Settings, occ: np.ndarray | None = None,
                       subject_y: float | None = None) -> np.ndarray:
    """Big event name across the frame, placed so the subject's head overlaps it. RGBA."""
    W, H = s.width, s.height
    u = min(W, H) / 1080
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    text = title.upper()
    f = mr.fit_font(d, text, "ChakraPetch-Bold.ttf", int(190 * u), int(W * 0.9))
    l, t, r, b = d.textbbox((0, 0), text, font=f)
    th = b - t
    yc = title_centre(occ, th, H, subject_y)
    d.text(((W - (r - l)) / 2 - l, yc - th / 2 - t), text, font=f, fill=(255, 255, 255, 240))
    if subtitle:
        sf = mr.font("IBMPlexSans-SemiBold.ttf", int(34 * u))
        sw = mr.text_width(d, subtitle, sf)
        sh = sf.getbbox(subtitle)[3]
        d.text(((W - sw) / 2, yc - th / 2 - 30 * u - sh), subtitle, font=sf, fill=(255, 255, 255, 230))  # above: clear of heads
    return np.asarray(im)


# ─────────────────────────────── frame composer ──────────────────────────
class Composer:
    def __init__(self, photos, shots, preps_get, s: Settings, title: str, subtitle: str,
                 logo, credit: str, cuts):
        self.shots, self.get, self.s = shots, preps_get, s
        self.w = Warper(s)
        self.photo_end = cuts[-1] + s.trans / 2
        self.white = np.full((s.height, s.width, 3), 255, np.uint8)
        self.title, self.subtitle = title, subtitle
        self.end_main, self.end_text = mr.end_layers(logo, title, subtitle, credit, replace(mr.Settings(), width=s.width,
                                                                                             height=s.height, ink=s.ink))
        self._title_layer = None
        self._flat_title = None

    def shot_image(self, sh: Shot, t: float, want=(), extra: float = 1.0):
        prep = self.get(sh.index)
        cam = camera(sh, prep, t, self.s)
        cam.extra = extra
        return self.w.render(prep, cam, want)

    def title_over(self, sh: Shot, r: dict, t: float) -> np.ndarray:
        s = self.s
        img = r["img"]
        if not (sh.title and self.title):
            return img
        a = float(min(smooth((t - 0.45) / 0.7), smooth((sh.end - s.trans - 0.15 - t) / 0.5)))
        if a <= 0:
            return img
        prep = self.get(sh.index)
        if prep.occluder_score > 0 and "occ" in r:
            if self._title_layer is None:
                occ0 = self.w.render(prep, camera(sh, prep, sh.start + 1.0, s), ("occ",))["occ"]
                self._title_layer = behind_title_layer(self.title, self.subtitle, s, occ0)
            rise = (1 - a) * 0.03 * s.height
            layer = self._title_layer
            if rise > 0.5:
                layer = cv2.warpAffine(layer, np.float32([[1, 0, 0], [0, 1, rise]]), (s.width, s.height))
            dim = img.astype(np.float32) * (1 - 0.18 * a)               # slight dim so white text reads
            withtext = mr.over(dim.astype(np.uint8), layer, a).astype(np.float32)
            occ = r["occ"][..., None]
            return (withtext * (1 - occ) + img.astype(np.float32) * occ).astype(np.uint8)
        if self._flat_title is None:
            self._flat_title = mr.intro_layer(self.title, self.subtitle, replace(mr.Settings(), width=s.width,
                                                                                 height=s.height))
        return mr.over(img, self._flat_title, a)

    def frame(self, t: float) -> np.ndarray:
        s = self.s
        if t >= self.photo_end:
            te = t - self.photo_end
            f = mr.over(self.white, self.end_main, mr.smoothstep((te - 0.15) / 0.7),
                        scale=0.965 + 0.035 * mr.ease(te / max(0.1, s.end_hold)))
            if self.end_text is not None:
                f = mr.over(f, self.end_text, mr.smoothstep((te - 0.55) / 0.6))
            return f
        live = [sh for sh in self.shots if sh.start <= t < sh.end]
        if not live:
            return np.zeros((s.height, s.width, 3), np.uint8)
        last = self.shots[-1]
        if len(live) == 1:
            sh = live[0]
            want = ("occ",) if sh.title else ()
            if sh is last:
                want = want + ("depth",)
            r = self.shot_image(sh, t, want)
            img = self.title_over(sh, r, t)
        else:
            a_sh, b_sh = live[0], live[-1]
            p = (t - b_sh.start) / s.trans
            img = self.transition(a_sh, b_sh, t, float(np.clip(p, 0, 1)))
            r = None
        if live[-1] is last and len(live) == 1:
            img = self.whiteout(img, r, t)
        return img

    def transition(self, a: Shot, b: Shot, t: float, p: float) -> np.ndarray:
        kind = b.t_in
        if kind == "zoom_through":
            # A rushes into its subject, a flash, B arrives from inside its subject
            if p < 0.5:
                q = p / 0.5
                img = self.shot_image(a, t, extra=1 + 0.9 * q ** 2.2)["img"]
                img = self.radial_blur(img, 0.12 * q)
            else:
                q = (1 - p) / 0.5
                img = self.shot_image(b, t, extra=1 + 0.9 * q ** 2.2)["img"]
                img = self.radial_blur(img, 0.12 * q)
            flash = 0.55 * float(math.exp(-((p - 0.5) / 0.09) ** 2))
            return cv2.addWeighted(self.white, flash, img, 1 - flash, 0)
        want_a = ("depth",) if kind == "depth_swap" else ()
        want_b = ("depth",) if kind == "depth_reveal" else ()
        ra = self.shot_image(a, t, want_a + (("occ",) if a.title else ()))
        rb = self.shot_image(b, t, want_b)
        ia = self.title_over(a, ra, t) if a.title else ra["img"]
        ib = rb["img"]
        if kind == "depth_swap":       # A's room dissolves into B first, A's people last
            D = ra["depth"]
            m = smooth((p * 1.5 - D) / 0.5)
        elif kind == "depth_reveal":   # B builds up from its background to its foreground
            D = rb["depth"]
            m = smooth((p * 1.5 - (1 - D)) / 0.5)
        else:                          # dissolve / match (match is mostly the subject alignment)
            m = np.full((1, 1), float(smooth(p)), np.float32)
        m = m.astype(np.float32)[..., None] if m.ndim == 2 else m[..., None]
        out = ia.astype(np.float32) * (1 - m) + ib.astype(np.float32) * m
        return out.astype(np.uint8)

    def whiteout(self, img: np.ndarray, r, t: float) -> np.ndarray:
        s = self.s
        p = (t - (self.photo_end - s.whiteout)) / s.whiteout
        if p <= 0:
            return img
        if r is not None and "depth" in r and self.get(self.shots[-1].index).ai:
            m = smooth((p * 1.6 - (1 - r["depth"])) / 0.6)[..., None]     # the back of the room goes first
        else:
            m = np.float32(smooth(p))
        return (img.astype(np.float32) * (1 - m) + 255.0 * m).astype(np.uint8)

    def radial_blur(self, img: np.ndarray, amount: float) -> np.ndarray:
        if amount < 0.01:
            return img
        h, w = img.shape[:2]
        acc = img.astype(np.float32)
        for i in range(1, 4):
            sc = 1 + amount * i / 3
            M = cv2.getRotationMatrix2D((w / 2, h / 2), 0, sc)
            acc += cv2.warpAffine(img, M, (w, h), borderMode=cv2.BORDER_REFLECT).astype(np.float32)
        return (acc / 4).astype(np.uint8)


# ─────────────────────────────── render ──────────────────────────────────
def analyse_all(photos: list[Path], s: Settings, quiet=False) -> dict[int, Prepared]:
    """Analyse every photo up front (cached on disk, so re-renders are quick)."""
    preps: dict[int, Prepared] = {}
    started = time.time()
    for i, p in enumerate(photos):
        try:
            preps[i] = prepare(p, s)
        except Exception as exc:
            print(f"\n  ! skipping {p.name}: {exc}", file=sys.stderr)
        if not quiet:
            print(f"\r  analysing photos {i + 1}/{len(photos)}  ({time.time() - started:.0f}s)", end="", flush=True)
    if not quiet:
        print()
    return preps


def setup(photos, s, music, quiet=False):
    preps_full = analyse_all(photos, s, quiet)
    keep = [i for i in range(len(photos)) if i in preps_full]
    photos = [photos[i] for i in keep]
    preps = {j: preps_full[i] for j, i in enumerate(keep)}
    # title shot: the best "subject in front of the room" among the first few photos goes first
    if s.intro_title and len(photos) > 1:
        cand = list(range(min(4, len(photos))))
        best = max(cand, key=lambda i: preps[i].occluder_score)
        if preps[best].occluder_score > 0 and best != 0:
            photos.insert(0, photos.pop(best))
            order = [best] + [i for i in range(len(preps)) if i != best]
            preps = {j: preps[i] for j, i in enumerate(order)}
    beats = None
    if music:
        try:
            sys.path.insert(0, str(ROOT))
            import beats as bt  # Rhenium's beat finder (numpy)
            beats = bt.detect(str(music))["beats"]
            if not quiet:
                print(f"  music: {len(beats)} beats found, cuts will land on them")
        except Exception as exc:
            print(f"  ! beat detection failed ({exc}); cutting on a steady rhythm instead", file=sys.stderr)
    return photos, preps, beats


def render(photos: list[Path], out: Path, s: Settings, title="", subtitle="", logo=None, credit="",
           music=None, quiet=False, stills=False) -> float:
    photos, preps, beats = setup(photos, s, music, quiet)
    if not photos:
        raise SystemExit("No readable photos")
    warper = Warper(s)
    shots, cuts = plan(photos, preps, s, beats, warper)
    comp = Composer(photos, shots, lambda i: preps[i], s, title, subtitle, logo, credit, cuts)
    duration = total_duration(cuts, s)
    if not quiet:
        kinds = [sh.t_in for sh in shots[1:]]
        print(f"  {len(shots)} photos | {duration:.1f}s | transitions: "
              + ", ".join(f"{k} x{kinds.count(k)}" for k in sorted(set(kinds))))
    if stills:
        return write_stills(comp, shots, cuts, out, s, duration)

    nframes = int(round(duration * s.fps))
    tmp = out.with_name(out.stem + ".rendering" + out.suffix)
    enc = pr.open_encoder(tmp, s, duration, music)
    pool = ThreadPoolExecutor(max_workers=2)
    started = time.time()
    try:
        # frames are independent: render the next one while the current one is written
        fut = pool.submit(comp.frame, 0.0)
        for fi in range(nframes):
            frame = fut.result()
            if fi + 1 < nframes:
                fut = pool.submit(comp.frame, (fi + 1) / s.fps)
            enc.stdin.write(np.ascontiguousarray(frame).tobytes())
            if not quiet and (fi % s.fps == 0 or fi == nframes - 1):
                el = time.time() - started
                rate = (fi + 1) / max(el, 1e-6)
                print(f"\r  rendering {fi + 1}/{nframes} frames  {rate:5.1f} fps  ETA "
                      f"{(nframes - fi - 1) / max(rate, 1e-6):5.0f}s ", end="", flush=True)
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


def write_stills(comp: Composer, shots: list[Shot], cuts, out: Path, s: Settings, duration: float) -> float:
    """Contact sheet: each shot's middle, each transition's middle, the whiteout and the end card."""
    marks = []
    for i, sh in enumerate(shots):
        if i == 0 and sh.title:
            marks.append((sh.start + 1.4, "title"))
        else:
            marks.append(((sh.start + sh.end) / 2, sh.move))
        if i + 1 < len(shots):
            marks.append((cuts[i], shots[i + 1].t_in))
    marks += [(comp.photo_end - s.whiteout * 0.4, "whiteout"), (duration - 0.3, "end card")]
    tw = 480
    th = int(tw * s.height / s.width)
    cols = 4
    rows = math.ceil(len(marks) / cols)
    sheet = Image.new("RGB", (cols * tw, rows * (th + 30)), (11, 14, 26))
    d = ImageDraw.Draw(sheet)
    f = mr.font("IBMPlexSans-Regular.ttf", 18)
    for k, (t, label) in enumerate(marks):
        im = Image.fromarray(comp.frame(t)).resize((tw, th), Image.LANCZOS)
        x, y = (k % cols) * tw, (k // cols) * (th + 30)
        sheet.paste(im, (x, y))
        d.text((x + 8, y + th + 5), f"{t:5.1f}s  {label}", font=f, fill=(232, 236, 255))
    path = out.with_suffix(".stills.jpg")
    sheet.save(path, quality=90)
    print(f"  stills -> {path}")
    return duration


# ─────────────────────────────── CLI ─────────────────────────────────────
def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description="Template 4: cinematic montage with depth camera moves, a title "
                                             "behind the subject, depth transitions and beat-synced cuts.")
    ap.add_argument("photos", type=Path, help="folder of photos")
    ap.add_argument("-o", "--output", type=Path, default=Path("cinematic.mp4"))
    ap.add_argument("-d", "--duration", type=float, help="target length in seconds, without music")
    ap.add_argument("-m", "--music", type=Path, help="audio track: cuts land on its beats")
    ap.add_argument("-t", "--title", default="", help="event name: behind the subject on the opening shot, end card")
    ap.add_argument("-s", "--subtitle", default="", help="second line, e.g. '5 December 2026 | Singapore'")
    ap.add_argument("-l", "--logo", type=Path, help="end-card logo (PNG with transparency is best)")
    ap.add_argument("--credit", default="", help="small line at the bottom of the end card")
    ap.add_argument("--no-intro-title", action="store_true")
    ap.add_argument("--ink", type=mr.parse_hex, default=(11, 16, 48), help="end-card text colour")
    ap.add_argument("--hold", type=float, default=2.8, help="seconds per photo (with music: rounded to beats)")
    ap.add_argument("--beats-per-shot", type=int, default=0, help="with music: beats per photo (0 = auto)")
    ap.add_argument("--trans", type=float, default=0.8, help="transition seconds")
    ap.add_argument("--depth", type=float, default=1.0, help="strength of the 3D moves, 0 = flat")
    ap.add_argument("--end-hold", type=float, default=3.4)
    ap.add_argument("--limit", type=int)
    ap.add_argument("--order", choices=["time", "name", "random"], default="time")
    ap.add_argument("--size", type=pr.parse_size, default=(1920, 1080))
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--seed", type=int, default=7, help="change for different moves and transitions")
    ap.add_argument("--stills", action="store_true", help="contact sheet of key frames instead of the video")
    ap.add_argument("--preview", action="store_true", help="fast half-res draft")
    ap.add_argument("--best", action="store_true")
    args = ap.parse_args(argv)

    if not args.photos.is_dir():
        ap.error(f"not a folder: {args.photos}")
    for label, p in (("logo", args.logo), ("music", args.music)):
        if p and not p.exists():
            ap.error(f"{label} not found: {p}")
    if not 0.2 <= args.trans < args.hold:
        ap.error("--trans must be at least 0.2 and shorter than --hold")
    w, h = args.size
    dep = max(0.0, args.depth)
    s = Settings(width=w, height=h, fps=args.fps, hold=args.hold, trans=args.trans,
                 parallax=0.028 * dep, dolly=0.16 * dep, beats_per_shot=max(0, args.beats_per_shot),
                 end_hold=max(0.5, args.end_hold), intro_title=not args.no_intro_title, ink=args.ink, seed=args.seed)
    if args.preview:
        s.width, s.height, s.fps, s.preset, s.crf = s.width // 4 * 2, s.height // 4 * 2, 24, "ultrafast", 23
    if args.best:
        s.preset, s.crf = "slow", 16
    args.output = pr.mp4_path(args.output)
    if not vision.ai_available():
        print("  note: onnxruntime is not installed, so no depth or people detection: flat moves and dissolves. "
              "Run setup.bat (or pip install onnxruntime) for the full effect.")

    photos = pr.list_photos(args.photos, args.order, s.seed)
    if not photos:
        print(f"No photos found in {args.photos}")
        return
    if args.limit:
        photos = pr.evenly_pick(photos, args.limit)
    if not args.music:
        s, n = fit_count(len(photos), s, args.duration)
        if n < len(photos):
            print(f"  {len(photos)} photos won't fit in {args.duration:.0f}s: using {n}, picked evenly")
            photos = pr.evenly_pick(photos, n)
    try:
        render(photos, args.output, s, args.title, args.subtitle, args.logo, args.credit, args.music,
               stills=args.stills)
    except KeyboardInterrupt:
        print("\n  stopped")


if __name__ == "__main__":
    main()
