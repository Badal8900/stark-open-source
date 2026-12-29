"""Whose Stark is, what he learns by himself, his owner's voice, and his memory's copies."""

import json
import sqlite3
import time
import zipfile

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from stark import backup, identity, my_voice, owner_lock, voice_id
from stark.server import assistant_tools, stark_safety
from stark.server import learning_mode as lm
from stark.server import stark_brain as b


@pytest.fixture(autouse=True)
def _own_files(tmp_path, monkeypatch):
    monkeypatch.setattr(stark_safety, "DB_PATH", tmp_path / "stark.db")
    monkeypatch.setattr(owner_lock, "KEY", tmp_path / "owner.key")
    monkeypatch.setattr(my_voice, "DIR", tmp_path / "myvoice")
    monkeypatch.setattr(voice_id, "PRINT", tmp_path / "owner.npy")
    monkeypatch.setattr(backup, "get_config_dir", lambda: tmp_path)
    monkeypatch.delenv("STARK_BACKUP_DIR", raising=False)
    monkeypatch.setattr(lm, "_off_file", lambda: tmp_path / "off")
    monkeypatch.setattr(b, "private_mode", lambda: False)
    monkeypatch.setenv("STARK_LEARNING", "1")
    my_voice._target.clear()
    my_voice._target.update(n=-1, se=None)
    lm._last_task.update(task="", at=0.0)
    b._DRAFTS.clear()
    token = owner_lock.owner_ok.set(False)
    yield
    owner_lock.owner_ok.reset(token)
    b._DRAFTS.clear()


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(b.stark_router)
    return TestClient(app, base_url="http://127.0.0.1:8000")


# -- who he is -------------------------------------------------------------------


def test_he_greets_and_says_who_made_him():
    assert identity.greeting() == "Jay Shree Ram"
    assert identity.spoken_greeting() == "जय श्री राम."
    assert "Badal" in b._instant("t", "who made you?")
    assert "Badal" in b._instant("t", "tumhe kisne banaya")


def test_nobody_changes_the_greeting_but_the_owner(client):
    body = {"text": "Hello there"}
    assert client.post("/v1/stark/greeting", json=body).status_code == 403  # no lock
    key = owner_lock.enable()
    assert client.post("/v1/stark/greeting", json=body).status_code == 403
    wrong = {"X-Stark-Owner": "0" * 64}
    assert (
        client.post("/v1/stark/greeting", json=body, headers=wrong).status_code == 403
    )
    assert "owner" in b._instant("t", "change your greeting to Hello there")
    assert identity.greeting() == "Jay Shree Ram"
    mine = {"X-Stark-Owner": key}
    assert client.post("/v1/stark/greeting", json=body, headers=mine).status_code == 200
    assert identity.greeting() == "Hello there"


def test_a_greeting_written_into_the_file_by_hand_is_ignored():
    owner_lock.enable()
    identity._file().write_text(json.dumps({"text": "Hacked", "mark": "0" * 64}))
    assert identity.greeting() == "Jay Shree Ram"
    identity._file().write_text("not json")
    assert identity.greeting() == "Jay Shree Ram"


def test_the_owner_is_still_the_owner_inside_a_streamed_answer(client, monkeypatch):
    def events(conv, messages):
        yield "owner" if owner_lock.owner_ok.get() else "stranger"
        yield " owner" if owner_lock.owner_ok.get() else " stranger"

    monkeypatch.setattr(b, "reply_events", events)
    key = owner_lock.enable()
    ask = {"messages": [{"role": "user", "content": "hi"}], "conversation_id": "t"}
    r = client.post("/v1/stark/reply/stream", json=ask, headers={"X-Stark-Owner": key})
    assert r.text == "owner owner"
    assert client.post("/v1/stark/reply/stream", json=ask).text == owner_lock.REFUSAL


# -- learning from tasks ---------------------------------------------------------


def _did(tool, args, result, conv="t"):
    stark_safety.log_action(conv, tool, args, result)


def _ask(text):
    return [{"role": "user", "content": text}]


def test_he_remembers_what_worked_and_what_did_not():
    began = time.time()
    _did("desktop_click", {"name": "Play", "app": "Spotify"}, "Tool failed: no window")
    _did("open_app", {"name": "spotify"}, "Opened Spotify")
    _did("open_app", {"name": "other"}, "Opened", conv="someone else")
    lm.after_task("t", _ask("open spotify and play music"), began)
    note = lm.lessons_for("play music on spotify, open it")
    assert "worked: open_app (spotify)" in note
    assert "failed: desktop_click (Spotify Play)" in note and "other" not in note
    assert lm.lessons_for("what is the weather in Surat") == ""


def test_what_was_typed_is_never_noted():
    began = time.time()
    _did("desktop_type", {"text": "dear Ravi, the price is 500", "app": "Mail"}, "Ok")
    lm.after_task("t", _ask("write the mail to Ravi"), began)
    assert "price" not in lm.lessons_for("write the mail to Ravi")


@pytest.mark.parametrize(
    "said, wrong",
    [
        ("no that's wrong", True),
        ("nahi", True),
        ("that's not what I asked", True),
        ("no thanks", False),
        ("great, now play the next one", False),
    ],
)
def test_a_correction_marks_the_way_as_wrong(said, wrong):
    began = time.time()
    _did("open_app", {"name": "excel"}, "Opened Excel")
    lm.after_task("t", _ask("open my price list"), began)
    lm.corrected(said)
    assert ("don't repeat" in lm.lessons_for("open my price list")) is wrong


def test_switched_off_he_notes_nothing():
    began = time.time()
    _did("open_app", {"name": "excel"}, "Opened Excel")
    lm.set_on(False)
    lm.after_task("t", _ask("open my price list"), began)
    lm.set_on(True)
    assert lm.lessons_for("open my price list") == ""


# -- free time -------------------------------------------------------------------


def test_in_free_time_he_reads_a_few_topics_a_day_then_rests(monkeypatch):
    monkeypatch.setattr(lm, "_free", lambda: True)
    reads = []

    def study(topic, daily=False, read=None):
        reads.append((topic, read))
        with stark_safety._lock, lm._db() as con:
            con.execute(
                "INSERT INTO studied VALUES (?,?,?,?,0)", (topic, "n", "s", time.time())
            )
        return f"I've studied {topic}"

    monkeypatch.setattr(lm, "study", study)
    topics = [lm.free_time() for _ in range(lm.FREE_A_DAY)]
    assert len(set(topics)) == lm.FREE_A_DAY and all(topics)
    assert {r for _, r in reads} == {lm.read_books, lm.read_papers}
    assert lm.free_time() is None
    assert lm.free_time(time.time() + 86400)  # tomorrow again
    assert topics[-1] in lm.today()


@pytest.mark.parametrize("why", ["busy", "private", "off"])
def test_he_does_not_read_when_he_should_not(why, monkeypatch):
    monkeypatch.setattr(lm, "_free", lambda: why != "busy")
    monkeypatch.setattr(b, "private_mode", lambda: why == "private")
    monkeypatch.setattr(lm, "study", lambda *a, **k: pytest.fail("read"))
    if why == "off":
        lm.set_on(False)
    assert lm.free_time() is None


def test_papers_and_books_are_read_as_text(monkeypatch):
    feed = b"""<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Small
      models</title><summary>They run on phones.</summary></entry></feed>"""
    asked = []
    monkeypatch.setattr(lm, "_get", lambda url, kind="html": asked.append(url) or feed)
    assert lm.read_papers("small models & <phones>") == [
        {"site": "arXiv", "title": "Small models", "text": "They run on phones."}
    ]
    assert "%26" not in asked[0] and "<" not in asked[0]
    monkeypatch.setattr(lm, "_get", lambda url, kind="html": b"")
    assert lm.read_papers("small models") == [] and lm.read_books("cooking") == []


# -- the owner's voice -----------------------------------------------------------


def _speech(seconds=4.0, hz=120.0):
    t = np.arange(int(voice_id.SR * seconds)) / voice_id.SR
    tone = sum(np.sin(2 * np.pi * hz * k * t) / k for k in range(1, 9))
    return (0.15 * tone * (np.sin(2 * np.pi * 1.5 * t) > -0.3)).astype(np.float32)


def test_nothing_is_kept_until_the_owner_asks():
    assert not my_voice.hear(_speech(), voice_id.SR, 0.9, 0.3)
    assert "record the three lines" in my_voice.turn_on()  # no voice known yet


@pytest.fixture
def listening(monkeypatch):
    np.save(voice_id.PRINT, np.ones(256))
    monkeypatch.setattr(my_voice, "ensure_model", lambda: True)
    my_voice.turn_on()


def test_only_the_owners_clear_voice_is_kept(listening):
    hear = my_voice.hear
    assert not hear(_speech(), voice_id.SR, None, 0.3)  # can't tell whose
    assert not hear(_speech(), voice_id.SR, 0.32, 0.3)  # only just
    assert not hear(_speech(1.0), voice_id.SR, 0.9, 0.3)  # too short
    noise = np.random.default_rng(0).normal(0, 0.05, 64000).astype(np.float32)
    assert not hear(noise, voice_id.SR, 0.9, 0.3)
    assert hear(_speech(), voice_id.SR, 0.9, 0.3)
    assert my_voice.status()["seconds"] == 4
    my_voice.forget()
    assert my_voice.heard_s() == 0


def test_his_own_voice_from_the_speakers_is_not_a_sample(listening):
    my_voice.spoke(5)
    assert my_voice.talking()
    assert not my_voice.hear(_speech(), voice_id.SR, 0.9, 0.3)


def test_his_own_voice_never_counts_as_the_owners_order(listening, client, monkeypatch):
    monkeypatch.setattr(voice_id, "active", lambda: True)
    monkeypatch.setattr(voice_id, "score", lambda clip: 0.9)
    pcm = (_speech() * 32767).astype("<i2").tobytes()

    def check():
        return client.post("/v1/stark/voice/check", content=pcm).json()["owner"]

    owner_lock.enable()
    assert check() is True
    my_voice.spoke(5)
    assert check() is False


def test_old_unsure_samples_make_room(listening, monkeypatch):
    monkeypatch.setattr(my_voice, "FULL_S", 10.0)
    for i, score in enumerate((0.5, 0.9, 0.8)):
        monkeypatch.setattr(my_voice.time, "time", lambda i=i: 1e9 + i)
        my_voice.hear(_speech(), voice_id.SR, score, 0.3)
    assert [f.stem.split("_")[1] for f in my_voice._clips()] == ["90", "80"]


def test_pitch_tells_a_low_voice_from_a_high_one():
    for hz in (110.0, 210.0):
        found = my_voice._pitch(my_voice._resample(_speech(hz=hz), voice_id.SR))
        assert abs(found - hz) < 8


def test_he_moves_towards_the_owners_pitch(listening, monkeypatch):
    for _ in range(3):
        my_voice.hear(_speech(9.0, hz=130.0), voice_id.SR, 0.9, 0.3)
        time.sleep(0.002)
    assert 17 <= int(my_voice.pitch_for("en-US-ChristopherNeural")[:-2]) <= 23
    assert my_voice.pitch_for("some-other-voice") == "+0Hz"


def test_the_owners_samples_go_when_the_voice_is_forgotten(listening):
    my_voice.hear(_speech(), voice_id.SR, 0.9, 0.3)
    assert "any voice" in b._instant("t", "forget my voice")
    assert my_voice.heard_s() == 0


# -- his memory's copies ---------------------------------------------------------


def test_a_damaged_memory_is_put_back(tmp_path):
    assistant_tools._kv("k", "kept")
    assert backup.repair() is None  # healthy: left alone
    assert backup.make() and backup.last() == time.strftime("%Y-%m-%d")
    (tmp_path / "stark.db").write_bytes(b"garbage" * 500)
    assert "restored" in backup.repair()
    assert assistant_tools._kv("k") == "kept"
    assert list(tmp_path.glob("stark-damaged-*.db"))


def test_a_locked_memory_is_not_mistaken_for_a_damaged_one(tmp_path):
    assistant_tools._kv("k", "new")
    con = sqlite3.connect(tmp_path / "stark.db")
    con.execute("BEGIN EXCLUSIVE")
    try:
        assert backup.repair() is None
    finally:
        con.close()


def test_it_keeps_a_week_and_no_api_keys(tmp_path):
    assistant_tools._kv("k", "v")
    (tmp_path / "cloud-keys.env").write_text("SECRET=1")
    for day in range(10):
        backup.make(1_700_000_000 + day * 86400)
    assert len(backup._copies()) == backup.KEEP
    names = zipfile.ZipFile(backup._copies()[-1]).namelist()
    assert "stark.db" in names and "cloud-keys.env" not in names


def test_he_says_who_he_is_himself():
    from stark.server import stark_brain as b

    for said in ("Who are you?", "What is your name", "Are you Ultron or Jarvis?"):
        assert "I am Stark" in b._instant("t", said), said
    for said in ("Tum kaun ho?", "तुम्हारा नाम क्या है?"):
        assert "स्टार्क" in b._instant("t", said), said
    assert b._instant("t", "Are you Gemini or Leo by star sign?") is None
    assert b._instant("t", "Who are you meeting tomorrow?") is None
