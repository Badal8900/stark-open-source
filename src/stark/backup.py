"""Stark looks after his own memory: a daily copy, and a repair when it is damaged.

What he knows (his database, the owner's voiceprint, key, greeting and settings) is copied
once a day into backups/, keeping the last seven. If the database is found broken at start,
the newest good copy takes its place and the broken file is kept beside it. It protects
what he learned; it never keeps him running against the owner's wish.
Set STARK_BACKUP_DIR to keep the copies on another disk.
"""

from __future__ import annotations

import logging
import os
import shutil
import sqlite3
import threading
import time
import zipfile
from contextlib import closing
from pathlib import Path

from stark.core.paths import get_config_dir

log = logging.getLogger("stark.backup")
KEEP = 7
# Models, logs and voice recordings are left out: big, or replaceable. API keys too:
# copies of secrets lying around do more harm than typing them again.
FILES = (
    "voiceid/owner.npy",
    "owner.key",
    "owner.name",
    "greeting.json",
    "desktop.json",
    "config.toml",
    "language",
)
DB = "stark.db"


def folder() -> Path:
    custom = os.environ.get("STARK_BACKUP_DIR", "").strip()
    return Path(custom) if custom else get_config_dir() / "backups"


def _copies() -> list[Path]:
    return sorted(folder().glob("stark-*.zip"))


def healthy(path: Path) -> bool:
    try:
        with closing(sqlite3.connect(path, timeout=10)) as con:
            return con.execute("PRAGMA quick_check").fetchone()[0] == "ok"
    except sqlite3.OperationalError as exc:
        # busy or unreadable right now is not damage: never "repair" that
        log.warning("Couldn't check %s: %s", path.name, exc)
        return True
    except sqlite3.DatabaseError:
        return False


def make(now: float | None = None) -> Path | None:
    """One copy of today, or None when there is nothing to copy."""
    home = get_config_dir()
    if not (home / DB).exists():
        return None
    folder().mkdir(parents=True, exist_ok=True)
    day = time.strftime("%Y-%m-%d", time.localtime(now))
    out, part = folder() / f"stark-{day}.zip", folder() / "making.part"
    snap = folder() / "making.db"
    try:
        # SQLite's own copy: right even while he is writing to it
        with (
            closing(sqlite3.connect(home / DB, timeout=10)) as src,
            closing(sqlite3.connect(snap)) as dst,
        ):
            src.backup(dst)
        with zipfile.ZipFile(part, "w", zipfile.ZIP_DEFLATED) as z:
            z.write(snap, DB)
            for name in FILES:
                if (home / name).is_file():
                    z.write(home / name, name)
            for path in sorted((home / "memory" / "me").glob("*.md")):
                z.write(path, f"memory/me/{path.name}")  # what the owner wrote himself
        part.replace(out)
    finally:
        snap.unlink(missing_ok=True)
        part.unlink(missing_ok=True)
    for old in _copies()[:-KEEP]:
        old.unlink()
    return out


def repair() -> str | None:
    """Put the newest good copy back when the database is damaged; what was done."""
    path = get_config_dir() / DB
    if not path.exists() or healthy(path):
        return None
    for copy in reversed(_copies()):
        fresh = path.with_suffix(".restored")
        try:
            with zipfile.ZipFile(copy) as z:
                fresh.write_bytes(z.read(DB))
        except (OSError, KeyError, zipfile.BadZipFile):
            continue
        if healthy(fresh):
            shutil.copy2(path, path.with_name(f"stark-damaged-{int(time.time())}.db"))
            try:
                for side in ("-wal", "-shm"):
                    path.with_name(DB + side).unlink(missing_ok=True)
                fresh.replace(path)
            except PermissionError:  # Windows: another part of him has it open
                path.write_bytes(fresh.read_bytes())
                fresh.unlink()
            log.warning("The memory was damaged; restored it from %s", copy.name)
            return f"My memory was damaged, so I restored it from {copy.stem[6:]}."
        fresh.unlink(missing_ok=True)
    log.error("The memory is damaged and there is no good copy to restore")
    return "My memory file is damaged and I have no good copy of it."


def last() -> str | None:
    """The day of the newest copy, like 2026-12-28."""
    copies = _copies()
    return copies[-1].stem[6:] if copies else None


def _daily() -> None:
    while True:
        copies = _copies()
        if not copies or time.time() - copies[-1].stat().st_mtime > 22 * 3600:
            try:
                make()
            except (OSError, sqlite3.Error):
                log.warning("The daily copy failed", exc_info=True)
        time.sleep(1800)


def start() -> None:
    threading.Thread(target=_daily, name="stark-backup", daemon=True).start()
