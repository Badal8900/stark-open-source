"""Ultron talks and thinks like an assistant: from real talks that failed."""

import pytest

from ultron import ultron_voice
from ultron.server import assistant_tools, desktop_control, pilot_mode
from ultron.server import ultron_brain as b


@pytest.fixture(autouse=True)
def _home(tmp_path, monkeypatch):
    monkeypatch.setattr(ultron_voice, "_female_file", lambda: tmp_path / "female")
    monkeypatch.setattr(b, "desktop_control_enabled", lambda: True)
    # no real on-screen cursor: its thread outlives the test
    monkeypatch.delattr(desktop_control, "CURSOR", raising=False)


@pytest.mark.parametrize(
    "said",
    [
        "Alphon, what is the time right now?",
        "So let us solve this error.",
        "To understand the error here.",
        "You can access my screen.",
        "Tumhe kya dikh raha hai yahaan pe.",
        "यह क्या है",
        "આ શું છે",
    ],
)
def test_talk_goes_to_the_brain_not_pilot(said):
    assert pilot_mode.is_a_request(said) is False


@pytest.mark.parametrize(
    "said", ["Notepad, open it", "chrome kholo", "to the next tab", "let's open Gmail"]
)
def test_orders_still_go_to_pilot(said):
    assert pilot_mode.is_a_request(said) is True


def _pilot_says(monkeypatch, *replies):
    left = list(replies)
    monkeypatch.setattr(pilot_mode, "_stream", lambda msgs: iter([left.pop(0)]))

    class Stop:
        why = ""
        mark = moved = close = lambda self: False

    monkeypatch.setattr(pilot_mode, "_Stop", Stop)


def _drain(gen):
    out = []
    while True:
        try:
            out.append(next(gen))
        except StopIteration as end:
            return out, end.value


def test_pilot_hands_a_conversation_back_without_a_word(monkeypatch):
    _pilot_says(monkeypatch, "chat\n")
    run = pilot_mode.run("t", "sort this out for me", lambda *a: '{"window": "x"}')
    assert _drain(run) == ([], "chat")


def test_pilot_never_hands_back_after_acting(monkeypatch):
    """The brain could do the same thing a second time."""
    _pilot_says(monkeypatch, 'click "Save"\n', "chat\n")
    run = pilot_mode.run("t", "save it", lambda *a: '{"window": "x"}')
    said, value = _drain(run)
    assert value is None and said


def _chat(monkeypatch, rounds):
    """Fake the model: each round is text or a tool call; returns the efforts it got."""
    efforts, left = [], list(rounds)

    def stream(convo, own_browser=False, effort=None, **kw):
        efforts.append(effort)
        got = left.pop(0)
        if isinstance(got, str):
            yield got
            return {"content": got}
        name, args = got
        call = {"id": "1", "function": {"name": name, "arguments": args}}
        return {"content": "", "tool_calls": [call]}

    monkeypatch.setattr(b, "_chat_stream", stream)
    return efforts


def _ask(said):
    return "".join(b.reply_stream("smart", [{"role": "user", "content": said}]))


def test_the_brain_answers_what_pilot_hands_back(monkeypatch):
    monkeypatch.setattr(pilot_mode, "active", lambda: True)
    _pilot_says(monkeypatch, "chat\n")
    monkeypatch.setattr(b, "_run_tool", lambda *a, **k: '{"window": "x"}')
    _chat(monkeypatch, ["Here is the fix."])
    assert _ask("sort out my head") == "Here is the fix."


def test_hard_questions_get_thought_once_and_easy_ones_none(monkeypatch):
    monkeypatch.setattr(b, "_run_tool", lambda *a, **k: "ok")
    efforts = _chat(monkeypatch, [("recall", "{}"), "Because."])
    _ask("Why do my customers leave?")
    assert efforts == ["low", None]
    efforts = _chat(monkeypatch, ["Hello."])
    _ask("good evening")
    assert efforts == [None]


def test_searching_for_a_file_gives_up(monkeypatch):
    ran = []
    monkeypatch.setattr(b, "_run_tool", lambda c, name, a, s="": ran.append(name) or "")
    looks = [("find_files", f'{{"name": "{i}"}}') for i in range(7)]
    _chat(monkeypatch, [*looks, "Which folder is it in?"])
    assert _ask("sort my config out") == "Which folder is it in?"
    assert ran.count("find_files") == b._MAX_SEARCHES


def test_an_error_on_the_screen_is_read_for_the_model(monkeypatch):
    monkeypatch.setattr(b, "_run_tool", lambda *a, **k: '{"elements": ["Denied"]}')
    assert "Denied" in b._prefetch("t", "So let us solve this error.")


@pytest.mark.parametrize(
    "said, asked",
    [
        ("Keep that in mind always", True),
        ("From now on call me Boss", True),
        ("what's the weather", False),
        ("read this page to me", False),
    ],
)
def test_only_the_user_asking_lets_memory_be_saved(said, asked):
    assert assistant_tools.wants_remembering(said) is asked


def test_liking_something_is_not_pressing_like():
    assert not b._PC_TASK.search("I like short answers")
    assert b._PC_TASK.search("like this video")


def test_voice_follows_language_and_choice():
    assert ultron_voice.voice_for("હા, બોલો") == "gu-IN-NiranjanNeural"
    assert ultron_voice.voice_for("Hello") == ultron_voice.VOICE
    assert "female" in b._instant("t", "Apna voice change karo.")
    assert ultron_voice.voice_for("હા, બોલો") == "gu-IN-DhwaniNeural"
    assert ultron_voice.voice_for("Hello", "en-GB-RyanNeural") == "en-US-AriaNeural"
    assert " male" in b._instant("t", "use a male voice")
    assert ultron_voice.voice_for("Hello") == ultron_voice.VOICE


def test_a_silent_voice_is_replaced_by_its_languages_other_one(monkeypatch):
    import io

    import edge_tts
    import numpy as np
    import soundfile as sf

    wav, tried = io.BytesIO(), []
    sf.write(wav, np.full(2400, 0.3, np.float32), 24000, format="WAV")

    class Talk:
        def __init__(self, text, voice, **kw):
            tried.append(voice)

        async def stream(self):
            if "Madhur" in tried[-1]:
                raise edge_tts.exceptions.NoAudioReceived("silence")
            yield {"type": "audio", "data": wav.getvalue()}

    monkeypatch.setattr(edge_tts, "Communicate", Talk)
    audio, _ = ultron_voice._synth("नमस्ते", "hi-IN-MadhurNeural")
    assert len(audio) and tried == ["hi-IN-MadhurNeural", "hi-IN-SwaraNeural"]


def test_offering_to_look_again_is_not_an_unkept_promise():
    assert not b._ANNOUNCED.search("Not found. Let me know the team and I'll look.")
    assert b._ANNOUNCED.search("Let me open that") and b._ANNOUNCED.search("I'll do it")
