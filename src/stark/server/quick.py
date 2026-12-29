"""Everyday commands done at once, in English and Hinglish, with no brain involved.

Each one either fits completely or is left alone (None), and then the brain gets it.
Everything still goes through the same tools, so what needs a yes still asks for it.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any

Run = Callable[[str, dict[str, Any], str], str]

_NUMBERS = {
    "a": 1, "an": 1, "one": 1, "ek": 1, "two": 2, "do": 2, "three": 3, "teen": 3,
    "four": 4, "char": 4, "five": 5, "paanch": 5, "panch": 5, "ten": 10, "das": 10,
    "fifteen": 15, "pandrah": 15, "twenty": 20, "bees": 20, "thirty": 30, "tees": 30,
    "forty five": 45, "half an": 0.5, "aadha": 0.5,
}  # fmt: skip
_MANY = r"(\d{1,3}(?:\.\d)?|" + "|".join(sorted(_NUMBERS, key=len, reverse=True)) + r")"
_LONG = rf"{_MANY}\s*(seconds?|secs?|minutes?|mins?|minat|hours?|hrs?|ghant[ae])"
_OPEN = r"(?:kholo|khol do|khol de|open karo|open kar do|chalu karo|chalu kar do)"
_CLOSE = r"(?:band karo|band kar do|band kar de|close karo|close kar do)"


def _minutes(many: str, unit: str) -> float:
    n = _NUMBERS.get(many.lower()) or float(many)
    unit = unit.lower()
    return n / 60 if unit[0] == "s" else n * 60 if unit[0] in "hg" else n


def _clock(text: str, now: datetime) -> datetime | None:
    """ "6 pm", "tomorrow at 7:30 am". "At 6" alone could be either: None."""
    m = re.fullmatch(
        r"(?:(today|tomorrow|kal)\s+)?(?:at\s+)?(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?\s*m\.?"
        r"(?:\s+(today|tomorrow|kal))?",
        text.strip(),
        re.I,
    )
    if not m or not 1 <= int(m[2]) <= 12 or int(m[3] or 0) > 59:
        return None
    hour = int(m[2]) % 12 + (12 if m[4].lower() == "p" else 0)
    when = now.replace(hour=hour, minute=int(m[3] or 0), second=0, microsecond=0)
    day = (m[1] or m[5] or "").lower()
    if day in ("tomorrow", "kal") or (not day and when <= now):
        when += timedelta(days=1)
    return when


def _reminder(text: str) -> dict[str, Any] | None:
    if re.search(r"\b(every|daily|each|roz|har)\b", text, re.I):
        return None  # a repeating one is an automation: the brain sets it up
    if (
        m := re.fullmatch(
            rf"(?:set|start|put|laga(?:o| do)?)?\s*(?:a |an |the )?(?:timer|alarm) (?:for|of) {_LONG}",
            text,
            re.I,
        )
    ) or (
        m := re.fullmatch(
            rf"(?:set |start )?(?:a |an )?{_LONG}(?: ka| ki)? (?:timer|alarm)(?: \w+){{0,3}}",
            text,
            re.I,
        )
    ):
        return {"text": "your timer is done", "in_minutes": _minutes(m[1], m[2])}
    if m := re.fullmatch(
        rf"remind me (?:in|after) {_LONG} (?:to|about|that) (.{{2,150}})", text, re.I
    ):
        return {"text": m[3], "in_minutes": _minutes(m[1], m[2])}
    if m := re.fullmatch(
        rf"remind me (?:to|about|that) (.{{2,150}}?) (?:in|after) {_LONG}", text, re.I
    ):
        return {"text": m[1], "in_minutes": _minutes(m[2], m[3])}
    at = r"((?:today |tomorrow )?at [\d:.]+ ?[ap]\.?m\.?(?: today| tomorrow)?|tomorrow at [\d:.]+ ?[ap]\.?m\.?)"
    if m := re.fullmatch(rf"remind me (?:to|about) (.{{2,150}}?) {at}", text, re.I):
        what, when = m[1], m[2]
    elif m := re.fullmatch(rf"remind me {at} (?:to|about) (.{{2,150}})", text, re.I):
        what, when = m[2], m[1]
    else:
        return None
    due = _clock(when, datetime.now())
    return {"text": what, "at": f"{due:%Y-%m-%d %H:%M}"} if due else None


def browser(said: str = "") -> str:
    """The browser the user means: the one they named, else the one in front."""
    if m := re.search(r"\b(chrome|edge)\b", said, re.I):
        return m[1].title()
    try:
        import ctypes

        from stark.server import desktop_control as dc

        for hwnd in dc._windows({"chrome", "msedge"}):  # front to back
            title = ctypes.create_unicode_buffer(300)
            ctypes.windll.user32.GetWindowTextW(hwnd, title, 300)
            if title.value and not title.value.startswith("Stark"):
                return "Chrome" if title.value.endswith("Google Chrome") else "Edge"
    except Exception:  # noqa: BLE001, S110 - no Windows here: Edge, as always
        pass
    return "Edge"


# What to say -> the keys that do it in the browser.
_KEYS = {
    r"(open )?(a )?new tab( kholo)?": "ctrl+t",
    r"(refresh|reload)( the| this)?( page| tab)?": "f5",
    r"zoom in": "ctrl+plus",
    r"zoom out": "ctrl+minus",
    r"(reset|normal) zoom": "ctrl+0",
    r"scroll (thoda )?(down|neeche)( karo)?|neeche( scroll)? karo": "pagedown",
    r"scroll (thoda )?(up|upar)( karo)?|upar( scroll)? karo": "pageup",
    r"(go to|scroll to)( the)? top( of the page)?": "ctrl+home",
    r"(go to|scroll to)( the)? (bottom|end)( of the page)?": "ctrl+end",
    r"(close|band karo) (this|the) tab|(this |ye )?tab band karo": "ctrl+w",
}
_IN_BROWSER = r"(?: (?:in|on) (?:my |the )?(?:chrome|edge)(?: browser)?)?"


def _pc(text: str) -> str | None:
    import psutil

    if re.fullmatch(
        r"(?:how much|what(?:'s| is)(?: my| the)?|check(?: my| the)?)? ?battery"
        r"(?: do i have| is left| level| percentage| left| kitni hai| status)*",
        text,
        re.I,
    ):
        if not (b := psutil.sensors_battery()):
            return "This PC has no battery."
        return f"Battery is at {b.percent:.0f} percent, {'charging' if b.power_plugged else 'not charging'}."
    if re.fullmatch(
        r"how much (?:ram|memory) (?:is |do i have )?(?:free|left)", text, re.I
    ):
        m = psutil.virtual_memory()
        return f"{m.available / 2**30:.1f} of {m.total / 2**30:.0f} gigabytes are free."
    return None


def _open(name: str, said: str, run: Run) -> str | None:
    from stark.server import done_words
    from stark.server import pc_control as pc

    name = re.sub(r"^(the|my)\s+|\s+(app|website|site)$", "", name.strip(), flags=re.I)
    if name.lower() in pc._ALIASES or name.lower() in pc._start_menu_shortcuts():
        out = run("open_app", {"name": name}, said)
        return done_words.said(out) or out
    if url := pc.site_for(name):
        out = run("open_website", {"url_or_search": url}, said)
        return done_words.said(out) or out
    return None


_SUM = re.compile(
    r"(?:what(?:'s| is)|how much is|calculate)?\s*(\d[\d,]*(?:\.\d+)?)\s*"
    r"(percent of|% of|plus|\+|minus|-|times|x|into|multiplied by|\*|divided by|/)\s*"
    r"(\d[\d,]*(?:\.\d+)?)",
    re.I,
)


def _sum(text: str) -> str | None:
    if not (m := _SUM.fullmatch(text)):
        return None
    from decimal import Decimal

    a, b, op = (
        Decimal(m[1].replace(",", "")),
        Decimal(m[3].replace(",", "")),
        m[2].lower(),
    )
    if op.endswith("of"):
        n = a * b / 100
    elif op in ("plus", "+"):
        n = a + b
    elif op in ("minus", "-"):
        n = a - b
    elif op in ("divided by", "/"):
        if not b:
            return "You can't divide by zero, bro."
        n = a / b
    else:
        n = a * b
    shown = f"{n:,.2f}".rstrip("0").rstrip(".")
    return f"{'' if n == Decimal(shown.replace(',', '')) else 'About '}{shown}."


def answer(text: str, said: str, run: Run) -> str | None:
    """Do it and say so, or None when this isn't one of these."""
    from stark.server import done_words
    from stark.server import pc_control as pc

    # as Whisper writes them: "YouTube, kholo", "Chrome ban karo"
    text = re.sub(r",\s*(?=(kholo|khol do|band?|chalu)\b)", " ", text, flags=re.I)
    text = re.sub(r"\bban (?=(karo|kar do|kardo)\b)", "band ", text, flags=re.I)
    text = re.sub(r"\s+", " ", text).strip(" .!?,")
    if re.fullmatch(
        r"(thanks?|thank you|thanks a lot|shukriya|dhanyavaad)( so much| bro| bhai)*",
        text,
        re.I,
    ):
        return "Anytime, bro."
    if re.fullmatch(
        r"(what|which) day is it( today)?|aaj (kaun ?sa|kya) din hai", text, re.I
    ):
        return f"It's {datetime.now():%A}."
    if re.fullmatch(
        r"(abhi )?(time|samay) (kya|kitna) (hua|ho raha)( hai)?|kitne baje( hain| hai)?",
        text,
        re.I,
    ):
        return f"It's {datetime.now():%I:%M %p}.".replace("It's 0", "It's ")
    if word := re.fullmatch(
        r"(?:learn|listen for|remember) (?:the|this) words? (.{2,40})", text, re.I
    ):
        from stark.speech import words

        return words.add(word[1])
    if (
        fact := re.fullmatch(r"(?:please )?remember that (.{6,200})", text, re.I)
    ) and not re.search(  # those may be meant as a reminder: the brain decides
        r"\b(today|tonight|tomorrow|kal|next|remind)\b", text, re.I
    ):
        out = run("remember", {"fact": fact[1]}, said)
        return done_words.said(out) or out
    if known := _sum(text) or _pc(text):
        return known
    if re.fullmatch(
        r"(?:what are|show|tell me|list)(?: me)?(?: all)? my reminders|my reminders",
        text,
        re.I,
    ):
        try:
            waiting = json.loads(run("list_reminders", {}, said))["reminders"]
        except (ValueError, KeyError, TypeError):
            return None
        if not waiting:
            return "You have no reminders waiting."
        return (
            "You have: "
            + "; ".join(f"{r['text']}, {r['when']}" for r in waiting[:6])
            + "."
        )
    if want := _reminder(text):
        # "timer" is asking for a reminder in other words
        out = run("set_reminder", want, f"{said} (remind me)")
        if "timer" in want["text"] and out.startswith("Reminder set"):
            many = want["in_minutes"]
            many, unit = (many * 60, "second") if many < 1 else (many, "minute")
            return f"Timer set for {many:g} {unit}{'' if many == 1 else 's'}."
        return out
    for pattern, keys in _KEYS.items():
        if re.fullmatch(f"(?:{pattern}){_IN_BROWSER}", text, re.I):
            out = run("desktop_keys", {"keys": keys, "app": browser(said)}, said)
            return "Done, bro." if out.startswith("Pressed") else out
    if m := re.fullmatch(rf"(.{{2,40}}?) {_OPEN}", text, re.I):
        return _open(m[1], said, run)
    if m := re.fullmatch(r"(?:open|launch|start|go to|visit) (.{2,40})", text, re.I):
        return _open(m[1], said, run)
    if m := re.fullmatch(
        rf"(?:close|quit|exit) (.{{2,40}})|(.{{2,40}}?) {_CLOSE}", text, re.I
    ):
        name = (m[1] or m[2]).strip().lower()
        if name in pc._ALIASES or name in pc._start_menu_shortcuts():
            out = run("close_app", {"name": name}, said)
            return done_words.said(out) or out
    return None
