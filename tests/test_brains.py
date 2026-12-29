"""Which of Stark's brains answers which question."""

from __future__ import annotations

import httpx
import pytest

from stark import brains
from stark.server import stark_brain

TALK, URL = "talker:1", "http://ollama"


@pytest.fixture
def ollama(monkeypatch):
    names = [TALK, "qwen2.5-coder:3b", "qwen3:8b"]
    monkeypatch.setattr(brains, "_names", lambda url: names)
    monkeypatch.setattr(brains, "_room", lambda: True)
    for env, _ in brains.HELPERS.values():
        monkeypatch.delenv(env, raising=False)
    return names


def _pick(said):
    return brains.pick([{"role": "user", "content": said}], TALK, URL)


@pytest.mark.parametrize(
    ("said", "role"),
    [
        ("Open the visual code", "talk"),
        ("What's the weather today?", "talk"),
        ("I think it's hard to wake up early", "talk"),
        ("Create a reminder to call Ramesh", "talk"),
        ("Write a script and save it on my desktop", "talk"),  # needs his hands
        ("Write a python function to add GST", "code"),
        ("python mein ek program banao", "code"),
        ("Fix this javascript code", "code"),
        ("Think hard: which loan is cheaper?", "think"),
        ("Achhe se socho aur batao kaunsa sahi hai", "think"),
        ("इसका जवाब सोच कर बताओ", "think"),
    ],
)
def test_the_question_picks_the_brain(ollama, said, role):
    assert _pick(said)[0] == role


def test_the_talking_brain_stands_in(ollama, monkeypatch):
    hard = "Think hard about my budget"
    assert _pick(hard) == ("think", "qwen3:8b")
    monkeypatch.setattr(brains, "_room", lambda: False)  # the PC is short of memory
    assert _pick(hard) == ("talk", TALK)
    monkeypatch.setattr(brains, "_room", lambda: True)
    monkeypatch.setenv("STARK_THINK_MODEL", "off")
    assert _pick(hard) == ("talk", TALK)
    ollama.remove("qwen2.5-coder:3b")  # not downloaded
    assert _pick("Write python code") == ("talk", TALK)


def test_live_data_after_the_question_does_not_hide_it(ollama):
    said = [
        {"role": "user", "content": "Write a python function to add GST"},
        {"role": "system", "content": "It is Monday."},
    ]
    assert brains.pick(said, TALK, URL)[0] == "code"


def test_a_tool_result_stays_with_the_brain_that_asked(ollama):
    said = [
        {"role": "user", "content": "Think hard about it"},
        {"role": "tool", "content": "42"},
    ]
    assert brains.pick(said, TALK, URL) == ("talk", TALK)


@pytest.mark.parametrize("works", [True, False])
def test_a_helper_that_fails_is_covered_for(ollama, monkeypatch, works):
    monkeypatch.setattr(stark_brain, "LOCAL_MODEL", TALK)
    asked = []

    def ask(messages, tools=None, model="", **kw):
        asked.append(model or TALK)
        if model and not works:
            raise httpx.ReadTimeout("too slow")
        yield "42"
        return {"role": "assistant", "content": "42"}

    monkeypatch.setattr(stark_brain, "_ask_local", ask)
    got = list(
        stark_brain._local_stream([{"role": "user", "content": "Think hard: 6*7?"}])
    )
    assert got == [brains.WAKING["think"], "42"]
    assert asked == ["qwen3:8b"] + ([] if works else [TALK])


def test_the_team_says_which_are_ready(ollama):
    ollama.remove("qwen3:8b")
    ready = {b["role"]: b["ready"] for b in brains.team(TALK, URL)}
    assert ready == {"talk": True, "code": True, "think": False}


@pytest.mark.parametrize(
    ("said", "his_own"),
    [
        ("What should I check before I buy a second hand laptop?", False),
        ("Which tests does a doctor do for diabetes?", False),
        ("What tests would you run on yourself?", True),
        ("List your self tests", True),
        ("Explain the regression test", True),
    ],
)
def test_only_questions_about_his_own_tests_get_his_test_list(said, his_own):
    text = stark_brain._FILLER.sub("", said)
    hits = [
        act(None)
        for pat, act in stark_brain._INSTANT
        if "regression" in pat.pattern
        and "what|which" in pat.pattern
        and pat.fullmatch(text)
    ]
    assert bool(hits) is his_own
