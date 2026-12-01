"""PDF text editing — whiteout overlay only (never apply_redactions on forms/tables)."""

from __future__ import annotations

import base64
import copy
import io
from typing import Any

import fitz

from backend.config import MAX_HISTORY, MAX_HISTORY_MB
from backend.models.session import HistoryEntry, PdfSession
from backend.services.session_store import SessionNotFoundError, session_store
from backend.utils.pdf_helpers import (
    hex_to_rgb,
    map_pdf_font,
    normalize_font,
    safe_filename_stem,
    srgb_to_hex,
)


class PdfTextService:
    """Core PDF text operations."""

    EDITABLE_METADATA = ("title", "author", "subject", "keywords")
    READONLY_METADATA = ("creator", "producer", "creationDate", "modDate", "format", "encryption")

    def _history_meta(self, session: PdfSession) -> dict[str, bool]:
        return {
            "can_undo": session.history_index > 0,
            "can_redo": session.history_index < len(session.history) - 1,
        }

    def _snapshot_doc(self, session: PdfSession) -> bytes:
        buffer = io.BytesIO()
        session.doc.save(buffer, garbage=3, deflate=True)
        return buffer.getvalue()

    def _restore_snapshot(self, session: PdfSession, index: int) -> None:
        entry = session.history[index]
        session.doc.close()
        session.file_path.write_bytes(entry.pdf_bytes)
        session.doc = fitz.open(stream=entry.pdf_bytes, filetype="pdf")
        session.hidden_spans = copy.deepcopy(entry.hidden_spans)
        session.overlays = copy.deepcopy(entry.overlays)

    def _commit_state(self, session: PdfSession) -> None:
        snapshot = self._snapshot_doc(session)
        session.doc.close()
        session.file_path.write_bytes(snapshot)
        session.doc = fitz.open(stream=snapshot, filetype="pdf")

        entry = HistoryEntry(
            pdf_bytes=snapshot,
            hidden_spans=copy.deepcopy(session.hidden_spans),
            overlays=copy.deepcopy(session.overlays),
        )
        session.history = session.history[: session.history_index + 1]
        session.history.append(entry)
        session.history_index = len(session.history) - 1

        # Keep undo history within both a step count and a memory budget.
        budget = MAX_HISTORY_MB * 1024 * 1024
        trim = max(0, len(session.history) - MAX_HISTORY)
        while (
            len(session.history) - trim > 2
            and sum(len(h.pdf_bytes) for h in session.history[trim:]) > budget
        ):
            trim += 1
        if trim:
            session.history = session.history[trim:]
            session.history_index -= trim

    def _save_and_reload(self, session: PdfSession) -> None:
        self._commit_state(session)

    def undo(self, session_id: str) -> dict[str, Any]:
        session = session_store.get(session_id)
        if session.history_index <= 0:
            raise ValueError("Nothing to undo")
        session.history_index -= 1
        self._restore_snapshot(session, session.history_index)
        return {"page_count": session.doc.page_count, **self._history_meta(session)}

    def redo(self, session_id: str) -> dict[str, Any]:
        session = session_store.get(session_id)
        if session.history_index >= len(session.history) - 1:
            raise ValueError("Nothing to redo")
        session.history_index += 1
        self._restore_snapshot(session, session.history_index)
        return {"page_count": session.doc.page_count, **self._history_meta(session)}

    def _next_overlay_id(self, session: PdfSession) -> str:
        session._overlay_counter += 1
        return f"ov-{session._overlay_counter}"

    def _mark_hidden(self, session: PdfSession, page_index: int, bbox: list[float], text: str) -> None:
        session.hidden_spans.setdefault(page_index, []).append(
            {"bbox": list(bbox), "text": text}
        )

    def _bbox_overlap(self, a: list[float], b: list[float]) -> float:
        inter = fitz.Rect(a) & fitz.Rect(b)
        if inter.is_empty:
            return 0.0
        area_a = fitz.Rect(a).width * fitz.Rect(a).height
        return (inter.width * inter.height) / area_a if area_a > 0 else 0.0

    def _is_native_hidden(
        self, bbox: list[float], text: str, hidden: list[dict[str, Any]]
    ) -> bool:
        for entry in hidden:
            if entry.get("text") != text:
                continue
            if self._bbox_overlap(bbox, entry["bbox"]) > 0.45:
                return True
        return False

    def _overlaps_overlay(self, bbox: list[float], overlays: list[dict[str, Any]]) -> bool:
        for ov in overlays:
            if self._bbox_overlap(bbox, ov["pdf_bbox"]) > 0.45:
                return True
        return False

    def _cover_bbox(self, page: fitz.Page, bbox: list[float]) -> None:
        source = fitz.Rect(bbox)
        fill = self._sample_background_at(page, source)
        rect = fitz.Rect(bbox)
        pad = 0.25
        rect.x0 = max(0, rect.x0 - pad)
        rect.y0 = max(0, rect.y0 - pad)
        rect.x1 = min(page.rect.x1, rect.x1 + pad)
        rect.y1 = min(page.rect.y1, rect.y1 + pad)
        page.draw_rect(rect, color=fill, fill=fill, width=0, overlay=True)

    def _sample_background_at(self, page: fitz.Page, rect: fitz.Rect) -> tuple[float, float, float]:
        """Sample the PDF background near a text rect (before covering it)."""
        page_rect = page.rect
        mat = fitz.Matrix(4, 4)
        samples: list[tuple[float, float, float]] = []

        probe_points = [
            (rect.x0 - 1.5, rect.y0 - 1.5),
            (rect.x1 + 1.5, rect.y0 - 1.5),
            (rect.x0 - 1.5, rect.y1 + 1.5),
            (rect.x1 + 1.5, rect.y1 + 1.5),
            (rect.x0 + (rect.x1 - rect.x0) * 0.5, rect.y0 - 2),
        ]

        for px, py in probe_points:
            px = max(page_rect.x0 + 0.5, min(px, page_rect.x1 - 0.5))
            py = max(page_rect.y0 + 0.5, min(py, page_rect.y1 - 0.5))
            clip = fitz.Rect(px - 0.25, py - 0.25, px + 0.25, py + 0.25)
            pix = page.get_pixmap(matrix=mat, clip=clip, alpha=False)
            if not pix.samples:
                continue
            samples.append(tuple(channel / 255.0 for channel in pix.samples[:3]))

        if not samples:
            return (1.0, 1.0, 1.0)

        def luminance(color: tuple[float, float, float]) -> float:
            return 0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2]

        return max(samples, key=luminance)

    def _text_width(self, text: str, font_family: str, font_size: float) -> float:
        """Exact rendered width of text in PDF points (falls back to estimate)."""
        try:
            return fitz.get_text_length(
                text, fontname=normalize_font(font_family), fontsize=font_size
            )
        except Exception:
            return len(text) * font_size * 0.6

    def _span_cover_bbox(self, span: dict[str, Any]) -> list[float]:
        """Cover area for a span's whiteout.

        Native (original) spans have an accurate bbox from PyMuPDF, so we cover
        that tightly to avoid bleeding into neighbours. Overlay (added/edited)
        spans can carry a stale bbox, so we measure the exact text width from the
        insertion origin to ensure the whole glyph run is erased.
        """
        x0, y0, x1, y1 = span["pdf_bbox"]
        font_size = span["font_size"]
        ox, oy = self._insert_point(span)

        if span.get("original"):
            cover_x0 = x0
            cover_x1 = x1
        else:
            text_width = self._text_width(span.get("text", ""), span["font_family"], font_size)
            cover_x0 = min(x0, ox)
            cover_x1 = max(x1, ox + text_width) + 2

        top = min(y0, oy - font_size * 0.9)
        bottom = max(y1, oy + font_size * 0.3)
        return [cover_x0, top, cover_x1, bottom]

    def _cover_span(self, page: fitz.Page, span: dict[str, Any]) -> None:
        self._cover_bbox(page, self._span_cover_bbox(span))

    def _insert_point(self, span: dict[str, Any]) -> tuple[float, float]:
        if "pdf_origin" in span:
            return (span["pdf_origin"][0], span["pdf_origin"][1])
        bbox = span["pdf_bbox"]
        return (bbox[0], bbox[3] - 0.5)

    def _pdf_point_from_pixels(
        self, x: float, y: float, font_size: float, scale: float
    ) -> tuple[float, float]:
        return (x / scale, y / scale + font_size * 0.85)

    def _overlay_to_span(self, ov: dict[str, Any], page_index: int, scale: float) -> dict[str, Any]:
        x0, y0, x1, y1 = ov["pdf_bbox"]
        return {
            "id": ov["id"],
            "text": ov["text"],
            "x": x0 * scale,
            "y": y0 * scale,
            "width": (x1 - x0) * scale,
            "height": max((y1 - y0) * scale, ov["font_size"] * scale * 1.1),
            "font_size": ov["font_size"],
            "font_family": ov["font_family"],
            "color": ov["color"],
            "pdf_bbox": ov["pdf_bbox"],
            "pdf_origin": ov.get("pdf_origin", [x0, y1]),
            "original": False,
        }

    def _register_overlay(
        self,
        session: PdfSession,
        page_index: int,
        text: str,
        point: tuple[float, float],
        font_family: str,
        font_size: float,
        color: str,
        source_bbox: list[float] | None = None,
    ) -> None:
        ox, oy = point
        text_width = max(self._text_width(text, font_family, font_size), font_size)
        bbox = source_bbox or [ox, oy - font_size, ox + text_width, oy + font_size * 0.2]
        overlay = {
            "id": self._next_overlay_id(session),
            "text": text,
            "font_family": font_family,
            "font_size": font_size,
            "color": color,
            "pdf_bbox": list(bbox),
            "pdf_origin": [ox, oy],
        }
        session.overlays.setdefault(page_index, []).append(overlay)

    def _get_overlay(
        self, session: PdfSession, page_index: int, span_id: str
    ) -> dict[str, Any] | None:
        for ov in session.overlays.get(page_index, []):
            if ov["id"] == span_id:
                return ov
        return None

    def _overlay_bbox(
        self, point: tuple[float, float], text: str, font_family: str, font_size: float
    ) -> list[float]:
        ox, oy = point
        width = max(self._text_width(text, font_family, font_size), font_size)
        return [ox, oy - font_size, ox + width, oy + font_size * 0.2]

    def _draw_overlays(self, page: fitz.Page, overlays: list[dict[str, Any]]) -> None:
        for ov in overlays:
            ox, oy = ov["pdf_origin"]
            page.insert_text(
                (ox, oy),
                ov["text"],
                fontname=normalize_font(ov["font_family"]),
                fontsize=ov["font_size"],
                color=hex_to_rgb(ov["color"]),
                overlay=True,
            )

    def _working_doc(self, session: PdfSession) -> fitz.Document:
        """Base document (original + native-text whiteouts) with overlays drawn.

        Overlays are kept as data and re-drawn here rather than baked into the
        persisted base, so moving/editing/deleting added text never requires a
        whiteout and cannot erase underlying original content.
        """
        buffer = io.BytesIO()
        session.doc.save(buffer)
        work = fitz.open(stream=buffer.getvalue(), filetype="pdf")
        for page_index, overlays in session.overlays.items():
            if 0 <= page_index < work.page_count and overlays:
                self._draw_overlays(work[page_index], overlays)
        return work

    def _session_summary(self, session: PdfSession) -> dict[str, Any]:
        return {
            "session_id": session.session_id,
            "filename": session.filename,
            "page_count": session.doc.page_count,
            "scale": session.scale,
            **self._history_meta(session),
        }

    def create_session(self, file_bytes: bytes, filename: str) -> dict[str, Any]:
        return self._session_summary(session_store.create(file_bytes, filename))

    def get_session_info(self, session_id: str) -> dict[str, Any]:
        return self._session_summary(session_store.get(session_id))

    def extract_spans(
        self,
        page: fitz.Page,
        page_index: int,
        scale: float,
        hidden: list[dict[str, Any]] | None = None,
        overlays: list[dict[str, Any]] | None = None,
    ) -> list[dict[str, Any]]:
        hidden = hidden or []
        overlays = overlays or []
        spans_out: list[dict[str, Any]] = []

        for ov in overlays:
            spans_out.append(self._overlay_to_span(ov, page_index, scale))

        counter = len(spans_out)
        text_dict = page.get_text("dict", flags=fitz.TEXTFLAGS_TEXT)

        for block in text_dict.get("blocks", []):
            if block.get("type") != 0:
                continue
            for line in block.get("lines", []):
                for span in line.get("spans", []):
                    text = span.get("text", "")
                    if not text.strip():
                        continue
                    x0, y0, x1, y1 = span["bbox"]
                    bbox = [x0, y0, x1, y1]
                    if self._is_native_hidden(bbox, text, hidden):
                        continue
                    if self._overlaps_overlay(bbox, overlays):
                        continue
                    origin = span.get("origin", (x0, y1))
                    spans_out.append(
                        {
                            "id": f"p{page_index}_s{counter}",
                            "text": text,
                            "x": x0 * scale,
                            "y": y0 * scale,
                            "width": (x1 - x0) * scale,
                            "height": max((y1 - y0) * scale, span.get("size", 12) * scale * 1.1),
                            "font_size": span.get("size", 12),
                            "font_family": map_pdf_font(span.get("font", "helv")),
                            "color": srgb_to_hex(span.get("color", 0)),
                            "pdf_bbox": bbox,
                            "pdf_origin": [origin[0], origin[1]],
                            "original": True,
                        }
                    )
                    counter += 1
        return spans_out

    def _find_span(
        self, session: PdfSession, page_index: int, span_id: str
    ) -> dict[str, Any] | None:
        page = session.doc[page_index]
        hidden = session.hidden_spans.get(page_index, [])
        overlays = session.overlays.get(page_index, [])
        spans = self.extract_spans(page, page_index, session.scale, hidden, overlays)
        return next((s for s in spans if s["id"] == span_id), None)

    def render_page_png(self, page: fitz.Page, scale: float) -> bytes:
        matrix = fitz.Matrix(scale, scale)
        return page.get_pixmap(matrix=matrix, alpha=False).tobytes("png")

    def get_page_payload(self, session_id: str, page_index: int) -> dict[str, Any]:
        session = session_store.get(session_id)
        if page_index < 0 or page_index >= session.doc.page_count:
            raise IndexError("Invalid page index")

        page = session.doc[page_index]
        scale = session.scale
        rect = page.rect
        hidden = session.hidden_spans.get(page_index, [])
        overlays = session.overlays.get(page_index, [])
        spans = self.extract_spans(page, page_index, scale, hidden, overlays)

        # Render from a working copy that has overlays drawn on the clean base.
        work = self._working_doc(session)
        try:
            image_b64 = base64.b64encode(
                self.render_page_png(work[page_index], scale)
            ).decode("ascii")
        finally:
            work.close()

        return {
            "page_index": page_index,
            "width": rect.width * scale,
            "height": rect.height * scale,
            "scale": scale,
            "image": image_b64,
            "spans": spans,
            **self._history_meta(session),
        }

    def replace_span_text(
        self,
        session_id: str,
        page_index: int,
        span_id: str,
        new_text: str,
        font_family: str | None = None,
        font_size: float | None = None,
        color: str | None = None,
    ) -> dict[str, Any]:
        session = session_store.get(session_id)
        page = session.doc[page_index]
        span = self._find_span(session, page_index, span_id)
        if not span:
            raise ValueError(f"Text block {span_id} not found")

        fname = normalize_font(font_family or span["font_family"])
        fsize = font_size or span["font_size"]
        fcolor = color or span["color"]

        if span.get("original"):
            # Hide the native text on the base, then add an overlay in its place.
            self._cover_span(page, span)
            self._mark_hidden(session, page_index, span["pdf_bbox"], span["text"])
            point = self._insert_point(span)
            self._register_overlay(session, page_index, new_text, point, fname, fsize, fcolor)
        else:
            # Pure overlay edit — mutate data in place, no whiteout needed.
            ov = self._get_overlay(session, page_index, span_id)
            if ov is None:
                raise ValueError(f"Text block {span_id} not found")
            point = tuple(ov["pdf_origin"])
            ov["text"] = new_text
            ov["font_family"] = fname
            ov["font_size"] = fsize
            ov["color"] = fcolor
            ov["pdf_bbox"] = self._overlay_bbox(point, new_text, fname, fsize)

        self._save_and_reload(session)
        return self.get_page_payload(session_id, page_index)

    def delete_span(self, session_id: str, page_index: int, span_id: str) -> dict[str, Any]:
        session = session_store.get(session_id)
        page = session.doc[page_index]
        span = self._find_span(session, page_index, span_id)
        if not span:
            raise ValueError(f"Text block {span_id} not found")

        if span.get("original"):
            # Native text: cover it on the base and remember it's hidden.
            self._cover_span(page, span)
            self._mark_hidden(session, page_index, span["pdf_bbox"], span["text"])
        else:
            # Overlay: just drop it from the data layer — nothing to whiteout.
            session.overlays[page_index] = [
                o for o in session.overlays.get(page_index, []) if o["id"] != span_id
            ]

        self._save_and_reload(session)
        return self.get_page_payload(session_id, page_index)

    def add_text(
        self,
        session_id: str,
        page_index: int,
        x: float,
        y: float,
        text: str,
        font_family: str = "helv",
        font_size: float = 16,
        color: str = "#000000",
    ) -> dict[str, Any]:
        session = session_store.get(session_id)
        scale = session.scale
        point = self._pdf_point_from_pixels(x, y, font_size, scale)

        # Added text is overlay-only: tracked as data, drawn at render time.
        self._register_overlay(
            session, page_index, text, point, normalize_font(font_family), font_size, color
        )

        self._save_and_reload(session)
        return self.get_page_payload(session_id, page_index)

    def move_span(
        self,
        session_id: str,
        page_index: int,
        span_id: str,
        x: float,
        y: float,
    ) -> dict[str, Any]:
        session = session_store.get(session_id)
        page = session.doc[page_index]
        span = self._find_span(session, page_index, span_id)
        if not span:
            raise ValueError(f"Text block {span_id} not found")

        point = self._pdf_point_from_pixels(x, y, span["font_size"], session.scale)

        if span.get("original"):
            # Native text: hide it at the old spot, place an overlay at the new one.
            self._cover_span(page, span)
            self._mark_hidden(session, page_index, span["pdf_bbox"], span["text"])
            self._register_overlay(
                session,
                page_index,
                span["text"],
                point,
                span["font_family"],
                span["font_size"],
                span["color"],
            )
        else:
            # Overlay: relocate the data only — no whiteout, so no white patch.
            ov = self._get_overlay(session, page_index, span_id)
            if ov is None:
                raise ValueError(f"Text block {span_id} not found")
            ov["pdf_origin"] = [point[0], point[1]]
            ov["pdf_bbox"] = self._overlay_bbox(
                point, ov["text"], ov["font_family"], ov["font_size"]
            )

        self._save_and_reload(session)
        return self.get_page_payload(session_id, page_index)

    def export_pdf(self, session_id: str) -> tuple[bytes, str]:
        session = session_store.get(session_id)
        work = self._working_doc(session)
        try:
            buffer = io.BytesIO()
            work.save(buffer, garbage=3, deflate=True)
        finally:
            work.close()
        title = safe_filename_stem((session.doc.metadata or {}).get("title"))
        stem = title or session.filename.rsplit(".", 1)[0] + "-edited"
        return buffer.getvalue(), f"{stem}.pdf"

    def _metadata_payload(self, session: PdfSession) -> dict[str, Any]:
        raw = session.doc.metadata or {}
        editable = {key: raw.get(key) or "" for key in self.EDITABLE_METADATA}
        readonly = {key: raw.get(key) or "" for key in self.READONLY_METADATA}
        return {"editable": editable, "readonly": readonly}

    def get_metadata(self, session_id: str) -> dict[str, Any]:
        session = session_store.get(session_id)
        return {**self._metadata_payload(session), **self._history_meta(session)}

    def update_metadata(self, session_id: str, updates: dict[str, Any]) -> dict[str, Any]:
        session = session_store.get(session_id)
        current = session.doc.metadata or {}
        merged = dict(current)

        for key in self.EDITABLE_METADATA:
            if key not in updates:
                continue
            value = updates[key]
            merged[key] = "" if value is None else str(value).strip()

        session.doc.set_metadata(merged)
        self._save_and_reload(session)
        return {**self._metadata_payload(session), **self._history_meta(session)}


pdf_text_service = PdfTextService()
