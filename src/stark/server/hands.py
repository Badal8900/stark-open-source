# ruff: noqa: E501
"""The assistant's hands beyond mouse and keyboard: Windows commands and files.

Every command passes the conscience first. Ones that only look run at once; the rest
are said out loud and run after the owner's yes. Deleted files go to the Recycle Bin.
"""

from __future__ import annotations

import ctypes
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

from stark.server import assistant_tools as at
from stark.server import conscience
from stark.server.stark_safety import looks_secret, redact

TOOLS = [
    at._fn(
        "run_command",
        "Run one Windows PowerShell command for what no other tool can do (settings, network, "
        "disks, installs, bulk file work). 'why' = its purpose in plain words. Anything that "
        "changes something asks the user first.",
        {"command": at._S, "why": at._S},
        ["command", "why"],
    ),
    at._fn(
        "write_file",
        "Create a text file (note, list, letter, csv, code) in Desktop/Documents/Downloads. "
        "Never overwrites.",
        {"name": at._S, "text": at._S, "folder": at._S},
        ["name", "text"],
    ),
    at._fn(
        "manage_file",
        "Copy, rename or delete a file from the last find_files result, by its number. "
        "'to' = the folder for copy, the new name for rename. Delete asks first and uses the "
        "Recycle Bin.",
        {
            "number": at._I,
            "action": {"type": "string", "enum": ["copy", "rename", "delete"]},
            "to": at._S,
        },
        ["number", "action"],
    ),
]
NAMES = {t["function"]["name"] for t in TOOLS}


def _powershell(command: str) -> str:
    r = subprocess.run(
        [
            "powershell",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            f"[Console]::OutputEncoding=[Text.Encoding]::UTF8; {command}",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    out = redact((r.stdout or "").strip())
    if r.returncode:
        return f"That failed: {redact((r.stderr or out).strip())[:400]}"
    return out


def _free(path: Path) -> Path:
    """A name that isn't taken: "notes (2).txt"."""
    n, free = 2, path
    while free.exists():
        free = path.with_name(f"{path.stem} ({n}){path.suffix}")
        n += 1
    return free


def _name(raw: Any) -> str:
    """A plain file name: no folders, no characters Windows refuses."""
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", str(raw or "")).strip(" .")[:120]


def _folder(raw: Any, default: str = "") -> Path | None:
    want = str(raw or default).strip().lower()
    return next((at._HOME / f for f in at._FOLDERS if f.lower() == want), None)


def _recycle(path: Path) -> bool:
    class Op(ctypes.Structure):
        _fields_ = [
            ("hwnd", ctypes.c_void_p),
            ("func", ctypes.c_uint),
            ("src", ctypes.c_wchar_p),
            ("dst", ctypes.c_wchar_p),
            ("flags", ctypes.c_ushort),
            ("aborted", ctypes.c_int),
            ("map", ctypes.c_void_p),
            ("title", ctypes.c_wchar_p),
        ]

    # delete (3), into the bin (0x40), with no windows (0x10 | 0x4 | 0x400)
    op = Op(None, 3, f"{path}\0", None, 0x40 | 0x10 | 0x4 | 0x400, 0, None, None)
    return ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op)) == 0


def run(name: str, args: dict[str, Any], said: str) -> Any:
    if name == "run_command":
        command, why = (
            str(args.get("command", "")).strip(),
            str(args.get("why", "")).strip(),
        )
        if not command or len(command) > 1500:
            return "Give one short command."
        if bad := conscience.forbidden(f"{command}\n{why}"):
            return conscience.refusal(bad)
        if conscience.only_looks(command):
            return at._untrusted("this PC", _powershell(command)[:4000] or "(nothing)")
        if bad := conscience.unknown_step(command):
            return conscience.refusal(bad)
        if bad := conscience.judge(command, why):
            return conscience.refusal(bad)
        return {
            "confirm": f"To {(why[:1].lower() + why[1:160]).rstrip('.') or 'do that'}, I'd run this on your PC: {command}. Say yes to run it, or cancel.",
            "action": "run_command",
            "args": {"command": command},
        }

    if name == "write_file":
        if not at._asked(
            said,
            r"\b(write|save|create|make|note|draft|export|file|list|likh\w*|bana\w*)\b|लिख|बना|લખ|બનાવ",
        ):
            return "Only write a file when the user asks for one."
        file, text = _name(args.get("name")), str(args.get("text", ""))
        folder = _folder(args.get("folder"), "Documents")
        if not file or folder is None:
            return f"I need a name, and one of these folders: {', '.join(at._FOLDERS)}."
        if looks_secret(text):
            return "I don't write passwords, codes or keys into files."
        if Path(file).suffix.lower() in at._RISKY_EXT:
            if bad := conscience.judge(text, f"write the script {file}"):
                return conscience.refusal(bad)
        path = _free(folder / (file if Path(file).suffix else f"{file}.txt"))
        path.write_text(text[:200_000], encoding="utf-8")
        return f"Saved {path.name} in {folder.name}."

    try:
        n = int(args.get("number"))
        path = at._LAST_FILES[n - 1] if n > 0 else None
    except (TypeError, ValueError, IndexError):
        path = None
    if path is None or not path.exists():
        return "Use a number from the last find_files result (search first)."
    action = str(args.get("action", ""))
    if action == "copy":
        folder = _folder(args.get("to"))
        if folder is None:
            return f"I can copy into {', '.join(at._FOLDERS)}."
        dest = _free(folder / path.name)
        shutil.copy2(path, dest)
        return f"Copied it to {folder.name} as {dest.name}."
    if action == "rename":
        new = _name(args.get("to"))
        if not new:
            return "What should it be called?"
        # same kind of file: "report.txt" never quietly becomes "report.exe"
        dest = _free(path.with_name(new.removesuffix(path.suffix) + path.suffix))
        path.rename(dest)
        at._LAST_FILES[n - 1] = dest
        return f"Renamed it to {dest.name}."
    if action == "delete":
        return {
            "confirm": f"I'm about to put {path.name} in the Recycle Bin. Say yes to delete it, or cancel.",
            "action": "delete_file",
            "args": {"path": str(path)},
        }
    return "I can copy, rename or delete."


def execute(action: str, args: dict[str, Any]) -> str:
    """Run what the owner approved."""
    if action == "run_command":
        # checked again, right before
        if bad := conscience.forbidden(args["command"]) or conscience.unknown_step(
            args["command"]
        ):
            return f"I won't do that: {bad}."
        out = _powershell(args["command"])
        if not out:
            return "Done."
        return out[:400] if out.startswith("That failed") else f"Done. {out[:400]}"
    if action == "delete_file":
        path = Path(args["path"])
        if os.name == "nt" and _recycle(path):
            return f"{path.name} is in the Recycle Bin."
        return f"I couldn't delete {path.name}; it may be open in another app."
    return f"Unknown action {action}"
