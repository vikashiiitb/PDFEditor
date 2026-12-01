"""Compose canvas REST controller — HTTP only, delegates to ComposeService."""

from __future__ import annotations

import io

from flask import Blueprint, Response, jsonify, request, send_file

from backend.config import RATE_LIMIT_HEAVY, RATE_LIMIT_UPLOAD
from backend.extensions import limiter
from backend.services.compose_service import (
    AssetNotFoundError,
    ComposeError,
    compose_service,
)
from backend.services.pdf_text_service import pdf_text_service

compose_api = Blueprint("compose_api", __name__, url_prefix="/api/v1/compose")


@compose_api.errorhandler(ComposeError)
def _bad_request(exc: ComposeError):
    return jsonify({"error": str(exc)}), 400


@compose_api.errorhandler(AssetNotFoundError)
def _missing_asset(_exc: AssetNotFoundError):
    return (
        jsonify({"error": "An image or PDF used on the canvas is no longer on the server. Re-add it."}),
        404,
    )


def _json_body() -> dict:
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise ComposeError("Expected a JSON body")
    return body


def _zoom(default: float = 2.0) -> float:
    try:
        return float(request.args.get("zoom", default))
    except ValueError:
        return default


@compose_api.post("/assets")
@limiter.limit(RATE_LIMIT_UPLOAD)
def upload_asset():
    file = request.files.get("file")
    if file is None:
        raise ComposeError("No file uploaded")
    return jsonify(compose_service.add_asset(file.read(), file.filename or ""))


@compose_api.get("/assets/<asset_id>")
def get_asset(asset_id: str):
    path, mimetype = compose_service.asset_file(asset_id)
    return send_file(path, mimetype=mimetype, max_age=3600)


@compose_api.get("/assets/<asset_id>/page/<int:page_index>.png")
def asset_page_preview(asset_id: str, page_index: int):
    png = compose_service.render_asset_page(asset_id, page_index, _zoom())
    return Response(png, mimetype="image/png", headers={"Cache-Control": "private, max-age=3600"})


@compose_api.post("/capture")
@limiter.limit(RATE_LIMIT_HEAVY)
def capture():
    body = _json_body()
    want = "text" if body.get("want") == "text" else "image"
    page = body.get("page")
    if not isinstance(page, dict) or not isinstance(body.get("rect"), dict):
        raise ComposeError("Missing page or rect")
    result = compose_service.capture_region(page, body["rect"], want, float(body.get("zoom") or 3.0))
    return jsonify(result)


@compose_api.post("/export")
@limiter.limit(RATE_LIMIT_HEAVY)
def export():
    body = _json_body()
    pdf_bytes = compose_service.export_pdf(body.get("document"))
    return send_file(
        io.BytesIO(pdf_bytes),
        mimetype="application/pdf",
        as_attachment=True,
        download_name=compose_service.export_filename(body.get("filename")),
    )


@compose_api.post("/export-to-editor")
@limiter.limit(RATE_LIMIT_HEAVY)
def export_to_editor():
    """Build the PDF and open it as a text-editor session (for fixing text afterwards)."""
    body = _json_body()
    pdf_bytes = compose_service.export_pdf(body.get("document"))
    filename = compose_service.export_filename(body.get("filename"))
    return jsonify(pdf_text_service.create_session(pdf_bytes, filename))
