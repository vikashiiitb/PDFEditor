"""REST controllers for the text editor — HTTP only, delegate to services."""

from __future__ import annotations

import io

from flask import Blueprint, jsonify, request, send_file

from backend.services.pdf_text_service import pdf_text_service
from backend.config import RATE_LIMIT_HEAVY, RATE_LIMIT_UPLOAD
from backend.extensions import limiter
from backend.services.session_store import InvalidPdfError, SessionNotFoundError

api_v1 = Blueprint("api_v1", __name__, url_prefix="/api/v1")

SESSION_GONE = "This session has expired. Upload the PDF again."


def _float_param(body: dict, key: str, default: float) -> float:
    value = body.get(key, default)
    if value is None:
        return default
    return float(value)


@api_v1.post("/upload")
@limiter.limit(RATE_LIMIT_UPLOAD)
def upload():
    if "file" not in request.files:
        return jsonify({"error": "No file uploaded"}), 400
    file = request.files["file"]
    if not file.filename:
        return jsonify({"error": "Empty filename"}), 400
    try:
        return jsonify(pdf_text_service.create_session(file.read(), file.filename))
    except InvalidPdfError as exc:
        return jsonify({"error": str(exc)}), 400


@api_v1.get("/session/<session_id>")
def get_session(session_id: str):
    try:
        return jsonify(pdf_text_service.get_session_info(session_id))
    except SessionNotFoundError:
        return jsonify({"error": SESSION_GONE}), 404


@api_v1.get("/session/<session_id>/page/<int:page_index>")
def get_page(session_id: str, page_index: int):
    try:
        return jsonify(pdf_text_service.get_page_payload(session_id, page_index))
    except SessionNotFoundError:
        return jsonify({"error": SESSION_GONE}), 404
    except IndexError:
        return jsonify({"error": "Invalid page"}), 400


@api_v1.post("/session/<session_id>/edit")
@limiter.limit(RATE_LIMIT_HEAVY)
def edit_text(session_id: str):
    body = request.get_json(silent=True) or {}
    action = body.get("action")
    page_index = int(body.get("page_index", 0))

    try:
        if action == "replace":
            result = pdf_text_service.replace_span_text(
                session_id,
                page_index,
                body["span_id"],
                body.get("text", ""),
                body.get("font_family"),
                body.get("font_size"),
                body.get("color"),
            )
        elif action == "delete":
            result = pdf_text_service.delete_span(session_id, page_index, body["span_id"])
        elif action == "add":
            result = pdf_text_service.add_text(
                session_id,
                page_index,
                _float_param(body, "x", 0),
                _float_param(body, "y", 0),
                body.get("text", "New text"),
                body.get("font_family") or "helv",
                _float_param(body, "font_size", 16),
                body.get("color") or "#000000",
            )
        elif action == "move":
            result = pdf_text_service.move_span(
                session_id,
                page_index,
                body["span_id"],
                _float_param(body, "x", 0),
                _float_param(body, "y", 0),
            )
        else:
            return jsonify({"error": "Unknown action"}), 400
        return jsonify(result)
    except SessionNotFoundError:
        return jsonify({"error": SESSION_GONE}), 404
    except (ValueError, TypeError, IndexError, KeyError) as exc:
        return jsonify({"error": str(exc)}), 400


@api_v1.get("/session/<session_id>/metadata")
def get_metadata(session_id: str):
    try:
        return jsonify(pdf_text_service.get_metadata(session_id))
    except SessionNotFoundError:
        return jsonify({"error": SESSION_GONE}), 404


@api_v1.put("/session/<session_id>/metadata")
def update_metadata(session_id: str):
    body = request.get_json(silent=True) or {}
    try:
        return jsonify(pdf_text_service.update_metadata(session_id, body))
    except SessionNotFoundError:
        return jsonify({"error": SESSION_GONE}), 404
    except (ValueError, TypeError) as exc:
        return jsonify({"error": str(exc)}), 400


@api_v1.get("/session/<session_id>/download")
@limiter.limit(RATE_LIMIT_HEAVY)
def download(session_id: str):
    try:
        pdf_bytes, filename = pdf_text_service.export_pdf(session_id)
        return send_file(
            io.BytesIO(pdf_bytes),
            mimetype="application/pdf",
            as_attachment=True,
            download_name=filename,
        )
    except SessionNotFoundError:
        return jsonify({"error": SESSION_GONE}), 404


@api_v1.post("/session/<session_id>/undo")
def undo(session_id: str):
    try:
        return jsonify(pdf_text_service.undo(session_id))
    except SessionNotFoundError:
        return jsonify({"error": SESSION_GONE}), 404
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400


@api_v1.post("/session/<session_id>/redo")
def redo(session_id: str):
    try:
        return jsonify(pdf_text_service.redo(session_id))
    except SessionNotFoundError:
        return jsonify({"error": SESSION_GONE}), 404
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
