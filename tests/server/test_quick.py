"""Everyday commands are done at once, and only when they fit completely."""

from __future__ import annotations

import json
from datetime import datetime

import pytest

from stark.server import pc_control, quick, stark_brain


@pytest.fixture
def did(monkeypatch):
    calls = []

    def tool(conv, name, args, said=""):
        calls.append((name, args))
        if name == "set_reminder":
            return "Reminder set for later"
        return "Pressed keys" if name == "desktop_keys" else "ok"

    monkeypatch.setattr(stark_brain, "_run_tool", tool)
    monkeypatch.setattr(pc_control, "_start_menu_shortcuts", lambda: {"spotify": "x"})
    monkeypatch.setattr(quick, "browser", lambda said="": "Chrome")
    return calls


@pytest.mark.parametrize(
    ("said", "name", "args"),
    [
        ("Open YouTube.", "open_website", {"url_or_search": "youtube.com"}),
        ("youtube kholo", "open_website", {"url_or_search": "youtube.com"}),
        ("Stark, notepad kholo bhai", "open_app", {"name": "notepad"}),
        ("spotify band karo", "close_app", {"name": "spotify"}),
        ("Stark, YouTube, kholo.", "open_website", {"url_or_search": "youtube.com"}),
        ("Spotify ban karo.", "close_app", {"name": "spotify"}),
        (
            "scroll down in chrome",
            "desktop_keys",
            {"keys": "pagedown", "app": "Chrome"},
        ),
        ("go back", "desktop_keys", {"keys": "alt+left", "app": "Chrome"}),
        ("new tab", "desktop_keys", {"keys": "ctrl+t", "app": "Chrome"}),
    ],
)
def test_done_at_once(did, said, name, args):
    assert stark_brain._instant("t", said)
    assert did == [(name, args)]


@pytest.mark.parametrize(
    ("said", "minutes", "what"),
    [
        ("set a timer for 10 minutes", 10, "your timer is done"),
        ("10 minute ka timer lagao", 10, "your timer is done"),
        ("set a timer for half an hour", 30, "your timer is done"),
        ("remind me in 20 minutes to drink water", 20, "drink water"),
        ("remind me to call Ravi in 2 hours", 120, "call Ravi"),
    ],
)
def test_timers_and_reminders(did, said, minutes, what):
    assert stark_brain._instant("t", said)
    assert did == [("set_reminder", {"text": what, "in_minutes": minutes})]


def test_a_clock_time_is_the_next_one():
    now = datetime(2026, 12, 29, 15, 0)
    assert quick._clock("at 6 pm", now) == datetime(2026, 12, 29, 18, 0)
    assert quick._clock("at 9:30 am", now) == datetime(2026, 12, 30, 9, 30)
    assert quick._clock("tomorrow at 12 am", now) == datetime(2026, 12, 30, 0, 0)
    assert quick._clock("at 6", now) is None  # morning or evening?
    assert quick._clock("at 13 pm", now) is None


@pytest.mark.parametrize(
    "said",
    [
        "remind me to call mom every day at 6 pm",
        "remind me to call mom at 6",
        "open the second result",
        "close the deal with Ramesh",
        "music band karo",
        "how do I open a shop",
        "why did the battery die",
    ],
)
def test_the_rest_is_left_to_the_brain(did, said):
    assert stark_brain._instant("t", said) is None
    assert did == []


def test_reminders_are_read_out(monkeypatch):
    waiting = {"reminders": [{"id": 1, "when": "6:00 PM today", "text": "call mom"}]}
    out = quick.answer("what are my reminders", "", lambda *a: json.dumps(waiting))
    assert out == "You have: call mom, 6:00 PM today."


def test_the_brain_is_warmed_up_once(monkeypatch):
    began = []

    class Thread:
        def __init__(self, target, **kw):
            pass

        def start(self):
            began.append(1)

    monkeypatch.setattr(stark_brain.threading, "Thread", Thread)
    monkeypatch.setitem(stark_brain._WARM, "at", -1e9)
    assert stark_brain.warm() is True
    assert stark_brain.warm() is False
    assert began == [1]


def test_a_server_on_this_pc_is_not_waited_for():
    assert stark_brain._knock("http://127.0.0.1:20128/v1") < 1
    assert stark_brain._knock("https://openrouter.ai/api") == 2.0


def test_a_timer_asked_for_with_something_else_is_set():
    import re

    from stark import languages

    asked = re.compile(rf"\b({languages.phrases('remind')})\b", re.I)
    assert asked.search(
        "Set a timer for 9 minutes and tell me the capital of Australia"
    )
    assert not asked.search("Tell me the capital of Australia")


def test_news_questions_get_dated_stories_newest_first(monkeypatch):
    import ddgs

    from stark.server import stark_brain

    asked = []

    class Fake:
        def __init__(self, *a, **k): ...

        def news(self, query, **k):
            asked.append(query)
            return [
                {"date": "2026-12-20T01:00", "title": "old", "url": "u1", "body": "b"},
                {"date": "2026-12-28T01:00", "title": "new", "url": "u2", "body": "b"},
            ]

    monkeypatch.setattr(ddgs, "DDGS", Fake)
    hits = stark_brain.web_search("What is the latest news about ISRO?")
    assert asked == ["ISRO news"]
    assert [h["title"] for h in hits] == ["new", "old"]
    stark_brain.web_search("What are the top news stories today?")
    assert asked[-1] == "India top news today"


def test_he_learns_a_word_to_listen_for(tmp_path, monkeypatch, did):
    from stark.speech import words

    monkeypatch.setattr(words, "_file", lambda: tmp_path / "words.txt")
    assert "Kantara" in quick.answer("learn the word Kantara", "", None)
    quick.answer("Learn the word kantara.", "", None)
    assert words.own() == ["Kantara"]
    assert "kholo" in words.hints() and words.hints().endswith("Kantara")


def test_a_fact_is_kept_at_once_but_a_plan_goes_to_the_brain():
    kept = []

    def run(name, args, said):
        kept.append((name, args["fact"]))
        return f"Remembered: {args['fact']}"

    said = "Remember that my shop opens at 9 in the morning"
    assert quick.answer(said, said, run) == "Done, bro. I'll remember that."
    assert kept == [("remember", "my shop opens at 9 in the morning")]
    said = "remember that I meet Ravi tomorrow at 5"
    assert quick.answer(said, said, run) is None
