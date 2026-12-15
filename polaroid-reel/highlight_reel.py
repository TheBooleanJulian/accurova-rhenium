#!/usr/bin/env python3
"""
highlight_reel.py — template 5: post-event highlight video from unculled event videos.

M1 (this milestone): ingest + shot segmentation + stills contact sheet.
Point it at a folder of camera-original event videos; it probes each file,
runs one cached ffmpeg analysis pass (scdet + signalstats + blurdetect +
ebur128/silence), segments shots with flash/pan guards, and writes a stills
sheet of every detected shot plus a JSON manifest — the WORKFLOW.md approval
artefact. Scoring/selection (M2) and rendering (M3) build on the same cache.

Usage:
  python highlight_reel.py "D:/Event/videos" --stills
  python highlight_reel.py "D:/Event/videos" -o highlights --threshold 12
"""
import argparse
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, str(Path(__file__).resolve().parent))
import polaroid_reel as pr  # noqa: E402  (ffmpeg_exe, VIDEO_EXTS)

VERSION = 1
VIDEO_EXTS = pr.VIDEO_EXTS | {".mts", ".m2ts"}


@dataclass
class Settings:
    threshold: float = 10.0        # scdet score needed for a cut (good range 8-14)
    adaptive_factor: float = 3.0   # cut score must also beat rolling-median mafd by this
    flash_hamming: int = 12        # dHash distance at/below this = same scene (flash guard)
    min_shot: float = 0.8          # shots shorter than this merge into a neighbour
    handle: float = 0.4            # seconds trimmed each side when judging usability
    min_usable: float = 1.2        # usable seconds needed after handles
    order: str = "time"            # time (creation_time -> mtime -> name) or name
    recursive: bool = False
    analysis_width: int = 320
    # M2 selection
    target: float = 60.0           # target highlight length, seconds (D2: 30/60/90 presets)
    max_shots: int = 0             # cap on selected shots (0 = no cap)
    per_source_cap: int = 3        # max clips per source file
    per_source_frac: float = 0.25  # ...or this fraction of target, whichever binds first
    bucket_frac: float = 0.08      # temporal bucket size as a fraction of the event timeline
    min_gap: float = 5.0           # seconds between accepted shots in the same file
    dup_hamming: int = 10          # dHash distance at/below this = near-duplicate
    window_min: float = 2.0        # selected sub-window clamp
    window_max: float = 5.0
    weights: dict = field(default_factory=lambda: {
        "sharp": 0.30, "exposure": 0.25, "audio": 0.20, "motion": 0.15, "duration_fit": 0.10})


@dataclass
class Shot:
    id: str
    source: Path
    start: float
    end: float
    cut_score: float = 0.0         # scdet score at the cut that opened this shot
    # M2 scoring/selection (filled by score_shots/select_shots)
    sub: dict = field(default_factory=dict)
    score: float = 0.0
    reason: str = ""
    flags: list = field(default_factory=list)
    bucket: int = -1
    hash: int | None = None
    win_start: float = 0.0         # selected sub-window (source time)
    win_end: float = 0.0
    event_t: float = 0.0           # position on the folder-wide event timeline

    @property
    def dur(self) -> float:
        return self.end - self.start

    def usable(self, s: Settings) -> bool:
        return self.dur - 2 * s.handle >= s.min_usable


# ─────────────────────────────── ingest ────────────────────────────────────
def ffprobe_exe() -> str | None:
    exe = shutil.which("ffprobe")
    if exe:
        return exe
    sibling = Path(pr.ffmpeg_exe()).with_name("ffprobe")
    return str(sibling) if sibling.exists() else None


def probe(path: Path) -> dict:
    """Duration, streams, fps, rotation, creation_time — ffprobe if present,
    else parsed from `ffmpeg -i` (imageio-ffmpeg ships no ffprobe)."""
    info = {"duration": None, "width": None, "height": None, "fps": None,
            "rotation": 0, "has_audio": False, "creation_time": None}
    exe = ffprobe_exe()
    if exe:
        r = subprocess.run([exe, "-v", "quiet", "-print_format", "json",
                            "-show_format", "-show_streams", str(path)],
                           capture_output=True, text=True)
        try:
            data = json.loads(r.stdout)
            fmt = data.get("format", {})
            info["duration"] = float(fmt["duration"]) if fmt.get("duration") else None
            info["creation_time"] = (fmt.get("tags") or {}).get("creation_time")
            for st in data.get("streams", []):
                if st.get("codec_type") == "video" and info["width"] is None:
                    info["width"], info["height"] = st.get("width"), st.get("height")
                    rate = st.get("avg_frame_rate") or st.get("r_frame_rate") or ""
                    if "/" in rate:
                        num, den = rate.split("/")
                        info["fps"] = float(num) / float(den) if float(den) else None
                    for side in st.get("side_data_list") or []:
                        if "rotation" in side:
                            info["rotation"] = int(side["rotation"])
                    info["creation_time"] = info["creation_time"] or (st.get("tags") or {}).get("creation_time")
                if st.get("codec_type") == "audio":
                    info["has_audio"] = True
            return info
        except Exception:
            pass
    r = subprocess.run([pr.ffmpeg_exe(), "-hide_banner", "-i", str(path)],
                       capture_output=True, text=True)
    err = r.stderr
    m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", err)
    if m:
        info["duration"] = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    m = re.search(r"creation_time\s*:\s*(\S+)", err)
    if m:
        info["creation_time"] = m.group(1)
    m = re.search(r"Video:.*?(\d{3,5})x(\d{3,5}).*?([\d.]+) fps", err)
    if m:
        info["width"], info["height"], info["fps"] = int(m.group(1)), int(m.group(2)), float(m.group(3))
    info["has_audio"] = "Audio:" in err
    return info


def _time_key(path: Path, info: dict) -> tuple[float, str]:
    ct = info.get("creation_time")
    if ct:
        try:
            ts = datetime.fromisoformat(ct.replace("Z", "+00:00")).timestamp()
            return ts, "creation_time"
        except ValueError:
            pass
    return path.stat().st_mtime, "mtime"


def list_videos(folder: Path, s: Settings) -> list[tuple[Path, dict]]:
    it = folder.rglob("*") if s.recursive else folder.iterdir()
    files = [p for p in it if p.is_file() and p.suffix.lower() in VIDEO_EXTS
             and not p.name.startswith(".")]
    out = []
    for p in files:
        info = probe(p)
        if not info["duration"]:
            print(f"  skip (unreadable): {p.name}")
            continue
        info["_t"], info["_t_basis"] = _time_key(p, info)
        out.append((p, info))
    if s.order == "name":
        out.sort(key=lambda x: x[0].name.lower())
    else:
        out.sort(key=lambda x: (x[1]["_t"], x[0].name.lower()))
    return out


# ─────────────────────────────── analysis ──────────────────────────────────
def capabilities() -> dict:
    r = subprocess.run([pr.ffmpeg_exe(), "-hide_banner", "-filters"],
                       capture_output=True, text=True)
    names = set(re.findall(r"^\s*\S+\s+(\w+)\s", r.stdout, re.M))
    return {f: f in names for f in ("scdet", "signalstats", "blurdetect", "ebur128")}


def _parse_metadata(text: str) -> list[dict]:
    frames, cur = [], None
    for line in text.splitlines():
        if line.startswith("frame:"):
            m = re.search(r"pts_time:([\d.]+)", line)
            cur = {"t": float(m.group(1)) if m else 0.0}
            frames.append(cur)
        elif "=" in line and cur is not None:
            k, v = line.split("=", 1)
            try:
                val = float(v)
                if math.isfinite(val):      # ebur128/blurdetect emit -inf/nan on silence/black
                    cur[k.strip()] = val
            except ValueError:
                pass
    return frames


def analyse_video(path: Path, s: Settings, caps: dict) -> dict:
    """One decode: scdet + signalstats (+ blurdetect when available)."""
    path = path.resolve()   # ffmpeg runs in a temp cwd (metadata file), so be absolute
    with tempfile.TemporaryDirectory() as td:
        meta = Path(td) / "meta.txt"
        chain = [f"scale={s.analysis_width}:-2", "scdet=threshold=0", "signalstats"]
        if caps.get("blurdetect"):
            chain.append("blurdetect")
        chain.append(f"metadata=print:file={meta.name}")
        subprocess.run([pr.ffmpeg_exe(), "-y", "-loglevel", "error", "-i", str(path),
                        "-an", "-vf", ",".join(chain), "-f", "null", "-"],
                       cwd=td, capture_output=True, text=True, check=True)
        frames = _parse_metadata(meta.read_text())
    def series(key):
        return [round(f.get(key, 0.0), 3) for f in frames]
    out = {
        "t": series("t"), "scd_score": series("lavfi.scd.score"),
        "scd_mafd": series("lavfi.scd.mafd"), "yavg": series("lavfi.signalstats.YAVG"),
        "ydif": series("lavfi.signalstats.YDIF"), "yhigh": series("lavfi.signalstats.YHIGH"),
        "ylow": series("lavfi.signalstats.YLOW"),
        "blur": series("lavfi.blur") if caps.get("blurdetect") else [],
        "blur_fallback": not caps.get("blurdetect"),
    }
    if out["blur_fallback"]:
        out["blur"] = _laplacian_series(path, out["t"])
    return out


def _laplacian_series(path: Path, times: list[float]) -> list[float]:
    """Sharpness fallback when blurdetect is missing: Laplacian variance at 1 fps,
    expanded to the frame series (M2 scoring treats it as approximate)."""
    if not times:
        return []
    vals = {}
    dur = times[-1]
    t = 0.0
    while t <= dur:
        fr = grab_frame(path, t, 160)
        if fr is not None:
            g = np.asarray(fr.convert("L"), dtype=np.float32)
            lap = (-4 * g[1:-1, 1:-1] + g[:-2, 1:-1] + g[2:, 1:-1] + g[1:-1, :-2] + g[1:-1, 2:])
            vals[round(t)] = float(lap.var())
        t += 1.0
    return [round(vals.get(round(tt), 0.0), 3) for tt in times]


def analyse_audio(path: Path) -> dict:
    """Momentary/short-term loudness (ebur128) + silence ranges. Empty when no audio."""
    path = path.resolve()
    with tempfile.TemporaryDirectory() as td:
        meta = Path(td) / "audio.txt"
        r = subprocess.run([pr.ffmpeg_exe(), "-y", "-loglevel", "info", "-i", str(path),
                            "-vn", "-af", f"ebur128=metadata=1,ametadata=print:file={meta.name},"
                                           "silencedetect=noise=-35dB:d=0.45",
                            "-f", "null", "-"], cwd=td, capture_output=True, text=True)
        frames = _parse_metadata(meta.read_text()) if meta.exists() else []
    starts = [float(x) for x in re.findall(r"silence_start: ([\d.]+)", r.stderr)]
    ends = [float(x) for x in re.findall(r"silence_end: ([\d.]+)", r.stderr)]
    silences = [[a, b] for a, b in zip(starts, ends)]
    return {
        "t": [round(f["t"], 3) for f in frames],
        "loud_m": [round(f.get("lavfi.r128.M", -120.0), 2) for f in frames],
        "loud_s": [round(f.get("lavfi.r128.S", -120.0), 2) for f in frames],
        "silences": silences,
    }


def cache_dir() -> Path:
    d = Path.home() / ".accurova-rhenium" / "cache" / "highlights"
    d.mkdir(parents=True, exist_ok=True)
    return d


_FFMPEG_MAJOR = None


def _ffmpeg_major() -> str:
    global _FFMPEG_MAJOR
    if _FFMPEG_MAJOR is not None:
        return _FFMPEG_MAJOR
    r = subprocess.run([pr.ffmpeg_exe(), "-version"], capture_output=True, text=True)
    m = re.search(r"ffmpeg version (\d+)", r.stdout)
    _FFMPEG_MAJOR = m.group(1) if m else "?"
    return _FFMPEG_MAJOR


def analyse_cached(path: Path, info: dict, s: Settings, caps: dict) -> tuple[dict, bool]:
    """Returns (analysis, from_cache). Cache key: path+size+mtime+params+VERSION+ffmpeg major."""
    st = path.stat()
    key_src = "|".join([str(path.resolve()), str(st.st_size), str(int(st.st_mtime)),
                        str(s.analysis_width), str(VERSION), _ffmpeg_major()])
    key = hashlib.sha1(key_src.encode()).hexdigest()
    cf = cache_dir() / f"{key}.json"
    if cf.exists():
        try:
            return json.loads(cf.read_text()), True
        except Exception:
            pass
    video = analyse_video(path, s, caps)
    audio = analyse_audio(path) if info["has_audio"] else {"t": [], "loud_m": [], "loud_s": [], "silences": []}
    data = {"key": key, "video": video, "audio": audio}
    tmp = cf.with_suffix(".tmp")
    tmp.write_text(json.dumps(data))
    os.replace(tmp, cf)
    return data, False


# ─────────────────────────────── segmentation ──────────────────────────────
def dhash(img: Image.Image) -> int:
    g = np.asarray(img.convert("L").resize((9, 8)), dtype=np.int16)
    bits = (g[:, 1:] > g[:, :-1]).flatten()
    h = 0
    for b in bits:
        h = (h << 1) | int(b)
    return h


def grab_frame(path: Path, t: float, width: int = 480) -> Image.Image | None:
    r = subprocess.run([pr.ffmpeg_exe(), "-y", "-loglevel", "error", "-ss", f"{max(t, 0):.3f}",
                        "-i", str(path), "-frames:v", "1", "-vf", f"scale={width}:-2",
                        "-f", "image2pipe", "-vcodec", "png", "-"], capture_output=True)
    if r.returncode != 0 or not r.stdout:
        return None
    import io
    return Image.open(io.BytesIO(r.stdout)).convert("RGB")


def hamming(a: int, b: int) -> int:
    return bin(a ^ b).count("1")


def _same_scene(before, after, s: Settings) -> bool:
    """before/after: dHash int, or (dHash, mean_luma, std_luma). Near-uniform
    frames (black/gray cards) have uninformative hashes, so fall back to the
    mean-luma jump for those."""
    if isinstance(before, tuple) and isinstance(after, tuple):
        (ha, ma, sa), (hb, mb, sb) = before, after
        if sa < 5 and sb < 5:
            return abs(ma - mb) <= 20
        return hamming(ha, hb) <= s.flash_hamming
    return hamming(before, after) <= s.flash_hamming


def find_cuts(times, scores, mafd, s: Settings, hash_at=None) -> list[tuple[float, float]]:
    """Cut points (time, score). Pure logic: hash_at(t)->int|None supplies the
    flash guard's dHash (None disables the guard for that cut)."""
    cuts = []
    n = len(times)
    for i in range(1, n):
        score = scores[i]
        if score <= s.threshold:
            continue
        # Adaptive guard: a cut spikes above the local baseline; a pan/motion
        # ramp sustains it. Baseline = 75th percentile of neighbouring scores
        # within +-2 s (excluding this frame).
        neighbours = [scores[j] for j in range(n)
                      if j != i and abs(times[j] - times[i]) <= 2.0]
        base = float(np.percentile(neighbours, 75)) if neighbours else 0.0
        if score <= s.adaptive_factor * max(base, 0.001):
            continue                      # pan/motion ramp, not a cut
        t = times[i]
        if hash_at is not None:
            before, after = hash_at(t - 0.3), hash_at(t + 0.3)
            if before is not None and after is not None and _same_scene(before, after, s):
                continue                  # same scene: flash/strobe transient
        cuts.append((t, score))
    return cuts


def segment(duration: float, cuts: list[tuple[float, float]], s: Settings) -> list[tuple[float, float, float]]:
    """(start, end, opening cut score) shots; sub-min_shot fragments merge into neighbours."""
    bounds = [(0.0, 0.0)] + cuts + [(duration, 0.0)]
    shots = [[bounds[i][0], bounds[i + 1][0], bounds[i][1]] for i in range(len(bounds) - 1)]
    merged = []
    for idx, sh in enumerate(shots):
        if sh[1] - sh[0] < s.min_shot and idx + 1 < len(shots):
            shots[idx + 1][0] = sh[0]     # fragment joins the following shot (keeps its start cut)
            shots[idx + 1][2] = sh[2]
        elif merged and sh[1] - sh[0] < s.min_shot:
            merged[-1][1] = sh[1]         # trailing fragment joins the previous shot
        else:
            merged.append(sh)
    return [(a, b, sc) for a, b, sc in merged if b - a > 0.02]


def shots_for_file(path: Path, info: dict, analysis: dict, s: Settings, file_idx: int) -> list[Shot]:
    v = analysis["video"]
    def hash_at(t):
        fr = grab_frame(path, min(max(t, 0.0), info["duration"] - 0.05), 160)
        if fr is None:
            return None
        g = np.asarray(fr.convert("L"), dtype=np.float32)
        return (dhash(fr), float(g.mean()), float(g.std()))
    cuts = find_cuts(v["t"], v["scd_score"], v["scd_mafd"], s, hash_at)
    raw = segment(info["duration"], cuts, s)
    return [Shot(id=f"f{file_idx:02d}s{i:03d}", source=path, start=a, end=b, cut_score=sc)
            for i, (a, b, sc) in enumerate(raw)]


# ─────────────────────────────── scoring (M2) ──────────────────────────────
def _slice(series, times, a, b):
    return [v for t, v in zip(times, series) if a <= t < b]


def _pct_rank(values: list[float], v: float) -> float:
    if not values:
        return 0.5
    return float(np.mean([x <= v for x in values]))


def shot_aggregates(sh: Shot, analysis: dict) -> dict:
    v, a = analysis["video"], analysis["audio"]
    yavg = _slice(v["yavg"], v["t"], sh.start, sh.end) or [0.0]
    ydif = _slice(v["ydif"], v["t"], sh.start, sh.end) or [0.0]
    blur = _slice(v["blur"], v["t"], sh.start, sh.end) or [0.0]
    yhigh = _slice(v["yhigh"], v["t"], sh.start, sh.end) or [0.0]
    ylow = _slice(v["ylow"], v["t"], sh.start, sh.end) or [0.0]
    loud_s = _slice(a["loud_s"], a["t"], sh.start, sh.end)
    loud_m = _slice(a["loud_m"], a["t"], sh.start, sh.end)
    onsets = sum(1 for x, y in zip(loud_m, loud_m[1:]) if y - x > 6.0)
    return {
        "black_frac": float(np.mean([y < 20 for y in yavg])),
        "frozen_frac": float(np.mean([d < 0.5 for d in ydif])),
        "blur_med": float(np.median(blur)),
        "yavg_med": float(np.median(yavg)),
        "clip_frac": float(np.mean([(h > 250 or l < 5) for h, l in zip(yhigh, ylow)])),
        "ydif_med": float(np.median(ydif)),
        "ydif_p90": float(np.percentile(ydif, 90)),
        "loud_p90": float(np.percentile(loud_s, 90)) if loud_s else -120.0,
        "onset_density": onsets / max(sh.dur, 0.1),
        "blur_fallback": v["blur_fallback"],
    }


def score_shots(shots: list[Shot], analyses: dict, s: Settings) -> None:
    """Fill sub-scores, composite score, hard-reject reasons. Percentile
    normalisation is folder-wide (sharp within its metric group)."""
    aggs = {}
    for sh in shots:
        aggs[sh.id] = shot_aggregates(sh, analyses[str(sh.source)])
    sharp_groups = {True: [], False: []}
    onset_vals = []
    for sh in shots:
        sharp_groups[aggs[sh.id]["blur_fallback"]].append(aggs[sh.id]["blur_med"])
        onset_vals.append(aggs[sh.id]["onset_density"])
    for sh in shots:
        g = aggs[sh.id]
        usable = sh.dur - 2 * s.handle
        if not sh.usable(s):
            sh.reason = "hard_reject:too_short"
        elif g["black_frac"] > 0.6:
            sh.reason = "hard_reject:black"
        elif g["frozen_frac"] > 0.7:
            sh.reason = "hard_reject:frozen"
        elif g["loud_p90"] < -45 and g["ydif_med"] < 1.0:
            sh.reason = "hard_reject:silent_dead"
        if g["loud_p90"] < -45 and not sh.reason:
            sh.flags.append("audio_dead")          # D4: keep silent-but-strong, flagged
        # sharp: blurdetect blur grows with blur (lower = sharper); Laplacian inverse.
        rank = _pct_rank(sharp_groups[g["blur_fallback"]], g["blur_med"])
        sharp = rank if g["blur_fallback"] else 1.0 - rank
        exposure = (1.0 - min(abs(g["yavg_med"] - 115) / 115, 1.0)) * (1.0 - g["clip_frac"])
        audio = 0.7 * min(max((g["loud_p90"] + 40) / 25, 0.0), 1.0) \
            + 0.3 * _pct_rank(onset_vals, g["onset_density"])
        med = g["ydif_med"]
        band = 1.0 - min(abs(med - 7.0) / 7.0, 1.0) if med >= 0 else 0.0
        stability = 1.0 / (1.0 + max(g["ydif_p90"] / max(med, 0.1) - 1.0, 0.0) / 4.0)
        motion = band * stability
        if 2.5 <= usable <= 6.0:
            fit = 1.0
        else:
            fit = max(0.0, 1.0 - (2.5 - usable if usable < 2.5 else usable - 6.0) / 4.0)
        sh.sub = {"sharp": round(sharp, 3), "exposure": round(exposure, 3),
                  "audio": round(audio, 3), "motion": round(motion, 3),
                  "duration_fit": round(fit, 3),
                  "black_frac": round(g["black_frac"], 3), "frozen_frac": round(g["frozen_frac"], 3),
                  "loud_p90": round(g["loud_p90"], 1)}
        w = s.weights
        sh.score = round((w["sharp"] * sharp + w["exposure"] * exposure + w["audio"] * audio
                          + w["motion"] * motion + w["duration_fit"] * fit)
                         * (1 - g["black_frac"]) * (1 - g["frozen_frac"]), 4)


def _frame_quality(analysis: dict, a: float, b: float):
    """Per-frame quality proxy inside [a,b] for sub-window choice."""
    v, au = analysis["video"], analysis["audio"]
    loud = dict(zip([round(t, 2) for t in au["t"]], au["loud_m"]))
    out = []
    for t, y, d in zip(v["t"], v["yavg"], v["ydif"]):
        if a <= t < b:
            expo = 1.0 - min(abs(y - 115) / 115, 1.0)
            mot = 1.0 - min(abs(d - 7.0) / 7.0, 1.0)
            lm = loud.get(round(t, 2), -60.0)
            out.append((t, expo + mot + min(max((lm + 40) / 25, 0.0), 1.0)))
    return out


def choose_window(sh: Shot, analysis: dict, s: Settings) -> None:
    a, b = sh.start + s.handle, sh.end - s.handle
    length = min(s.window_max, max(s.window_min, b - a))
    if b - a <= length:
        sh.win_start, sh.win_end = a, b
        return
    q = _frame_quality(analysis, a, b)
    if not q:
        sh.win_start, sh.win_end = a, a + length
        return
    best_t, best_sum = a, -1.0
    times = [t for t, _ in q]
    vals = [v for _, v in q]
    for i, t in enumerate(times):
        total = sum(v for tt, v in q if t <= tt < t + length)
        if total > best_sum:
            best_sum, best_t = total, t
    sh.win_start = best_t
    sh.win_end = min(best_t + length, b)
    # snap out-point to a silence boundary within +-0.7 s
    for s0, s1 in analysis["audio"]["silences"]:
        for edge in (s0, s1):
            if abs(edge - sh.win_end) <= 0.7 and sh.win_start + s.window_min <= edge <= b:
                sh.win_end = edge


def select_shots(shots: list[Shot], analyses: dict, s: Settings,
                 exclude: set, pin: set, total_event: float) -> list[Shot]:
    """Greedy diversity selection by score density. Deterministic; every
    non-selected shot keeps its reason. Pins bypass quotas, not hard rejects."""
    for sh in shots:
        if sh.id in exclude and not sh.reason:
            sh.reason = "excluded_by_operator"
    n_buckets = max(1, int(round(1 / s.bucket_frac)))
    for sh in shots:
        sh.bucket = min(int(sh.event_t / max(total_event, 0.1) * n_buckets), n_buckets - 1)
        if sh.hash is None:
            fr = grab_frame(sh.source, (sh.start + sh.end) / 2, 160)
            sh.hash = dhash(fr) if fr is not None else 0
    candidates = [sh for sh in shots if not sh.reason]
    candidates.sort(key=lambda sh: (-(sh.score / math.sqrt(max(sh.dur, 0.1))), sh.event_t, sh.id))
    selected: list[Shot] = []
    per_source: dict[str, list[Shot]] = {}
    per_bucket: dict[int, int] = {}
    bucket_cap = max(1, math.ceil(s.target / 3.5 / n_buckets))  # ~avg shot 3.5 s

    def try_accept(sh: Shot, relax: bool) -> bool:
        if sh.id in pin:
            return True
        if s.max_shots and len(selected) >= s.max_shots:
            sh.reason = "rejected:shot_cap"
            return False
        src = per_source.get(str(sh.source), [])
        if not relax:
            if len(src) >= s.per_source_cap:
                sh.reason = "rejected:per_source_cap"
                return False
            if sum(x.win_end - x.win_start for x in src) >= s.per_source_frac * s.target:
                sh.reason = "rejected:per_source_frac"
                return False
            if per_bucket.get(sh.bucket, 0) >= bucket_cap:
                sh.reason = "rejected:bucket_quota"
                return False
        for other in selected:
            if other.source == sh.source and abs(other.start - sh.start) < s.min_gap:
                sh.reason = "rejected:too_close"
                return False
            if hamming(sh.hash or 0, other.hash or 0) <= s.dup_hamming:
                sh.reason = f"rejected:duplicate_of_{other.id}"
                return False
        return True

    for relax in (False, True):
        for sh in candidates:
            if sh in selected:
                continue
            total = sum(x.win_end - x.win_start for x in selected)
            if total >= s.target and sh.id not in pin:
                if not sh.reason:
                    sh.reason = "rejected:target_reached"
                continue
            choose_window(sh, analyses[str(sh.source)], s)
            if try_accept(sh, relax):
                sh.reason = "selected" + ("_pinned" if sh.id in pin else "")
                selected.append(sh)
                per_source.setdefault(str(sh.source), []).append(sh)
                per_bucket[sh.bucket] = per_bucket.get(sh.bucket, 0) + 1
            elif relax and sh.reason.startswith("rejected:bucket"):
                sh.reason = "rejected:below_cutoff"
        if sum(x.win_end - x.win_start for x in selected) >= s.target:
            break
    for sh in candidates:
        if sh not in selected and not sh.reason:
            sh.reason = "rejected:below_cutoff"
    selected.sort(key=lambda sh: (sh.event_t, sh.id))
    return selected


# ─────────────────────────────── rendering (M3) ────────────────────────────
@dataclass
class RenderSettings:
    width: int = 1920
    height: int = 1080
    fps: int = 30
    xfade: float = 0.5
    audio_mode: str = "duck"       # duck | music | source (D1 default duck)
    music: Path | None = None
    title: str = ""
    subtitle: str = ""
    logo: Path | None = None
    credit: str = ""
    loudness: float = -14.0        # LUFS integrated (-14 social, -16 client)
    preview: bool = False
    beat_cuts: bool = True


def xfade_offsets(lengths: list[float], trans: float) -> list[float]:
    """Offsets for an xfade chain: offset_i = sum(lengths[:i+1]) - trans*(i+1)."""
    out, acc = [], 0.0
    for i, L in enumerate(lengths[:-1]):
        acc += L
        out.append(round(acc - trans * (i + 1), 3))
    return out


def total_duration(lengths: list[float], trans: float) -> float:
    return sum(lengths) - trans * max(len(lengths) - 1, 0)


def snap_to_beats(selected: list[Shot], music: Path, s: Settings) -> None:
    """Snap each window end to the nearest beat within +-0.4 s (min window 1.5 s)."""
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        import beats as bt  # Rhenium's beat finder (numpy)
        grid = bt.detect(music)
    except Exception:
        return
    if not grid:
        return
    t_cursor = 0.0
    for sh in selected:
        length = sh.win_end - sh.win_start
        target_end = t_cursor + length
        nearest = min(grid, key=lambda b: abs(b - target_end))
        if abs(nearest - target_end) <= 0.4:
            new_len = nearest - t_cursor
            if new_len >= 1.5 and sh.win_start + new_len <= sh.end - 0.1:
                sh.win_end = sh.win_start + new_len
        t_cursor += (sh.win_end - sh.win_start) - 0.5  # xfade overlap (default trans)


def _aspect(info: dict) -> float:
    w, h = info["width"], info["height"]
    if info.get("rotation") in (90, 270):
        w, h = h, w
    return w / max(h, 1)


def _clip_filter(info: dict, rs: RenderSettings) -> str:
    """Normalise one clip: cover-crop when aspects are close, blurred-fill
    plate when they differ by more than 25% (portrait phone clip in 16:9)."""
    W, H = rs.width, rs.height
    target_a = W / H
    src_a = _aspect(info)
    if abs(src_a - target_a) / target_a <= 0.25:
        return (f"fps={rs.fps},scale={W}:{H}:force_original_aspect_ratio=increase,"
                f"crop={W}:{H},setsar=1,format=yuv420p")
    return (f"fps={rs.fps},split[a][b];"
            f"[a]scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},"
            f"gblur=sigma=24,eq=brightness=-0.08[bg];"
            f"[b]scale={W}:{H}:force_original_aspect_ratio=decrease[fg];"
            f"[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,format=yuv420p")


def render_clip(sh: Shot, info: dict, rs: RenderSettings, out: Path) -> float:
    length = sh.win_end - sh.win_start
    vf = _clip_filter(info, rs)
    af = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo"
    cmd = [pr.ffmpeg_exe(), "-y", "-loglevel", "error",
           "-ss", f"{sh.win_start:.3f}", "-i", str(sh.source), "-t", f"{length:.3f}",
           "-vf", vf]
    if info["has_audio"]:
        cmd += ["-af", af, "-c:a", "aac", "-b:a", "192k"]
    else:
        cmd += ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-shortest",
                "-af", af, "-c:a", "aac", "-b:a", "192k"]
    cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "16",
            "-r", str(rs.fps), "-video_track_timescale", "30000", str(out)]
    subprocess.run(cmd, check=True)
    return length


def _title_png(rs: RenderSettings, out: Path) -> Path | None:
    if not rs.title:
        return None
    img = Image.new("RGBA", (rs.width, rs.height), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    def font(size):
        for name in ("DejaVuSans-Bold.ttf", "DejaVuSans.ttf"):
            try:
                return ImageFont.truetype(name, size)
            except Exception:
                continue
        return ImageFont.load_default()
    d.rectangle([0, rs.height - int(rs.height * 0.22), rs.width, rs.height], fill=(5, 5, 8, 160))
    d.text((int(rs.width * 0.05), rs.height - int(rs.height * 0.19)), rs.title,
           font=font(int(rs.height * 0.055)), fill=(255, 255, 255, 255))
    if rs.subtitle:
        d.text((int(rs.width * 0.05), rs.height - int(rs.height * 0.11)), rs.subtitle,
               font=font(int(rs.height * 0.032)), fill=(0, 212, 200, 255))
    img.save(out)
    return out


def _endcard_png(rs: RenderSettings, out: Path) -> Path:
    img = Image.new("RGB", (rs.width, rs.height), (255, 255, 255))
    if rs.logo and Path(rs.logo).exists():
        logo = Image.open(rs.logo).convert("RGBA")
        logo.thumbnail((int(rs.width * 0.4), int(rs.height * 0.4)), Image.LANCZOS)
        img.paste(logo, ((rs.width - logo.width) // 2, (rs.height - logo.height) // 2 - 30), logo)
        y = (rs.height + logo.height) // 2 + 10
    else:
        y = rs.height // 2 - 40
    d = ImageDraw.Draw(img)
    try:
        f1 = ImageFont.truetype("DejaVuSans-Bold.ttf", int(rs.height * 0.05))
        f2 = ImageFont.truetype("DejaVuSans.ttf", int(rs.height * 0.03))
    except Exception:
        f1 = f2 = ImageFont.load_default()
    if rs.title and not (rs.logo and Path(rs.logo).exists()):
        d.text((rs.width // 2, y), rs.title, font=f1, fill=(11, 16, 48), anchor="mm")
        y += int(rs.height * 0.08)
    if rs.credit:
        d.text((rs.width // 2, y), rs.credit, font=f2, fill=(11, 16, 48), anchor="mm")
    img.save(out)
    return out


def _loudnorm_measure(path: Path, target: float) -> dict:
    r = subprocess.run([pr.ffmpeg_exe(), "-i", str(path), "-vn",
                        "-af", f"loudnorm=I={target}:TP=-1.5:LRA=11:print_format=json",
                        "-f", "null", "-"], capture_output=True, text=True)
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", r.stderr, re.S)
    return json.loads(m.group(0)) if m else {}


def render(selected: list[Shot], infos: dict, rs: RenderSettings, out_path: Path) -> dict:
    """Assemble selected shots: per-shot normalised clips -> xfade chain ->
    title overlay + end card -> two-pass loudnorm -> venue-safe encode.
    Writes <name>.rendering.mp4 and os.replace()s it into place."""
    if rs.preview:
        rs.width, rs.height, rs.fps = 960, 540, 24
    if rs.music and rs.beat_cuts:
        snap_to_beats(selected, rs.music, Settings())
    work = Path(tempfile.mkdtemp(prefix="rhenium-highlights-"))
    lengths, clips = [], []
    for i, sh in enumerate(selected):
        clip = work / f"clip{i:03d}.mp4"
        lengths.append(render_clip(sh, infos[str(sh.source)], rs, clip))
        clips.append(clip)
    endcard = _endcard_png(rs, work / "end.png")
    end_len = 2.0
    title_png = _title_png(rs, work / "title.png")

    inputs: list[str] = []
    for c in clips:
        inputs += ["-i", str(c)]
    n = len(clips)
    inputs += ["-loop", "1", "-t", str(end_len), "-i", str(endcard)]          # n
    if title_png:
        inputs += ["-loop", "1", "-t", "3.2", "-i", str(title_png)]          # n+1 (bounded: overlay window)
    music_idx = None
    if rs.music and rs.audio_mode in ("duck", "music"):
        inputs += ["-i", str(rs.music)]
        music_idx = n + (2 if title_png else 1)

    fc = []
    # xfade demands matching timebases: normalise every video input first
    for i in range(n + 1):
        fc.append(f"[{i}:v]settb=AVTB,fps={rs.fps},format=yuv420p[vn{i}]")
    # video xfade chain (clips, then end card)
    offsets = xfade_offsets(lengths + [end_len], rs.xfade)
    prev = "vn0"
    all_lengths = lengths + [end_len]
    for i in range(1, n + 1):
        label = f"vx{i}"
        fc.append(f"[{prev}][vn{i}]xfade=transition=fade:duration={rs.xfade}:offset={offsets[i - 1]}[{label}]")
        prev = label
    total = total_duration(all_lengths, rs.xfade)
    if title_png:
        fc.append(f"[{prev}][{n + 1}:v]overlay=0:0:shortest=0:eof_action=pass:enable='between(t,0.3,3.0)'[vt]")
        prev = "vt"
    fc.append(f"[{prev}]format=yuv420p[vout]")
    # audio: acrossfade chain of clip audios
    aprev = "0:a"
    for i in range(1, n):
        label = f"ax{i}"
        fc.append(f"[{aprev}][{i}:a]acrossfade=d={rs.xfade}[{label}]")
        aprev = label
    if music_idx is not None:
        fc.append(f"[{music_idx}:a]aresample=48000,atrim=0:{total:.3f},"
                  f"afade=t=out:st={max(total - 1.5, 0):.3f}:d=1.5[mus]")
        if rs.audio_mode == "duck":
            fc.append(f"[{aprev}]asplit=2[akey][amixsrc]")
            fc.append("[mus][akey]sidechaincompress=threshold=0.02:ratio=8:attack=20:release=250[ducked]")
            fc.append("[ducked][amixsrc]amix=inputs=2:duration=first:normalize=0[aout]")
        else:
            fc.append("[mus]anull[aout]")
    else:
        fc.append(f"[{aprev}]atrim=0:{total:.3f}[aout]")

    staged = work / "staged.mp4"
    subprocess.run([pr.ffmpeg_exe(), "-y", "-loglevel", "error", *inputs,
                    "-filter_complex", ";".join(fc), "-map", "[vout]", "-map", "[aout]",
                    "-c:v", "libx264", "-preset", "veryfast", "-crf", "16",
                    "-c:a", "pcm_s16le", "-r", str(rs.fps), str(staged)], check=True)

    meas = _loudnorm_measure(staged, rs.loudness)
    ln = (f"loudnorm=I={rs.loudness}:TP=-1.5:LRA=11"
          f":measured_I={meas.get('input_i', -20)}:measured_TP={meas.get('input_tp', -2)}"
          f":measured_LRA={meas.get('input_lra', 7)}:measured_thresh={meas.get('input_thresh', -30)}"
          f":offset={meas.get('target_offset', 0)}:linear=true")
    maxrate = min(int(24 * (rs.width * rs.height) / (1920 * 1080) * (rs.fps / 30)), 60)
    tmp_out = out_path.with_suffix(".rendering.mp4")
    subprocess.run([pr.ffmpeg_exe(), "-y", "-loglevel", "error", "-i", str(staged),
                    "-af", ln, "-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p",
                    "-preset", "veryfast" if rs.preview else "medium",
                    "-crf", "28" if rs.preview else "18",
                    "-maxrate", f"{maxrate}M", "-bufsize", f"{maxrate * 2}M",
                    "-g", str(rs.fps * 2), "-keyint_min", str(rs.fps * 2),
                    "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
                    "-movflags", "+faststart", str(tmp_out)], check=True)
    os.replace(tmp_out, out_path)
    verify = _loudnorm_measure(out_path, rs.loudness)
    return {"output": str(out_path), "duration": round(total, 2),
            "clips": n, "loudness_measured": verify.get("input_i"),
            "loudness_target": rs.loudness, "preview": rs.preview}


# ─────────────────────────────── stills + manifest ─────────────────────────
def _tc(t: float) -> str:
    m, sec = divmod(t, 60)
    return f"{int(m):02d}:{sec:04.1f}"


def write_stills(shots: list[Shot], s: Settings, out_base: Path, selected: bool = False) -> Path:
    tw, th, cols = 480, 270, 4
    rows = max(1, math.ceil(len(shots) / cols))
    sheet = Image.new("RGB", (cols * tw, rows * (th + 34)), (11, 14, 26))
    d = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("DejaVuSans.ttf", 17)
    except Exception:
        font = ImageFont.load_default()
    for k, sh in enumerate(shots):
        mid = (sh.win_start + sh.win_end) / 2 if selected else (sh.start + sh.end) / 2
        fr = grab_frame(sh.source, mid, tw)
        x, y = (k % cols) * tw, (k // cols) * (th + 34)
        if fr is not None:
            fr = fr.resize((tw, th), Image.LANCZOS)
            sheet.paste(fr, (x, y))
        if selected:
            label = (f"{k + 1}. {sh.id}  {_tc(sh.win_start)}  {sh.win_end - sh.win_start:.1f}s"
                     f"  score {sh.score:.2f}" + ("  [audio_dead]" if "audio_dead" in sh.flags else ""))
        else:
            tag = "" if sh.usable(s) else "  [short]"
            label = f"{sh.id}  {sh.source.name}  {_tc(sh.start)}  {sh.dur:.1f}s{tag}"
        d.text((x + 8, y + th + 6), label, font=font, fill=(232, 236, 255))
    path = out_base.with_suffix(".stills.jpg")
    sheet.save(path, quality=90)
    return path


def run_pipeline(folder: Path, out_base: Path, s: Settings,
                 exclude: set, pin: set, all_shots_sheet: bool,
                 rs: RenderSettings | None = None) -> dict:
    caps = capabilities()
    if not caps.get("scdet") or not caps.get("signalstats"):
        raise SystemExit("ffmpeg lacks scdet/signalstats filters (need ffmpeg >= 5.1); run doctor.py")
    files = list_videos(folder, s)
    if not files:
        raise SystemExit(f"no readable videos in {folder}")
    manifest = {"version": VERSION, "milestone": "M2", "generated": datetime.now(timezone.utc).isoformat(),
                "folder": str(folder), "params": {k: v for k, v in vars(s).items()},
                "capabilities": caps, "files": []}
    all_shots: list[Shot] = []
    analyses: dict[str, dict] = {}
    event_offset = 0.0
    for i, (path, info) in enumerate(files, 1):
        t0 = time.time()
        analysis, cached = analyse_cached(path, info, s, caps)
        analyses[str(path)] = analysis
        shots = shots_for_file(path, info, analysis, s, i)
        for sh in shots:
            sh.event_t = event_offset + sh.start
        event_offset += info["duration"]
        all_shots += shots
        manifest["files"].append({
            "path": str(path), "name": path.name, "duration": round(info["duration"], 3),
            "width": info["width"], "height": info["height"], "fps": info["fps"],
            "rotation": info["rotation"], "has_audio": info["has_audio"],
            "creation_time": info["creation_time"], "order_basis": info["_t_basis"],
            "cache_key": analysis["key"], "from_cache": cached,
            "blur_fallback": analysis["video"]["blur_fallback"], "shots": [],
        })
        print(f"  [{i}/{len(files)}] {path.name}: {len(shots)} shots "
              f"({'cache' if cached else f'{time.time() - t0:.0f}s'})")
    score_shots(all_shots, analyses, s)
    selected = select_shots(all_shots, analyses, s, exclude, pin, event_offset)
    for entry, (path, _info) in zip(manifest["files"], files):
        entry["shots"] = [{
            "id": sh.id, "start": round(sh.start, 3), "end": round(sh.end, 3),
            "dur": round(sh.dur, 3), "cut_score": round(sh.cut_score, 2),
            "usable": sh.usable(s), "score": sh.score, "sub": sh.sub,
            "bucket": sh.bucket, "flags": sh.flags, "reason": sh.reason,
            "window": [round(sh.win_start, 3), round(sh.win_end, 3)] if sh in selected else None,
        } for sh in all_shots if sh.source == path]
    sel_total = sum(sh.win_end - sh.win_start for sh in selected)
    manifest["selection"] = {"target": s.target, "selected_seconds": round(sel_total, 2),
                             "selected_ids": [sh.id for sh in selected],
                             "exclude": sorted(exclude), "pin": sorted(pin)}
    manifest["totals"] = {"files": len(files), "shots": len(all_shots),
                          "usable_shots": sum(1 for sh in all_shots if sh.usable(s)),
                          "footage_seconds": round(event_offset, 1)}
    sheet_shots = all_shots if all_shots_sheet else selected
    stills = write_stills(sheet_shots, s, out_base, selected=not all_shots_sheet)
    mpath = out_base.with_suffix(".manifest.json")
    mpath.write_text(json.dumps(manifest, indent=2))
    print(f"\n  stills   -> {stills} ({'all shots' if all_shots_sheet else 'selected shots'})")
    print(f"  manifest -> {mpath}")
    print(f"  selected {len(selected)} shots, {sel_total:.1f}s of {s.target:.0f}s target, "
          f"from {len(all_shots)} detected.")
    if rs is not None:
        infos = {str(p): i for p, i in files}
        result = render(selected, infos, rs, out_base.with_suffix(".mp4"))
        manifest["render"] = result
        mpath.write_text(json.dumps(manifest, indent=2))
        print(f"  render   -> {result['output']} ({result['duration']}s, "
              f"loudness {result['loudness_measured']} LUFS vs {result['loudness_target']} target"
              f"{', preview' if rs.preview else ''})")
    else:
        print("  Approve the sheet (or --exclude/--pin and re-run), then add --render.")
    return manifest


# Back-compat alias (M1 name)
run_m1 = lambda folder, out_base, s: run_pipeline(folder, out_base, s, set(), set(), True)  # noqa: E731


# ─────────────────────────────── CLI ───────────────────────────────────────
def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description="Template 5 (M2): ingest + segmentation + scoring + "
                                             "selection for post-event highlight videos. Writes the "
                                             "selected-shots stills sheet + manifest for approval; "
                                             "rendering is M3.")
    ap.add_argument("videos", type=Path, help="folder of unculled event videos")
    ap.add_argument("-o", "--output", type=Path, default=Path("highlights"),
                    help="output base name (writes <name>.stills.jpg + <name>.manifest.json)")
    ap.add_argument("--stills", action="store_true",
                    help="write the stills sheet + manifest (the approval artefact)")
    ap.add_argument("-d", "--duration", type=float, default=Settings.target,
                    help="target highlight length in seconds (presets: 30 / 60 / 90)")
    ap.add_argument("--shots", type=int, default=0, help="cap on selected shots (0 = no cap)")
    ap.add_argument("--exclude", default="", help="comma-separated shot IDs to exclude (from the manifest)")
    ap.add_argument("--pin", default="", help="comma-separated shot IDs to force-select")
    ap.add_argument("--all", action="store_true", help="stills sheet shows all detected shots (M1 view)")
    ap.add_argument("--threshold", type=float, default=Settings.threshold,
                    help="scdet cut threshold (good range 8-14; LED walls/confetti may need 12-14)")
    ap.add_argument("--min-shot", type=float, default=Settings.min_shot,
                    help="shots shorter than this merge into a neighbour")
    ap.add_argument("--order", choices=["time", "name"], default="time")
    ap.add_argument("--recursive", action="store_true", help="scan subfolders too")
    ap.add_argument("--render", action="store_true",
                    help="render the highlight video after selection (M3); omit for sheet-only approval")
    ap.add_argument("--preview", action="store_true", help="960x540 draft render for approval")
    ap.add_argument("-m", "--music", type=Path, default=None, help="music track (licensing is the operator's responsibility)")
    ap.add_argument("--audio", choices=["duck", "music", "source"], default="duck",
                    help="duck: source audio over ducked music (default); music: music only; source: no music")
    ap.add_argument("--size", default="1920x1080", help="output size, e.g. 1080x1920 for vertical")
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--xfade", type=float, default=0.5, help="crossfade seconds")
    ap.add_argument("-t", "--title", default="", help="event title (opening overlay + end card)")
    ap.add_argument("-s", "--subtitle", default="")
    ap.add_argument("-l", "--logo", type=Path, default=None, help="end-card logo PNG")
    ap.add_argument("--credit", default="", help="end-card credit line, e.g. 'Photography by Accurova'")
    ap.add_argument("--loudness", type=float, default=-14.0, help="integrated LUFS target (-14 social, -16 client)")
    ap.add_argument("--no-beat-cuts", action="store_true", help="do not snap cuts to the music beat grid")
    args = ap.parse_args(argv)
    if not args.videos.is_dir():
        ap.error(f"not a folder: {args.videos}")
    if not (4 <= args.threshold <= 40):
        ap.error("--threshold outside sane range 4-40")
    if not (5 <= args.duration <= 3600):
        ap.error("--duration outside sane range 5-3600")
    s = Settings(threshold=args.threshold, min_shot=args.min_shot,
                 order=args.order, recursive=args.recursive,
                 target=args.duration, max_shots=args.shots)
    exclude = {x.strip() for x in args.exclude.split(",") if x.strip()}
    pin = {x.strip() for x in args.pin.split(",") if x.strip()}
    rs = None
    if args.render:
        try:
            w, h = (int(x) for x in args.size.lower().split("x"))
        except ValueError:
            ap.error("--size must look like 1920x1080")
        rs = RenderSettings(width=w, height=h, fps=args.fps, xfade=args.xfade,
                            audio_mode=args.audio, music=args.music, title=args.title,
                            subtitle=args.subtitle, logo=args.logo, credit=args.credit,
                            loudness=args.loudness, preview=args.preview,
                            beat_cuts=not args.no_beat_cuts)
    run_pipeline(args.videos, args.output, s, exclude, pin, args.all, rs)


if __name__ == "__main__":
    main()
