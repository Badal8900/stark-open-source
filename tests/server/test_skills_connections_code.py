"""Skills, connected workflows, Gmail search and writing programs."""

from __future__ import annotations

import httpx
import pytest

from stark.server import code_mode, connections, hands, skills_mode, stark_brain


@pytest.fixture
def home(tmp_path, monkeypatch):
    for mod in (skills_mode, connections):
        monkeypatch.setattr(mod, "get_config_dir", lambda: tmp_path / "home")
    monkeypatch.setenv("STARK_SKILLS", str(tmp_path / "claude"))
    folder = tmp_path / "claude" / "pricing-strategy"
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_text(
        "---\nname: pricing-strategy\ndescription: Set a price\n---\n# Steps\nFind the cost first.\n",
        "utf-8",
    )
    return tmp_path


def test_a_skill_is_found_by_what_was_asked(home):
    assert skills_mode.for_request("help me with a pricing strategy for shirts")
    assert skills_mode.for_request("what is the price of gold") is None
    assert "Find the cost first" in skills_mode.run(
        "use_skill", {"name": "pricing strategy"}, ""
    )


def test_he_learns_a_skill_only_when_taught(home):
    new = {
        "name": "Pack an order",
        "when": "packing",
        "steps": "Wrap it, add the bill, then seal it.",
    }
    assert "Only keep" in skills_mode.run("learn_skill", new, "what's the weather")
    assert "Learned" in skills_mode.run("learn_skill", new, "learn how I pack an order")
    assert "add the bill" in skills_mode.guide(skills_mode.find("pack-an-order"))
    # one he has is replaced only after a yes, and a name can't leave the folder
    assert "confirm" in skills_mode.run("learn_skill", new, "learn how I pack an order")
    skills_mode.run("learn_skill", {**new, "name": "../../x"}, "learn this skill")
    assert (home / "home" / "skills" / "x" / "SKILL.md").exists()


@pytest.mark.parametrize(
    "url", ["http://example.com/x", "file:///c:/x", "ftp://a.b/c", "hello", ""]
)
def test_only_safe_addresses_are_connected(home, url):
    with pytest.raises(ValueError):
        connections.add_workflow("Orders", url)


def test_a_workflow_waits_for_a_yes_and_never_shows_its_address(home, monkeypatch):
    connections.add_workflow("New order", "https://hooks.example.com/secret123")
    assert "secret123" not in str(connections.status())
    assert "Only start" in connections.run(
        "run_workflow", {"name": "new order"}, "what time is it"
    )
    held = connections.run(
        "run_workflow",
        {"name": "new order", "message": "2 shirts"},
        "run new order, 2 shirts",
    )
    assert "2 shirts" in held["confirm"] and "secret123" not in str(held)
    sent = []

    def post(url, json=None, **kw):
        sent.append((url, json, kw["follow_redirects"]))
        return httpx.Response(200, text="ok", request=httpx.Request("POST", url))

    monkeypatch.setattr(connections.httpx, "post", post)
    assert "started" in connections.execute(held["action"], held["args"])
    assert sent == [
        (
            "https://hooks.example.com/secret123",
            {"message": "2 shirts", "from": "Stark"},
            False,
        )
    ]

    def down(url, **kw):
        raise httpx.ConnectError(f"no route to {url}")

    monkeypatch.setattr(connections.httpx, "post", down)
    assert "secret123" not in connections.execute(held["action"], held["args"])


def test_gmail_is_kept_only_when_google_accepts_it(home, monkeypatch):
    monkeypatch.delenv("GMAIL_ADDRESS", raising=False)
    monkeypatch.delenv("GMAIL_APP_PASSWORD", raising=False)
    keys = home / "home" / "cloud-keys.env"
    keys.parent.mkdir(exist_ok=True)
    keys.write_text("OTHER=1\n", "utf-8")

    class Imap:
        ok = False

        def __init__(self, *a, **kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return None

        def login(self, *a):
            if not self.ok:
                raise connections.imaplib.IMAP4.error("no")

    monkeypatch.setattr(connections.imaplib, "IMAP4_SSL", Imap)
    with pytest.raises(ValueError, match="didn't accept"):
        connections.connect_gmail("a@example.com", "abcd efgh ijkl mnop")
    with pytest.raises(ValueError, match="16 letters"):
        connections.connect_gmail("a@example.com", "hunter2")
    assert keys.read_text("utf-8") == "OTHER=1\n"
    Imap.ok = True
    connections.connect_gmail("a@example.com", "abcd efgh ijkl mnop")
    assert connections.status()["gmail"] is True
    assert "OTHER=1" in keys.read_text("utf-8")
    connections.disconnect_gmail()
    assert keys.read_text("utf-8") == "OTHER=1\n"


def test_a_program_is_written_checked_and_not_run(tmp_path, monkeypatch):
    monkeypatch.setattr(hands.at, "_HOME", tmp_path)
    monkeypatch.setattr(code_mode, "_show", lambda path: False)
    monkeypatch.setattr(code_mode.conscience, "judge", lambda *a: "")
    answers = iter(["```python\nprint('hi'\n```", "```python\nprint('hi')\n```"])
    monkeypatch.setattr(
        stark_brain, "_ask_local", lambda *a, **kw: iter([next(answers)])
    )
    ask = {"name": "Say hi", "task": "print hi", "language": "python"}
    assert "Only write" in code_mode.run("build_program", ask, "how are you")
    said = code_mode.run("build_program", ask, "write a python program that says hi")
    file = tmp_path / "Documents" / "Stark code" / "say-hi.py"
    assert file.read_text("utf-8") == "print('hi')\n"
    assert "mistake" not in said and "not been run" in said


def test_a_harmful_program_is_never_written(tmp_path, monkeypatch):
    monkeypatch.setattr(hands.at, "_HOME", tmp_path)
    monkeypatch.setattr(code_mode.conscience, "judge", lambda *a: "it steals")
    ask = {"name": "x", "task": "steal passwords", "language": "python"}
    assert "REFUSED" in code_mode.run("build_program", ask, "write a program")
    assert not (tmp_path / "Documents").exists()


@pytest.mark.parametrize(
    ("said", "tool"),
    [
        ("click on the first video in chrome", "desktop_click"),
        ("find the mail from Ramesh", "search_email"),
        ("make a calculator app", "build_program"),
        ("run my n8n workflow", "run_workflow"),
    ],
)
def test_the_local_brain_gets_the_tool_it_needs(said, tool):
    names = {
        t["function"]["name"]
        for t in stark_brain._local_tools([{"role": "user", "content": said}])
    }
    assert tool in names


@pytest.mark.parametrize(
    ("heard", "meant"),
    [
        ("Open the visual code.", "Open VS Code."),
        ("open crome", "open Chrome"),
        ("open you tube", "open YouTube"),
        ("we shall go there", "we shall go there"),
    ],
)
def test_app_names_are_heard_right(heard, meant):
    assert stark_brain._fix_heard(heard) == meant


@pytest.mark.parametrize(
    ("said", "name", "language"),
    [
        (
            "Make a python program that adds GST, call it gst helper",
            "gst helper",
            "python",
        ),
        ("Stark, build me a website for my shirt shop", "website shirt shop", "html"),
        ("ek calculator app bana do", "calculator app", "html"),
        ("How do I make an app?", None, None),
        ("make a reminder app note", None, None),
        ("open the app", None, None),
        ("write a python function to add GST", None, None),
    ],
)
def test_an_order_for_a_program_is_seen(said, name, language):
    got = code_mode.asked(said)
    assert (got and (got["name"], got["language"])) == (name and (name, language))


def test_a_guide_leaves_out_files_he_does_not_have():
    text = skills_mode.guide(
        {"name": "x", "steps": "Read references/a.md first.\nFind the cost."}
    )
    assert "a.md" not in text and "Find the cost." in text


@pytest.mark.parametrize(
    ("said", "opened"),
    [
        ("Open YouTube in Chrome", "https://youtube.com"),
        ("open whatsapp in chrome", "https://web.whatsapp.com"),
        ("open en.wikipedia.org in crome", "https://en.wikipedia.org"),
        (
            "search diwali lights on youtube",
            "https://www.youtube.com/results?search_query=diwali+lights",
        ),
        ("search shirt price on google", "https://www.google.com/search?q=shirt+price"),
    ],
)
def test_a_page_is_really_opened_not_just_claimed(monkeypatch, said, opened):
    from stark.server import pc_control

    went = []
    monkeypatch.setattr(pc_control, "_browse", lambda url, said: went.append(url))
    monkeypatch.setattr(pc_control, "_switch_to_tab", lambda base: False)
    monkeypatch.setattr(pc_control, "_showing", lambda base: False)
    monkeypatch.setattr(pc_control, "_OPENED", {})
    out = stark_brain._instant("t", stark_brain._fix_heard(said))
    assert went == [opened] and out


def test_a_place_that_is_no_site_is_left_to_the_brain():
    assert stark_brain._instant("t", "open the second result in chrome") is None


def test_a_sleeping_browser_is_looked_at_again(monkeypatch):
    dc = pytest.importorskip("stark.server.desktop_control")
    looks = iter([[], [], ["a", "b"]])
    monkeypatch.setattr(dc, "_look", lambda *a: next(looks))
    monkeypatch.setattr(dc.time, "sleep", lambda s: None)
    monkeypatch.setattr(dc, "_AWAKE", set())

    class Win:
        NativeWindowHandle = 7
        ClassName = "Chrome_WidgetWin_1"

    assert dc._snapshot(Win()) == ["a", "b"]


def test_a_named_click_goes_to_that_name_and_nothing_else(monkeypatch):
    calls = []
    answer = "Clicked “Random article” in Wikipedia - Google Chrome; the page changed."

    def tool(conv, name, args, said=""):
        calls.append((name, args))
        return answer

    monkeypatch.setattr(stark_brain, "_run_tool", tool)
    said = "Click on Random article in Chrome"
    assert stark_brain._instant("t", said) == "Clicked Random article."
    assert calls == [("desktop_click", {"name": "Random article", "app": "Chrome"})]
    answer = "I couldn't find “Random article” in Chrome."
    assert "clicked nothing" in stark_brain._instant("t", said)  # no guessing
    calls.clear()
    assert stark_brain._instant("t", "click the first video in chrome") is None
    assert calls == []


@pytest.mark.parametrize(
    ("title", "asks"),
    [
        ("Settings - Privacy - Google Chrome", True),
        ("Wikipedia - Google Chrome", False),
    ],
)
def test_a_click_in_the_browsers_settings_asks_first(monkeypatch, title, asks):
    dc = pytest.importorskip("stark.server.desktop_control")

    class Win:
        Name = title
        ClassName = "Chrome_WidgetWin_1"
        NativeWindowHandle = 7

    monkeypatch.setattr(dc, "_window", lambda app: Win())
    monkeypatch.setattr(dc, "_find", lambda w, n: dc._El(n, "Button", 5, 5, False))
    monkeypatch.setattr(dc, "aim", lambda c: None)
    monkeypatch.setattr(dc, "execute", lambda a, args: "Clicked")
    ask = {"name": "Languages", "app": "Chrome"}
    got = dc.run("desktop_click", ask, "click languages")
    assert ("confirm" in got) is asks
