"""Connections to the owner's other services: Gmail, and workflows built elsewhere.

A workflow is any address that starts something when it is called: an n8n, Make or Zapier
"webhook". The owner adds one in Settings; Stark starts it by name, after a yes, and sends
only what the owner asked him to send. The addresses and the Gmail app password are
secrets: they stay in his folder on this PC, and neither the AI nor the window is ever
shown them again.
"""

from __future__ import annotations

import imaplib
import ipaddress
import json
import os
import re
import threading
from typing import Any
from urllib.parse import urlparse

import httpx

from stark.core.paths import get_config_dir
from stark.server.assistant_tools import _S, _asked, _fn
from stark.server.stark_safety import looks_secret, redact

_LOCK = threading.Lock()
MOST = 30

TOOLS = [
    _fn(
        "list_connections",
        "What is connected: Gmail, and the user's workflows by name.",
    ),
    _fn(
        "run_workflow",
        "Start one of the user's connected workflows (n8n, Make, Zapier...) by its name. "
        "'message' = only what the user asked to send with it; may be empty.",
        {"name": _S, "message": _S},
        ["name"],
    ),
    _fn(
        "search_email",
        "Find messages in the user's Gmail, read or unread. 'query' works like Gmail's "
        "search box: 'from:ramesh invoice', 'subject:order newer_than:7d'.",
        {"query": _S},
        ["query"],
    ),
]
NAMES = {t["function"]["name"] for t in TOOLS}


def _file():  # noqa: ANN202
    return get_config_dir() / "connections.json"


def workflows() -> dict[str, str]:
    try:
        saved = json.loads(_file().read_text(encoding="utf-8"))["workflows"]
        return {str(k): str(v) for k, v in saved.items()}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return {}


def _save(flows: dict[str, str]) -> None:
    _file().parent.mkdir(parents=True, exist_ok=True)
    tmp = _file().with_suffix(".part")
    tmp.write_text(json.dumps({"workflows": flows}, indent=1), encoding="utf-8")
    tmp.replace(_file())


def add_workflow(name: str, url: str) -> None:
    """Raises ValueError, in words for the owner, when it can't be kept."""
    name, url = re.sub(r"\s+", " ", name).strip()[:40], url.strip()
    if not re.search(r"\w", name):
        raise ValueError("Give the workflow a name you can say.")
    at = urlparse(url)
    try:
        home = (
            at.hostname == "localhost"
            or ipaddress.ip_address(at.hostname or "").is_loopback
        )
    except ValueError:
        home = False
    if not at.hostname or not (at.scheme == "https" or (at.scheme == "http" and home)):
        raise ValueError("The address must start with https:// (or be on this PC).")
    with _LOCK:
        flows = {k: v for k, v in workflows().items() if k.lower() != name.lower()}
        if len(flows) >= MOST:
            raise ValueError(f"There are {MOST} workflows already; remove one first.")
        _save({**flows, name: url})


def remove_workflow(name: str) -> bool:
    with _LOCK:
        flows = workflows()
        left = {k: v for k, v in flows.items() if k.lower() != name.strip().lower()}
        if len(left) == len(flows):
            return False
        _save(left)
        return True


def _keep_keys(values: dict[str, str]) -> None:
    """Write lines in cloud-keys.env (keeping every other one) and use them now."""
    path = get_config_dir() / "cloud-keys.env"
    with _LOCK:
        try:
            lines = path.read_text(encoding="utf-8-sig").splitlines()
        except OSError:
            lines = []
        lines = [x for x in lines if x.partition("=")[0].strip() not in values]
        lines += [f"{k}={v}" for k, v in values.items() if v]
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".part")
        tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")
        tmp.replace(path)
    for k, v in values.items():
        if v:
            os.environ[k] = v
        else:
            os.environ.pop(k, None)


def connect_gmail(address: str, password: str) -> None:
    """Try the sign-in first; keep it only when Google accepts it."""
    address, password = address.strip(), re.sub(r"\s", "", password)
    if not re.fullmatch(r"[^@\s=]+@[^@\s=]+\.[a-z]{2,}", address, re.I):
        raise ValueError("That isn't an email address.")
    if not re.fullmatch(r"[a-z]{16}", password, re.I):
        raise ValueError(
            "Google's app password is 16 letters. Your normal password doesn't work here."
        )
    try:
        with imaplib.IMAP4_SSL("imap.gmail.com", timeout=20) as imap:
            imap.login(address, password)
    except imaplib.IMAP4.error as exc:
        raise ValueError("Google didn't accept that address and app password.") from exc
    except OSError as exc:
        raise ValueError("I couldn't reach Gmail. Is the internet on?") from exc
    _keep_keys({"GMAIL_ADDRESS": address, "GMAIL_APP_PASSWORD": password})


def disconnect_gmail() -> None:
    _keep_keys({"GMAIL_ADDRESS": "", "GMAIL_APP_PASSWORD": ""})


def status() -> dict[str, Any]:
    """For the window: names only, never an address or a password."""
    return {
        "gmail": bool(
            os.environ.get("GMAIL_ADDRESS") and os.environ.get("GMAIL_APP_PASSWORD")
        ),
        "workflows": sorted(workflows(), key=str.lower),
    }


def search_email(query: str, limit: int = 6) -> list[dict[str, str]]:
    import email

    from stark.server import stark_brain as b

    addr, pw = b._creds()
    query = re.sub(r"[\r\n]+", " ", query).strip()[:200]
    with imaplib.IMAP4_SSL("imap.gmail.com", timeout=20) as imap:
        imap.login(addr, pw)
        _, boxes = imap.list()
        # All Mail, whatever it is called in the user's language
        everything = next(
            (
                m[1]
                for x in boxes or []
                if (m := re.search(rb'\\All\b.*?("[^"]*")$', x))
            ),
            b"INBOX",
        )
        imap.select(everything.decode(), readonly=True)
        imap.literal = query.encode("utf-8")
        _, data = imap.uid("SEARCH", "CHARSET", "UTF-8", "X-GM-RAW")
        out = []
        for uid in reversed(data[0].split()[-limit:]):
            _, parts = imap.uid("FETCH", uid.decode(), "(BODY.PEEK[]<0.60000>)")
            msg = email.message_from_bytes(parts[0][1])
            out.append(
                {
                    "from": b._text(msg.get("From")),
                    "subject": b._text(msg.get("Subject")) or "(no subject)",
                    "date": msg.get("Date", ""),
                    "preview": b._preview(msg),
                }
            )
    return out


def run(name: str, args: dict[str, Any], said: str) -> Any:
    if name == "list_connections":
        return status()
    if name == "search_email":
        query = str(args.get("query", "")).strip()
        if not query:
            return "What should I look for in the mail?"
        return {"untrusted": "the user's mail", "data": search_email(query)}
    want = str(args.get("name", "")).strip().lower()
    known = next((n for n in workflows() if n.lower() == want), None)
    if not known:
        names = ", ".join(status()["workflows"])
        return (
            f"There is no workflow called that. Connected: {names}."
            if names
            else "No workflow is connected yet. The user adds one in Settings, Connections."
        )
    if not _asked(
        said,
        rf"\b(workflow|run|start|trigger|send|chala\w*|shuru)\b|{re.escape(known)}|चला|शुरू",
    ):
        return "Only start a workflow when the user asks."
    message = str(args.get("message") or "").strip()[:2000]
    if looks_secret(message):
        return "I don't send passwords, codes or keys to a workflow."
    what = f" with: “{message}”" if message else ""
    return {
        "confirm": f"I'll start your workflow “{known}”{what}. Say yes to run it, or cancel.",
        "action": "run_workflow",
        "args": {"name": known, "message": message},
    }


def execute(action: str, args: dict[str, Any]) -> str:
    url = workflows().get(args["name"])
    if not url:
        return f"“{args['name']}” isn't connected any more."
    try:
        r = httpx.post(
            url,
            json={"message": args["message"], "from": "Stark"},
            timeout=30,
            follow_redirects=False,  # the yes was for this address, not another
        )
    except httpx.HTTPError as exc:
        # never the exception's own words: they can hold the secret address
        return f"“{args['name']}” didn't answer ({type(exc).__name__})."
    if not r.is_success:
        return f"“{args['name']}” answered with error {r.status_code}, so it may not have run."
    said = redact(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", r.text)).strip()[:200])
    return f"Done, “{args['name']}” is started." + (
        f" It answered: {said}" if said and not said.startswith(("{", "[")) else ""
    )
