"""Faster-Whisper speech-to-text backend (local, CTranslate2-based)."""

from __future__ import annotations

import logging
import os
import platform
import shutil
import sys
import tempfile
import threading
import time
import weakref
from pathlib import Path
from typing import List, Optional

from stark.core.registry import SpeechRegistry
from stark.speech._stubs import Segment, SpeechBackend, TranscriptionResult

try:
    from faster_whisper import WhisperModel
except ImportError:
    WhisperModel = None  # type: ignore[assignment, misc]

try:
    import ctranslate2
except ImportError:
    ctranslate2 = None  # type: ignore[assignment]

logger = logging.getLogger(__name__)

#: Words that identify a CUDA runtime problem in a CTranslate2 exception message.
#: Only these move the session to the CPU: a clip that cannot be decoded fails
#: the same way on either device, and retrying it on the CPU would leave a
#: working GPU unused for the rest of the session.
_CUDA_ERROR_MARKERS = ("cublas", "cudnn", "cuda")

#: Device names that may resolve to a GPU, so a CUDA failure can still fall back.
_GPU_DEVICES = ("auto", "cuda", "gpu")


#: Too slow without a graphics card: the CPU gets this one instead.
_CPU_SIZE = "base"
#: Leave the graphics card to the local brain after this long without a word.
_IDLE_S = 15 * 60


#: The local brain and the big model don't both fit on a 4 GB card.
_BRAIN_S = 15 * 60
_brain = {"until": 0.0}
_live: weakref.WeakSet[FasterWhisperBackend] = weakref.WeakSet()


def make_room() -> None:
    """The local brain is about to answer: give it the graphics card for a while."""
    _brain["until"] = time.monotonic() + _BRAIN_S
    for ears in list(_live):
        if ears.on_card():
            ears._rest()


def _is_big(size: str) -> bool:
    return size.startswith(("large", "medium", "turbo", "distil-large"))


def _find_cuda() -> bool:
    """Windows: make NVIDIA's cublas64_12.dll loadable. True when it was found.

    Ollama ships it, so most PCs with a card already have it. STARK_CUDA_DIR names
    another folder."""
    if sys.platform != "win32":
        return False
    ollama = shutil.which("ollama")
    local = os.environ.get("LOCALAPPDATA", "")
    homes = [
        os.environ.get("STARK_CUDA_DIR", ""),
        Path(ollama).parent / "lib/ollama/cuda_v12" if ollama else "",
        Path(local) / "Programs/Ollama/lib/ollama/cuda_v12" if local else "",
    ]
    for home in homes:
        if home and (Path(home) / "cublas64_12.dll").exists():
            if str(home) not in os.environ.get("PATH", ""):
                os.environ["PATH"] = f"{home}{os.pathsep}{os.environ.get('PATH', '')}"
            return True
    return False


def _is_cuda_error(exc: BaseException) -> bool:
    """Whether *exc* is about the CUDA runtime rather than the audio."""
    message = str(exc).lower()
    return any(marker in message for marker in _CUDA_ERROR_MARKERS)


@SpeechRegistry.register("faster-whisper")
class FasterWhisperBackend(SpeechBackend):
    """Local speech-to-text using Faster-Whisper (CTranslate2)."""

    backend_id = "faster-whisper"

    def __init__(
        self,
        model_size: str = "base",
        device: str = "auto",
        compute_type: str = "float16",
        language: str = "",
    ) -> None:
        self._language = (
            language  # expected when the caller names none; "" = work it out
        )
        self._lock = threading.RLock()
        self._idle: Optional[threading.Timer] = None
        self._small: Optional[FasterWhisperBackend] = None
        _live.add(self)
        if _is_big(model_size) and device != "cpu":
            _find_cuda()
        self._model_size = model_size
        self._device = device
        self._compute_type = compute_type
        self._model: Optional[WhisperModel] = None
        self._last_error: Optional[str] = None

    def _resolve_compute_type(self) -> str:
        """Pick a CTranslate2 compute type supported by the configured device."""
        if ctranslate2 is None:
            return self._compute_type

        try:
            supported = set(ctranslate2.get_supported_compute_types(self._device))
        except Exception as exc:
            logger.debug(
                "Could not inspect CTranslate2 compute types for %s: %s",
                self._device,
                exc,
            )
            return self._compute_type

        if self._compute_type in supported:
            return self._compute_type

        apple = sys.platform == "darwin" and platform.machine() == "arm64"
        preferences = (
            ("int8", "float32", "int8_float32", "int16")
            # Apple's chips run float32 faster than int8 (measured: 0.21 vs 0.29 s)
            if self._compute_type == "float16" and not apple
            else ("float32", "int8", "int8_float32", "int16")
        )
        fallback = next((value for value in preferences if value in supported), None)
        if fallback is None:
            return self._compute_type

        logger.warning(
            "CTranslate2 compute_type=%r is not supported on device=%r; "
            "using %r instead",
            self._compute_type,
            self._device,
            fallback,
        )
        return fallback

    def _on_gpu(self) -> bool:
        """Whether the configured device may resolve to a GPU."""
        return self._device in _GPU_DEVICES

    def on_gpu(self) -> bool:
        """The big model is on the graphics card, or can be right now."""
        return self.on_card() and time.monotonic() >= _brain["until"]

    def on_card(self) -> bool:
        """This PC can run the big model on its graphics card."""
        if not (_is_big(self._model_size) and self._on_gpu()) or ctranslate2 is None:
            return False
        try:
            return ctranslate2.get_cuda_device_count() > 0
        except Exception:
            return False

    def warm(self) -> None:
        """Load it now (about 8 s), before the first sentence needs it."""
        with self._lock:
            self._ensure_model()
            self._rest_later()

    def _rest_later(self) -> None:
        if not self.on_gpu():
            return
        if self._idle:
            self._idle.cancel()
        self._idle = threading.Timer(_IDLE_S, self._rest)
        self._idle.daemon = True
        self._idle.start()

    def _rest(self) -> None:
        with self._lock:
            self._model = None

    def _load_model(self, device: str, compute_type: str) -> WhisperModel:
        if device == "cpu" and _is_big(self._model_size):
            self._model_size = _CPU_SIZE
        return WhisperModel(
            self._model_size,
            device=device,
            compute_type=compute_type,
        )

    def _ensure_model(self) -> WhisperModel:
        """Lazy-load the Whisper model on first use.

        On Windows with an NVIDIA GPU but no CUDA runtime (no ``cublas64_12.dll``),
        CTranslate2 reports a CUDA device yet loading/transcribing fails. Fall back
        to CPU (int8) instead of failing every transcription.
        """
        if self._model is None:
            if WhisperModel is None:
                self._last_error = (
                    "faster-whisper is not installed. "
                    "Install with: uv sync --extra desktop"
                )
                raise ImportError(self._last_error)
            compute_type = self._resolve_compute_type()
            try:
                self._model = self._load_model(self._device, compute_type)
            except Exception as exc:
                if self._on_gpu() and _is_cuda_error(exc):
                    logger.warning(
                        "Faster-Whisper could not load on device=%r (%s); "
                        "falling back to CPU",
                        self._device,
                        exc,
                    )
                    self._device = "cpu"
                    compute_type = self._resolve_compute_type()
                    self._model = self._load_model("cpu", compute_type)
                else:
                    self._last_error = str(exc)
                    raise
        self._last_error = None
        return self._model

    def transcribe(
        self,
        audio: bytes,
        *,
        format: str = "wav",
        language: Optional[str] = None,
    ) -> TranscriptionResult:
        """Transcribe audio bytes using Faster-Whisper."""
        if self.on_card() and not self.on_gpu():  # the local brain has the card
            if self._small is None:
                self._small = FasterWhisperBackend(
                    _CPU_SIZE, "cpu", "int8", self._language
                )
            return self._small.transcribe(audio, format=format, language=language)
        with self._lock:
            try:
                return self._transcribe(audio, format, language or self._language)
            finally:
                self._rest_later()

    def _transcribe(
        self, audio: bytes, format: str, language: Optional[str]
    ) -> TranscriptionResult:
        try:
            model = self._ensure_model()

            # Write audio to a temp file (faster-whisper needs a file path).
            # delete=False + manual unlink: on Windows an open
            # NamedTemporaryFile holds an exclusive handle, so PyAV's reopen
            # of tmp.name inside model.transcribe() fails with EACCES.
            suffix = f".{format}" if not format.startswith(".") else format
            tmp = tempfile.NamedTemporaryFile(suffix=suffix, delete=False)
            try:
                with tmp:
                    tmp.write(audio)

                kwargs = {}
                if language:
                    kwargs["language"] = language
                if hotwords := os.environ.get("STARK_STT_HOTWORDS", "").strip():
                    kwargs["hotwords"] = hotwords  # names Whisper mishears
                elif _is_big(self._model_size) and language in ("en", None, ""):
                    from stark.speech import words

                    kwargs["hotwords"] = words.hints()
                if _is_big(self._model_size):
                    kwargs["vad_filter"] = True  # silence makes it invent words
                    kwargs["condition_on_previous_text"] = False

                try:
                    segments_iter, info = model.transcribe(tmp.name, **kwargs)
                    segments_list = list(segments_iter)
                except Exception as exc:
                    # CUDA libraries often fail at transcribe time, not load time
                    # (e.g. "Library cublas64_12.dll is not found or cannot be
                    # loaded"). An unreadable clip fails on any device, so it must
                    # not cost the session its GPU.
                    if not (self._on_gpu() and _is_cuda_error(exc)):
                        raise
                    logger.warning(
                        "Faster-Whisper failed on device=%r (%s); retrying on CPU",
                        self._device,
                        exc,
                    )
                    self._device = "cpu"
                    self._model = None
                    cpu_model = self._ensure_model()
                    segments_iter, info = cpu_model.transcribe(tmp.name, **kwargs)
                    segments_list = list(segments_iter)
            finally:
                try:
                    os.unlink(tmp.name)
                except OSError as unlink_exc:
                    logger.debug(
                        "Could not remove temp audio file %s: %s",
                        tmp.name,
                        unlink_exc,
                    )
        except Exception as exc:
            self._last_error = str(exc)
            raise

        # Build result
        text = "".join(seg.text for seg in segments_list).strip()
        segments = [
            Segment(
                text=seg.text.strip(),
                start=seg.start,
                end=seg.end,
                confidence=None,
            )
            for seg in segments_list
        ]

        self._last_error = None
        return TranscriptionResult(
            text=text,
            language=getattr(info, "language", None),
            confidence=getattr(info, "language_probability", None),
            duration_seconds=getattr(info, "duration", 0.0),
            segments=segments,
        )

    def health(self) -> bool:
        """Check if model is loaded or loadable."""
        try:
            self._ensure_model()
            return True
        except Exception as exc:
            self._last_error = str(exc)
            logger.debug("Faster-Whisper health check failed: %s", exc)
            return False

    def last_error(self) -> Optional[str]:
        """Return the last model load or transcription error, if any."""
        return self._last_error

    def supported_formats(self) -> List[str]:
        """Supported audio formats (same as ffmpeg/Whisper)."""
        return ["wav", "mp3", "m4a", "ogg", "flac", "webm"]
