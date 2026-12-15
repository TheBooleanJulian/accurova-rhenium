import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import polaroid_reel as pr  # noqa: E402


def test_asset_path_prefers_env_dir(tmp_path, monkeypatch):
    assets = tmp_path / "drive-assets"
    (assets / "template2").mkdir(parents=True)
    (assets / "background.png").write_bytes(b"x")
    (assets / "template2" / "desk.jpg").write_bytes(b"x")
    monkeypatch.setenv("RHENIUM_ASSETS", str(assets))
    assert pr.asset_path("background.png") == assets / "background.png"
    assert pr.asset_path("template2/desk.jpg") == assets / "template2" / "desk.jpg"


def test_asset_path_falls_back_to_script_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("RHENIUM_ASSETS", str(tmp_path / "empty"))
    script_dir = tmp_path / "repo"
    (script_dir / "template2").mkdir(parents=True)
    (script_dir / "template2" / "DancingScript.ttf").write_bytes(b"x")
    monkeypatch.setattr(pr, "SCRIPT_DIR", script_dir)
    resolved = pr.asset_path("template2/DancingScript.ttf")
    assert resolved == script_dir / "template2" / "DancingScript.ttf"


def test_asset_path_missing_points_at_env(tmp_path, monkeypatch):
    assets = tmp_path / "drive-assets"
    monkeypatch.setenv("RHENIUM_ASSETS", str(assets))
    resolved = pr.asset_path("background.png")
    assert resolved == assets / "background.png"   # error messages name the preferred spot


def test_asset_path_no_env(tmp_path, monkeypatch):
    monkeypatch.delenv("RHENIUM_ASSETS", raising=False)
    monkeypatch.setattr(pr, "SCRIPT_DIR", tmp_path)
    assert pr.asset_path("background.png") == tmp_path / "background.png"
