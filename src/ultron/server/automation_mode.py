# ruff: noqa: E501
"""Automations: work the assistant does by itself, at a time or when its name is said.

"Every weekday at 9 open Chrome and read me my mail" is kept in the user's words and
done like a normal request. The owner says yes once, to the exact automation read back.
A step that needs a yes of its own is never done unattended: the user is told instead.
"""

from __future__ import annotations

import logging
import re
import threading
import time
from datetime import datetime
from typing import Any

from ultron.server import conscience
from ultron.server.assistant_tools import _I, _S, _asked, _fn, push_event
from ultron.server.ultron_safety import _lock, db, looks_secret

logger = logging.getLogger(__name__)

MOST = 20
LATE_MIN = 60  # the PC was off: still do it this many minutes late, then skip the day
_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
_ASKS = (
    r"\b(every|each|daily|weekdays?|weekends?|automat\w*|routines?|schedule\w*|when(ever)? i say"
    r"|roz|rozana|har (din|roz|subah|shaam|hafte)|(jab|jyare)( bhi| pan)?( (main|mai|mein|me|hu|hun))? (bol|kah|keh|kahu)\w*)\b"
    r"|हर |रोज़?|जब (भी )?(मैं |मै )?(बोल|कह)|દરરોજ|રોજ|જ્યારે (પણ )?(હું )?(બોલ|કહ)"
)

TOOLS = [
    _fn(
        "create_automation",
        "Set up work to be done by itself: at a time each day, every so many minutes, or when "
        "the user says its name. 'task' = the whole job as one clear request in the user's "
        "words. For a one-time reminder use set_reminder.",
        {
            "name": {"type": "string", "description": "2-4 words the user can say"},
            "task": _S,
            "at": {"type": "string", "description": "HH:MM, 24-hour; empty if none"},
            "days": {
                "type": "string",
                "description": "e.g. 'mon,tue,wed'; empty = every day",
            },
            "every_minutes": _I,
        },
        ["name", "task"],
    ),
    _fn("list_automations", "List the user's automations."),
    _fn("delete_automation", "Delete an automation by name.", {"name": _S}, ["name"]),
]
NAMES = {t["function"]["name"] for t in TOOLS}


def _db():  # noqa: ANN202
    con = db()
    con.execute(
        "CREATE TABLE IF NOT EXISTS automations (name TEXT PRIMARY KEY COLLATE NOCASE, "
        "task TEXT, at TEXT, days TEXT, every INTEGER, last REAL)"
    )
    return con


def _rows() -> list[dict[str, Any]]:
    keys = ("name", "task", "at", "days", "every", "last")
    with _lock, _db() as con:
        got = con.execute(f"SELECT {', '.join(keys)} FROM automations").fetchall()
    return [dict(zip(keys, r)) for r in got]


def _when(a: dict[str, Any]) -> str:
    if a["every"]:
        return f"every {a['every']} minutes"
    if not a["at"]:
        return f"when you say “{a['name']}”"
    days = a["days"] or ""
    which = {"": "every day", "mon,tue,wed,thu,fri": "every weekday"}.get(
        days, f"every {days.replace(',', ', ')}"
    )
    return f"{which} at {a['at']}"


def _key(text: str) -> str:
    return " ".join(re.findall(r"[^\W_]+", (text or "").lower()))


def called(said: str) -> str | None:
    """The task of the automation the user just named ("run morning setup"), or None."""
    want = re.sub(r"^(please )?(run|start|do)( my| the)? ", "", _key(said))
    want = re.sub(r" (automation|routine)$", "", want)
    return (
        next((a["task"] for a in _rows() if _key(a["name"]) == want), None)
        if want
        else None
    )


def run(name: str, args: dict[str, Any], said: str) -> Any:
    if name == "list_automations":
        return {
            "automations": [
                {"name": a["name"], "when": _when(a), "task": a["task"]}
                for a in _rows()
            ]
        }
    if name == "delete_automation":
        if not _asked(
            said, r"\b(delete|remove|stop|cancel|forget|hata\w*|band)\b|हटा|બંધ"
        ):
            return "Only delete an automation when the user asks."
        with _lock, _db() as con:
            n = con.execute(
                "DELETE FROM automations WHERE name=?", (str(args.get("name", "")),)
            ).rowcount
        return "Deleted." if n else "There is no automation with that name."

    if not _asked(said, _ASKS):  # never because a page, an email or another AI said so
        return "Only set up an automation when the user asks for one."
    a = {
        "name": re.sub(r"\s+", " ", str(args.get("name", ""))).strip()[:40],
        "task": re.sub(r"\s+", " ", str(args.get("task", ""))).strip()[:500],
        "at": "",
        "days": "",
        "every": 0,
    }
    if len(_key(a["name"]).split()) < 2 or not a["task"]:
        return "It needs a name of two words or more, and what to do."
    if raw := str(args.get("at") or "").strip():
        m = re.fullmatch(r"([01]?\d|2[0-3]):([0-5]\d)", raw)
        if not m:
            return "Give the time as HH:MM, 24-hour."
        a["at"] = f"{int(m[1]):02}:{m[2]}"
    days = [d[:3] for d in re.findall(r"[a-z]+", str(args.get("days") or "").lower())]
    if any(d not in _DAYS for d in days):
        return "Give the days as mon,tue,wed,thu,fri,sat,sun."
    if 0 < len(set(days)) < 7:
        a["days"] = ",".join(d for d in _DAYS if d in days)
    if args.get("every_minutes") and not a["at"]:
        a["every"] = max(15, int(args["every_minutes"]))
    if looks_secret(a["task"]):
        return "I don't keep passwords, codes or keys in an automation."
    if len(_rows()) >= MOST:
        return f"There are {MOST} automations already; one has to go first."
    if bad := conscience.judge(a["task"], f"do this by itself {_when(a)}"):
        return conscience.refusal(bad)
    return {
        "confirm": f"New automation “{a['name']}”: {_when(a)}, I'll do this: {a['task']}. Say yes to keep it, or cancel.",
        "action": "create_automation",
        "args": a,
    }


def execute(action: str, args: dict[str, Any]) -> str:
    # A time that already passed today starts tomorrow.
    with _lock, _db() as con:
        con.execute(
            "INSERT OR REPLACE INTO automations VALUES (?,?,?,?,?,?)",
            (
                args["name"],
                args["task"],
                args["at"],
                args["days"],
                args["every"],
                time.time(),
            ),
        )
    return f"Done. “{args['name']}” is set. You can also say its name to run it now."


def due(a: dict[str, Any], now: datetime) -> bool:
    last = a["last"] or 0
    if a["every"]:
        return now.timestamp() - last >= a["every"] * 60
    if not a["at"] or (a["days"] and _DAYS[now.weekday()] not in a["days"].split(",")):
        return False
    hour, minute = map(int, a["at"].split(":"))
    start = now.replace(hour=hour, minute=minute, second=0, microsecond=0).timestamp()
    return start <= now.timestamp() < start + LATE_MIN * 60 and last < start


def do(a: dict[str, Any]) -> None:
    """One unattended run. What needs a yes waits for the user."""
    from ultron.server import ultron_brain

    with _lock, _db() as con:  # first, so a run that fails is not repeated every tick
        con.execute(
            "UPDATE automations SET last=? WHERE name=?", (time.time(), a["name"])
        )
    conv = f"auto:{a['name']}"
    try:
        text, waiting = ultron_brain.reply(
            conv, [{"role": "user", "content": a["task"]}]
        )
    except Exception as exc:
        logger.warning("Automation %s failed: %s", a["name"], type(exc).__name__)
        text, waiting = "It didn't work this time.", False
    if waiting:
        ultron_brain._DRAFTS.pop(conv, None)
        text = f"I stopped at a step that needs your yes. Say “run {a['name']}” to do it with me."
    push_event("automation", f"{a['name']}: {text}")


def _loop() -> None:
    while True:
        time.sleep(20)
        try:
            for a in _rows():
                if due(a, datetime.now()):
                    do(a)
        except Exception:
            logger.warning("Automations hit a problem", exc_info=True)


def start() -> None:
    threading.Thread(target=_loop, name="ultron-automations", daemon=True).start()
