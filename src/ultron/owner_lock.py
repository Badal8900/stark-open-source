"""Owner lock: a local secret that marks this Ultron as its owner's.

Open Ultron is open source, so anyone can fork the code. The lock is a random
key kept in ~/.openjarvis/owner.key, never in the repo. When the lock is on,
the owner-only actions (changing Ultron, restarting it) need a request that
carries this key, so a fork -- which has the code but not the key -- cannot act
as the owner or pass itself off as this instance. The owner turns it on or off
from Settings; off, Ultron runs open for anyone, like plain open source.

Stark locks himself to his owner as soon as he knows the owner's voice (auto_enable),
and then takes orders from nobody else: a request without the key can't make him act,
change a setting or turn the lock off. Lost the key in a window? Open it from the tray
icon, which hands it over. ponytail: a program running under the owner's own Windows
account can read the key file; keeping those out is Windows' job.
"""

from __future__ import annotations

import secrets
from contextvars import ContextVar
from pathlib import Path

from ultron.core.paths import get_config_dir

KEY = get_config_dir() / "owner.key"
# Tools/actions gated when the lock is on. Keep this list tight: only the ones
# that change or control Ultron itself, never everyday answers.
OWNER_ONLY = {"self_dev", "restart"}
# Set per request from the X-Ultron-Owner header (see _check); read by allowed().
owner_ok: ContextVar[bool] = ContextVar("owner_ok", default=False)


REFUSAL = "I only take orders from my owner."


def _off() -> Path:
    return KEY.with_name("owner.off")  # the owner chose to run open


def auto_enable(knows_owner: bool) -> bool:
    """At start: lock to the owner once their voice is known, unless they said no."""
    if knows_owner and not locked() and not _off().exists():
        enable()
    return locked()


def stranger() -> bool:
    """The lock is on and this request didn't prove it is the owner's."""
    return locked() and not owner_ok.get()


def headers() -> dict[str, str]:
    """For the owner's own desktop app, once it has recognised the owner."""
    return {"X-Ultron-Owner": enable()} if locked() else {}


def locked() -> bool:
    return KEY.exists()


def enable() -> str:
    """Turn the lock on (idempotent); return the key for this window to keep."""
    if not KEY.exists():
        KEY.parent.mkdir(parents=True, exist_ok=True)
        KEY.write_text(secrets.token_hex(32), encoding="utf-8")
    _off().unlink(missing_ok=True)
    return KEY.read_text(encoding="utf-8").strip()


def disable() -> None:
    KEY.unlink(missing_ok=True)
    _off().parent.mkdir(parents=True, exist_ok=True)
    _off().touch()


def name() -> str:
    """The owner's name, kept only on this PC (~/.openjarvis/owner.name)."""
    try:
        return KEY.with_name("owner.name").read_text(encoding="utf-8").strip()[:40]
    except OSError:
        return ""


def verify(token: str | None) -> bool:
    if not token or not KEY.exists():
        return False
    return secrets.compare_digest(
        token.strip(), KEY.read_text(encoding="utf-8").strip()
    )


def allowed(name: str) -> bool:
    """May this action run? Open actions always; owner-only ones need the key
    when the lock is on."""
    return name not in OWNER_ONLY or not locked() or owner_ok.get()
