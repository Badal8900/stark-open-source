"""Tests that ensure_services launches the HUD via python -m stark.cli (#46)."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

from tests.clock_fakes import own_clock

stark_desktop = pytest.importorskip("stark.stark_desktop")


@pytest.fixture(autouse=True)
def _no_hud_browser(monkeypatch: pytest.MonkeyPatch) -> None:
    """Each test starts with no HUD browser of ours open (Linux tracks it)."""
    monkeypatch.setattr(stark_desktop, "_HUD_PROC", [])
    # not the real one: the user's own running app may be holding it
    monkeypatch.setattr(stark_desktop, "_HUD_MUTEX", f"Local\\HudTest{os.getpid()}")


def test_ensure_services_starts_hud_with_python_module_not_stark_exe(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[list[str]] = []

    class _FakeProc:
        pass

    def fake_popen(cmd, **_kwargs):
        calls.append(list(cmd))
        return _FakeProc()

    monkeypatch.setattr(stark_desktop, "HOME_DIR", tmp_path)
    monkeypatch.setattr(stark_desktop, "ROOT", tmp_path)
    monkeypatch.setattr(stark_desktop, "_CHILDREN", [])
    monkeypatch.setattr(stark_desktop, "_uses_local_omniroute", lambda: False)
    monkeypatch.setattr(stark_desktop, "_api_port", lambda: 8123)
    monkeypatch.setattr(stark_desktop, "_pick_port", lambda *_a, **_k: 5273)
    monkeypatch.setattr(stark_desktop, "_is_hud", lambda _port: False)
    monkeypatch.setattr(stark_desktop, "_port_open", lambda _port: True)
    monkeypatch.setattr(stark_desktop.subprocess, "Popen", fake_popen)

    stark_desktop.ensure_services()

    assert len(calls) == 1
    cmd = calls[0]
    expected_py = (
        str(tmp_path / ".venv" / "Scripts" / "python.exe")
        if sys.platform == "win32"
        else sys.executable
    )
    assert cmd[:4] == [expected_py, "-m", "stark.cli", "gui"]
    assert cmd[4:] == [
        "--no-browser",
        "--no-server",
        "--api-port",
        "8123",
        "--frontend-port",
        "5273",
    ]
    assert not any("stark.exe" in part.lower() for part in cmd)


def _join_hud_threads() -> None:
    import threading

    for t in threading.enumerate():
        if t.name == "stark-open-hud":
            t.join(timeout=5)


def test_open_hud_deduplicates_rapid_clicks(monkeypatch: pytest.MonkeyPatch) -> None:
    import threading

    gate = threading.Event()
    calls: list[list[str]] = []

    monkeypatch.setattr(stark_desktop, "_hud_window", lambda: 0)
    monkeypatch.setattr(stark_desktop, "EDGE", Path("msedge.exe"))
    monkeypatch.setattr(stark_desktop, "_is_hud", lambda p: gate.wait(2) and p == 5173)
    own_clock(monkeypatch, stark_desktop, sleep=lambda _s: None)
    monkeypatch.setattr(
        stark_desktop.subprocess, "Popen", lambda cmd, **_k: calls.append(list(cmd))
    )

    for _ in range(5):
        stark_desktop.open_hud()
    gate.set()
    _join_hud_threads()

    assert len(calls) == 1


def test_open_hud_rechecks_window_before_launching_edge(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[list[str]] = []
    focus_checks = iter([False, True])
    focus_count = 0

    def fake_focus() -> bool:
        nonlocal focus_count
        focus_count += 1
        return next(focus_checks, True)

    monkeypatch.setattr(stark_desktop, "_focus_hud", fake_focus)
    monkeypatch.setattr(stark_desktop, "EDGE", Path("msedge.exe"))
    monkeypatch.setattr(stark_desktop, "_is_hud", lambda p: p == 5173)
    monkeypatch.setattr(
        stark_desktop.subprocess, "Popen", lambda cmd, **_k: calls.append(list(cmd))
    )

    stark_desktop.open_hud()
    _join_hud_threads()

    assert focus_count == 2
    assert calls == []
