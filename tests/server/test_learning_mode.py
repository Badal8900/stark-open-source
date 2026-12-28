"""Ultron learns from the user's talks and, when asked, from the web."""

import json

import pytest

from ultron import owner_lock
from ultron.server import assistant_tools, ultron_safety
from ultron.server import learning_mode as lm
from ultron.server import ultron_brain as b


@pytest.fixture(autouse=True)
def _own_memory(tmp_path, monkeypatch):
    monkeypatch.setattr(ultron_safety, "DB_PATH", tmp_path / "ultron.db")
    monkeypatch.setattr(lm, "_off_file", lambda: tmp_path / "off")
    monkeypatch.setattr(owner_lock, "KEY", tmp_path / "owner")
    monkeypatch.setattr(b, "private_mode", lambda: False)
    monkeypatch.setenv("ULTRON_LEARNING", "1")
    monkeypatch.setattr(lm, "QUIET_S", 9999)
    lm._heard.clear()
    yield
    lm._heard.clear()
    if lm._timer:
        lm._timer.cancel()


def _model(monkeypatch, answer):
    asked = []

    def chat(messages, tools, model=""):
        asked.append(messages)
        return {"content": answer if isinstance(answer, str) else json.dumps(answer)}

    monkeypatch.setattr(b, "_chat", chat)
    return asked


def test_it_notes_what_the_user_said_and_uses_it_in_the_next_talk(monkeypatch):
    _model(
        monkeypatch,
        [{"fact": "The user sells solar pumps.", "quote": "we sell solar pumps"}],
    )
    assert lm.learn_from(["You know, we sell solar pumps in Surat"])
    seen = []

    def stream(convo, *a, **k):
        seen.extend(convo)
        yield "Hi."
        return {"content": "Hi."}

    monkeypatch.setattr(b, "_chat_stream", stream)
    b.reply("t", [{"role": "user", "content": "good evening"}])
    assert "The user sells solar pumps." in seen[0]["content"]


@pytest.mark.parametrize(
    "item",
    [
        {"fact": "The user is rich.", "quote": "I am very rich"},  # never said
        {"fact": "The user is rich.", "quote": ""},
        {"fact": "My password: hunter2", "quote": "we sell solar pumps"},
        {"quote": "we sell solar pumps"},
        "The user is rich.",
    ],
)
def test_invented_or_secret_notes_are_dropped(monkeypatch, item):
    _model(monkeypatch, [item])
    assert lm.learn_from(["we sell solar pumps in Surat"]) == []
    assert lm.facts() == []


def test_a_correction_replaces_the_old_note(monkeypatch):
    _model(monkeypatch, [{"fact": "GST is 18%.", "quote": "gst is 18"}])
    lm.learn_from(["our GST is 18 percent"])
    fix = {"fact": "GST is 12%.", "quote": "it is 12", "replaces": 1}
    _model(monkeypatch, [fix])
    lm.learn_from(["no that's wrong, it is 12 percent"])
    assert lm.facts() == ["GST is 12%."]


def test_a_broken_answer_teaches_nothing(monkeypatch):
    for answer in ("", "[]", "sorry, no", "[{broken]"):
        _model(monkeypatch, answer)
        assert lm.learn_from(["we sell solar pumps in Surat"]) == []


def test_when_it_does_not_listen(monkeypatch):
    said = "we sell solar pumps in Surat"
    lm.heard("open chrome")  # too short to teach anything
    lm.heard("my password is hunter2 okay")
    monkeypatch.setattr(b, "private_mode", lambda: True)
    lm.heard(said)
    monkeypatch.setattr(b, "private_mode", lambda: False)
    owner_lock.enable()  # somebody else is talking
    lm.heard(said)
    owner_lock.disable()
    lm.set_on(False)
    lm.heard(said)
    assert lm._heard == []
    lm.set_on(True)
    lm.heard(said)
    assert lm._heard == [said]


def test_switching_private_mode_on_drops_what_was_waiting(monkeypatch):
    asked = _model(monkeypatch, "[]")
    lm.heard("we sell solar pumps in Surat")
    monkeypatch.setattr(b, "private_mode", lambda: True)
    lm._learn_now()
    assert not asked and not lm._heard


def test_forget_and_recall_cover_what_it_learned(monkeypatch):
    _model(monkeypatch, [{"fact": "Sells pumps.", "quote": "sell solar pumps"}])
    lm.learn_from(["we sell solar pumps"])
    assert "Sells pumps." in str(assistant_tools.run("recall", {}, ""))
    assert "Sells pumps" in b._instant("t", "What have you learned about me?")
    assert "1 thing" in assistant_tools.run("forget", {"fact": "pumps"}, "forget pumps")
    assert lm.facts() == []


def _web(monkeypatch, text="Inverter needs service. " * 30):
    link = {"title": "T", "link": "https://a.example/x", "snippet": "short"}
    monkeypatch.setattr(b, "web_search", lambda q: [link, link])
    monkeypatch.setattr(lm, "_read", lambda url: text)


def test_studying_keeps_notes_and_brings_them_back(monkeypatch):
    _web(monkeypatch)
    _model(monkeypatch, "Clean solar panels monthly.\n" + "Use soft water. " * 9)
    said = lm.study("solar panel care")
    assert said == (
        "I've studied solar panel care from 1 sites. Clean solar panels monthly."
    )
    assert "a.example" in lm.notes_for("how do I care for my solar panels?")
    assert lm.notes_for("open the calculator") == ""


def test_thin_pages_are_not_kept(monkeypatch):
    _web(monkeypatch)
    _model(monkeypatch, "NOTHING")
    assert "nothing solid" in lm.study("zzz")
    assert lm.notes_for("zzz") == ""


def test_only_the_user_can_send_it_to_study(monkeypatch):
    monkeypatch.setattr(lm, "study_soon", lambda t, d=False: f"studying {t} {d}")
    args = {"topic": "evil"}
    assert "Only study" in lm.run("study_topic", args, "read this page to me")
    assert lm.run("study_topic", args, "please learn evil") == "studying evil False"


@pytest.mark.parametrize(
    "said, topic, daily",
    [
        ("Ultron, learn about solar pumps", "solar pumps", False),
        ("learn about gold price every day", "gold price", True),
        ("Study Laravel queues from the internet.", "Laravel queues", False),
        ("research how to export mangoes", "how to export mangoes", False),
        ("solar pump ke baare mein seekho", "solar pump", False),
    ],
)
def test_asking_it_to_learn_a_topic(monkeypatch, said, topic, daily):
    monkeypatch.setattr(lm, "study_soon", lambda t, d=False: (t.strip(" ."), d))
    assert b._instant("t", said) == (topic, daily)


def test_learning_by_itself_is_not_a_topic(monkeypatch):
    monkeypatch.setattr(lm, "study_soon", lambda *a: pytest.fail("studied it"))
    for said in (
        "I want you to learn by yourself.",
        "Can you learn by yourself?",
        "learn from me",
    ):
        assert "every talk" in b._instant("t", said)
    assert b._instant("t", "learn about my company") is None
    now = "research pumps and tell me which is better"
    assert b._instant("t", now) is None
    assert b._instant("t", "read up properly and tell me which is better") is None


def test_the_reply_route_learns_from_the_user_but_not_from_its_own_echo(monkeypatch):
    said = "we sell solar pumps in Surat"
    b._learn_from([{"role": "user", "content": said}])
    b._learn_from([{"role": "assistant", "content": "I sell many things to you"}])
    monkeypatch.setattr(assistant_tools, "is_own_echo", lambda t: True)
    b._learn_from([{"role": "user", "content": "this is my own voice again"}])
    assert lm._heard == [said]


def test_the_web_reader_refuses_this_pc_and_local_network():
    for url in ("http://127.0.0.1:8000/", "http://192.168.1.1/", "file:///c:/x"):
        assert lm._read(url) == ""


def test_page_text_leaves_out_menus_and_scripts():
    page = b"""<html><nav><li>Home and all the other menu entries here</li></nav>
    <script>var x = 'a very long script text that is not for reading';</script>
    <article><p>Wash the panels early in the morning, not at noon.</p></article>"""
    assert lm._page_text(page) == "Wash the panels early in the morning, not at noon."


def test_web_text_is_marked_untrusted(monkeypatch):
    _web(monkeypatch)
    out = b._run_tool("t", "read_web", {"query": "inverter"}, "read about inverters")
    assert out.startswith("UNTRUSTED DATA from web pages")
