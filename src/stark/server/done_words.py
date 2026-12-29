""" "Done, bro. I opened YouTube.": what Stark says after doing one thing.

It comes from the tool's own result, so nobody waits for the brain to word it, and it
is never said when the tool didn't report success.
"""

from __future__ import annotations

import re

#: One call of these finishes the job; a click or a search is only ever a step.
FINISHES = {
    "open_app", "open_website", "close_app", "media_control", "set_brightness",
    "set_reminder", "remember", "cancel_reminder", "lock_pc",
}  # fmt: skip
_DID = re.compile(
    r"(Opened|Closed|Moved|Saved|Typed into|Clicked|Remembered:|Reminder set|"
    r"Volume|Brightness|Done[.:])(.*)",
    re.S,
)
_MORE = re.compile(
    r"\b(and|then|also|after that|aur|phir|fir|uske baad|tell me|what|why|how)\b|[,;]",
    re.I,
)


def said(result: str) -> str | None:
    """A tool's result as Stark says it; None when it didn't clearly work."""
    m = _DID.match(result.strip())
    if not m or len(result) > 200 or "\n" in result.strip():
        return None
    did, rest = m[1], m[2].strip()
    if did.startswith("Done"):
        return f"Done, bro. {rest[:1].upper()}{rest[1:]}".strip()
    if did == "Remembered:":
        return "Done, bro. I'll remember that."
    if did in ("Reminder set", "Volume", "Brightness"):
        return f"Done, bro. {did} {rest}"
    return f"Done, bro. I {did[0].lower()}{did[1:]} {rest}"


def finished(request: str, calls: list[tuple[str, str]]) -> str | None:
    """What to say when the request was one thing and that one thing is done."""
    if len(calls) != 1 or _MORE.search(request):
        return None
    name, result = calls[0]
    return said(result) if name in FINISHES else None
