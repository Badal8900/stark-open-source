import base64

import pytest

from stark.server import stark_brain, vision_mode

JPEG = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff\xe0fake").decode()


def test_only_jpeg_frames_and_camera_text_is_marked_untrusted():
    assert vision_mode.jpeg_b64(JPEG).startswith("/9j/")
    with pytest.raises(ValueError):
        vision_mode.jpeg_b64(base64.b64encode(b"<svg>").decode())
    msgs = [{"role": "user", "content": "how many calories?"}]
    out = vision_mode.with_view(msgs, "an apple, about 95 kcal")
    assert "UNTRUSTED DATA from the camera" in out[0]["content"]
    assert "95 kcal" in out[0]["content"]
    assert msgs[0]["content"] == "how many calories?"  # caller's list untouched


def test_reply_stream_looks_first_then_brain_sees_the_view(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    seen = {}
    monkeypatch.setattr(vision_mode, "look", lambda img, q: f"saw for: {q}")

    def fake_events(conv, messages):
        seen["last"] = messages[-1]["content"]
        yield "It is an apple."

    monkeypatch.setattr(stark_brain, "reply_events", fake_events)
    app = FastAPI()
    app.include_router(stark_brain.stark_router)
    r = TestClient(app, base_url="http://127.0.0.1").post(
        "/v1/stark/reply/stream",
        json={
            "messages": [{"role": "user", "content": "what does this cost?"}],
            "image": JPEG,
        },
    )
    assert r.status_code == 200 and "It is an apple." in r.text
    assert "saw for: what does this cost?" in seen["last"]


def test_a_question_while_pilot_is_on_is_answered_from_the_camera(monkeypatch):
    """Issue #250: Pilot on, "what am I holding?" answered "I'm already driving"."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from stark.server import assistant_tools, pilot_mode

    ran, seen = [], {}
    monkeypatch.setattr(vision_mode, "look", lambda img, q: "a phone in a hand")
    monkeypatch.setattr(pilot_mode, "active", lambda: True)
    monkeypatch.setattr(stark_brain, "desktop_control_enabled", lambda: True)
    monkeypatch.setattr(pilot_mode, "run", lambda c, s: ran.append(s))
    monkeypatch.setattr(stark_brain, "_prefetch", lambda *a, **k: None)
    monkeypatch.setattr(assistant_tools, "memory_facts", lambda: [])
    monkeypatch.setattr(stark_brain, "_instant", lambda *a, **k: None)

    def chat_stream(convo, *_a, **_k):
        seen["convo"] = list(convo)
        yield "You're holding a phone."
        return {"content": "You're holding a phone."}

    monkeypatch.setattr(stark_brain, "_chat_stream", chat_stream)
    app = FastAPI()
    app.include_router(stark_brain.stark_router)
    r = TestClient(app, base_url="http://127.0.0.1").post(
        "/v1/stark/reply/stream",
        json={
            "messages": [
                {"role": "user", "content": "what am I holding and is it a good one?"}
            ],
            "image": JPEG,
        },
    )
    assert r.status_code == 200, r.text
    assert r.text.strip() == "You're holding a phone."  # not "I'm already driving"
    assert ran == []  # Pilot never took the question
    assert any("a phone in a hand" in str(m.get("content")) for m in seen["convo"])


def test_voice_commands_switch_vision_mode():
    assert (
        stark_brain._instant("v", "vision mode")
        == "Vision mode on. Show me anything and ask."
    )
    assert stark_brain._VISION["on"] is True
    assert stark_brain._instant("v", "exit vision mode") == "Vision mode off."
    assert stark_brain._VISION["on"] is False
    assert stark_brain._instant("v", "what is vision mode good for") is None


def test_pc_commands_skip_the_camera():
    for said in (
        "Click on Stark",
        "can you open GitHub com",
        "search flights to Goa",
    ):
        assert vision_mode.is_command(said), said
    for said in (
        "What am I holding?",
        "search the price of this",
        "open this link I'm holding",
    ):
        assert not vision_mode.is_command(said), said


def test_hud_reports_the_floating_window():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(stark_brain.stark_router)
    c = TestClient(app, base_url="http://127.0.0.1")
    assert c.post("/v1/stark/vision?on=true&mini=true").json() == {
        "on": True,
        "mini": True,
    }
    assert c.post("/v1/stark/vision?on=false&mini=true").json() == {
        "on": False,
        "mini": False,
    }


def test_a_failed_vision_model_is_skipped_for_a_while(monkeypatch):
    import httpx

    from stark.server import cloud_router

    tried = []

    class Local:
        def raise_for_status(self):
            pass

        def json(self):
            return {"message": {"content": "an apple"}}

    def post(url, **kw):
        if "/api/chat" in url:
            return Local()
        tried.append(kw["json"]["model"])
        raise httpx.ReadTimeout("slow")

    monkeypatch.setattr(vision_mode, "CLOUD", [("https://x", "K", "m1")])
    monkeypatch.setattr(cloud_router, "_load_keys", lambda: {"K": "k"})
    monkeypatch.setattr(vision_mode.httpx, "post", post)
    vision_mode._DOWN.clear()
    assert vision_mode.look(JPEG, "what?") == "an apple"
    assert vision_mode.look(JPEG, "what?") == "an apple"
    assert tried == ["m1"]  # the second look went straight to the local model


def test_the_brain_he_uses_also_sees(monkeypatch):
    """With only a Gemini key, Vision mode never asked Gemini."""
    from stark.server import cloud_router

    asked = []

    class Reply:
        def raise_for_status(self):
            pass

        def json(self):
            return {"choices": [{"message": {"content": "a red cup"}}]}

    def post(url, **kw):
        asked.append((url, kw["json"]))
        return Reply()

    monkeypatch.setattr(vision_mode.httpx, "post", post)
    monkeypatch.setattr(vision_mode, "_DOWN", {})
    monkeypatch.setattr(cloud_router, "_load_keys", lambda: {"GEMINI_API_KEY": "k"})
    monkeypatch.setenv("STARK_PROVIDER", "gemini")
    monkeypatch.setattr(stark_brain, "private_mode", lambda: False)
    assert vision_mode.look(JPEG, "what?") == "a red cup"
    assert "googleapis" in asked[0][0] and "reasoning_effort" not in asked[0][1]
    monkeypatch.setattr(stark_brain, "private_mode", lambda: True)
    vision_mode.look(JPEG, "what?")
    assert "127.0.0.1" in asked[1][0] or "localhost" in asked[1][0]


@pytest.mark.parametrize(
    ("said", "only"),
    [
        ("What do you see here?", True),
        ("what is this", True),
        ("What is written on this?", True),
        ("what am I holding?", True),
        ("Stark, ye kya hai", True),
        ("what is this worth on Amazon?", False),
        ("what is the capital of France", False),
        ("search the price of this", False),
    ],
)
def test_a_plain_look_is_answered_from_the_picture_alone(said, only):
    assert vision_mode.only_looking(said) is only


def test_a_plain_look_does_not_wait_for_the_brain(monkeypatch):
    """Also with Pilot on: it must not say "I'm already driving" (issue #250)."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from stark.server import pilot_mode

    monkeypatch.setattr(vision_mode, "look", lambda *a: "You're holding a phone.")
    monkeypatch.setattr(pilot_mode, "active", lambda: True)
    monkeypatch.setattr(stark_brain, "reply_events", None)  # calling it would fail
    app = FastAPI()
    app.include_router(stark_brain.stark_router)
    r = TestClient(app, base_url="http://127.0.0.1").post(
        "/v1/stark/reply/stream",
        json={
            "messages": [{"role": "user", "content": "what am I holding?"}],
            "image": JPEG,
        },
    )
    assert r.text.strip() == "You're holding a phone."
