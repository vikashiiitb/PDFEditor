"""Flask application factory."""

from __future__ import annotations

import logging
import threading
import time

from flask import Flask, g, jsonify, request
from werkzeug.exceptions import HTTPException
from werkzeug.middleware.proxy_fix import ProxyFix

from backend.config import (
    DATA_DIR,
    FRAME_ANCESTORS,
    MAX_UPLOAD_MB,
    RESOURCE_DIR,
    SESSION_TTL_MIN,
    TRUST_PROXY,
)
from backend.controllers.api_v1 import api_v1
from backend.controllers.compose_api import compose_api
from backend.controllers.ui import ui
from backend.extensions import limiter
from backend.services.compose_service import compose_service
from backend.services.session_store import (
    InvalidPdfError,
    SessionNotFoundError,
    session_store,
)

log = logging.getLogger(__name__)

# Allow only what the app uses: its own scripts/styles/images and blob: URLs for downloads.
CONTENT_SECURITY_POLICY = "; ".join(
    [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data: blob:",
        "font-src 'self'",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        f"frame-ancestors {FRAME_ANCESTORS}",
    ]
)

# PyMuPDF documents are not thread-safe, so API requests are handled one at a time.
# Static files are served outside this lock, so the UI stays responsive.
_api_lock = threading.RLock()
_LOCK_TIMEOUT_S = 90
_PURGE_EVERY_S = 60
_last_purge = 0.0


def _purge_if_due() -> None:
    global _last_purge
    now = time.monotonic()
    if now - _last_purge < _PURGE_EVERY_S:
        return
    _last_purge = now
    try:
        session_store.purge_expired()
        compose_service.purge_expired()
    except Exception:  # noqa: BLE001 - housekeeping must never break a request
        log.exception("Cleanup failed")


def create_app() -> Flask:
    app = Flask(
        __name__,
        template_folder=str(RESOURCE_DIR / "templates"),
        static_folder=str(RESOURCE_DIR / "static"),
    )
    app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD_MB * 1024 * 1024
    DATA_DIR.mkdir(parents=True, exist_ok=True)

    if TRUST_PROXY:
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=TRUST_PROXY, x_proto=TRUST_PROXY, x_host=TRUST_PROXY)

    limiter.init_app(app)
    app.register_blueprint(ui)
    app.register_blueprint(api_v1)
    app.register_blueprint(compose_api)

    _register_request_hooks(app)
    _register_error_handlers(app)
    _purge_if_due()
    return app


def _register_request_hooks(app: Flask) -> None:
    @app.before_request
    def _serialise_api_calls():
        if not request.path.startswith("/api/"):
            return None
        _purge_if_due()
        if not _api_lock.acquire(timeout=_LOCK_TIMEOUT_S):
            return jsonify({"error": "The server is busy. Try again in a moment."}), 503
        g.api_lock_held = True
        return None

    @app.teardown_request
    def _release_api_lock(_exc):
        if g.pop("api_lock_held", False):
            _api_lock.release()

    @app.after_request
    def _security_headers(response):
        headers = response.headers
        headers.setdefault("Content-Security-Policy", CONTENT_SECURITY_POLICY)
        headers.setdefault("X-Content-Type-Options", "nosniff")
        if FRAME_ANCESTORS == "'none'":
            headers.setdefault("X-Frame-Options", "DENY")
        headers.setdefault("Referrer-Policy", "no-referrer")
        headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        headers.setdefault("Cross-Origin-Resource-Policy", "same-origin")
        headers.setdefault(
            "Permissions-Policy",
            "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
        )
        if request.is_secure:
            headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        if request.path.startswith("/api/"):
            # Documents are private: never let a browser or proxy keep them.
            headers.setdefault("Cache-Control", "no-store")
        return response


def _register_error_handlers(app: Flask) -> None:
    def wants_json() -> bool:
        return request.path.startswith("/api/")

    def reply(message: str, status: int):
        if wants_json():
            return jsonify({"error": message}), status
        return message, status, {"Content-Type": "text/plain; charset=utf-8"}

    @app.errorhandler(SessionNotFoundError)
    def _session_gone(_exc):
        return reply("This session has expired. Upload the PDF again.", 404)

    @app.errorhandler(InvalidPdfError)
    def _invalid_pdf(exc):
        return reply(str(exc), 400)

    @app.errorhandler(HTTPException)
    def _http_error(exc: HTTPException):
        messages = {
            404: "Not found.",
            405: "Method not allowed.",
            413: f"That file is too large (limit {MAX_UPLOAD_MB} MB).",
            429: "Too many requests. Wait a minute and try again.",
        }
        return reply(messages.get(exc.code, exc.description or "Request failed."), exc.code or 500)

    @app.errorhandler(Exception)
    def _unexpected(exc: Exception):
        log.exception("Unhandled error on %s %s", request.method, request.path)
        return reply("Something went wrong. Please try again.", 500)

    @app.get("/healthz")
    @limiter.exempt
    def _health():
        return {"status": "ok", "idle_session_ttl_min": SESSION_TTL_MIN}
