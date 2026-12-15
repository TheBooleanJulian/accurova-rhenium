import json
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import highlight_reel as hr  # noqa: E402

CAPS = hr.capabilities()
needs_ffmpeg = pytest.mark.skipif(not (CAPS.get("scdet") and CAPS.get("signalstats")),
                                  reason="ffmpeg lacks scdet/signalstats")


def test_xfade_offsets():
    assert hr.xfade_offsets([5.0, 4.0, 3.0], 0.5) == [4.5, 8.0]
    assert hr.total_duration([5.0, 4.0, 3.0], 0.5) == 11.0
    assert hr.xfade_offsets([5.0], 0.5) == []


def _ffmpeg(args):
    subprocess.run([hr.pr.ffmpeg_exe(), "-y", "-loglevel", "error", *args], check=True)


@pytest.fixture(scope="module")
def event_folder(tmp_path_factory):
    folder = tmp_path_factory.mktemp("hl3") / "event"
    folder.mkdir()
    # landscape moving clip (pan) + portrait phone clip, both with audio
    _ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25:duration=8",
             "-f", "lavfi", "-i", "sine=frequency=440:duration=8",
             "-filter_complex", "[0]crop=640:360:x='(in_w-out_w)*t/8':y='(in_h-out_h)/2'[v]",
             "-map", "[v]", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p",
             "-c:a", "aac", str(folder / "cam.mp4")])
    _ffmpeg(["-f", "lavfi", "-i", "testsrc=size=360x640:rate=25:duration=6",
             "-f", "lavfi", "-i", "sine=frequency=220:duration=6",
             "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p",
             "-c:a", "aac", str(folder / "phone.mp4")])
    music = folder.parent / "music.wav"
    _ffmpeg(["-f", "lavfi", "-i", "sine=frequency=110:duration=20", str(music)])
    return folder, music


def _probe(path):
    r = subprocess.run(["ffprobe", "-v", "quiet", "-print_format", "json",
                        "-show_streams", "-show_format", str(path)],
                       capture_output=True, text=True)
    return json.loads(r.stdout)


@needs_ffmpeg
def test_render_end_to_end(event_folder, tmp_path):
    folder, music = event_folder
    out_base = tmp_path / "highlights"
    rs = hr.RenderSettings(music=music, title="Test Event 2026", credit="Photography by Accurova")
    manifest = hr.run_pipeline(folder, out_base, hr.Settings(target=8.0),
                               set(), set(), False, rs)
    out = out_base.with_suffix(".mp4")
    assert out.exists()
    info = _probe(out)
    v = next(s for s in info["streams"] if s["codec_type"] == "video")
    a = next(s for s in info["streams"] if s["codec_type"] == "audio")
    assert (v["width"], v["height"]) == (1920, 1080)
    assert a["sample_rate"] == "48000"
    expected = manifest["render"]["duration"]
    assert abs(float(info["format"]["duration"]) - expected) <= 0.4
    measured = float(manifest["render"]["loudness_measured"])
    assert abs(measured - (-14.0)) <= 1.5
    assert not out.with_suffix(".rendering.mp4").exists()


@needs_ffmpeg
def test_render_preview_dims(event_folder, tmp_path):
    folder, _music = event_folder
    out_base = tmp_path / "preview"
    rs = hr.RenderSettings(preview=True, audio_mode="source")
    hr.run_pipeline(folder, out_base, hr.Settings(target=6.0), set(), set(), False, rs)
    info = _probe(out_base.with_suffix(".mp4"))
    v = next(s for s in info["streams"] if s["codec_type"] == "video")
    assert (v["width"], v["height"]) == (960, 540)
