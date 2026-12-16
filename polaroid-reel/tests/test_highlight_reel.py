import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import highlight_reel as hr  # noqa: E402

CAPS = hr.capabilities()
needs_ffmpeg = pytest.mark.skipif(not (CAPS.get("scdet") and CAPS.get("signalstats")),
                                  reason="ffmpeg lacks scdet/signalstats")


def _ffmpeg(args):
    subprocess.run([hr.pr.ffmpeg_exe(), "-y", "-loglevel", "error", *args], check=True)


@pytest.fixture(scope="module")
def cuts_video(tmp_path_factory):
    """12 s at 25 fps with hard cuts at exactly 3 / 6 / 9 s."""
    out = tmp_path_factory.mktemp("hl") / "cuts.mp4"
    _ffmpeg([
        "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=3",
        "-f", "lavfi", "-i", "smptebars=size=320x180:rate=25:duration=3",
        "-f", "lavfi", "-i", "testsrc=size=320x180:rate=25:duration=3",
        "-f", "lavfi", "-i", "color=red:size=320x180:rate=25:duration=3",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=12",
        "-filter_complex", "[0][1][2][3]concat=n=4:v=1:a=0[v]",
        "-map", "[v]", "-map", "4:a", "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-c:a", "aac", str(out)])
    return out


@pytest.fixture(scope="module")
def flash_video(tmp_path_factory):
    """8 s of one shot with a single white frame at 4 s (camera flash)."""
    out = tmp_path_factory.mktemp("hl") / "flash.mp4"
    _ffmpeg([
        "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=8",
        "-vf", "drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='between(t,4.0,4.04)'",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", str(out)])
    return out


# ── pure segmentation logic (no ffmpeg) ─────────────────────────────────────
def test_find_cuts_threshold_and_adaptive_guard():
    s = hr.Settings()
    times = [i * 0.04 for i in range(250)]
    scores = [0.5] * 250
    mafd = [0.5] * 250
    scores[75] = 30.0                       # real cut at 3.0 s
    for i in range(150, 240):               # sustained pan: elevated baseline, no spike
        mafd[i] = 6.0
        scores[i] = 12.0
    cuts = hr.find_cuts(times, scores, mafd, s)
    assert [round(t, 2) for t, _ in cuts] == [3.0]


def test_find_cuts_flash_guard():
    s = hr.Settings()
    times = [i * 0.04 for i in range(250)]
    scores = [0.5] * 250
    scores[100] = 40.0                      # flash spike at 4.0 s
    same = hr.find_cuts(times, scores, [0.5] * 250, s, hash_at=lambda t: 0b1010)
    assert same == []                       # identical hashes -> flash, rejected
    diff = hr.find_cuts(times, scores, [0.5] * 250, s,
                        hash_at=lambda t: 0 if t < 4 else (1 << 63) - 1)
    assert [round(t, 2) for t, _ in diff] == [4.0]


def test_segment_merges_fragments():
    s = hr.Settings()
    shots = hr.segment(12.0, [(3.0, 30.0), (3.4, 25.0), (9.0, 28.0)], s)
    assert [(round(a, 1), round(b, 1)) for a, b, _ in shots] == [(0.0, 3.0), (3.0, 9.0), (9.0, 12.0)]


def test_shot_usability():
    s = hr.Settings()
    assert hr.Shot("x", Path("a.mp4"), 0, 3.0).usable(s)
    assert not hr.Shot("x", Path("a.mp4"), 0, 1.5).usable(s)   # 1.5 - 0.8 handles < 1.2


# ── end-to-end on synthetic footage ─────────────────────────────────────────
@needs_ffmpeg
def test_detects_cuts_at_3_6_9(cuts_video):
    info = hr.probe(cuts_video)
    assert info["duration"] == pytest.approx(12, abs=0.3)
    assert info["has_audio"]
    analysis, _ = hr.analyse_cached(cuts_video, info, hr.Settings(), CAPS)
    shots = hr.shots_for_file(cuts_video, info, analysis, hr.Settings(), 1)
    starts = [sh.start for sh in shots]
    assert len(shots) == 4
    for got, want in zip(starts, [0, 3, 6, 9]):
        assert got == pytest.approx(want, abs=0.15)


@needs_ffmpeg
def test_flash_is_not_a_cut(flash_video):
    info = hr.probe(flash_video)
    analysis, _ = hr.analyse_cached(flash_video, info, hr.Settings(), CAPS)
    shots = hr.shots_for_file(flash_video, info, analysis, hr.Settings(), 1)
    assert len(shots) == 1


@needs_ffmpeg
def test_cache_skips_second_decode(cuts_video, monkeypatch):
    info = hr.probe(cuts_video)
    calls = {"n": 0}
    real_run = subprocess.run

    def counting_run(*a, **k):
        calls["n"] += 1
        return real_run(*a, **k)

    monkeypatch.setattr(hr.subprocess, "run", counting_run)
    hr.analyse_cached(cuts_video, info, hr.Settings(), CAPS)   # may decode (first time)
    calls["n"] = 0
    data, from_cache = hr.analyse_cached(cuts_video, info, hr.Settings(), CAPS)
    assert from_cache and calls["n"] == 0
    assert data["video"]["scd_score"]                          # series present


@needs_ffmpeg
def test_run_m1_writes_stills_and_manifest(cuts_video, tmp_path):
    folder = tmp_path / "event"
    folder.mkdir()
    (folder / "cuts.mp4").write_bytes(cuts_video.read_bytes())
    manifest = hr.run_m1(folder, tmp_path / "highlights", hr.Settings())
    assert (tmp_path / "highlights.stills.jpg").exists()
    saved = json.loads((tmp_path / "highlights.manifest.json").read_text())
    assert saved["totals"] == manifest["totals"]
    assert saved["totals"]["shots"] == 4
    assert saved["files"][0]["shots"][0]["id"] == "f01s000"
