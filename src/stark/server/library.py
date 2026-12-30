# ruff: noqa: E501
"""The assistant's memory as folders the owner can open, read and correct.

memory/me/*.md            who the owner is, one fact per "- " line. These files ARE the memory:
                          edit one and the next answer uses it.
memory/talks/learned.md   a readable copy of what was picked up from talks
memory/studied/<subject>/ a readable copy of what was studied, sorted by subject
"""

from __future__ import annotations

import re
import time
from pathlib import Path

from stark.server import stark_safety

ALWAYS = ("about", "how-to-answer")  # sent with every question; the rest when it fits
_ALL_ABOUT_ME = re.compile(
    r"\b(who am i|about me|know me|know about me|my (profile|skills?|interests?|work|job|ideas?|projects?)|mere baare|mere bare)\b|मेरे बारे|મારા વિશે",
    re.I,
)
COURSES = {
    "finance": (
        "personal finance basics",
        "small business bookkeeping",
        "cash flow management",
        "reading financial statements",
        "gst and income tax basics india",
        "index funds and mutual funds",
        "stock market basics",
        "pricing and profit margins",
        "business valuation basics",
        "risk and diversification",
    ),
    "marketing": (
        "marketing fundamentals",
        "copywriting principles",
        "search engine optimization",
        "social media marketing",
        "customer segmentation",
        "brand positioning",
        "email marketing",
        "conversion rate optimization",
        "marketing analytics",
        "growth loops and referrals",
    ),
    "tech": (
        "large language model agents",
        "laravel application security",
        "react performance",
        "node.js deployment",
        "linux web server administration",
        "database indexing",
        "workflow automation",
        "computer security basics",
        "python programming",
        "computer networks",
    ),
    "business": (
        "negotiation techniques",
        "project management",
        "startup idea validation",
        "subscription business models",
        "client proposals for freelancers",
        "gamification and user retention",
        "sales fundamentals",
        "unit economics",
    ),
    "general": (
        "clear explanation and teaching",
        "logic and reasoning",
        "statistics and probability",
        "spreadsheet formulas",
        "human memory and learning",
        "speech recognition",
        "machine translation indian languages",
        "nutrition and cooking",
        "electrical safety at home",
        "hindi grammar",
        "indian history",
    ),
}
_WORDS = (
    (
        "finance",
        r"financ|money|tax|gst|invest|stock|fund|bank|budget|account|bookkeep|price|valuation|profit|nifty|econom",
    ),
    (
        "marketing",
        r"market|brand|seo|search engine|advert|\bads?\b|copywrit|social media|customer|audience|campaign|content",
    ),
    (
        "tech",
        r"program|code|software|web|server|laravel|react|node|python|php|\bai\b|agent|model|comput|data|security|automat|network|cloud|speech",
    ),
    (
        "business",
        r"business|startup|company|sales|client|negotiat|project|product|revenue|freelanc|manage",
    ),
)


def subject(topic: str) -> str:
    low = topic.lower()
    for name, topics in COURSES.items():
        if low in topics:
            return name
    return next((name for name, words in _WORDS if re.search(words, low)), "general")


def curriculum() -> tuple[str, ...]:
    """A topic from each subject in turn, so none has to wait for another."""
    longest = max(len(t) for t in COURSES.values())
    return tuple(t[i] for i in range(longest) for t in COURSES.values() if i < len(t))


def root() -> Path:
    return Path(stark_safety.DB_PATH).parent / "memory"


def _read(path: Path) -> str:
    raw = path.read_bytes()
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:  # saved by an older editor
        return raw.decode("cp1252", errors="replace")


def _lines(path: Path) -> list[str]:
    try:
        text = _read(path)
    except OSError:
        return []
    found = [
        x.strip()[2:].strip()[:300]
        for x in text.splitlines()
        if x.strip().startswith("- ")
    ]
    return [x for x in found if x and not stark_safety.looks_secret(x)]


def me() -> dict[str, list[str]]:
    """Everything the owner's own files say, by file name."""
    return {p.stem: _lines(p) for p in sorted((root() / "me").glob("*.md"))}


def facts() -> list[str]:
    return [line for lines in me().values() for line in lines]


def for_question(said: str) -> list[str]:
    """The lines worth sending with this question: who the owner is, and what fits."""
    from stark.server.learning_mode import _keys

    want, everything, out, extra = _keys(said), bool(_ALL_ABOUT_ME.search(said)), [], []
    for name, lines in me().items():
        if name in ALWAYS:
            out += lines
        elif everything or want & _keys(name):
            extra += lines
        else:
            extra += [x for x in lines if want & _keys(x)]
    return out[:20] + extra[: 40 if everything else 12]


_EVERYWHERE = set("the user badal he his him is and i me my a an to of for in on".split())


def forget(words: str) -> int:
    """Remove the owner's lines that name these words (whole words only)."""
    n, find = 0, re.compile(rf"(?<!\w){re.escape(words.strip())}(?!\w)", re.I)
    # "forget the user" must not empty every file: nearly each line has these words
    if not set(re.findall(r"\w+", words.lower())) - _EVERYWHERE:
        return 0
    for path in (root() / "me").glob("*.md"):
        old = _read(path).splitlines()
        new = [x for x in old if not (x.strip().startswith("- ") and find.search(x))]
        if len(new) != len(old):
            n += len(old) - len(new)
            path.write_text("\n".join(new) + "\n", encoding="utf-8")
    return n


def _slug(topic: str) -> str:
    return re.sub(r"[^\w]+", "-", topic.lower()).strip("-")[:70] or "topic"


def mirror() -> None:
    """Write the readable copies again; the database stays the original of these."""
    from stark.server import learning_mode as lm

    with lm._lock, lm._db() as con:
        picked = con.execute("SELECT fact, ts FROM learned ORDER BY id").fetchall()
        told = con.execute("SELECT fact, ts FROM memory ORDER BY id").fetchall()
        studied = con.execute(
            "SELECT topic, notes, sources, ts, daily FROM studied WHERE notes!=''"
        ).fetchall()
    talks = root() / "talks"
    talks.mkdir(parents=True, exist_ok=True)
    for name, title, rows in (
        ("learned", "Picked up from talks", picked),
        ("remembered", "You asked me to remember", told),
    ):
        body = "".join(
            f"- {f} ({time.strftime('%d %b %Y', time.localtime(t))})\n" for f, t in rows
        )
        (talks / f"{name}.md").write_text(f"# {title}\n\n{body}", encoding="utf-8")
    keep = set()
    for topic, notes, sources, ts, daily in studied:
        path = root() / "studied" / subject(topic) / f"{_slug(topic)}.md"
        path.parent.mkdir(parents=True, exist_ok=True)
        often = " Refreshed every day." if daily else ""
        path.write_text(
            f"# {topic}\n\nStudied {time.strftime('%d %B %Y', time.localtime(ts))} from {sources}.{often}\n\n{notes}\n",
            encoding="utf-8",
        )
        keep.add(path)
    for path in (root() / "studied").glob("*/*.md"):
        # only his own copies: a file the owner put there stays
        if path not in keep and re.match(r"# .*\n\nStudied \d", _read(path).replace("\r", "")):
            path.unlink()
