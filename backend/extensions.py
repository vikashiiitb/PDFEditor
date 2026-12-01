"""Shared Flask extensions."""

from flask import request
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address

from backend.config import RATE_LIMIT_DEFAULT, RATE_LIMIT_ENABLED

limiter = Limiter(
    key_func=get_remote_address,
    default_limits=[RATE_LIMIT_DEFAULT],
    storage_uri="memory://",
    enabled=RATE_LIMIT_ENABLED,
)


@limiter.request_filter
def _skip_static() -> bool:
    return request.path.startswith("/static/") or request.path == "/healthz"
