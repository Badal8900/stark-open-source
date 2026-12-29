"""Smoke test that the tmp_stark_home fixture works."""

from __future__ import annotations

from pathlib import Path

from stark.core import config as config_mod


def test_fixture_redirects_default_config_dir(tmp_stark_home: Path) -> None:
    assert config_mod.DEFAULT_CONFIG_DIR == tmp_stark_home
    assert tmp_stark_home.exists()
    assert (tmp_stark_home / ".state").exists()
    assert (tmp_stark_home / ".state" / "models").exists()


def test_fixture_redirects_config_path(tmp_stark_home: Path) -> None:
    assert config_mod.DEFAULT_CONFIG_PATH == tmp_stark_home / "config.toml"
