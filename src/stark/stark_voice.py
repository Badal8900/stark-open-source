"""Stark's voice: a deep Edge neural voice plus a metallic, layered effect.

Used by the desktop app, the HUD (/v1/stark/speak) and Telegram voice notes.
ponytail: plain numpy/scipy filters (comb + doubling + ring mod), no DSP library.
Tune with STARK_VOICE / STARK_PITCH / STARK_FX (0 = clean, 1 = default, 2 = heavy).
"""

from __future__ import annotations

import asyncio
import functools
import io
import logging
import os
import re
import threading

import numpy as np

from stark import languages

log = logging.getLogger("stark.voice")

VOICE = os.environ.get("STARK_VOICE", "en-US-ChristopherNeural")
PITCH = os.environ.get("STARK_PITCH", "-12Hz")
RATE = os.environ.get("STARK_RATE", "-6%")
# Hindi (Devanagari) read by an English voice comes out mangled: it gets a Hindi voice.
HINDI_VOICE = os.environ.get("STARK_HINDI_VOICE", languages.get("hi")["tts_voice"])
# Hindi in Latin letters ("haan sir, koi aur baat") too: the model often writes it that
# way, and the Hindi voice reads it far better (Whisper check: 0.97 vs 0.78 match).
# ponytail: a word list, not a language model; grow it from what Stark actually says.
_HINGLISH = set(languages.get("hi")["latin_words"])


GUJARATI_VOICE = os.environ.get("STARK_GUJARATI_VOICE", "gu-IN-NiranjanNeural")
# "use a female voice": the same three languages, spoken by a woman.
_FEMALE = {
    "en": "en-US-AriaNeural",
    "hi": "hi-IN-SwaraNeural",
    "gu": "gu-IN-DhwaniNeural",
}


def _female_file():  # noqa: ANN202
    from stark.core.paths import get_config_dir

    return get_config_dir() / "female_voice"


def change(said: str) -> str:
    """Switch between the male and female voice, as asked, or to the other one."""
    path = _female_file()
    asked = re.search(r"\b(female|wom[ae]n|male|man|normal)", said, re.I)
    female = (
        asked[1].lower() in ("female", "woman", "women") if asked else not path.exists()
    )
    if female:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    else:
        path.unlink(missing_ok=True)
    return f"Done. This is my {'female' if female else 'male'} voice."


# The language the owner speaks to him, chosen by saying "speak Gujarati".
LANGUAGES = {
    "en": ("English", "Alright. I'll speak English now."),
    "hi": ("Hindi", "ठीक है, अब मैं हिंदी में बोलूँगा।"),
    "gu": ("Gujarati", "ભલે, હવે હું ગુજરાતીમાં બોલીશ."),
}


def _language_file():  # noqa: ANN202
    from stark.core.paths import get_config_dir

    return get_config_dir() / "language"


def language() -> str:
    """The chosen language's code, or "" when none was chosen."""
    try:
        code = _language_file().read_text(encoding="utf-8").strip()
    except OSError:
        return ""
    return code if code in LANGUAGES else ""


def set_language(said: str) -> str:
    code = (
        "gu"
        if re.search("guj|ગુજ|गुज", said, re.I)
        else "hi"
        if re.search("hind|हिं|हिन्|હિં", said, re.I)
        else "en"
    )
    path = _language_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(code, encoding="utf-8")
    return LANGUAGES[code][1]


def reply_rule() -> str:
    """For the brain: which language to answer in, when one was chosen."""
    code = language()
    if code == "gu":
        return (
            " Always reply in simple spoken Gujarati, written in Gujarati script (keep "
            "English tech words in Latin letters). The user's Gujarati comes from speech "
            "recognition and may be written in Devanagari or Latin letters: read it as Gujarati."
        )
    if code == "hi":
        return " Always reply in simple spoken Hindi written in Devanagari script."
    return ""


# A whole answer of just yes or no, as speech recognition writes it. Turned into the
# plain word before anything judges it, so the owner's voice check sees a yes as a yes.
_JUST_YES = re.compile(r"(હા|હાં|हा|हां|हाँ|હા જી|हां जी|हाँ जी|जी हां|जी हाँ)[\s.!,।]*")
_JUST_NO = re.compile(r"(ના|નહીં|નહિ|ना|नहीं|नहि|नही)[\s.!,।]*")


def plain_answer(text: str) -> str:
    if _JUST_YES.fullmatch(text.strip()):
        return "yes"
    return "no" if _JUST_NO.fullmatch(text.strip()) else text


def voice_for(text: str, voice: str | None = None) -> str:
    """The Edge voice to read *text* with: its language, then the voice chosen."""
    lang = (
        "gu" if re.search("[\u0a80-\u0aff]", text) else "hi" if is_hindi(text) else "en"
    )
    from stark import my_voice

    # Starting from the nearer of the two voices sounds more like the owner.
    high = my_voice.high_voice()
    if _female_file().exists() if high is None else high:
        return _FEMALE[lang]
    return {"gu": GUJARATI_VOICE, "hi": HINDI_VOICE, "en": voice or VOICE}[lang]


def is_hindi(text: str) -> bool:
    """Devanagari, or mostly Hindi words written in Latin letters."""
    if re.search(languages.get("hi")["script"], text):
        return True
    words = re.findall(r"[a-z]+", text.lower())
    hits = sum(w in _HINGLISH for w in words)
    return hits >= 2 and hits >= 0.25 * len(words)


def fx(audio: np.ndarray, sr: int, amount: float | None = None) -> np.ndarray:
    """Metallic resonance + a second, slightly late voice + a faint digital buzz."""
    from scipy.signal import butter, lfilter

    k = float(os.environ.get("STARK_FX", "1")) if amount is None else amount
    x = audio.mean(axis=1) if audio.ndim > 1 else audio
    x = x.astype(np.float32)
    if k <= 0:
        return x
    d = int(sr * 0.0085)  # ~118 Hz comb = hollow metal-mask ring
    a = np.zeros(d + 1)
    a[0], a[d] = 1.0, -0.5
    comb = lfilter([1.0], a, x)
    late = np.concatenate([np.zeros(int(sr * 0.021), np.float32), x])[
        : len(x)
    ]  # layered "many voices"
    b, a2 = butter(2, 260 / (sr / 2))
    low = lfilter(b, a2, x)
    t = np.arange(len(x)) / sr
    ring = x * np.sin(2 * np.pi * 46 * t)
    y = x + k * (0.32 * comb + 0.28 * late + 0.55 * low + 0.12 * ring)
    peak = float(np.max(np.abs(y))) or 1.0
    return (y / peak * 0.9).astype(np.float32)


def trim(audio: np.ndarray, sr: int) -> np.ndarray:
    """Cut the silence around a sentence down to a breath: Edge adds about a second,
    which was heard as Stark being slow, before and between its sentences."""
    loud = np.flatnonzero(
        np.abs(audio if audio.ndim == 1 else audio.mean(axis=1)) > 0.01
    )
    if not len(loud):
        return audio
    return audio[max(0, loud[0] - int(sr * 0.03)) : loud[-1] + int(sr * 0.2)]


def warm() -> None:
    """Import the voice libraries in the background so the first reply isn't late.

    scipy.signal alone took ~40 s to import on a busy PC, and the HUD waited on
    it before speaking the first sentence after every server start.
    """

    def load() -> None:
        import edge_tts  # noqa: F401
        import scipy.signal  # noqa: F401
        import soundfile  # noqa: F401

    threading.Thread(target=load, name="stark-voice-warm", daemon=True).start()


def synth(text: str, voice: str | None = None) -> tuple[np.ndarray, int]:
    """Text -> (mono float32 audio with the Stark effect, sample rate). Needs internet
    (Edge TTS), about a second: short lines it says often ("Done.") are kept."""
    voice = voice_for(text, voice)
    from stark import my_voice

    version = my_voice.version()
    if len(text) <= 60:
        audio, sr = _short(text, voice, version)
    else:
        audio, sr = _synth(text, voice, version)
    if version:
        my_voice.spoke(len(audio) / sr)
    return audio, sr


@functools.lru_cache(maxsize=64)
def _short(text: str, voice: str, version: int = 0) -> tuple[np.ndarray, int]:
    audio, sr = _synth(text, voice, version)
    audio.flags.writeable = False  # shared by every later caller
    return audio, sr


def _synth(text: str, voice: str, version: int = 0) -> tuple[np.ndarray, int]:
    import edge_tts
    import soundfile as sf

    from stark import my_voice

    async def grab(voice: str) -> bytes:
        buf = b""
        async for chunk in edge_tts.Communicate(
            text,
            voice,
            rate=RATE,
            pitch=my_voice.pitch_for(voice) if version else PITCH,
        ).stream():
            if chunk["type"] == "audio":
                buf += chunk["data"]
        return buf

    try:
        try:
            got = asyncio.run(grab(voice))
        except edge_tts.exceptions.NoAudioReceived:  # it drops one now and then
            got = asyncio.run(grab(voice))
    except edge_tts.exceptions.NoAudioReceived:
        # Edge's male Hindi voice drops out now and then (same text, silence): the
        # language's other voice is better than saying nothing.
        backup = _FEMALE.get(voice[:2])
        if not backup or backup == voice:
            raise
        got = asyncio.run(grab(backup))
    data, sr = sf.read(io.BytesIO(got), dtype="float32")
    data = trim(data, sr)
    if version:  # speaking in the owner's voice: no metallic effect over it
        try:
            return my_voice.speak_as_owner(data, sr)
        except Exception:  # never silent because of this
            log.warning("Speaking in the owner's voice failed", exc_info=True)
    return fx(data, sr), sr


def greeting(voice: str | None = None) -> tuple[np.ndarray, int]:
    """The words he starts with. The last good recording is kept, so he can still say
    them when the PC starts without internet."""
    from stark import identity
    from stark.core.paths import get_config_dir

    text, kept = identity.spoken_greeting(), get_config_dir() / "greeting.npz"
    try:
        audio, sr = synth(text, voice)
        np.savez(kept, text=text, audio=audio, sr=sr)
        return audio, sr
    except Exception:
        with np.load(kept) as old:  # none kept yet: the caller's offline voice
            if str(old["text"]) != text:
                raise
            return old["audio"], int(old["sr"])


def wav_bytes(
    audio: np.ndarray, sr: int, fmt: str = "WAV", subtype: str | None = None
) -> bytes:
    import soundfile as sf

    out = io.BytesIO()
    sf.write(out, audio, sr, format=fmt, subtype=subtype)
    return out.getvalue()


if __name__ == "__main__":
    import sys

    sr = 24000
    tone = np.sin(2 * np.pi * 220 * np.arange(sr) / sr).astype(np.float32) * 0.5
    y = fx(tone, sr)
    assert (
        y.shape == tone.shape and np.max(np.abs(y)) <= 0.91 and not np.allclose(y, tone)
    )
    assert np.allclose(fx(tone, sr, 0), tone)
    assert is_hindi("Haan, sir, Vishal sir ne kiya hai. Koi aur baat?")
    assert is_hindi(
        "Aaj Hyderabad mein clear sky hai, temperature 23.7°C aur feels like 24.9°C."
    )
    assert is_hindi("नमस्ते सर")
    assert not is_hindi("It's 12:26 AM. Your latest email is from GitHub.")
    assert not is_hindi("Open my email and read the latest message to me.")
    print("stark fx ok")
    if len(sys.argv) > 1:  # python -m stark.stark_voice out.wav "text"
        a, r = synth(
            sys.argv[2] if len(sys.argv) > 2 else "I am Stark. How can I help, bro?"
        )
        open(sys.argv[1], "wb").write(wav_bytes(a, r))
        print("wrote", sys.argv[1])
