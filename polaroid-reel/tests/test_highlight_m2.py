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
def scoring_video(tmp_path_factory):
    """16 s: sharp+loud | blurred | black | static colour. Cuts at 4/8/12."""
    out = tmp_path_factory.mktemp("hl2") / "scoring.mp4"
    _ffmpeg([
        "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=4",
        "-f", "lavfi", "-i", "testsrc=size=320x180:rate=25:duration=4",
        "-f", "lavfi", "-i", "color=black:size=320x180:rate=25:duration=4",
        "-f", "lavfi", "-i", "color=gray:size=320x180:rate=25:duration=4",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
        "-filter_complex",
        "[1]gblur=sigma=8[b];[0][b][2][3]concat=n=4:v=1:a=0[v];"
        "[4]apad=whole_dur=16[a]",
        "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-c:a", "aac", str(out)])
    return out


def _scored(path):
    info = hr.probe(path)
    analysis, _ = hr.analyse_cached(path, info, hr.Settings(), CAPS)
    shots = hr.shots_for_file(path, info, analysis, hr.Settings(), 1)
    hr.score_shots(shots, {str(path): analysis}, hr.Settings())
    return shots, analysis


@needs_ffmpeg
def test_scoring_orderings(scoring_video):
    shots, _ = _scored(scoring_video)
    assert len(shots) == 4
    sharp_loud, blurred, black, static = shots
    # sharpness direction: the blurred twin must score lower on sharp
    assert sharp_loud.sub["sharp"] > blurred.sub["sharp"]
    # audio: sine burst segment beats the silent tail
    assert sharp_loud.sub["audio"] > static.sub["audio"]
    # hard rejects
    assert black.reason == "hard_reject:black"
    assert static.reason == "hard_reject:frozen"
    assert sharp_loud.score > blurred.score > 0


# ── selection logic on hand-built shots (no ffmpeg) ─────────────────────────
def _mk_shot(i, src, start, dur, score, event_t, hashv):
    import hashlib
    sh = hr.Shot(id=f"f01s{i:03d}", source=Path(src), start=start, end=start + dur)
    sh.score = score
    sh.event_t = event_t
    sh.hash = hashv if hashv is not None else int(hashlib.md5(str(i).encode()).hexdigest()[:16], 16)
    return sh


def _fake_analysis():
    t = [round(i * 0.04, 2) for i in range(2500)]
    return {"video": {"t": t, "yavg": [115.0] * len(t), "ydif": [7.0] * len(t)},
            "audio": {"t": t, "loud_m": [-20.0] * len(t), "silences": []}}


def test_selection_hits_target_and_caps(monkeypatch):
    monkeypatch.setattr(hr, "grab_frame", lambda *a, **k: None)
    s = hr.Settings(target=12.0)
    shots = []
    # 10 shots across 2 files over a 100 s event; file A has the top scores
    for i in range(6):
        shots.append(_mk_shot(i, "a.mp4", i * 15.0, 8.0, 0.9 - i * 0.01, i * 15.0, None))
    for i in range(4):
        shots.append(_mk_shot(10 + i, "b.mp4", i * 15.0, 8.0, 0.5, 50 + i * 15.0, None))
    analyses = {"a.mp4": _fake_analysis(), "b.mp4": _fake_analysis()}
    # select_shots keys analyses by str(source); Path('a.mp4') -> 'a.mp4'
    selected = hr.select_shots(shots, analyses, s, set(), set(), 100.0)
    total = sum(sh.win_end - sh.win_start for sh in selected)
    assert 12 * 0.9 <= total <= 12 + 5            # target within tolerance (+ one window)
    a_count = sum(1 for sh in selected if str(sh.source) == "a.mp4")
    assert a_count <= s.per_source_cap or total >= s.target  # cap binds unless filling
    buckets = {sh.bucket for sh in selected}
    assert len(buckets) >= 2                       # coverage, not one cluster
    assert all(sh.reason for sh in shots)          # every shot explained


def test_selection_dedupe_and_pin(monkeypatch):
    monkeypatch.setattr(hr, "grab_frame", lambda *a, **k: None)
    s = hr.Settings(target=30.0)
    shots = [
        _mk_shot(0, "a.mp4", 0.0, 8.0, 0.9, 0.0, 0b101010101010),
        _mk_shot(1, "a.mp4", 20.0, 8.0, 0.85, 20.0, 0b101010101011),  # near-duplicate hash
        _mk_shot(2, "a.mp4", 40.0, 8.0, 0.1, 40.0, (1 << 40)),
    ]
    analyses = {"a.mp4": _fake_analysis()}
    selected = hr.select_shots(shots, analyses, s, set(), {"f01s002"}, 60.0)
    ids = [sh.id for sh in selected]
    assert "f01s000" in ids and "f01s002" in ids   # pinned weak shot still selected
    dup = next(sh for sh in shots if sh.id == "f01s001")
    assert dup.reason.startswith("rejected:duplicate_of_")


def test_selection_deterministic(monkeypatch):
    monkeypatch.setattr(hr, "grab_frame", lambda *a, **k: None)
    def build():
        return [_mk_shot(i, "a.mp4", i * 12.0, 8.0, 0.5 + (i % 3) * 0.1, i * 12.0, None)
                for i in range(8)]
    a = hr.select_shots(build(), {"a.mp4": _fake_analysis()}, hr.Settings(target=15.0), set(), set(), 100.0)
    b = hr.select_shots(build(), {"a.mp4": _fake_analysis()}, hr.Settings(target=15.0), set(), set(), 100.0)
    assert [sh.id for sh in a] == [sh.id for sh in b]
