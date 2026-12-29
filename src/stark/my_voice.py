"""Stark learns to sound like his owner.

While the owner talks to him, clear sentences are kept on this PC as samples. Only audio
the voice check has recognised as the owner is ever kept, so nobody else's voice can be
copied, and nothing at all is kept until the owner switches this on ("learn to speak like
me"). Once there is enough, every sentence he says is re-voiced with the owner's tone;
the more he has heard, the steadier that tone gets. "Forget my voice samples" deletes it.

What it copies is the sound of the voice, not the accent or the way of speaking: those
still come from the voice that reads the words.

Model: OpenVoice V2's tone converter by MyShell (MIT), as ONNX graphs by Moonbox, run on
the CPU. The spectrogram follows their pipeline. Recordings never leave this PC.
"""

from __future__ import annotations

import hashlib
import logging
import threading
import time

import numpy as np

from stark.core.paths import get_config_dir

log = logging.getLogger("stark.my_voice")
DIR = get_config_dir() / "myvoice"
SR, N_FFT, HOP = 22050, 1024, 256
_BASE = (
    "https://huggingface.co/moonbox-dev/OpenVoiceV2-ONNX/resolve/"
    "1be2e319a10a88ff2d268eb1ec2977740df729f2/fp16/"
)
FILES = {
    "converter.onnx": "22a79ab872d1fd3b9da5853f7725b97fddac1a6eee18f8478ea5d010973fa4c3",
    "ref_encoder.onnx": "50742432520f98aabe70148674109fbe66a33f3a73fa5cd014edd600830b6321",
}
MIN_CLIP_S, MAX_CLIP_S = 2.0, 20.0
READY_S = 20.0  # speech needed before he first uses the voice
FULL_S = 600.0  # and where hearing more stops changing much
# How high the voices that read the words are, in Hz: moved towards the owner's own pitch.
_BASE_HZ = {
    "en-US-ChristopherNeural": 110,
    "en-US-AriaNeural": 204,
    "hi-IN-MadhurNeural": 106,
    "hi-IN-SwaraNeural": 240,
    "gu-IN-NiranjanNeural": 101,
    "gu-IN-DhwaniNeural": 240,
}
SURE = 0.08  # how far above the "it's the owner" bar a sample has to score
_lock = threading.Lock()
_sessions: dict = {}
_target: dict = {"n": -1, "se": None}


# -- the switch ------------------------------------------------------------------


def _on_file():  # noqa: ANN202
    return DIR / "on"


def enabled() -> bool:
    return _on_file().exists()


def turn_on() -> str:
    DIR.mkdir(parents=True, exist_ok=True)
    _on_file().touch()
    threading.Thread(target=ensure_model, name="stark-myvoice", daemon=True).start()
    from stark import voice_id

    if not voice_id.PRINT.exists():
        return (
            "I will, but first I have to know which voice is yours: open Settings, "
            "Your voice, and record the three lines."
        )
    if ready():
        return "I'm speaking with your voice now."
    return (
        "Okay. While we talk I'll keep clear samples of your voice, only on this PC, "
        "and I'll start to sound like you once I've heard enough."
    )


def turn_off() -> str:
    _on_file().unlink(missing_ok=True)
    return "Okay, I'm back to my own voice, and I've stopped keeping samples of yours."


def forget() -> str:
    with _lock:
        for f in (DIR / "clips").glob("*.npy"):
            f.unlink()
        _target.update(n=-1, se=None)
    return "I've deleted every sample of your voice."


# -- his own voice coming back ----------------------------------------------------


def spoke(seconds: float) -> None:
    """He is about to say something this long, in the owner's voice. In a file, because
    the desktop app speaks and the server listens."""
    until = max(time.time(), _until()) + seconds
    try:
        (DIR / "talking").write_text(str(until), encoding="utf-8")
    except OSError:
        log.warning("Couldn't note that he is talking", exc_info=True)


def _until() -> float:
    try:
        until = float((DIR / "talking").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return 0.0
    # sentences cut off by "stop" still count: never wait longer than a minute
    return min(until, time.time() + 60)


def talking() -> bool:
    return enabled() and time.time() < _until() + 1.5


# -- hearing the owner -----------------------------------------------------------


def _clips() -> list:
    return sorted((DIR / "clips").glob("*.npy"))


def _seconds(path) -> float:  # noqa: ANN001
    # name: <time in ms>_<score*100>_<seconds*10>.npy
    try:
        return int(path.stem.split("_")[2]) / 10
    except (IndexError, ValueError):
        return 0.0


def heard_s() -> float:
    return sum(_seconds(f) for f in _clips())


def progress() -> int:
    """Percent of the speech he wants to have heard."""
    return min(100, round(100 * heard_s() / FULL_S))


def _clean(audio: np.ndarray) -> bool:
    """Loud enough, not clipped, and clearly louder than the room."""
    frames = audio[: len(audio) // 320 * 320].reshape(-1, 320)
    rms = np.sqrt((frames.astype(np.float64) ** 2).mean(axis=1))
    loud, room = np.percentile(rms, 90), np.percentile(rms, 10)
    return bool(
        loud > 0.01 and loud > 4 * room and (np.abs(audio) > 0.985).mean() < 1e-3
    )


def hear(audio: np.ndarray, sr: int, score: float | None, threshold: float) -> bool:
    """Keep one utterance as a sample if it is surely the owner's, and a clean one."""
    if not enabled() or talking() or score is None or score < threshold + SURE:
        return False
    seconds = len(audio) / sr
    if not MIN_CLIP_S <= seconds <= MAX_CLIP_S or not _clean(audio):
        return False
    folder = DIR / "clips"
    name = f"{int(time.time() * 1000)}_{int(score * 100)}_{int(seconds * 10)}.npy"
    with _lock:
        folder.mkdir(parents=True, exist_ok=True)
        np.save(folder / name, (_resample(audio, sr) * 32767).astype(np.int16))
        # Full: the least certain samples make room for new ones.
        clips = _clips()
        total = sum(_seconds(f) for f in clips)
        for f in sorted(clips, key=lambda f: int(f.stem.split("_")[1])):
            if total <= FULL_S:
                break
            total -= _seconds(f)
            f.unlink()
    return True


# -- speaking --------------------------------------------------------------------


def _intact(name: str) -> bool:
    path = DIR / name
    return (
        path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == FILES[name]
    )


def ensure_model() -> bool:
    """The two model files, downloaded once and checked against their fingerprints."""
    import httpx

    for name in FILES:
        if _intact(name):
            continue
        part = DIR / f"{name}.part"
        try:
            DIR.mkdir(parents=True, exist_ok=True)
            with httpx.stream(
                "GET", _BASE + name, follow_redirects=True, timeout=120
            ) as r:
                r.raise_for_status()
                with part.open("wb") as f:
                    for chunk in r.iter_bytes():
                        f.write(chunk)
            if hashlib.sha256(part.read_bytes()).hexdigest() != FILES[name]:
                part.unlink()
                log.warning("Voice model %s didn't match its fingerprint", name)
                return False
            part.replace(DIR / name)
        except (httpx.HTTPError, OSError) as exc:
            log.warning("Voice model download failed: %s", exc)
            return False
    return True


def ready() -> bool:
    return (
        enabled()
        and heard_s() >= READY_S
        and all((DIR / name).exists() for name in FILES)
    )


def version() -> int:
    """Changes when his voice does; 0 while he uses his own."""
    return max(1, len(_clips())) if ready() else 0


def _pitch(wav: np.ndarray) -> float:
    """The usual pitch of a voice in Hz (autocorrelation over 46 ms frames); 0: none."""
    found = []
    for i in range(0, len(wav) - 1024, 1024):
        f = wav[i : i + 1024] - wav[i : i + 1024].mean()
        if np.sqrt((f**2).mean()) < 0.02:
            continue
        ac = np.fft.irfft(np.abs(np.fft.rfft(f, 2048)) ** 2)
        lag = SR // 350 + int(np.argmax(ac[SR // 350 : SR // 70]))
        if ac[lag] > 0.4 * ac[0]:
            found.append(SR / lag)
    return float(np.median(found)) if found else 0.0


def _owner_pitch() -> float:
    """The owner's usual pitch in Hz, from the newest samples; 0: can't tell."""
    clips = _clips()[-8:]
    if _target.get("pitch_n") != len(clips) or _target.get("last") != clips[-1]:
        hz = [_pitch(np.load(f).astype(np.float32) / 32768) for f in clips]
        hz = [h for h in hz if h]
        _target.update(
            pitch_n=len(clips), last=clips[-1], hz=float(np.median(hz)) if hz else 0.0
        )
    return _target["hz"]


def high_voice() -> bool | None:
    """Is the owner's voice nearer his female voice than his male one? None: not in use."""
    return _owner_pitch() > 165 if ready() else None


def pitch_for(voice: str) -> str:
    """How far edge-tts should move *voice* to meet the owner's pitch, like "+26Hz"."""
    hz, base = _owner_pitch(), _BASE_HZ.get(voice)
    return f"{round(max(-40, min(40, hz - base))):+d}Hz" if hz and base else "+0Hz"


def _session(name: str):  # noqa: ANN202
    if name not in _sessions:
        import onnxruntime as ort

        if not _intact(name):
            raise RuntimeError(f"{name} is damaged")
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 4
        opts.log_severity_level = 3  # harmless notes about its weights
        _sessions[name] = ort.InferenceSession(
            str(DIR / name), opts, providers=["CPUExecutionProvider"]
        )
    return _sessions[name]


def _resample(audio: np.ndarray, sr: int) -> np.ndarray:
    audio = np.asarray(audio, np.float32)
    if sr == SR:
        return audio
    from math import gcd

    from scipy.signal import resample_poly

    g = gcd(sr, SR)
    return resample_poly(audio, SR // g, sr // g).astype(np.float32)


def _spectrogram(wav: np.ndarray) -> np.ndarray:
    pad = (N_FFT - HOP) // 2
    x = np.pad(wav, (pad, pad), mode="reflect")
    win = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(N_FFT) / N_FFT)
    n = 1 + (len(x) - N_FFT) // HOP
    frames = x[np.arange(N_FFT)[None] + HOP * np.arange(n)[:, None]] * win
    s = np.fft.rfft(frames, axis=1)
    return np.sqrt(np.abs(s) ** 2 + 1e-6).T[None].astype(np.float32)


def _tone(wav: np.ndarray) -> np.ndarray:
    spec = _spectrogram(wav).transpose(0, 2, 1).copy()
    return _session("ref_encoder.onnx").run(None, {"spec": spec})[0][..., None]


_tones: dict[str, np.ndarray] = {}


def warm() -> None:
    """Get the owner's voice ready before the first word."""
    if ready():
        with _lock:
            _session("converter.onnx")
            _owner_tone()


def _owner_tone() -> np.ndarray:
    """The average tone of every sample, weighted by length; redone when some are added."""
    clips = _clips()
    if _target["se"] is None or _target["n"] != len(clips):
        for (
            f
        ) in clips:  # each only once: working out all of them delayed his next words
            if f.name not in _tones:
                _tones[f.name] = _tone(np.load(f).astype(np.float32) / 32768)
        for gone in _tones.keys() - {f.name for f in clips}:
            del _tones[gone]
        tones = [_tones[f.name] for f in clips]
        _target["se"] = np.average(
            tones, axis=0, weights=[_seconds(f) for f in clips]
        ).astype(np.float32)
        _target["n"] = len(clips)
    return _target["se"]


def speak_as_owner(audio: np.ndarray, sr: int) -> tuple[np.ndarray, int]:
    """The same words, in the owner's voice."""
    src = _resample(audio, sr)
    if len(src) < N_FFT:  # too short to have a tone
        return audio, sr
    with _lock:
        spec = _spectrogram(src)
        shape = (1, 192, spec.shape[2])
        noise = np.random.default_rng(0).standard_normal(shape).astype(np.float32)
        out = _session("converter.onnx").run(
            None,
            {
                "spec": spec,
                "noise": noise,
                "src_se": _tone(src),
                "tgt_se": _owner_tone(),
            },
        )[0][0, 0]
    peak = float(np.max(np.abs(out))) or 1.0
    return (out / peak * 0.9).astype(np.float32), SR


def status() -> dict:
    return {
        "on": enabled(),
        "speaking": ready(),
        "seconds": round(heard_s()),
        "needed": int(READY_S),
        "progress": progress(),
    }


def summary() -> str:
    if not enabled():
        return (
            "I'm using my own voice. Say 'learn to speak like me' and I'll learn yours."
        )
    s = status()
    if not s["speaking"]:
        return f"I've kept {s['seconds']} seconds of your voice and need {s['needed']} to start."
    return f"I'm speaking with your voice. I've learned {s['progress']} percent of what I want to hear."
