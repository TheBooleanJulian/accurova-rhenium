"""
vision.py — what the cinematic template (cinematic_reel.py) knows about each photo.

For every photo: a depth map (near = 1, far = 0), a people mask, the main subject's position, and a small
signature for finding similar shots. This is analysis only: nothing is generated, every pixel in the video is
still the photographer's own. Runs locally with ONNX Runtime (no PyTorch, no cloud):

  depth   Depth Anything V2 Small (Apache-2.0)       ~100 MB
  people  U2-Net human segmentation (Apache-2.0)     ~176 MB

Models download once from GitHub into ~/.accurova-rhenium/models (or $RHENIUM_MODELS). Results are cached per
photo in ~/.accurova-rhenium/cache/vision, so a re-render skips the analysis. Without onnxruntime or the models
everything still works on a fallback (a plain top-to-bottom depth ramp, no people mask), and the template picks
moves that don't need depth.

    python vision.py PHOTOS_DIR          # analyse a folder (fills the cache), print what it found
    python vision.py --fetch             # just download the models
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
import urllib.request
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

import polaroid_reel as pr

VERSION = 2                                  # bump when the analysis changes: invalidates the cache
HOME = Path(os.environ.get("RHENIUM_HOME") or (Path.home() / ".accurova-rhenium"))
MODELS = Path(os.environ.get("RHENIUM_MODELS") or (HOME / "models"))
CACHE = HOME / "cache" / "vision"
WORK = 768                                   # long side of the stored maps

MODEL_URLS = {
    "depth": ("depth_anything_v2_vits.onnx",
              "https://github.com/fabio-sim/Depth-Anything-ONNX/releases/download/v2.0.0/depth_anything_v2_vits.onnx"),
    "people": ("u2net_human_seg.onnx",
               "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2net_human_seg.onnx"),
}
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


@dataclass
class Analysis:
    depth: np.ndarray          # float32 (h, w), 0 far .. 1 near
    people: np.ndarray         # float32 (h, w), 0..1 (all zeros if none / no model)
    subject: tuple             # (x, y) fractions of the photo: where the eye goes (a head, or the nearest thing)
    people_area: float         # fraction of the photo covered by people
    depth_spread: float        # how much real depth there is (std of the depth map); flat shots are low
    signature: np.ndarray      # for similarity between shots
    ai: bool                   # False = fallback maps (no models)


# ─────────────────────────────── models ──────────────────────────────────
def fetch_models(quiet: bool = False) -> bool:
    """Download any missing model. Returns False if one could not be fetched (offline, blocked)."""
    MODELS.mkdir(parents=True, exist_ok=True)
    ok = True
    for name, url in MODEL_URLS.values():
        dest = MODELS / name
        if dest.exists() and dest.stat().st_size > 1_000_000:
            continue
        part = dest.with_suffix(".part")
        try:
            if not quiet:
                print(f"  downloading {name} (once) ...", flush=True)
            with urllib.request.urlopen(url, timeout=60) as r, open(part, "wb") as f:
                total = int(r.headers.get("Content-Length") or 0)
                got = 0
                while chunk := r.read(1 << 20):
                    f.write(chunk)
                    got += len(chunk)
                    if total and not quiet:
                        print(f"\r    {got / total:5.0%}", end="", flush=True)
            if part.stat().st_size < 1_000_000:
                raise OSError("download too small")
            os.replace(part, dest)
            if not quiet:
                print()
        except Exception as exc:
            part.unlink(missing_ok=True)
            print(f"  ! could not download {name}: {exc}", file=sys.stderr)
            ok = False
    return ok


_SESSIONS: dict = {}


def _session(kind: str):
    """ONNX Runtime session, GPU if this machine has one (CUDA, or DirectML on Windows), else CPU. None if unavailable."""
    if kind in _SESSIONS:
        return _SESSIONS[kind]
    sess = None
    try:
        import onnxruntime as ort  # type: ignore
        path = MODELS / MODEL_URLS[kind][0]
        if not path.exists():
            fetch_models()
        if path.exists():
            have = ort.get_available_providers()
            prov = [p for p in ("CUDAExecutionProvider", "DmlExecutionProvider") if p in have] + ["CPUExecutionProvider"]
            opts = ort.SessionOptions()
            opts.log_severity_level = 3
            sess = ort.InferenceSession(str(path), opts, providers=prov)
    except Exception as exc:  # onnxruntime missing or the model is broken: fall back, don't fail the render
        print(f"  ! {kind} model unavailable ({exc}); using the fallback", file=sys.stderr)
    _SESSIONS[kind] = sess
    return sess


def ai_available() -> bool:
    try:
        import onnxruntime  # noqa: F401  # type: ignore
        return True
    except Exception:
        return False


# ─────────────────────────────── analysis ────────────────────────────────
def _norm(x: np.ndarray, lo_p: float = 2, hi_p: float = 98) -> np.ndarray:
    lo, hi = np.percentile(x, [lo_p, hi_p])
    return np.clip((x - lo) / max(1e-6, hi - lo), 0, 1).astype(np.float32)


def estimate_depth(img: np.ndarray) -> tuple[np.ndarray, bool]:
    h, w = img.shape[:2]
    sess = _session("depth")
    if sess is None:   # fallback: things lower in the frame are nearer (true for most event photos)
        return np.repeat(np.linspace(0.15, 0.85, h, dtype=np.float32)[:, None], w, axis=1), False
    inp = sess.get_inputs()[0]
    size = int(inp.shape[2]) if isinstance(inp.shape[2], int) else 518
    x = cv2.resize(img, (size, size), interpolation=cv2.INTER_CUBIC).astype(np.float32) / 255.0
    x = ((x - MEAN) / STD).transpose(2, 0, 1)[None]
    d = sess.run(None, {inp.name: x})[0].reshape(size, size)       # relative inverse depth: larger = nearer
    d = cv2.resize(d, (w, h), interpolation=cv2.INTER_CUBIC)
    return _norm(d), True


def segment_people(img: np.ndarray) -> np.ndarray:
    h, w = img.shape[:2]
    sess = _session("people")
    if sess is None:
        return np.zeros((h, w), np.float32)
    inp = sess.get_inputs()[0]
    x = cv2.resize(img, (320, 320), interpolation=cv2.INTER_AREA).astype(np.float32)
    x = x / max(1.0, float(x.max()))
    x = ((x - MEAN) / STD).transpose(2, 0, 1)[None]
    m = sess.run(None, {inp.name: x})[0][0, 0]
    m = (m - m.min()) / max(1e-6, float(m.max() - m.min()))
    m = cv2.resize(m.astype(np.float32), (w, h), interpolation=cv2.INTER_LINEAR)
    m = np.clip((m - 0.35) / 0.3, 0, 1)                             # firm up the edge a little
    return m.astype(np.float32)


def find_subject(depth: np.ndarray, people: np.ndarray) -> tuple[tuple[float, float], float]:
    h, w = depth.shape
    on = people > 0.5
    area = float(on.mean())
    if area > 0.015:
        # people often touch and merge into one blob, so: the nearest third of the people pixels,
        # then the top of that (a head), then the middle of that top band
        dz = depth[on]
        near_people = on & (depth >= np.percentile(dz, 67))
        ys, xs = np.nonzero(near_people)
        if len(ys) > 50:
            top = np.percentile(ys, 4)
            band = ys <= top + 0.06 * h
            return (float(np.median(xs[band]) / w), float(np.clip(top / h + 0.05, 0.08, 0.85))), area
    near = depth >= np.percentile(depth, 90)
    ys, xs = np.nonzero(near)
    if len(xs):
        return (float(xs.mean() / w), float(np.clip(ys.mean() / h, 0.2, 0.8))), area
    return (0.5, 0.45), area


def signature(img: np.ndarray) -> np.ndarray:
    hsv = cv2.cvtColor(img, cv2.COLOR_RGB2HSV)
    hist = cv2.calcHist([hsv], [0, 1, 2], None, [8, 4, 4], [0, 180, 0, 256, 0, 256]).ravel()
    hist /= max(1e-6, hist.sum())
    thumb = cv2.resize(cv2.cvtColor(img, cv2.COLOR_RGB2GRAY), (16, 16), interpolation=cv2.INTER_AREA)
    return np.concatenate([hist, thumb.ravel().astype(np.float32) / 255.0]).astype(np.float32)


def similarity(a: np.ndarray, b: np.ndarray) -> float:
    """0..1, how alike two shots look (colour + layout)."""
    ha, hb = a[:128], b[:128]
    hist = float(np.minimum(ha, hb).sum())                         # histogram intersection
    layout = 1.0 - float(np.abs(a[128:] - b[128:]).mean()) * 2.5
    return float(np.clip(0.55 * hist + 0.45 * layout, 0, 1))


def _key(path: Path) -> str:
    st = path.stat()
    raw = f"{path.resolve()}|{st.st_size}|{int(st.st_mtime)}|{VERSION}|{ai_available()}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:20]


def analyse(path: Path, use_cache: bool = True) -> Analysis:
    key = CACHE / f"{_key(path)}.npz"
    if use_cache and key.exists():
        try:
            z = np.load(key)
            meta = json.loads(str(z["meta"]))
            return Analysis(z["depth"].astype(np.float32) / 255, z["people"].astype(np.float32) / 255,
                            tuple(meta["subject"]), meta["people_area"], meta["depth_spread"], z["sig"], meta["ai"])
        except Exception:
            pass                                                     # broken cache entry: redo it
    img = pr.load_photo(path, WORK)
    h, w = img.shape[:2]
    sc = WORK / max(h, w)
    if sc < 1:
        img = cv2.resize(img, (round(w * sc), round(h * sc)), interpolation=cv2.INTER_AREA)
    depth, ai = estimate_depth(img)
    people = segment_people(img)
    subject, area = find_subject(depth, people)
    a = Analysis(depth, people, subject, area, float(depth.std()) if ai else 0.0, signature(img), ai)
    try:
        CACHE.mkdir(parents=True, exist_ok=True)
        meta = json.dumps({"subject": list(subject), "people_area": area, "depth_spread": a.depth_spread, "ai": ai})
        np.savez_compressed(key, depth=(depth * 255).astype(np.uint8), people=(people * 255).astype(np.uint8),
                            sig=a.signature, meta=np.array(meta))
    except OSError:
        pass
    return a


def main(argv=None) -> None:
    import argparse
    ap = argparse.ArgumentParser(description="Analyse photos for the cinematic template (depth, people, subject).")
    ap.add_argument("photos", nargs="?", type=Path)
    ap.add_argument("--fetch", action="store_true", help="only download the models")
    args = ap.parse_args(argv)
    if args.fetch or not args.photos:
        sys.exit(0 if fetch_models() else 1)
    for p in pr.list_photos(args.photos):
        a = analyse(p)
        print(f"  {p.name:40s} people {a.people_area:5.1%}  depth {a.depth_spread:.2f}  "
              f"subject ({a.subject[0]:.2f}, {a.subject[1]:.2f}){'' if a.ai else '  [fallback]'}")


if __name__ == "__main__":
    main()
