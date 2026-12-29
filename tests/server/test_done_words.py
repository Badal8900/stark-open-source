"""He does it, then says so in a few words, and only when it worked."""

from __future__ import annotations

import pytest

from stark.server import done_words, quick, stark_brain


@pytest.mark.parametrize(
    ("result", "said"),
    [
        ("Opened youtube.com in Chrome.", "Done, bro. I opened youtube.com in Chrome."),
        ("Closed spotify.", "Done, bro. I closed spotify."),
        ("Done: play pause.", "Done, bro. Play pause."),
        ("Volume set to about 40%.", "Done, bro. Volume set to about 40%."),
        ("Remembered: likes tea", "Done, bro. I'll remember that."),
        ("I couldn't find that app.", None),
        ("Asked spotify to close; 1 process(es) are still running.", None),
        ("Prepared but NOT done: say yes", None),
    ],
)
def test_words(result, said):
    assert done_words.said(result) == said


def test_only_a_whole_single_job_ends_the_answer():
    opened = ("open_app", "Opened Notepad.")
    assert done_words.finished("can you open notepad for me", [opened])
    assert done_words.finished("open notepad and write hello", [opened]) is None
    assert done_words.finished("open notepad", [opened, opened]) is None
    assert (
        done_words.finished("press play", [("desktop_click", "Clicked “x”.")]) is None
    )


def test_the_brain_is_not_asked_again_only_to_say_done(monkeypatch):
    asked = []

    def stream(convo, *_a, **_k):
        asked.append(1)
        return {
            "content": "",
            "tool_calls": [
                {
                    "id": "1",
                    "type": "function",
                    "function": {"name": "media_control", "arguments": "{}"},
                }
            ],
        }
        yield

    monkeypatch.setattr(stark_brain, "_chat_stream", stream)
    monkeypatch.setattr(stark_brain, "_prefetch", lambda *a: None)
    monkeypatch.setattr(stark_brain, "_run_tool", lambda *a: "Volume up 10%.")
    out = stark_brain.reply_events(
        "t-done", [{"role": "user", "content": "it is too quiet in here for me"}]
    )
    assert "".join(x for x in out if isinstance(x, str)) == "Done, bro. Volume up 10%."
    assert len(asked) == 1


@pytest.mark.parametrize(
    ("said", "answer"),
    [
        ("What is 25 percent of 480?", "120."),
        ("1,200 times 3", "3,600."),
        ("10 divided by 3", "About 3.33."),
        ("what's 5 minus 8", "-3."),
        ("5 divided by 0", "You can't divide by zero, bro."),
        ("what is 5 plus 5 apples", None),
    ],
)
def test_sums_need_no_brain(said, answer):
    assert quick.answer(said, said, None) == answer
