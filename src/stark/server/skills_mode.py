"""Skills: written guides for doing a kind of work well, in the open SKILL.md form.

A skill is a folder with a SKILL.md: a name, a line on when to use it, then the steps.
Stark reads the ones the owner already has for Claude (~/.claude/skills) where they are,
and keeps the ones he is taught in his own folder. Only the text is used: he never runs a
script that comes with a skill, and every tool a step needs still asks as usual.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any

from stark.core.paths import get_config_dir
from stark.server.assistant_tools import _S, _asked, _fn
from stark.server.stark_safety import looks_secret

MOST_TEXT = 5000  # a small brain reads slowly, and must keep room for the talk
_WORDS = re.compile(r"[^\W_]{3,}")
_PLAIN = frozenset(
    "the and for with from that this use when user wants asks what how any your you into "
    "make write create skill please stark help can want need about our new".split()
)

TOOLS = [
    _fn("list_skills", "List the skills (guides for a kind of work) you have."),
    _fn(
        "use_skill",
        "Read one of your skills before doing the work it covers, then follow it.",
        {"name": _S},
        ["name"],
    ),
    _fn(
        "learn_skill",
        "Keep a way of working as a skill, when the user teaches you one or asks you to "
        "remember how to do something. 'steps' = the full how-to in plain words.",
        {"name": _S, "when": _S, "steps": _S},
        ["name", "when", "steps"],
    ),
]
NAMES = {t["function"]["name"] for t in TOOLS}


def _own() -> Path:
    return get_config_dir() / "skills"


def _folders() -> list[Path]:
    more = os.environ.get("STARK_SKILLS", str(Path.home() / ".claude" / "skills"))
    return [_own(), *(Path(p).expanduser() for p in more.split(os.pathsep) if p)]


def _read(file: Path) -> dict[str, str] | None:
    try:
        text = file.read_text(encoding="utf-8-sig")[:60_000]
    except (OSError, UnicodeDecodeError):
        return None
    name, about = file.parent.name, ""
    if m := re.match(r"---\s*\n(.*?)\n---\s*\n?", text, re.S):
        head, text = m[1], text[m.end() :]
        if got := re.search(r"^description:[ \t]*(.*(?:\n[ \t]+.*)*)", head, re.M):
            about = re.sub(r"\s+", " ", got[1]).strip(" >|\"'")
    return {"name": name, "when": about, "steps": text.strip()}


def skills() -> list[dict[str, str]]:
    found: dict[str, dict[str, str]] = {}
    for folder in _folders():
        for file in sorted(folder.glob("*/SKILL.md"))[:200]:
            if (s := _read(file)) and s["name"] not in found:
                found[s["name"]] = s
    return list(found.values())


def _stems(text: str) -> set[str]:
    return {w[:5] for w in (x.lower() for x in _WORDS.findall(text)) if w not in _PLAIN}


def find(name: str) -> dict[str, str] | None:
    want = _stems(name.replace("-", " "))
    have = skills()
    return next(
        (s for s in have if s["name"].lower() == name.strip().lower()),
        next((s for s in have if want and want == _stems(s["name"])), None),
    )


def for_request(said: str) -> dict[str, str] | None:
    """The skill a request is plainly about: every word of its name was said."""
    words = _stems(said)
    fits = [
        (len(n), s)
        for s in skills()
        if len(n := _stems(s["name"].replace("-", " "))) >= 2 and n <= words
    ]
    return max(fits, key=lambda f: f[0])[1] if fits else None


# A line about another file (references/x.md, scripts/y.py) or a slash command: he has
# only this text, and a small brain stops to look for them.
_ELSEWHERE = re.compile(
    r"[\w./-]+\.(md|py|js|mjs|json|ya?ml|sh|txt|csv)\b|\breferences?/|\bscripts?/|(^|\s)/[a-z][\w-]+",
    re.I,
)


def guide(s: dict[str, str]) -> str:
    text = "\n".join(x for x in s["steps"].splitlines() if not _ELSEWHERE.search(x))
    if len(text) > MOST_TEXT:
        text = text[:MOST_TEXT].rsplit("\n", 1)[0] + "\n(the rest is left out)"
    return f"Skill “{s['name']}”:\n{text}"


def run(name: str, args: dict[str, Any], said: str) -> Any:
    if name == "list_skills":
        return {
            "skills": [{"name": s["name"], "for": s["when"][:140]} for s in skills()]
        }
    if name == "use_skill":
        s = find(str(args.get("name", "")))
        return guide(s) if s else "I have no skill with that name. Try list_skills."
    if not _asked(
        said,
        r"\b(skill|learn|teach|remember|how (to|i|we)|next time|always|seekh\w*|sikh\w*|yaad)\b|सीख|याद",
    ):
        return "Only keep a skill when the user teaches one."
    folder = re.sub(r"[^a-z0-9]+", "-", str(args.get("name", "")).lower()).strip("-")
    when = re.sub(r"\s+", " ", str(args.get("when", ""))).strip()[:300]
    steps = str(args.get("steps", "")).strip()[:MOST_TEXT]
    if not folder or len(steps) < 20:
        return "A skill needs a name and the steps."
    if looks_secret(f"{when} {steps}"):
        return "I don't keep passwords, codes or keys in a skill."
    file = _own() / folder[:60] / "SKILL.md"
    if file.exists():
        return {
            "confirm": f"I already have a skill called {folder}. Say yes to replace it, or cancel.",
            "action": "learn_skill",
            "args": {"folder": folder[:60], "when": when, "steps": steps},
        }
    return execute("learn_skill", {"folder": folder[:60], "when": when, "steps": steps})


def execute(action: str, args: dict[str, Any]) -> str:
    file = _own() / args["folder"] / "SKILL.md"
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(
        f"---\nname: {args['folder']}\ndescription: {args['when']}\n---\n\n{args['steps']}\n",
        encoding="utf-8",
    )
    return f"Learned. I'll use the skill {args['folder']} when you ask for that."
