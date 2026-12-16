import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cinematic_reel as cr  # noqa: E402
import polaroid_reel as pr  # noqa: E402
import vision  # noqa: E402
from test_polaroid_reel import make_photos  # noqa: E402


@pytest.fixture
def no_models(monkeypatch, tmp_path):
    """Run on the fallback path (no onnxruntime models), with a private cache."""
    monkeypatch.setattr(vision, "_SESSIONS", {"depth": None, "people": None})
    monkeypatch.setattr(vision, "CACHE", tmp_path / "cache")


def test_cuts_land_on_beats_in_even_groups():
    beats = [0.5 + 0.5 * i for i in range(200)]           # 120 BPM
    cuts = cr.cut_times(8, cr.Settings(hold=2.8), beats)
    assert all(min(abs(c - b) for b in beats) < 1e-9 for c in cuts)
    gaps = np.diff(cuts)
    assert np.allclose(gaps, gaps[0]) and round(gaps[0] / 0.5) % 2 == 0


def test_cuts_continue_past_a_short_track():
    beats = [0.5 * i for i in range(12)]
    cuts = cr.cut_times(10, cr.Settings(hold=2.0), beats)
    assert len(cuts) == 10 and all(b > a for a, b in zip(cuts, cuts[1:]))


def test_cuts_without_music_are_steady():
    s = cr.Settings(hold=3.0)
    cuts = cr.cut_times(4, s, None)
    assert np.allclose(np.diff(cuts), 3.0)


def test_fit_count_hits_duration_and_drops_extras():
    s, n = cr.fit_count(12, cr.Settings(), 45)
    assert n == 12
    assert cr.total_duration(cr.cut_times(n, s, None), s) == pytest.approx(45, abs=0.05)
    s, n = cr.fit_count(300, cr.Settings(), 40)
    assert n < 300 and s.hold >= 1.6 - 1e-9


def test_people_become_rigid_layers():
    h, w = 200, 300
    depth = np.tile(np.linspace(0, 1, w, dtype=np.float32), (h, 1))   # a steep ramp: a face would bend on this
    people = np.zeros((h, w), np.float32)
    people[50:150, 100:180] = 1
    d = cr.rigid_depth(depth, people, w)
    inner = d[70:130, 115:165]
    assert inner.std() < 0.01                                          # one flat layer
    assert depth[70:130, 115:165].std() > 0.03


def test_flat_camera_is_a_plain_view(no_models, tmp_path):
    s = cr.Settings(width=320, height=180)
    p = make_photos(tmp_path / "in", 1)[0]
    prep = cr.prepare(p, s)
    cam = cr.Cam(prep.plate.shape[1] / 2, prep.plate.shape[0] / 2, prep.plate.shape[1] / 1.1, 0, 0, 0, 0.5)
    X, Y, D = cr.Warper(s).maps(prep, cam)
    assert D is None
    x, y = cr.Warper(s).screen_pos(prep, cam, cam.cx, cam.cy)
    assert x == pytest.approx(160) and y == pytest.approx(90)


def test_title_sits_where_heads_cut_into_it():
    H, W, th = 400, 600, 60
    occ = np.zeros((H, W), np.float32)
    occ[250:, :] = 1.0                      # people from y=250 down
    occ[200:250, 100:200] = 1.0             # one head poking up
    yc = cr.title_centre(occ, th, H)
    band = occ[int(yc - th / 2):int(yc + th / 2)].mean()
    assert 0.05 < band < 0.45               # partly covered, still readable


def test_no_depth_means_no_depth_transitions(no_models, tmp_path):
    s = cr.Settings(width=320, height=180)
    photos = make_photos(tmp_path / "in", 8)
    preps = {i: cr.prepare(p, s) for i, p in enumerate(photos)}
    shots, _ = cr.plan(photos, preps, s, None, cr.Warper(s))
    assert not any(sh.t_in.startswith("depth") for sh in shots)
    assert not any(sh.move.startswith("orbit") for sh in shots)


def test_similarity_bounds():
    a = np.random.default_rng(1).random(128 + 256).astype(np.float32)
    a[:128] /= a[:128].sum()
    assert vision.similarity(a, a) == pytest.approx(1.0, abs=1e-6)
    b = a.copy()
    b[128:] = 1 - b[128:]
    assert 0 <= vision.similarity(a, b) < 1


def test_render_on_fallback_ends_on_white(no_models, tmp_path):
    photos = make_photos(tmp_path / "in", 4)
    s = cr.Settings(width=320, height=180, fps=12, hold=1.2, trans=0.4, end_hold=1.0, whiteout=0.5, preset="ultrafast")
    out = tmp_path / "out.mp4"
    dur = cr.render(photos, out, s, title="Sample Event", subtitle="Line two", quiet=True)
    assert out.exists() and dur > 4
    last = subprocess.run([pr.ffmpeg_exe(), "-v", "error", "-sseof", "-0.2", "-i", str(out), "-frames:v", "1",
                           "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    frame = np.frombuffer(last, np.uint8).reshape(180, 320, 3)
    assert frame.mean() > 225 and frame.min() < 120


def test_stills_sheet(no_models, tmp_path):
    photos = make_photos(tmp_path / "in", 3)
    s = cr.Settings(width=320, height=180, hold=1.2, trans=0.4, end_hold=1.0, whiteout=0.5)
    cr.render(photos, tmp_path / "x.mp4", s, title="T", quiet=True, stills=True)
    assert (tmp_path / "x.stills.jpg").exists() and not (tmp_path / "x.mp4").exists()
