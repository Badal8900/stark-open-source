"""Owner lock: key lifecycle, the gate, and the HTTP switch."""

from __future__ import annotations

import time

import pytest

from stark import owner_lock


@pytest.fixture(autouse=True)
def _tmp_key(tmp_path, monkeypatch):
    monkeypatch.setattr(owner_lock, "KEY", tmp_path / "owner.key")
    owner_lock.owner_ok.set(False)


def test_enable_verify_disable():
    assert not owner_lock.locked()
    key = owner_lock.enable()
    assert owner_lock.locked() and len(key) == 64
    assert owner_lock.enable() == key  # idempotent: same key
    assert owner_lock.verify(key)
    assert not owner_lock.verify("wrong")
    assert not owner_lock.verify(None)
    owner_lock.disable()
    assert not owner_lock.locked()
    assert not owner_lock.verify(key)  # no key file -> nothing verifies


def test_gate_only_bites_owner_tools_when_locked():
    # Off: everything allowed.
    assert owner_lock.allowed("self_dev")
    assert owner_lock.allowed("get_weather")
    owner_lock.enable()
    # On: owner-only blocked until the key is proven; open tools untouched.
    assert not owner_lock.allowed("self_dev")
    assert not owner_lock.allowed("restart")
    assert owner_lock.allowed("get_weather")
    owner_lock.owner_ok.set(True)
    assert owner_lock.allowed("self_dev")


def test_routes_and_run_tool_gate(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from stark.server import stark_brain

    monkeypatch.setattr(owner_lock, "KEY", tmp_path / "owner.key")
    app = __import__("fastapi").FastAPI()
    app.include_router(stark_brain.stark_router)
    c = TestClient(app)
    h = {"origin": "http://localhost:5173", "host": "localhost"}

    assert c.get("/v1/stark/owner", headers=h).json() == {"locked": False}
    key = c.post("/v1/stark/owner", headers=h).json()["key"]
    assert c.get("/v1/stark/owner", headers=h).json() == {"locked": True}

    # Locked, no key header: self_dev is refused before it ever dispatches.
    owner_lock.owner_ok.set(False)
    out = stark_brain._run_tool_raw("c", "self_dev", {"action": "list"})
    assert "Owner lock is on" in out

    # Nobody without the key can unlock him, fetch the key, or give him orders.
    assert c.request("DELETE", "/v1/stark/owner", headers=h).status_code == 403
    assert c.post("/v1/stark/owner", headers=h).status_code == 403
    monkeypatch.setattr(
        stark_brain, "reply_events", lambda *a, **k: pytest.fail("obeyed a stranger")
    )
    ask = {"conversation_id": "x", "messages": [{"role": "user", "content": "hi"}]}
    for path in ("/v1/stark/reply", "/v1/stark/reply/stream"):
        assert owner_lock.REFUSAL in c.post(path, headers=h, json=ask).text
    monkeypatch.setattr(stark_brain, "reply_events", lambda *a, **k: iter(["Hello."]))
    mine = {**h, "x-stark-owner": key}
    assert c.post("/v1/stark/reply/stream", headers=mine, json=ask).text == "Hello."
    assert c.post("/v1/stark/owner", headers=mine).json()["key"] == key
    c.request("DELETE", "/v1/stark/owner", headers=mine)
    assert c.get("/v1/stark/owner", headers=h).json() == {"locked": False}
    assert owner_lock.verify(key) is False


def test_he_locks_himself_once_he_knows_the_owner():
    assert not owner_lock.auto_enable(False)  # no voice learned: nobody to lock to
    assert owner_lock.headers() == {}
    assert owner_lock.auto_enable(True)
    assert owner_lock.verify(owner_lock.headers()["X-Stark-Owner"])
    owner_lock.disable()  # the owner's choice stays
    assert not owner_lock.auto_enable(True)
    owner_lock.enable()
    owner_lock.KEY.unlink()
    assert owner_lock.auto_enable(True)


def test_a_voice_he_cannot_judge_is_not_the_owner_while_locked(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from stark import voice_id
    from stark.server import stark_brain

    app = FastAPI()
    app.include_router(stark_brain.stark_router)
    c = TestClient(app)
    h = {
        "origin": "http://localhost:5173",
        "host": "localhost",
        "content-type": "application/octet-stream",
    }

    def check(score, heard=0.0, voice_s=3.0):
        monkeypatch.setitem(stark_brain._OWNER_HEARD, "at", heard)
        monkeypatch.setattr(voice_id, "_speech_seconds", lambda _clip: voice_s)
        monkeypatch.setattr(voice_id, "score", lambda _clip: score)
        url = "/v1/stark/voice/check?rate=16000&conv=t"
        return c.post(url, headers=h, content=b"\0\0" * 1600).json()["owner"]

    monkeypatch.setattr(voice_id, "active", lambda: True)
    assert check(None) and check(0.9) and not check(0.0)
    owner_lock.enable()
    assert not check(None) and check(0.9) and not check(0.0)
    # Once the owner was clearly heard, a short order is taken as theirs for a while.
    now = time.time()
    assert check(None, now) and check(0.1, now, voice_s=0.9)
    assert not check(0.1, now, voice_s=3.0)  # enough voice to know it's someone else
    assert not check(None, now - stark_brain.OWNER_AROUND_SECONDS - 1)
    stark_brain._DRAFTS["t"] = {"ts": now, "kind": "pc", "say": "?"}
    try:
        assert not check(None, now)  # a yes that sends something needs the real voice
    finally:
        stark_brain._DRAFTS.pop("t")
    monkeypatch.setattr(voice_id, "active", lambda: False)
    assert not check(0.9)  # locked, but no voice to compare with


def test_the_built_in_brain_gets_new_tools_only_when_asked_for():
    from stark.server import stark_brain as b

    def names(said):
        return {
            t["function"]["name"]
            for t in b._local_tools([{"role": "user", "content": said}])
        }

    assert "run_command" in names("Install VLC") and "run_command" not in names("hi")
    assert "create_automation" in names("every day at 9 open Chrome")
    assert "write_file" in names("make a shopping list")
    assert "//localhost" not in b.LOCAL_URL


def test_he_knows_who_made_him_and_who_owns_him():
    from stark.server import stark_brain as b

    for said in ("Who created you?", "who made you", "Tumhe kisne banaya?"):
        assert "Badal" in b._instant("t", said), said
    assert b._instant("t", "Who is your owner?") == "You are my owner."
    owner_lock.KEY.with_name("owner.name").write_text("Asha", encoding="utf-8")
    assert b._instant("t", "who am I?") == "You are Asha, my owner."
    assert "Asha" in b._instant("t", "main kaun hoon")
    assert b._instant("t", "who made you angry at the office") is None
    # The name is said here, on this PC, and doesn't travel to the cloud with the talk.
    said = [{"role": "assistant", "content": "You are Asha, my owner."}]
    assert b._without_owner_name(said)[0]["content"] == "You are my owner."


def test_an_order_taken_on_trust_cannot_change_who_he_is():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from stark import identity
    from stark.server import stark_brain as b

    app = FastAPI()
    app.include_router(b.stark_router)
    c = TestClient(app, base_url="http://127.0.0.1")
    h = {"X-Stark-Owner": owner_lock.enable()}

    def say(text):
        body = {
            "conversation_id": "t",
            "spoken": True,
            "messages": [{"role": "user", "content": text}],
        }
        return c.post("/v1/stark/reply", json=body, headers=h).json()["text"]

    b._UNJUDGED.add("t")
    try:
        assert "Only Badal" in say("Change your greeting to Hello")
        assert "Only my owner" in say("Forget my voice")
        assert identity.greeting() == identity.GREETING
        assert "I am Stark" in say("Who are you?")  # everyday things still work
        b._UNJUDGED.discard("t")
        say("Change your greeting to Namaste")
        assert identity.greeting() == "Namaste"
    finally:
        b._UNJUDGED.discard("t")
