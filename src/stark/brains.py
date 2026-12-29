"""Stark's brains: which open-source model on this PC answers which question.

One model talks (LOCAL_MODEL in stark_brain). Two more help when they're installed: one
writes code, and a bigger, slower one thinks hard problems through. They take turns on the
graphics card, so a helper is only woken when the question really asks for it.

Set STARK_CODE_MODEL or STARK_THINK_MODEL in cloud-keys.env to use other models; "off"
turns a helper off.
"""

from __future__ import annotations

import os
import re
import time
from typing import Any

THINK_FREE_GB = 3.0  # memory that must be free before the big one is woken
HELPERS = {
    "code": ("STARK_CODE_MODEL", "qwen2.5-coder:3b"),
    "think": ("STARK_THINK_MODEL", "qwen3:8b"),
}
FOR = {
    "talk": "talking, seeing and using the PC",
    "code": "writing code",
    "think": "hard problems",
}
MAX_TOKENS = {"code": 900, "think": 700}

# He says this while a helper wakes up, which can take most of a minute.
WAKING = {
    "code": "One moment, I'm writing the code. ",
    "think": "Let me think about that properly. ",
}

_THINK = re.compile(
    r"\b(think (hard|harder|deeply|carefully|it through|step by step)|use your big brain"
    r"|(ache|achhe|acche|dhyan|dhyaan) se soch\w*|soch ?(kar|ke) (bata\w*|jawab)"
    r"|gehra\w* se soch\w*)\b|(अच्छे|ध्यान|गहराई) से सोच|सोच ?(कर|के) बता",
    re.I,
)
_LANGUAGES = r"(python|javascript|typescript|java|html|css|sql|c\+\+|c#|bash|powershell|php|kotlin|react)"
_CODE = re.compile(
    rf"\b(write|make|create|give|show|fix|debug|explain|likh\w*|bana\w*)\b.{{0,60}}"
    rf"(\b(code|function|script|program|regex|query)\b|\b{_LANGUAGES}(?!\w))"
    rf"|\b{_LANGUAGES} (code|function|script|program|mein|me)\b",
    re.I,
)
# These need his hands (tools), which the coding brain doesn't have.
_HANDS = re.compile(
    r"\b(open|save|run|file|folder|desktop|screen|email|mail|send|remind\w*|kholo|chalao)\b",
    re.I,
)
_installed: dict[str, Any] = {"at": 0.0, "url": "", "names": []}


def helper(role: str) -> str:
    """The model set for a helper role, "" when it is turned off."""
    env, default = HELPERS[role]
    name = os.environ.get(env, "").strip() or default
    return "" if name.lower() == "off" else name


def _names(url: str) -> list[str]:
    from stark.first_run import ollama_models

    now = time.time()
    if _installed["url"] != url or now - _installed["at"] > 60:
        _installed.update(at=now, url=url, names=ollama_models(url) or [])
    return _installed["names"]


def _room() -> bool:
    """Is enough memory free to wake the big one without choking the PC?"""
    try:
        import psutil

        return psutil.virtual_memory().available / 1e9 >= THINK_FREE_GB
    except Exception:
        return False


def wanted(said: str) -> str:
    """Which role this question asks for."""
    if _THINK.search(said):
        return "think"
    if _CODE.search(said) and not _HANDS.search(said):
        return "code"
    return "talk"


def pick(messages: list[dict[str, Any]], talk: str, url: str) -> tuple[str, str]:
    """(role, model) for the last thing the user said. Falls back to the talking model
    when the helper isn't installed, is off, or the PC is short of memory."""
    from stark.first_run import has_model

    said = [m for m in messages if m.get("role") != "system"]  # live data comes last
    if not said or said[-1].get("role") != "user":
        return "talk", talk  # in the middle of using a tool: same brain carries on
    role = wanted(str(said[-1].get("content") or ""))
    if role == "talk":
        return role, talk
    model = helper(role)
    if not model or model == talk or not has_model(_names(url), model):
        return "talk", talk
    if role == "think" and not _room():
        return "talk", talk
    return role, model


def team(talk: str, url: str) -> list[dict[str, Any]]:
    """Every brain, for the window."""
    from stark.first_run import has_model

    names = _names(url)
    models = {"talk": talk, **{r: helper(r) for r in HELPERS}}
    return [
        {"role": r, "model": m, "for": FOR[r], "ready": has_model(names, m)}
        for r, m in models.items()
        if m
    ]
