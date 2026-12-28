"""Websites the user saved by name: "open our website payroll" with no AI call.

Kept in ``sites.json`` in Ultron's folder (``{"payroll": "https://..."}``), so a
work address is never sent to a cloud model just to be opened.
"""

from __future__ import annotations

import json
import re
import threading
import webbrowser
from pathlib import Path
from urllib.parse import urlparse

from ultron.core.paths import get_config_dir

_LOCK = threading.Lock()  # two saves at once must not lose one
_KIND = r"(?:website|web ?site|site|web ?page|page|portal|dashboard)"

OPEN = re.compile(
    rf"(?:open|launch|go to|show)(?: me)? (?P<own>(?:our|my) )?(?:the )?"
    rf"(?P<kind>{_KIND} )?(?P<name>[\w][\w &'-]{{0,40}}?)(?: {_KIND})?",
    re.I,
)
SAVE = re.compile(
    rf"(?:save|add|remember) (?:our |my |the )?{_KIND} "
    r"(?P<name>[\w][\w &'-]{0,40}?) (?:as|at|is|=) (?P<url>\S+)",
    re.I,
)
FORGET = re.compile(
    rf"(?:forget|remove|delete) (?:our |my |the )?{_KIND} "
    r"(?P<name>[\w][\w &'-]{0,40})",
    re.I,
)
LIST = re.compile(
    r"(?:list|show|what are)(?: me)? (?:our |my |the )?(?:saved )?(?:web ?)?sites", re.I
)


def _file() -> Path:
    return get_config_dir() / "sites.json"


def _key(name: str) -> str:
    return " ".join(name.lower().split())


def _clean_url(raw: str) -> str | None:
    """An http(s) address, or None. Never a file, script or app link."""
    raw = raw.strip().strip("<>\"'")
    web = re.match(r"https?://", raw, re.I)
    if not web and re.match(r"[a-z][a-z0-9+.-]*:(?!\d)", raw, re.I):
        return None  # file:, javascript:, ms-settings: (but "host:8080" is a port)
    url = raw if web else f"https://{raw}"
    try:
        parts = urlparse(url)
        host = parts.hostname or ""
        parts.port  # noqa: B018 -- raises ValueError on a bad port
    except ValueError:
        return None
    if "\\" in url or parts.username is not None:
        return None
    # An intranet host has no dot, so a bare word needs its http:// spelled out.
    return url if host and ("." in host or web) else None


def load() -> dict[str, str]:
    try:
        data = json.loads(_file().read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    return {
        _key(name): url
        for name, raw in data.items()
        if isinstance(raw, str) and (url := _clean_url(raw))
    }


def _store(sites: dict[str, str]) -> None:
    path = _file()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(sites, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def open_site(m: re.Match[str]) -> str | None:
    """Open a saved site; None leaves the request to the apps and the AI."""
    name = _key(m["name"])
    url = load().get(name)
    if url:
        webbrowser.open(url)
        return f"Opening {name}."
    if m["own"] and m["kind"]:  # "our website X": no search or model could know it
        return (
            f"I don't have a site called {name} yet. "
            f"Type: save site {name} as, then its web address."
        )
    return None


def save_site(m: re.Match[str]) -> str:
    url = _clean_url(m["url"])
    if not url:
        return "That isn't a web address I can save."
    name = _key(m["name"])
    with _LOCK:
        _store({**load(), name: url})
    return f"Saved. Say: open {name}."


def forget_site(m: re.Match[str]) -> str | None:
    name = _key(m["name"])
    with _LOCK:
        sites = load()
        if name not in sites:
            return None
        del sites[name]
        _store(sites)
    return f"I've forgotten the site {name}."


def list_sites(_m: re.Match[str]) -> str:
    names = sorted(load())
    if not names:
        return "No sites saved yet. Type: save site payroll as, then its web address."
    return f"Your saved sites: {', '.join(names)}."
