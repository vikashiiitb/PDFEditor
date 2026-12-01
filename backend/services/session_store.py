"""In-memory editing sessions backed by temporary files on disk."""

from __future__ import annotations

import copy
import logging
import re
import threading
import time
import uuid

import fitz

from backend.config import (
    DATA_DIR,
    MAX_PDF_PAGES,
    MAX_SESSIONS,
    RENDER_SCALE,
    SESSION_TTL_MIN,
)
from backend.models.session import HistoryEntry, PdfSession

log = logging.getLogger(__name__)

SESSION_ID_RE = re.compile(r"^[0-9a-f]{32}$")
_SESSION_FILE_RE = re.compile(r"^[0-9a-f]{32}_")

_sessions: dict[str, PdfSession] = {}
_lock = threading.RLock()


class SessionNotFoundError(KeyError):
    pass


class InvalidPdfError(ValueError):
    """The uploaded file is not a usable PDF (maps to HTTP 400)."""


class SessionStore:
    """Manages PDF editing sessions and their temp files."""

    def create(self, file_bytes: bytes, filename: str) -> PdfSession:
        doc = self._open_pdf(file_bytes)
        self.purge_expired()

        session_id = uuid.uuid4().hex
        safe_name = re.sub(r"[^\w.\-]", "_", filename or "")[:80] or "document.pdf"
        file_path = DATA_DIR / f"{session_id}_{safe_name}"
        file_path.write_bytes(file_bytes)

        hidden: dict[int, list[dict]] = {}
        overlays: dict[int, list[dict]] = {}
        session = PdfSession(
            session_id=session_id,
            doc=doc,
            file_path=file_path,
            filename=safe_name,
            scale=RENDER_SCALE,
            hidden_spans=hidden,
            overlays=overlays,
            history=[
                HistoryEntry(
                    pdf_bytes=file_bytes,
                    hidden_spans=copy.deepcopy(hidden),
                    overlays=copy.deepcopy(overlays),
                )
            ],
            history_index=0,
            last_access=time.time(),
        )
        with _lock:
            while len(_sessions) >= MAX_SESSIONS:
                self._drop(min(_sessions.values(), key=lambda s: s.last_access).session_id)
            _sessions[session_id] = session
        return session

    @staticmethod
    def _open_pdf(file_bytes: bytes) -> fitz.Document:
        if b"%PDF-" not in file_bytes[:1024]:
            raise InvalidPdfError("That file is not a PDF.")
        try:
            doc = fitz.open(stream=file_bytes, filetype="pdf")
        except Exception as exc:  # noqa: BLE001 - PyMuPDF raises assorted error types
            raise InvalidPdfError("That PDF could not be read. It may be damaged.") from exc
        if doc.needs_pass:
            doc.close()
            raise InvalidPdfError("Password-protected PDFs are not supported.")
        if doc.page_count < 1:
            doc.close()
            raise InvalidPdfError("That PDF has no pages.")
        if doc.page_count > MAX_PDF_PAGES:
            doc.close()
            raise InvalidPdfError(f"That PDF has too many pages (limit {MAX_PDF_PAGES}).")
        return doc

    def get(self, session_id: str) -> PdfSession:
        with _lock:
            session = _sessions.get(session_id)
            if session is None:
                raise SessionNotFoundError("Session not found")
            session.last_access = time.time()
            return session

    def delete(self, session_id: str) -> None:
        with _lock:
            self._drop(session_id)

    def _drop(self, session_id: str) -> None:
        session = _sessions.pop(session_id, None)
        if session is None:
            return
        try:
            session.doc.close()
        finally:
            session.file_path.unlink(missing_ok=True)

    def purge_expired(self) -> int:
        """Delete idle sessions, and temp files left behind by a previous run."""
        cutoff = time.time() - SESSION_TTL_MIN * 60
        with _lock:
            stale = [sid for sid, s in _sessions.items() if s.last_access < cutoff]
            for sid in stale:
                self._drop(sid)
            live = {s.file_path for s in _sessions.values()}
            for path in DATA_DIR.iterdir():
                if (
                    path.is_file()
                    and _SESSION_FILE_RE.match(path.name)
                    and path not in live
                    and path.stat().st_mtime < cutoff
                ):
                    path.unlink(missing_ok=True)
        if stale:
            log.info("Purged %d idle session(s)", len(stale))
        return len(stale)


session_store = SessionStore()
