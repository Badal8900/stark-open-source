"""Who Stark is: his name, who made him, and what he says when he starts.

The greeting belongs to the owner alone. It is stored signed with the owner's secret
key (owner_lock), so neither a request without that key nor somebody editing the file
can change it: a greeting whose signature doesn't match is ignored and the built-in one
is said. ponytail: the source code itself is open, and whoever can write to this folder
can edit this file; keeping other people out of the PC is Windows' job.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re

from stark import owner_lock

NAME = "Stark"
CREATOR = "Badal"
GREETING = "Jay Shree Ram"
# Read aloud from Devanagari, by the Hindi voice: an English voice mangles it.
_SPOKEN = {"jay shree ram": "जय श्री राम"}
MAX_CHARS = 80

WHO = f"I am {NAME}, an Artificial Intelligence created by {CREATOR}."


class NotOwner(PermissionError):
    """Somebody other than the owner tried to change the greeting."""


def _file():  # noqa: ANN202
    return owner_lock.KEY.with_name("greeting.json")


def _sign(text: str) -> str:
    key = owner_lock.KEY.read_text(encoding="utf-8").strip().encode()
    return hmac.new(key, text.encode("utf-8"), hashlib.sha256).hexdigest()


def greeting() -> str:
    """What he says when he starts: the owner's own words, or the built-in ones."""
    try:
        saved = json.loads(_file().read_text(encoding="utf-8"))
        text, mark = str(saved["text"]), str(saved["mark"])
        if text and hmac.compare_digest(mark, _sign(text)):
            return text
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return GREETING


def spoken_greeting() -> str:
    text = greeting()
    return _SPOKEN.get(re.sub(r"[^a-z ]", "", text.lower()).strip(), text) + "."


def set_greeting(text: str) -> str:
    """Change the greeting. Only with the lock on and the owner's key in this request."""
    if not owner_lock.locked() or not owner_lock.owner_ok.get():
        raise NotOwner(f"Only {CREATOR}, my owner, can change my greeting.")
    text = re.sub(r"\s+", " ", text).strip(" .\"'“”")[:MAX_CHARS]
    if not re.search(r"[^\W\d_]", text):
        raise ValueError("Tell me the words to greet you with.")
    path = _file()
    path.write_text(
        json.dumps({"text": text, "mark": _sign(text)}, ensure_ascii=False),
        encoding="utf-8",
    )
    return text


# "change your greeting to Namaste" / "greet me with Namaste"
ASKED = re.compile(
    r"(change|set|make) (your |the )?(start(up|ing)? )?greeting (to|as) (?P<a>.+)"
    r"|(greet me|start) (with|by saying) (?P<b>.+)",
    re.I,
)


def asked(m: re.Match[str]) -> str:
    try:
        new = set_greeting(m["a"] or m["b"])
    except (NotOwner, ValueError) as exc:
        return str(exc)
    return f"Done. From now on I start with: {new}."
