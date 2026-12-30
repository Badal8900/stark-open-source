"""Memory in folders the owner can read and correct, and a study plan by subject."""

import time

import pytest

from stark.server import learning_mode as lm
from stark.server import library, stark_safety
from stark.server import stark_brain as b


@pytest.fixture(autouse=True)
def _own(tmp_path, monkeypatch):
    monkeypatch.setattr(stark_safety, "DB_PATH", tmp_path / "stark.db")
    me = tmp_path / "memory" / "me"
    me.mkdir(parents=True)
    (me / "about.md").write_text("# About\n\n- The user is Badal.\n", encoding="utf-8")
    (me / "ideas.md").write_text(
        "- Bread box: weekly loaves.\n- Star Map: a wall poster.\n- key sk-abcdefghijklmnopqrstuvwxyz123456\n",
        encoding="utf-8",
    )
    lm._TRIED.clear()


def test_only_what_fits_is_sent():
    assert library.for_question("hello there") == ["The user is Badal."]
    assert library.for_question("ideas for my bread box")[:2] == [
        "The user is Badal.",
        "Bread box: weekly loaves.",
    ]
    assert "Star Map: a wall poster." in library.for_question(
        "what do you know about me"
    )
    assert not any("sk-abc" in x for x in library.facts())


def test_he_is_told_who_the_user_is(monkeypatch):
    seen = []

    def stream(convo, *a, **k):
        seen.extend(convo)
        yield "Hi."
        return {"content": "Hi."}

    monkeypatch.setattr(b, "_chat_stream", stream)
    monkeypatch.setattr(b, "_prefetch", lambda *a, **k: None)
    b.reply("t", [{"role": "user", "content": "good evening"}])
    assert "The user is Badal." in seen[0]["content"]


def test_forget_takes_whole_words_out_of_the_files():
    assert library.forget("loa") == 0
    assert library.forget("star map") == 1
    assert not any("Star" in x for x in library.facts())


def test_studied_notes_land_in_their_subject_and_leave_when_forgotten(tmp_path):
    with lm._lock, lm._db() as con:
        for t in ("cash flow management", "brand positioning"):
            con.execute(
                "INSERT INTO studied VALUES (?,?,?,?,0)",
                (t, "notes", "a.com", time.time()),
            )
    library.mirror()
    base = tmp_path / "memory" / "studied"
    assert (base / "finance" / "cash-flow-management.md").exists()
    assert (base / "marketing" / "brand-positioning.md").exists()
    lm.forget("cash flow")
    assert not (base / "finance" / "cash-flow-management.md").exists()


def test_every_subject_gets_its_turn():
    assert {library.subject(t) for t in lm.CURRICULUM[:5]} == set(library.COURSES)
    assert len(set(lm.CURRICULUM)) == len(lm.CURRICULUM)


def test_a_daily_topic_that_fails_does_not_block_the_rest():
    with lm._lock, lm._db() as con:
        for t in ("a", "b"):
            con.execute("INSERT INTO studied VALUES (?,'','',0,1)", (t,))
    now = time.time()
    assert [lm._due(now), lm._due(now), lm._due(now)] == ["a", "b", ""]
    assert lm._due(now + 7300) == "a"
    assert lm.notes_for("a b") == "" and "studied" not in lm.summary().lower()


def test_the_owners_own_files_are_safe(tmp_path, monkeypatch):
    me, mine = tmp_path / "memory" / "me", tmp_path / "memory" / "studied" / "tech"
    mine.mkdir(parents=True)
    (mine / "my own.md").write_text("mine", encoding="utf-8")
    (me / "old.md").write_bytes(b"- likes caf\xe9 mocha\n")
    library.mirror()
    assert (mine / "my own.md").exists()
    assert library.forget("the user") == 0
    assert "likes caf\u00e9 mocha" in library.facts()
    assert library.forget("mocha") == 1


def test_the_daily_copy_has_the_owners_files(tmp_path, monkeypatch):
    import zipfile

    from stark import backup

    monkeypatch.setattr(backup, "get_config_dir", lambda: tmp_path)
    monkeypatch.delenv("STARK_BACKUP_DIR", raising=False)
    library.mirror()  # makes the database
    assert "memory/me/about.md" in zipfile.ZipFile(backup.make()).namelist()
