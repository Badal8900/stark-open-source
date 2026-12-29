"""Data source connectors for Deep Research."""

from stark.connectors._stubs import (
    Attachment,
    BaseConnector,
    Document,
    SyncStatus,
)
from stark.connectors.store import KnowledgeStore

__all__ = ["Attachment", "BaseConnector", "Document", "KnowledgeStore", "SyncStatus"]

# Auto-register built-in connectors
import stark.connectors.obsidian  # noqa: F401

try:
    import stark.connectors.gmail  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.gmail_imap  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.gdrive  # noqa: F401
except ImportError:
    pass  # httpx may not be installed

try:
    import stark.connectors.notion  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.granola  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.gcontacts  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.imessage  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.apple_notes  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.apple_music  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.apple_contacts  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.apple_calendar  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.slack_connector  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.outlook  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.imap  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.gcalendar  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.dropbox  # noqa: F401
except ImportError:
    pass  # httpx may not be installed

try:
    import stark.connectors.whatsapp  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.oura  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.apple_health  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.strava  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.spotify  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.google_tasks  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.weather  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.github_notifications  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.hackernews  # noqa: F401
except ImportError:
    pass

try:
    import stark.connectors.news_rss  # noqa: F401
except ImportError:
    pass
