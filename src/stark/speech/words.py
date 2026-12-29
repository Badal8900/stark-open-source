"""The words Stark should expect to hear: they turn "YouTube Colo" into "YouTube kholo".

The owner adds their own ("learn the word ..."); they are kept in hearing_words.txt.
"""

from __future__ import annotations

import re

USUAL = (
    "Stark, kholo, band karo, chalu karo, dukaan, bhai, bro, yaad dilana, YouTube, "
    "WhatsApp, Instagram, reels, Chrome, Gmail"
)
_MOST = 40  # Whisper reads only a short list


def _file():  # noqa: ANN202
    from stark.core.paths import get_config_dir

    return get_config_dir() / "hearing_words.txt"


def own() -> list[str]:
    try:
        lines = _file().read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    return [w for w in (line.strip() for line in lines) if w][-_MOST:]


def add(word: str) -> str:
    word = re.sub(r"[^\w\s'&-]", "", word).strip()[:40]
    if not word:
        return "Which word?"
    known = own()
    if word.lower() not in (w.lower() for w in known):
        path = _file()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("\n".join([*known, word]) + "\n", encoding="utf-8")
    return f"Got it. I'll listen for {word}."


def hints() -> str:
    return ", ".join([USUAL, *own()])
