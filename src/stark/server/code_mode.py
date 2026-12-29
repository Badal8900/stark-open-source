"""Writing programs: the coding brain writes, Python checks it, VS Code opens it.

Everything lands in Documents/Stark code and nothing is run here: running it is
run_command's job, which reads the command back and waits for a yes.
"""

from __future__ import annotations

import ast
import json
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

from stark.server import conscience
from stark.server.assistant_tools import _S, _asked, _fn

_ENDS = {
    "python": "py",
    "py": "py",
    "javascript": "js",
    "js": "js",
    "typescript": "ts",
    "html": "html",
    "css": "css",
    "sql": "sql",
    "json": "json",
    "powershell": "ps1",
    "bash": "sh",
    "java": "java",
    "c": "c",
    "cpp": "cpp",
    "csharp": "cs",
    "php": "php",
}

TOOLS = [
    _fn(
        "build_program",
        "Write a program, script or web page as a real file on this PC and open it in VS "
        "Code. 'task' = everything it should do, in the user's words. It is not run.",
        {
            "name": {"type": "string", "description": "2-4 words"},
            "task": _S,
            "language": {
                "type": "string",
                "description": "python, html, javascript...",
            },
        },
        ["name", "task"],
    ),
]
NAMES = {t["function"]["name"] for t in TOOLS}


_THING = (
    r"(program|script|app|application|website|web ?site|web ?page|landing page|page"
    r"|calculator|game|tool|software|code)"
)
_ORDER = re.compile(
    r"^\W*((hey|ok|okay)\s+)?(stark\W+)?((please|can you|could you|bro)\s+)*"
    rf"((make|create|build|write|code|develop)( me| us)?( a| an| one| my)\b.{{0,60}}\b{_THING}\b"
    rf"|(mujhe |mere liye )?(ek|one) .{{0,40}}\b{_THING}\b.{{0,60}}\b(bana|likh)\w*)",
    re.I | re.S,
)


def asked(said: str) -> dict[str, str] | None:
    """What to build, when the user plainly orders a program: no brain has to choose it."""
    if not (m := _ORDER.search(said)) or re.search(
        r"\b(workflow|automation|reminder|skill)\b", m[0], re.I
    ):
        return None
    low = said.lower()
    language = next(
        (x for x in _ENDS if len(x) > 2 and re.search(rf"\b{x}\b", low)),
        "html"
        if re.search(
            r"\b(web ?site|web ?page|landing page|page|game|calculator)\b", low
        )
        else "python",
    )
    called = re.search(
        r"\b(?:call(?:ed)? it|named?|called)\s+([\w -]{2,40})", said, re.I
    )
    words = re.findall(r"[a-z0-9]{3,}", low)
    skip = {"make", "create", "build", "write", "code", "please", "stark", "can", "you",
            "could", "that", "the", "for", "with", "and", "which", "program", "mujhe",
            "banao", "bana", "ek", "bro", "develop", language}  # fmt: skip
    name = called[1] if called else " ".join([w for w in words if w not in skip][:4])
    return {"name": name.strip() or "program", "task": said, "language": language}


def folder() -> Path:
    from stark.server import hands

    return (hands._folder("Documents", "Documents") or Path.home()) / "Stark code"


def _wrong(code: str, end: str) -> str:
    """What stops this from being a working file, "" when nothing is found."""
    if not code.strip():
        return "there was no code"
    try:
        if end == "py":
            ast.parse(code)
        elif end == "json":
            json.loads(code)
    except (SyntaxError, ValueError) as exc:
        return str(exc)
    return ""


def _take_code(answer: str) -> str:
    blocks = re.findall(r"```[^\n]*\n(.*?)(?:```|\Z)", answer, re.S)
    return (max(blocks, key=len) if blocks else answer).strip() + "\n"


def _write(task: str, language: str, end: str) -> tuple[str, str]:
    """(code, what is wrong with it). One more try when the first doesn't parse."""
    from stark import brains
    from stark.first_run import has_model
    from stark.server import stark_brain as b

    model = brains.helper("code")
    if not model or not has_model(brains._names(b.LOCAL_URL), model):
        model = b.LOCAL_MODEL
    talk = [
        {
            "role": "system",
            "content": f"You write complete, working {language} files. Answer with one code "
            "block holding the whole file and nothing else. No placeholders. Use only what "
            "comes with the language unless asked otherwise.",
        },
        {"role": "user", "content": task},
    ]
    code = wrong = ""
    for _ in range(2):
        answer = "".join(b._ask_local(talk, None, model=model, most=1800, wait=110))
        code = _take_code(answer)
        if not (wrong := _wrong(code, end)):
            break
        talk += [
            {"role": "assistant", "content": answer},
            {
                "role": "user",
                "content": f"That fails: {wrong}. Send the whole file, fixed.",
            },
        ]
    return code, wrong


def run(name: str, args: dict[str, Any], said: str) -> Any:
    if not _asked(
        said,
        r"\b(code|program|script|app|website|web ?page|page|tool|game|calculator|bana\w*|build|"
        r"python|html|javascript|write|make|create|likh\w*)\b|बना|लिख",
    ):
        return "Only write a program when the user asks for one."
    task = str(args.get("task") or said).strip()[:2000]
    language = str(args.get("language") or "python").strip().lower()
    end = _ENDS.get(language)
    if not end:
        return f"I can't write {language} files. I know: {', '.join(sorted(_ENDS))}."
    base = re.sub(r"[^a-z0-9]+", "-", str(args.get("name", "")).lower()).strip("-")
    base = base[:50] or "program"
    if bad := conscience.judge(task, f"write the program {base}"):
        return conscience.refusal(bad)
    code, wrong = _write(task, language, end)
    if not code.strip():
        return "My coding brain gave no code. Ask again with a little more detail."
    # Nothing runs here, and run_command judges again before it does.
    if bad := conscience.forbidden(code):
        return conscience.refusal(bad)
    place = folder()
    place.mkdir(parents=True, exist_ok=True)
    from stark.server import hands

    path = hands._free(place / f"{base}.{end}")  # never over an older one
    path.write_text(code, encoding="utf-8")
    opened = _show(path)
    return (
        f"Done. I wrote {path.name}, {len(code.splitlines())} lines, in Documents, Stark code."
        + (" Opened in VS Code." if opened else "")
        + (f" Careful, it still has a mistake: {wrong}." if wrong else "")
        + " It has not been run or tested yet."
    )


def _show(path: Path) -> bool:
    if not (code := shutil.which("code")):
        return False
    try:
        subprocess.Popen(  # noqa: S603 - our own file, no shell text from anybody
            [code, str(path)],
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return True
    except OSError:
        return False


def execute(action: str, args: dict[str, Any]) -> str:  # nothing here waits for a yes
    return "Nothing to do."
