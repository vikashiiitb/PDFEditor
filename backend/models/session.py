"""Domain models."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import fitz


@dataclass
class HistoryEntry:
    pdf_bytes: bytes
    hidden_spans: dict[int, list[dict[str, Any]]]
    overlays: dict[int, list[dict[str, Any]]]


@dataclass
class PdfSession:
    session_id: str
    doc: fitz.Document
    file_path: Path
    filename: str
    scale: float
    # Native spans covered by edits: {bbox, text} per page
    hidden_spans: dict[int, list[dict[str, Any]]] = field(default_factory=dict)
    # User-placed / edited text tracked explicitly per page
    overlays: dict[int, list[dict[str, Any]]] = field(default_factory=dict)
    history: list[HistoryEntry] = field(default_factory=list)
    history_index: int = 0
    _overlay_counter: int = 0
    last_access: float = 0.0
