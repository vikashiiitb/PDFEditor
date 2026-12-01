"""Page routes."""

from flask import Blueprint, render_template

from backend.config import MAX_UPLOAD_MB, SESSION_TTL_MIN

ui = Blueprint("ui", __name__)


@ui.route("/")
def index():
    return render_template("index.html", max_upload_mb=MAX_UPLOAD_MB, session_ttl_min=SESSION_TTL_MIN)


@ui.route("/compose")
def compose():
    return render_template("compose.html")
