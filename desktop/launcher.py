"""macOS menu-bar launcher for the bundled PDF Text Editor."""

from __future__ import annotations

import threading
import traceback
import webbrowser
from pathlib import Path

import rumps

LOG_PATH = Path.home() / "Library" / "Logs" / "PDF Text Editor.log"
from werkzeug.serving import make_server

from backend.app_factory import create_app
from backend.config import PORT


def _start_server(app):
    """Serve on the usual port, falling back to any free one if it is taken."""
    for candidate in (PORT, 0):
        try:
            return make_server("127.0.0.1", candidate, app, threaded=True)
        except OSError:
            continue
    raise OSError("No free port available on 127.0.0.1")


class PdfEditorApp(rumps.App):
    def __init__(self) -> None:
        super().__init__("PDF Editor", title="PDF", quit_button=None)
        self.server = _start_server(create_app())
        self.port = self.server.server_port
        self.url = f"http://127.0.0.1:{self.port}/"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

        self.menu = [
            rumps.MenuItem("Open PDF Editor", callback=self.open_editor),
            rumps.MenuItem(f"Serving on port {self.port}"),
            None,
            rumps.MenuItem("Quit PDF Editor", callback=self.quit_editor),
        ]
        webbrowser.open(self.url)

    def open_editor(self, _) -> None:
        webbrowser.open(self.url)

    def quit_editor(self, _) -> None:
        self.server.shutdown()
        rumps.quit_application()


def main() -> None:
    try:
        PdfEditorApp().run()
    except Exception as exc:  # a bundled app has no console, so log before alerting
        LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        LOG_PATH.write_text(traceback.format_exc())
        rumps.alert("PDF Text Editor could not start", f"{exc}\n\nDetails: {LOG_PATH}")
        raise


if __name__ == "__main__":
    main()
