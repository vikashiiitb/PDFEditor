"""Application configuration — every setting can be overridden with an environment variable."""

import os
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

# In a frozen .app the code lives in a read-only bundle, so templates/static are
# read from the unpacked bundle and sessions are written to Application Support.
FROZEN = getattr(sys, "frozen", False)
RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", BASE_DIR)) if FROZEN else BASE_DIR


def _default_data_dir() -> Path:
    if FROZEN:
        return Path.home() / "Library" / "Application Support" / "PDF Text Editor" / "data"
    return BASE_DIR / "data"


def _int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


def _flag(name: str, default: bool = False) -> bool:
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


# Where uploaded files are kept while a session is open (temporary; purged automatically).
DATA_DIR = Path(os.environ.get("DATA_DIR") or _default_data_dir())
DATA_DIR.mkdir(parents=True, exist_ok=True)

PORT = _int("PORT", 5001)
DEBUG = _flag("FLASK_DEBUG")  # never enable on a public server

# ── Limits ────────────────────────────────────────────────────────────────
RENDER_SCALE = float(os.environ.get("RENDER_SCALE", "2.5"))
MAX_UPLOAD_MB = _int("MAX_UPLOAD_MB", 25)
MAX_PDF_PAGES = _int("MAX_PDF_PAGES", 150)
MAX_HISTORY = _int("MAX_HISTORY", 30)  # undo steps per session
MAX_HISTORY_MB = _int("MAX_HISTORY_MB", 96)  # memory budget for undo steps per session
MAX_SESSIONS = _int("MAX_SESSIONS", 25)

# ── Retention ─────────────────────────────────────────────────────────────
SESSION_TTL_MIN = _int("SESSION_TTL_MIN", 60)  # idle time before an editor session is deleted
ASSET_TTL_HOURS = _int("ASSET_TTL_HOURS", 24)  # idle time before a compose upload is deleted
MAX_ASSETS = _int("MAX_ASSETS", 400)

# ── Network / security ────────────────────────────────────────────────────
# Set to the number of reverse proxies in front of the app (Render, Hugging Face, Cloud Run: 1)
# so rate limiting sees the real client address. Leave 0 when not behind a proxy.
TRUST_PROXY = _int("TRUST_PROXY", 0)
RATE_LIMIT_DEFAULT = os.environ.get("RATE_LIMIT_DEFAULT", "600 per minute")
RATE_LIMIT_UPLOAD = os.environ.get("RATE_LIMIT_UPLOAD", "30 per minute")
RATE_LIMIT_HEAVY = os.environ.get("RATE_LIMIT_HEAVY", "40 per minute")
RATE_LIMIT_ENABLED = _flag("RATE_LIMIT_ENABLED", True)
# Who may embed the app in a frame. Keep 'none' unless the host embeds it (Hugging Face Spaces
# shows apps inside huggingface.co — set FRAME_ANCESTORS="https://huggingface.co" there).
FRAME_ANCESTORS = os.environ.get("FRAME_ANCESTORS", "'none'")
