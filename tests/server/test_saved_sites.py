"""Saved websites and the other instant answers that must not need an AI model."""

import json

import pytest

from ultron.server import saved_sites
from ultron.server import ultron_brain as b


@pytest.fixture
def opened(monkeypatch, tmp_path):
    monkeypatch.setattr(saved_sites, "_file", lambda: tmp_path / "sites.json")
    urls = []
    monkeypatch.setattr(saved_sites.webbrowser, "open", urls.append)
    monkeypatch.setattr(b, "_run_tool", lambda conv, name, args, said="": f"ran {name}")
    return urls


def test_save_open_list_and_forget(opened):
    assert "Saved" in b._instant("t", "save site Chargeability as https://a.test/x?y=1")
    for said in (
        "Open our website chargeability",
        "Ultron, open chargeability.",
        "open the chargeability website please",
        "go to my chargeability dashboard",
    ):
        assert b._instant("t", said) == "Opening chargeability.", said
    assert opened == ["https://a.test/x?y=1"] * 4
    assert "chargeability" in b._instant("t", "list my sites")
    assert "forgotten" in b._instant("t", "forget site chargeability")
    assert saved_sites.load() == {}


def test_unknown_site_says_how_to_save_it_but_apps_still_open(opened):
    assert "save site payroll as" in b._instant("t", "open our website payroll")
    assert b._instant("t", "open notepad") == "ran open_app"
    assert b._instant("t", "open the website wikipedia") is None  # the model's job
    assert b._instant("t", "open wikipedia in your browser and press F12") is None
    assert opened == []


@pytest.mark.parametrize(
    "url",
    ["file:///C:/x.exe", "javascript:alert(1)", "calc", "https://a.test@evil.test"],
)
def test_only_web_addresses_are_saved(opened, url):
    assert "isn't a web address" in b._instant("t", f"save site x as {url}")
    assert saved_sites.load() == {}


def test_hand_edited_file_is_checked_too(opened):
    saved_sites._file().write_text(
        json.dumps({"Bad": "file:///C:/x.exe", "N": 3, "Wiki": "http://intranet/w"}),
        encoding="utf-8",
    )
    assert saved_sites.load() == {"wiki": "http://intranet/w"}
    saved_sites._file().write_text("not json", encoding="utf-8")
    assert saved_sites.load() == {}


def test_time_and_abilities_need_no_model(opened):
    assert b._instant("t", "What's the time right now").startswith("It's ")
    assert b._instant("t", "what's the time in London") is None
    for said in ("Tell me what things you can do", "what can you do?"):
        assert "pilot" in b._instant("t", said) or "weather" in b._instant("t", said)
