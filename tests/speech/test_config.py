"""Tests for speech configuration."""

from stark.core.config import SpeechConfig, StarkConfig


def test_speech_config_defaults():
    cfg = SpeechConfig()
    assert cfg.backend == "auto"
    assert cfg.model == "base"
    assert cfg.language == ""
    assert cfg.device == "auto"
    assert cfg.compute_type == "float16"


def test_stark_config_has_speech():
    cfg = StarkConfig()
    assert hasattr(cfg, "speech")
    assert isinstance(cfg.speech, SpeechConfig)
    assert cfg.speech.backend == "auto"


def test_stark_system_has_speech_backend():
    """StarkSystem has a speech_backend attribute."""
    from stark.system import StarkSystem

    assert "speech_backend" in StarkSystem.__dataclass_fields__
