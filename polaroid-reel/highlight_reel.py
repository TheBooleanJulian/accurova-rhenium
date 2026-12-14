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


@dataclass
class Shot:
    id: str
    source: Path
    start: float
    end: float
    cut_score: float = 0.0         # scdet score at the cut that opened this shot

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
                cur[k.strip()] = float(v)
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
            if before is not None and after is not None and hamming(before, after) <= s.flash_hamming:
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
        return dhash(fr) if fr is not None else None
    cuts = find_cuts(v["t"], v["scd_score"], v["scd_mafd"], s, hash_at)
    raw = segment(info["duration"], cuts, s)
    return [Shot(id=f"f{file_idx:02d}s{i:03d}", source=path, start=a, end=b, cut_score=sc)
            for i, (a, b, sc) in enumerate(raw)]


# ─────────────────────────────── stills + manifest ─────────────────────────
def _tc(t: float) -> str:
    m, sec = divmod(t, 60)
    return f"{int(m):02d}:{sec:04.1f}"


def write_stills(shots: list[Shot], s: Settings, out_base: Path) -> Path:
    tw, th, cols = 480, 270, 4
    rows = max(1, math.ceil(len(shots) / cols))
    sheet = Image.new("RGB", (cols * tw, rows * (th + 34)), (11, 14, 26))
    d = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("DejaVuSans.ttf", 17)
    except Exception:
        font = ImageFont.load_default()
    for k, sh in enumerate(shots):
        fr = grab_frame(sh.source, (sh.start + sh.end) / 2, tw)
        x, y = (k % cols) * tw, (k // cols) * (th + 34)
        if fr is not None:
            fr = fr.resize((tw, th), Image.LANCZOS)
            sheet.paste(fr, (x, y))
        tag = "" if sh.usable(s) else "  [short]"
        d.text((x + 8, y + th + 6),
               f"{sh.id}  {sh.source.name}  {_tc(sh.start)}  {sh.dur:.1f}s{tag}",
               font=font, fill=(232, 236, 255))
    path = out_base.with_suffix(".stills.jpg")
    sheet.save(path, quality=90)
    return path


def run_m1(folder: Path, out_base: Path, s: Settings) -> dict:
    caps = capabilities()
    if not caps.get("scdet") or not caps.get("signalstats"):
        raise SystemExit("ffmpeg lacks scdet/signalstats filters (need ffmpeg >= 5.1); run doctor.py")
    files = list_videos(folder, s)
    if not files:
        raise SystemExit(f"no readable videos in {folder}")
    manifest = {"version": VERSION, "milestone": "M1", "generated": datetime.now(timezone.utc).isoformat(),
                "folder": str(folder), "params": vars(s), "capabilities": caps, "files": []}
    all_shots: list[Shot] = []
    for i, (path, info) in enumerate(files, 1):
        t0 = time.time()
        analysis, cached = analyse_cached(path, info, s, caps)
        shots = shots_for_file(path, info, analysis, s, i)
        all_shots += shots
        manifest["files"].append({
            "path": str(path), "name": path.name, "duration": round(info["duration"], 3),
            "width": info["width"], "height": info["height"], "fps": info["fps"],
            "rotation": info["rotation"], "has_audio": info["has_audio"],
            "creation_time": info["creation_time"], "order_basis": info["_t_basis"],
            "cache_key": analysis["key"], "from_cache": cached,
            "blur_fallback": analysis["video"]["blur_fallback"],
            "shots": [{"id": sh.id, "start": round(sh.start, 3), "end": round(sh.end, 3),
                       "dur": round(sh.dur, 3), "cut_score": round(sh.cut_score, 2),
                       "usable": sh.usable(s)} for sh in shots],
        })
        print(f"  [{i}/{len(files)}] {path.name}: {len(shots)} shots "
              f"({'cache' if cached else f'{time.time() - t0:.0f}s'})")
    stills = write_stills(all_shots, s, out_base)
    manifest["totals"] = {"files": len(files), "shots": len(all_shots),
                          "usable_shots": sum(1 for sh in all_shots if sh.usable(s)),
                          "footage_seconds": round(sum(i["duration"] for _, i in files), 1)}
    mpath = out_base.with_suffix(".manifest.json")
    mpath.write_text(json.dumps(manifest, indent=2))
    print(f"\n  stills   -> {stills}")
    print(f"  manifest -> {mpath}")
    print(f"  {manifest['totals']['shots']} shots from {len(files)} files "
          f"({manifest['totals']['usable_shots']} usable). Review the sheet; "
          "scoring/selection (M2) and rendering (M3) come next.")
    return manifest


# ─────────────────────────────── CLI ───────────────────────────────────────
def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description="Template 5 (M1): ingest + shot segmentation + stills "
                                             "sheet for post-event highlight videos.")
    ap.add_argument("videos", type=Path, help="folder of unculled event videos")
    ap.add_argument("-o", "--output", type=Path, default=Path("highlights"),
                    help="output base name (writes <name>.stills.jpg + <name>.manifest.json)")
    ap.add_argument("--stills", action="store_true",
                    help="write the stills sheet + manifest (M1's only output; rendering is M3)")
    ap.add_argument("--threshold", type=float, default=Settings.threshold,
                    help="scdet cut threshold (good range 8-14; LED walls/confetti may need 12-14)")
    ap.add_argument("--min-shot", type=float, default=Settings.min_shot,
                    help="shots shorter than this merge into a neighbour")
    ap.add_argument("--order", choices=["time", "name"], default="time")
    ap.add_argument("--recursive", action="store_true", help="scan subfolders too")
    args = ap.parse_args(argv)
    if not args.videos.is_dir():
        ap.error(f"not a folder: {args.videos}")
    if not (4 <= args.threshold <= 40):
        ap.error("--threshold outside sane range 4-40")
    s = Settings(threshold=args.threshold, min_shot=args.min_shot,
                 order=args.order, recursive=args.recursive)
    run_m1(args.videos, args.output, s)


if __name__ == "__main__":
    main()
