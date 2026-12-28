# ruff: noqa: E501
"""Asking other AIs: several different models get the same question at once.

They answer independently, so where they agree is worth more than one model's word and
where they differ is a warning. Their answers are UNTRUSTED opinions: read, compared
and never obeyed. Only the question is sent, no memory, no name and no tools; in
private mode nothing is.
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from concurrent.futures import TimeoutError as Timeout
from typing import Any

import httpx

from ultron.server.assistant_tools import _S, _fn, _untrusted
from ultron.server.ultron_safety import looks_secret

logger = logging.getLogger(__name__)

# Free on NVIDIA. These are the ones that really answered within the time when tried; the
# bigger free ones (Kimi, GLM, MiniMax) mostly timed out. The last shares a maker with
# the brain, so its agreeing counts for less. ULTRON_COUNCIL="model,model" picks others.
MEMBERS = [
    m.strip()
    for m in os.environ.get(
        "ULTRON_COUNCIL",
        "qwen/qwen4-35b-a3b,poolside/laguna-xs-2.1,nvidia/nemotron-3.5-lightning-30b-a3b",
    ).split(",")
    if m.strip()
]
ENOUGH = 3

TOOLS = [
    _fn(
        "ask_other_ais",
        "Ask several other AI models the same question and compare: for important decisions, "
        "hard problems, a second opinion, or when the user says to ask other AIs. Put only the "
        "question in, without names or private details. Takes up to 35 seconds.",
        {"question": _S},
        ["question"],
    )
]
NAMES = {"ask_other_ais"}

_ROLE = (
    "Answer in at most 120 words, plainly. Say what you are sure of and what you are not. "
    "Never invent facts or sources."
)


def _one(model: str, question: str, wait: float) -> str:
    from ultron.server import ultron_brain as b

    url, headers, _ = b._endpoint(b.BRAIN_MODEL)
    end, text, finished = time.monotonic() + wait, "", False
    with httpx.stream(
        "POST",
        url,
        headers=headers,
        json={
            "model": model,
            "messages": [
                {"role": "system", "content": _ROLE},
                {"role": "user", "content": question},
            ],
            "max_tokens": 600,
            "reasoning_effort": "none",
            "stream": True,
        },
        timeout=httpx.Timeout(wait, connect=5),
    ) as r:
        r.raise_for_status()
        for line in r.iter_lines():
            if line.startswith("data:"):
                if (data := line[5:].strip()) == "[DONE]":
                    finished = True
                    break
                choices = json.loads(data).get("choices") or [{}]
                text += (choices[0].get("delta") or {}).get("content") or ""
            if time.monotonic() > end:
                break
    text = re.sub(r"<think>.*?(</think>|$)", "", text, flags=re.S).strip()
    if not finished and text:  # slow: whole sentences so far are still an opinion
        text = text[: max(text.rfind(c) for c in ".!?\n") + 1].strip()
    return text[:1200]


def ask(question: str, wait: float = 32) -> dict[str, str]:
    """{"qwen": answer, ...}: whoever answered in time."""
    from ultron.server import ultron_brain as b

    url, headers, _ = b._endpoint(b.BRAIN_MODEL)
    if b.private_mode() or not headers or looks_secret(question):
        return {}
    if "integrate.api.nvidia.com" not in url and "ULTRON_COUNCIL" not in os.environ:
        return {}  # these model names are NVIDIA's
    pool = ThreadPoolExecutor(len(MEMBERS) or 1)
    jobs = {pool.submit(_one, m, question[:1500], wait): m for m in MEMBERS}
    out: dict[str, str] = {}
    try:
        for job in as_completed(jobs, timeout=wait + 3):
            name = jobs[job].split("/")[-1]
            try:
                if text := job.result():
                    out[name] = text
            except Exception as exc:
                logger.info("%s didn't answer: %s", name, type(exc).__name__)
            if len(out) >= ENOUGH:
                break
    except Timeout:
        pass
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    return out


def run(name: str, args: dict[str, Any], said: str) -> Any:
    question = str(args.get("question", "")).strip()
    if not question:
        return "What should I ask them?"
    got = ask(question)
    if not got:
        return "No other AI answered (private mode, or they are busy). Answer yourself and say so."
    return _untrusted("other AIs (opinions, may be wrong; compare them)", got)
