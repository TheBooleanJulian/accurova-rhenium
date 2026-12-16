import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import montage_reel as mr  # noqa: E402
import polaroid_reel as pr  # noqa: E402
from test_polaroid_reel import make_photos  # noqa: E402


def test_total_duration_counts_overlaps_and_end_card():
    s = mr.Settings(hold=2.5, xfade=0.5, end_hold=3.0)
    assert mr.total_duration(10, s) == pytest.approx(10 * 2.0 + 0.5 + 3.0)
    assert mr.total_duration(0, s) == pytest.approx(3.0)


def test_fit_timing_hits_duration():
    s, n = mr.fit_timing(20, mr.Settings(), 60)
    assert n == 20
    assert mr.total_duration(n, s) == pytest.approx(60, abs=0.01)


def test_fit_timing_drops_photos_when_crowded():
    s, n = mr.fit_timing(400, mr.Settings(), 45)
    assert n < 400 and s.hold >= 1.4 - 1e-9
    assert mr.total_duration(n, s) <= 45.01


def test_fit_timing_caps_hold_with_few_photos():
    s, n = mr.fit_timing(3, mr.Settings(), 120)
    assert n == 3 and s.hold <= 5.0 + 1e-9      # no 40 s stills: the video just ends earlier


def test_schedule_never_repeats_a_move_back_to_back():
    shots = mr.build_schedule([Path(f"{i}.jpg") for i in range(40)], mr.Settings())
    assert all(a.move != b.move for a, b in zip(shots, shots[1:]))
    assert shots[1].start == pytest.approx(shots[0].end - mr.Settings().xfade)


@pytest.mark.parametrize("move", sorted(set(mr.MOVES)))
def test_view_stays_inside_the_plate(move):
    s = mr.Settings()
    pw, ph = int(s.width * mr.MARGIN), int(s.height * mr.MARGIN)
    shot = mr.Shot(0, Path("x.jpg"), 0.0, s.hold, move, (0.95, 0.05))   # extreme focus still clamps
    for t in np.linspace(0, s.hold, 25):
        cx, cy, vw = mr.view(shot, t, s, pw, ph)
        vh = vw * s.height / s.width
        assert vw <= pw + 1e-6
        assert cx - vw / 2 >= -1e-6 and cx + vw / 2 <= pw + 1e-6
        assert cy - vh / 2 >= -1e-6 and cy + vh / 2 <= ph + 1e-6


def test_plate_handles_landscape_and_portrait(tmp_path):
    s = mr.Settings(width=320, height=180)
    land = tmp_path / "l.jpg"; Image.new("RGB", (600, 400), (200, 50, 50)).save(land)
    port = tmp_path / "p.jpg"; Image.new("RGB", (400, 600), (50, 200, 50)).save(port)
    for p in (land, port):
        plate = mr.make_plate(p, s)
        assert plate.shape == (int(180 * mr.MARGIN), int(320 * mr.MARGIN), 3)
    # portrait: whole photo over a darker blurred fill, so the plate edges are darker than the centre
    plate = mr.make_plate(port, s)
    assert plate[:, :5].mean() < plate[plate.shape[0] // 2, plate.shape[1] // 2].mean()


def test_render_ends_on_white_end_card(tmp_path):
    photos = make_photos(tmp_path / "in", 4)
    s = mr.Settings(width=320, height=180, fps=12, hold=1.0, xfade=0.3, end_hold=1.0, preset="ultrafast")
    out = tmp_path / "out.mp4"
    dur = mr.render(photos, out, s, title="Sample Event", subtitle="Line two", quiet=True)
    assert out.exists() and dur == pytest.approx(mr.total_duration(4, s))
    last = subprocess.run([pr.ffmpeg_exe(), "-v", "error", "-sseof", "-0.2", "-i", str(out), "-frames:v", "1",
                           "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    frame = np.frombuffer(last, np.uint8).reshape(180, 320, 3)
    assert frame.mean() > 225                     # mostly white
    assert frame.min() < 120                      # with dark title text on it
