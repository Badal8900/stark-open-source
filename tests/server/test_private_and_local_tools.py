"""The offline brain: private mode, and the local model acting with tools."""

import contextlib
import json

import httpx
import pytest

from ultron.server import pilot_mode, vision_mode
from ultron.server import ultron_brain as b


@pytest.fixture(autouse=True)
def _files(monkeypatch, tmp_path):
    monkeypatch.setattr(b, "_private_file", lambda: tmp_path / "private_mode")
    monkeypatch.setattr(b, "ollama_models", lambda url=None: [b.LOCAL_MODEL])


def _run(gen):
    out = []
    while True:
        try:
            out.append(next(gen))
        except StopIteration as stop:
            return out, stop.value


def _ollama(monkeypatch, cloud_error=None):
    """Ollama answers with one tool call; anything else is the cloud."""
    seen = []

    class _Reply:
        def raise_for_status(self):
            return None

        def iter_lines(self):
            call = {"function": {"name": "get_weather", "arguments": {"location": "X"}}}
            yield json.dumps({"message": {"content": "", "tool_calls": [call]}})
            yield json.dumps({"message": {"content": ""}, "done": True})

    @contextlib.contextmanager
    def stream(method, url, **kw):
        seen.append((url, kw["json"]))
        if not url.startswith(b.LOCAL_URL):
            raise cloud_error or AssertionError(f"asked the cloud: {url}")
        yield _Reply()

    monkeypatch.setattr(httpx, "stream", stream)
    return seen


def test_private_mode_never_asks_the_cloud(monkeypatch):
    monkeypatch.setenv("ULTRON_PROVIDER", "nvidia")
    monkeypatch.setenv("NVIDIA_API_KEY", "nvapi-test")
    assert "is on" in b._instant("t", "private mode")
    seen = _ollama(monkeypatch)

    _, reply = _run(b._chat_stream([{"role": "user", "content": "weather in X?"}]))
    list(pilot_mode._stream([{"role": "user", "content": "open notepad"}]))

    assert [u for u, _ in seen] == [f"{b.LOCAL_URL}/api/chat"] * 2
    call = reply["tool_calls"][0]["function"]
    assert call["name"] == "get_weather"
    assert json.loads(call["arguments"]) == {"location": "X"}
    assert (
        b.brain_mode({"direct": True, "routed": None, "local": [b.LOCAL_MODEL]})["mode"]
        == "local"
    )
    assert "is off" in b._instant("t", "turn off private mode")
    assert not b.private_mode()


def test_private_mode_keeps_the_webcam_frame_here(monkeypatch):
    b._private_file().touch()
    monkeypatch.setenv("NVIDIA_API_KEY", "nvapi-test")
    urls = []

    def post(url, **kw):
        urls.append(url)
        return httpx.Response(
            200,
            json={"message": {"content": "a mug"}},
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(vision_mode.httpx, "post", post)
    assert vision_mode.look("/9j/4AAQSkZJRg==", "what is this") == "a mug"
    assert len(urls) == 1 and "nvidia" not in urls[0]


def test_private_mode_needs_the_local_model(monkeypatch):
    monkeypatch.setattr(b, "ollama_models", lambda url=None: None)
    assert "can't go private" in b._instant("t", "go offline")
    assert not b.private_mode()


def test_local_model_gets_everyday_tools_and_the_tool_results(monkeypatch):
    names = {t["function"]["name"] for t in b._local_tools()}
    assert {"get_weather", "open_app", "web_search"} <= names <= b._LOCAL_TOOLS
    call = {
        "id": "1",
        "function": {"name": "get_weather", "arguments": '{"location":"X"}'},
    }
    sent = b._local_payload(
        [
            {"role": "assistant", "content": "", "tool_calls": [call]},
            {"role": "tool", "tool_call_id": "1", "content": "31 C"},
        ],
        stream=True,
        tools=b._local_tools(),
    )["messages"]
    assert sent[0]["tool_calls"][0]["function"]["arguments"] == {"location": "X"}
    assert sent[1] == {"role": "tool", "content": "31 C"}


def test_silent_provider_is_not_asked_again_at_once(monkeypatch):
    monkeypatch.setenv("ULTRON_PROVIDER", "nvidia")
    monkeypatch.setenv("NVIDIA_API_KEY", "nvapi-test")
    seen = _ollama(monkeypatch, httpx.ReadTimeout("silent"))
    ask = [{"role": "user", "content": "weather in X?"}]
    _run(b._chat_stream(ask, model=b.CLOUD_MODEL))
    _run(b._chat_stream(ask, model=b.CLOUD_MODEL))
    assert ["nvidia" in u for u, _ in seen] == [True, False, False]


def test_pilot_on_nvidia_skips_thinking_and_has_a_backup(monkeypatch):
    monkeypatch.setenv("ULTRON_PROVIDER", "nvidia")
    monkeypatch.setenv("NVIDIA_API_KEY", "nvapi-test")
    monkeypatch.setattr(b, "BRAIN_MODEL", "nvidia/big")
    monkeypatch.setitem(pilot_mode._SLOW, "until", 0.0)
    seen = []

    def post(_httpx, url, body, headers, first):
        seen.append((body["model"], body.get("reasoning_effort")))
        if len(seen) == 1:
            raise httpx.ReadTimeout("silent")
        yield "done"

    monkeypatch.setattr(pilot_mode, "_post", post)
    assert list(pilot_mode._stream([])) == ["done"]
    assert seen == [("nvidia/big", "none"), (b.PROVIDERS["nvidia"][2], "none")]
