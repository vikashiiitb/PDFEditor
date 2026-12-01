"""Compose service — a Paint-like canvas that builds a PDF from pages and objects.

The browser owns the document model (pages + objects). Binary content (pasted
screenshots, imported PDFs) is uploaded once as an *asset* and referenced by id,
so the model stays small and can be sent to the server for export / region capture.

Document model (all lengths are PDF points, origin top-left)::

    {"pages": [{
        "width": 595, "height": 842,
        "bg": {"asset_id": "...", "page": 0} | null,      # imported PDF page (kept as vector)
        "objects": [                                       # painted bottom → top
            {"type": "image",  "asset_id", "x", "y", "w", "h"},
            {"type": "text",   "x", "y", "w", "h", "text", "font": "sans|serif|mono",
                               "size", "color", "bold", "italic", "align", "bg"},
            {"type": "shape",  "kind": "rect|ellipse", "x", "y", "w", "h",
                               "stroke", "fill", "width"},
            {"type": "stroke", "x", "y", "w", "h", "vb": [vw, vh], "points": [[x, y], ...],
                               "color", "width"},
        ]}]}
"""

from __future__ import annotations

import html
import io
import logging
import re
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import fitz

from backend.config import ASSET_TTL_HOURS, DATA_DIR, MAX_ASSETS, MAX_PDF_PAGES
from backend.utils.pdf_helpers import hex_to_rgb, safe_filename_stem

ASSET_DIR = DATA_DIR / "compose"
ASSET_ID_RE = re.compile(r"^[0-9a-f]{32}$")
log = logging.getLogger(__name__)

MIN_PAGE_PT = 36.0
MAX_PAGE_PT = 5000.0
MAX_PAGES = 500
MAX_OBJECTS_PER_PAGE = 2000
MAX_STROKE_POINTS = 20000
MAX_TEXT_CHARS = 100_000
MAX_IMAGE_PIXELS = 100_000_000
MAX_ZOOM = 6.0
MAX_RENDER_PIXELS = 40_000_000

FONT_FAMILIES = {"sans": "sans-serif", "serif": "serif", "mono": "monospace"}
TEXT_LINE_HEIGHT = 1.25  # keep in sync with static/css/compose.css

_PNG = b"\x89PNG\r\n\x1a\n"
_JPEG = b"\xff\xd8\xff"


class ComposeError(ValueError):
    """Bad input from the client (maps to HTTP 400)."""


class AssetNotFoundError(KeyError):
    """Unknown or expired asset id (maps to HTTP 404)."""


@dataclass
class Asset:
    asset_id: str
    kind: str  # "image" | "pdf"
    path: Path
    filename: str
    meta: dict[str, Any]
    last_access: float = 0.0


def _num(value: Any, default: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    if number != number or number in (float("inf"), float("-inf")):
        return default
    return number


def _peek_dimensions(data: bytes) -> tuple[int, int] | None:
    """Read image size from the header, so oversized images are rejected before decoding."""
    try:
        if data.startswith(_PNG):
            return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
        if data[:6] in (b"GIF87a", b"GIF89a"):
            return int.from_bytes(data[6:8], "little"), int.from_bytes(data[8:10], "little")
        if data.startswith(b"BM"):
            return abs(int.from_bytes(data[18:22], "little", signed=True)), abs(
                int.from_bytes(data[22:26], "little", signed=True)
            )
        if data.startswith(_JPEG):
            i = 2
            while i + 9 < len(data):
                if data[i] != 0xFF:
                    i += 1
                    continue
                marker = data[i + 1]
                if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
                    i += 2
                    continue
                if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
                    return (
                        int.from_bytes(data[i + 7 : i + 9], "big"),
                        int.from_bytes(data[i + 5 : i + 7], "big"),
                    )
                i += 2 + int.from_bytes(data[i + 2 : i + 4], "big")
    except (IndexError, ValueError):
        pass
    return None


def _area(rect: fitz.Rect) -> float:
    return 0.0 if rect.is_empty else rect.width * rect.height


_HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")


def _color(value: Any) -> tuple[float, float, float] | None:
    if not isinstance(value, str) or not _HEX_RE.match(value):
        return None
    return hex_to_rgb(value)


class ComposeService:
    """Assets + PDF building for the compose canvas."""

    def __init__(self) -> None:
        self._assets: dict[str, Asset] = {}
        self._lock = threading.RLock()  # PyMuPDF documents are not thread-safe
        self._pdf_cache: dict[str, fitz.Document] = {}

    # ── Assets ────────────────────────────────────────────────────────────

    def add_asset(self, data: bytes, filename: str) -> dict[str, Any]:
        if not data:
            raise ComposeError("Empty file")
        with self._lock:
            kind, payload, ext, meta = self._inspect(data)
            self.purge_expired()
            self._make_room()
            asset_id = _new_id()
            ASSET_DIR.mkdir(parents=True, exist_ok=True)
            path = ASSET_DIR / f"{asset_id}.{ext}"
            path.write_bytes(payload)
            safe_name = safe_filename_stem(Path(filename or "").stem) or kind
            asset = Asset(asset_id, kind, path, safe_name, meta, time.time())
            self._assets[asset_id] = asset
            return self._public(asset)

    def _make_room(self) -> None:
        """Evict the least recently used uploads once the cap is reached."""
        while len(self._assets) >= MAX_ASSETS:
            oldest = min(self._assets.values(), key=lambda a: a.last_access)
            self._drop(oldest.asset_id)

    def _drop(self, asset_id: str) -> None:
        asset = self._assets.pop(asset_id, None)
        doc = self._pdf_cache.pop(asset_id, None)
        if doc is not None and not doc.is_closed:
            doc.close()
        if asset is not None:
            asset.path.unlink(missing_ok=True)

    def purge_expired(self) -> int:
        """Delete uploads nobody has touched for ASSET_TTL_HOURS (including leftovers on disk)."""
        cutoff = time.time() - ASSET_TTL_HOURS * 3600
        with self._lock:
            stale = [a.asset_id for a in self._assets.values() if a.last_access < cutoff]
            for asset_id in stale:
                self._drop(asset_id)
            if ASSET_DIR.exists():
                known = {a.path for a in self._assets.values()}
                for path in ASSET_DIR.iterdir():
                    if path.is_file() and path not in known and path.stat().st_mtime < cutoff:
                        path.unlink(missing_ok=True)
        if stale:
            log.info("Purged %d expired upload(s)", len(stale))
        return len(stale)

    def _inspect(self, data: bytes) -> tuple[str, bytes, str, dict[str, Any]]:
        if b"%PDF-" in data[:1024]:
            try:
                doc = fitz.open(stream=data, filetype="pdf")
            except Exception as exc:  # noqa: BLE001 - fitz raises assorted types
                raise ComposeError("Could not read that PDF") from exc
            try:
                if doc.needs_pass:
                    raise ComposeError("Password-protected PDFs are not supported")
                if doc.page_count < 1:
                    raise ComposeError("That PDF has no pages")
                if doc.page_count > MAX_PDF_PAGES:
                    raise ComposeError(f"That PDF has too many pages (limit {MAX_PDF_PAGES})")
                pages = [
                    {"width": round(p.rect.width, 2), "height": round(p.rect.height, 2)}
                    for p in doc
                ]
            finally:
                doc.close()
            return "pdf", data, "pdf", {"page_count": len(pages), "pages": pages}

        dims = _peek_dimensions(data)
        if dims and dims[0] * dims[1] > MAX_IMAGE_PIXELS:
            raise ComposeError("That image is too large")
        try:
            pix = fitz.Pixmap(data)
        except Exception as exc:  # noqa: BLE001
            raise ComposeError("Unsupported file — use a PDF, PNG, JPEG, GIF, BMP or TIFF") from exc

        if pix.width * pix.height > MAX_IMAGE_PIXELS:
            raise ComposeError("That image is too large")

        if data.startswith(_PNG):
            payload, ext = data, "png"
        elif data.startswith(_JPEG):
            payload, ext = data, "jpg"
        else:
            if pix.colorspace is not None and pix.colorspace.n > 3:
                pix = fitz.Pixmap(fitz.csRGB, pix)
            payload, ext = pix.tobytes("png"), "png"
        return "image", payload, ext, {"width": pix.width, "height": pix.height}

    def _public(self, asset: Asset) -> dict[str, Any]:
        return {
            "asset_id": asset.asset_id,
            "kind": asset.kind,
            "filename": asset.filename,
            **asset.meta,
        }

    def get_asset(self, asset_id: str) -> Asset:
        with self._lock:
            if asset_id in self._assets:
                asset = self._assets[asset_id]
                asset.last_access = time.time()
                return asset
            if not isinstance(asset_id, str) or not ASSET_ID_RE.match(asset_id):
                raise AssetNotFoundError(asset_id)
            # Server restarted mid-session: recover from disk.
            for path in ASSET_DIR.glob(f"{asset_id}.*"):
                kind, _, _, meta = self._inspect(path.read_bytes())
                asset = Asset(asset_id, kind, path, kind, meta, time.time())
                self._assets[asset_id] = asset
                return asset
            raise AssetNotFoundError(asset_id)

    def asset_file(self, asset_id: str) -> tuple[Path, str]:
        asset = self.get_asset(asset_id)
        mimetype = {
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".pdf": "application/pdf",
        }.get(asset.path.suffix, "application/octet-stream")
        return asset.path, mimetype

    def _pdf(self, asset_id: str) -> fitz.Document:
        asset = self.get_asset(asset_id)
        if asset.kind != "pdf":
            raise ComposeError("Asset is not a PDF")
        doc = self._pdf_cache.get(asset_id)
        if doc is None or doc.is_closed:
            doc = fitz.open(asset.path)
            self._pdf_cache[asset_id] = doc
        return doc

    def render_asset_page(self, asset_id: str, page_index: int, zoom: float) -> bytes:
        with self._lock:
            doc = self._pdf(asset_id)
            if not 0 <= page_index < doc.page_count:
                raise ComposeError("Invalid page")
            page = doc[page_index]
            zoom = self._clamp_zoom(zoom, page.rect)
            pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
            return pix.tobytes("png")

    @staticmethod
    def _clamp_zoom(zoom: float, rect: fitz.Rect) -> float:
        zoom = min(max(_num(zoom, 1.0), 0.1), MAX_ZOOM)
        pixels = rect.width * rect.height * zoom * zoom
        if pixels > MAX_RENDER_PIXELS:
            zoom = (MAX_RENDER_PIXELS / max(rect.width * rect.height, 1.0)) ** 0.5
        return zoom

    # ── Building PDFs ─────────────────────────────────────────────────────

    def export_pdf(self, document: dict[str, Any]) -> bytes:
        with self._lock:
            doc = self._build(document)
            try:
                buffer = io.BytesIO()
                doc.save(buffer, garbage=3, deflate=True)
                return buffer.getvalue()
            finally:
                doc.close()

    def render_page_png(self, page_json: dict[str, Any], zoom: float) -> bytes:
        with self._lock:
            doc = self._build({"pages": [page_json]})
            try:
                page = doc[0]
                zoom = self._clamp_zoom(zoom, page.rect)
                return page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False).tobytes("png")
            finally:
                doc.close()

    def capture_region(
        self, page_json: dict[str, Any], rect: dict[str, Any], want: str, zoom: float
    ) -> dict[str, Any]:
        """Cut a rectangle out of a composed page, as an image asset or as text."""
        width = _num(page_json.get("width"))
        height = _num(page_json.get("height"))
        clip = fitz.Rect(
            _num(rect.get("x")),
            _num(rect.get("y")),
            _num(rect.get("x")) + _num(rect.get("w")),
            _num(rect.get("y")) + _num(rect.get("h")),
        ) & fitz.Rect(0, 0, width, height)
        if clip.is_empty or clip.width < 1 or clip.height < 1:
            raise ComposeError("Selection is empty")

        with self._lock:
            if want == "text":
                return {"text": self._region_text(page_json, clip)}

            doc = self._build({"pages": [page_json]})
            try:
                page = doc[0]
                zoom = self._clamp_zoom(zoom, clip)
                pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), clip=clip, alpha=False)
                data = pix.tobytes("png")
            finally:
                doc.close()
        asset = self.add_asset(data, "selection.png")
        return {
            "asset": asset,
            "rect": {"x": clip.x0, "y": clip.y0, "w": clip.width, "h": clip.height},
        }

    def _region_text(self, page_json: dict[str, Any], clip: fitz.Rect) -> str:
        """Text in a region: real PDF text from the imported page + text objects."""
        parts: list[str] = []
        bg = page_json.get("bg")
        if isinstance(bg, dict) and bg.get("asset_id"):
            doc = self._pdf(bg["asset_id"])
            index = int(_num(bg.get("page")))
            if 0 <= index < doc.page_count:
                parts.append(doc[index].get_text("text", clip=clip).strip())
        for obj in page_json.get("objects") or []:
            if obj.get("type") != "text":
                continue
            box = fitz.Rect(
                _num(obj.get("x")), _num(obj.get("y")),
                _num(obj.get("x")) + _num(obj.get("w")), _num(obj.get("y")) + _num(obj.get("h")),
            )
            overlap, own = _area(box & clip), _area(box)
            if own > 0 and overlap > 0.5 * own:
                parts.append(str(obj.get("text") or "").strip())
        return "\n".join(p for p in parts if p)

    def _build(self, document: dict[str, Any]) -> fitz.Document:
        pages = document.get("pages") if isinstance(document, dict) else None
        if not isinstance(pages, list) or not pages:
            raise ComposeError("Add at least one page first")
        if len(pages) > MAX_PAGES:
            raise ComposeError(f"Too many pages (max {MAX_PAGES})")

        doc = fitz.open()
        image_xrefs: dict[str, int] = {}
        try:
            for index, page_json in enumerate(pages):
                width = min(max(_num(page_json.get("width"), 595), MIN_PAGE_PT), MAX_PAGE_PT)
                height = min(max(_num(page_json.get("height"), 842), MIN_PAGE_PT), MAX_PAGE_PT)
                page = doc.new_page(width=width, height=height)
                self._draw_background(doc, page, page_json.get("bg"))
                objects = page_json.get("objects") or []
                if not isinstance(objects, list) or len(objects) > MAX_OBJECTS_PER_PAGE:
                    raise ComposeError(f"Too many items on page {index + 1}")
                for obj in objects:
                    if isinstance(obj, dict):
                        self._draw_object(page, obj, image_xrefs)
        except Exception:
            doc.close()
            raise
        return doc

    def _draw_background(self, doc: fitz.Document, page: fitz.Page, bg: Any) -> None:
        if not isinstance(bg, dict) or not bg.get("asset_id"):
            return
        src = self._pdf(bg["asset_id"])
        index = int(_num(bg.get("page")))
        if not 0 <= index < src.page_count:
            raise ComposeError("Imported page no longer exists")
        page.show_pdf_page(page.rect, src, index)

    def _draw_object(
        self, page: fitz.Page, obj: dict[str, Any], image_xrefs: dict[str, int]
    ) -> None:
        x, y = _num(obj.get("x")), _num(obj.get("y"))
        w, h = max(_num(obj.get("w")), 0.0), max(_num(obj.get("h")), 0.0)
        kind = obj.get("type")

        if kind == "image":
            if w < 0.5 or h < 0.5:
                return
            asset = self.get_asset(str(obj.get("asset_id")))
            if asset.kind != "image":
                raise ComposeError("Asset is not an image")
            # Reuse the embedded image when the same asset appears more than once.
            xref = image_xrefs.get(asset.asset_id, 0)
            image_xrefs[asset.asset_id] = page.insert_image(
                fitz.Rect(x, y, x + w, y + h),
                filename=None if xref else str(asset.path),
                xref=xref,
                keep_proportion=False,
            )

        elif kind == "text":
            self._draw_text(page, obj, x, y, w, h)

        elif kind == "shape":
            if w < 0.1 or h < 0.1:
                return
            stroke, fill = _color(obj.get("stroke")), _color(obj.get("fill"))
            line_width = max(_num(obj.get("width"), 0), 0.0) if stroke else 0.0
            inset = line_width / 2
            rect = fitz.Rect(x + inset, y + inset, x + w - inset, y + h - inset)
            if rect.is_empty or rect.is_infinite:
                rect = fitz.Rect(x, y, x + w, y + h)
            if stroke is None and fill is None:
                return
            if obj.get("kind") == "ellipse":
                page.draw_oval(rect, color=stroke, fill=fill, width=line_width)
            else:
                page.draw_rect(rect, color=stroke, fill=fill, width=line_width)

        elif kind == "stroke":
            points = obj.get("points")
            vb = obj.get("vb") or [1, 1]
            vw, vh = max(_num(vb[0], 1), 1e-6), max(_num(vb[1], 1), 1e-6)
            if not isinstance(points, list) or len(points) < 1:
                return
            if len(points) > MAX_STROKE_POINTS:
                raise ComposeError("A drawn line has too many points")
            pts = [
                fitz.Point(x + _num(p[0]) * w / vw, y + _num(p[1]) * h / vh)
                for p in points
                if isinstance(p, (list, tuple)) and len(p) >= 2
            ]
            color = _color(obj.get("color")) or (0, 0, 0)
            width = max(_num(obj.get("width"), 2), 0.1)
            if len(pts) == 1:  # a click without drag → dot
                pts.append(fitz.Point(pts[0].x + 0.01, pts[0].y))
            page.draw_polyline(pts, color=color, width=width, lineCap=1, lineJoin=1, closePath=False)

    def _draw_text(self, page: fitz.Page, obj: dict[str, Any], x: float, y: float, w: float, h: float) -> None:
        text = str(obj.get("text") or "")[:MAX_TEXT_CHARS]
        size = min(max(_num(obj.get("size"), 14), 1.0), 400.0)
        w = max(w, size)
        h = max(h, size * TEXT_LINE_HEIGHT)

        background = _color(obj.get("bg"))
        if background is not None:
            page.draw_rect(fitz.Rect(x, y, x + w, y + h), color=None, fill=background, width=0)
        if not text.strip():
            return

        family = FONT_FAMILIES.get(str(obj.get("font")), FONT_FAMILIES["sans"])
        color = obj.get("color") if _color(obj.get("color")) else "#000000"
        align = obj.get("align") if obj.get("align") in ("left", "center", "right") else "left"
        style = (
            f"font-family:{family};font-size:{size:g}pt;line-height:{TEXT_LINE_HEIGHT};"
            f"color:{color};text-align:{align};white-space:pre-wrap;margin:0;"
            f"font-weight:{'bold' if obj.get('bold') else 'normal'};"
            f"font-style:{'italic' if obj.get('italic') else 'normal'};"
        )
        body = f'<div style="{style}">{html.escape(text)}</div>'
        # Extra room below the box: browser and PDF line-breaking differ slightly, and we
        # never want a text object shrunk or clipped because it wrapped one line more.
        box = fitz.Rect(x, y, x + w, y + h * 1.6 + size * 2)
        page.insert_htmlbox(box, body, scale_low=0.5)

    # ── Misc ──────────────────────────────────────────────────────────────

    @staticmethod
    def export_filename(name: str | None) -> str:
        stem = safe_filename_stem(Path(name or "").stem) or "composed"
        return f"{stem}.pdf"


def _new_id() -> str:
    return uuid.uuid4().hex


compose_service = ComposeService()
