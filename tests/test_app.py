"""Smoke and security tests. Run: python -m unittest discover -s tests"""

import io
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

# Isolated temp storage and no rate limiting unless a test turns it on.
os.environ["DATA_DIR"] = tempfile.mkdtemp(prefix="pdf-editor-test-")
os.environ["RATE_LIMIT_ENABLED"] = "0"
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import fitz  # noqa: E402

from backend.app_factory import create_app  # noqa: E402
from backend.services import session_store as ss  # noqa: E402


def make_pdf(text="Hello") -> bytes:
    doc = fitz.open()
    doc.new_page().insert_text((72, 72), text)
    return doc.tobytes()


def make_png() -> bytes:
    pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 40, 20), False)
    pix.set_rect(pix.irect, (10, 120, 200))
    return pix.tobytes("png")


class AppTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = create_app()
        cls.client = cls.app.test_client()

    def upload(self, data, name="a.pdf"):
        return self.client.post("/api/v1/upload", data={"file": (io.BytesIO(data), name)})

    # ── security ──
    def test_security_headers(self):
        for path in ("/", "/compose", "/api/v1/session/x"):
            h = self.client.get(path).headers
            self.assertIn("default-src 'self'", h["Content-Security-Policy"])
            self.assertEqual(h["X-Content-Type-Options"], "nosniff")
            self.assertEqual(h["X-Frame-Options"], "DENY")
            self.assertEqual(h["Referrer-Policy"], "no-referrer")

    def test_no_third_party_resources_or_inline_code(self):
        for path in ("/", "/compose"):
            html = self.client.get(path).get_data(as_text=True)
            self.assertNotIn("googleapis", html)
            self.assertNotIn(" style=", html)
            self.assertNotIn("onclick=", html)
            self.assertNotRegex(html, r"<script(?![^>]*\bsrc=)")

    def test_api_responses_are_not_cacheable(self):
        self.assertEqual(self.client.get("/api/v1/session/x").headers["Cache-Control"], "no-store")

    def test_hsts_only_over_https(self):
        self.assertNotIn("Strict-Transport-Security", self.client.get("/").headers)
        secure = self.client.get("/", base_url="https://example.com")
        self.assertIn("Strict-Transport-Security", secure.headers)

    def test_errors_are_json_without_internals(self):
        r = self.client.get("/api/v1/session/" + "0" * 32)
        self.assertEqual(r.status_code, 404)
        self.assertIn("expired", r.get_json()["error"])
        r = self.client.get("/nope")
        self.assertEqual((r.status_code, r.get_data(as_text=True)), (404, "Not found."))

    # ── uploads ──
    def test_rejects_non_pdf(self):
        r = self.upload(b"just text")
        self.assertEqual(r.status_code, 400)
        self.assertIn("not a PDF", r.get_json()["error"])

    def test_rejects_corrupt_pdf(self):
        self.assertEqual(self.upload(b"%PDF-1.4\nnonsense").status_code, 400)

    def test_rejects_oversized_upload(self):
        from backend.config import MAX_UPLOAD_MB

        big = b"%PDF-" + b"0" * ((MAX_UPLOAD_MB + 1) * 1024 * 1024)
        self.assertEqual(self.upload(big).status_code, 413)

    def test_filename_is_sanitised(self):
        r = self.upload(make_pdf(), "../../etc/passwd\x00.pdf")
        self.assertEqual(r.status_code, 200)
        self.assertNotIn("/", r.get_json()["filename"])
        for path in Path(os.environ["DATA_DIR"]).iterdir():
            self.assertEqual(path.parent, Path(os.environ["DATA_DIR"]))

    def test_edit_and_download_roundtrip(self):
        sid = self.upload(make_pdf("Original")).get_json()["session_id"]
        page = self.client.get(f"/api/v1/session/{sid}/page/0").get_json()
        span = next(s for s in page["spans"] if "Original" in s["text"])
        r = self.client.post(
            f"/api/v1/session/{sid}/edit",
            json={"action": "replace", "page_index": 0, "span_id": span["id"], "text": "Changed"},
        )
        self.assertEqual(r.status_code, 200)
        pdf = self.client.get(f"/api/v1/session/{sid}/download")
        self.assertEqual(pdf.mimetype, "application/pdf")
        self.assertIn("Changed", fitz.open(stream=pdf.data, filetype="pdf")[0].get_text())

    # ── retention ──
    def test_idle_sessions_are_deleted(self):
        sid = self.upload(make_pdf()).get_json()["session_id"]
        session = ss.session_store.get(sid)
        path = session.file_path
        self.assertTrue(path.exists())
        session.last_access = time.time() - (ss.SESSION_TTL_MIN + 1) * 60
        ss.session_store.purge_expired()
        self.assertFalse(path.exists())
        self.assertEqual(self.client.get(f"/api/v1/session/{sid}").status_code, 404)

    def test_session_count_is_capped(self):
        for _ in range(ss.MAX_SESSIONS + 3):
            self.assertEqual(self.upload(make_pdf()).status_code, 200)
        self.assertLessEqual(len(ss._sessions), ss.MAX_SESSIONS)

    # ── compose ──
    def test_compose_upload_validation_and_export(self):
        r = self.client.post("/api/v1/compose/assets", data={"file": (io.BytesIO(b"junk"), "x.txt")})
        self.assertEqual(r.status_code, 400)
        img = self.client.post("/api/v1/compose/assets", data={"file": (io.BytesIO(make_png()), "s.png")}).get_json()
        pdf = self.client.post("/api/v1/compose/assets", data={"file": (io.BytesIO(make_pdf("Source")), "s.pdf")}).get_json()
        doc = {"pages": [{
            "width": 595, "height": 842, "bg": {"asset_id": pdf["asset_id"], "page": 0},
            "objects": [
                {"type": "image", "asset_id": img["asset_id"], "x": 50, "y": 200, "w": 100, "h": 50},
                {"type": "text", "x": 50, "y": 100, "w": 200, "h": 20, "text": "Note", "size": 14,
                 "color": "#000000;background:url(x)", "font": "sans"},
            ],
        }]}
        r = self.client.post("/api/v1/compose/export", json={"document": doc, "filename": "../bad name"})
        self.assertEqual(r.status_code, 200)
        self.assertIn("bad name.pdf", r.headers["Content-Disposition"])
        text = fitz.open(stream=r.data, filetype="pdf")[0].get_text()
        self.assertIn("Source", text)
        self.assertIn("Note", text)

    def test_compose_rejects_bad_documents(self):
        for body in ({"document": None}, {"document": {"pages": []}}, {"document": {"pages": [{"objects": 5}]}}):
            self.assertEqual(self.client.post("/api/v1/compose/export", json=body).status_code, 400)
        missing = {"pages": [{"width": 100, "height": 100, "objects": [
            {"type": "image", "asset_id": "../../etc/passwd", "x": 0, "y": 0, "w": 10, "h": 10}]}]}
        self.assertEqual(self.client.post("/api/v1/compose/export", json={"document": missing}).status_code, 404)
        self.assertEqual(self.client.get("/api/v1/compose/assets/..%2f..%2fetc%2fpasswd").status_code, 404)


class RateLimitTests(unittest.TestCase):
    def test_upload_limit_returns_429(self):
        os.environ["RATE_LIMIT_ENABLED"] = "1"
        os.environ["RATE_LIMIT_UPLOAD"] = "3 per minute"
        # Config is read at import time, so run in a fresh interpreter.
        import subprocess

        code = (
            "import io,sys;sys.path.insert(0,%r);from backend.app_factory import create_app;"
            "c=create_app().test_client();"
            "codes=[c.post('/api/v1/upload',data={'file':(io.BytesIO(b'x'),'a.pdf')}).status_code for _ in range(5)];"
            "print(codes)" % str(Path(__file__).resolve().parent.parent)
        )
        out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=os.environ).stdout
        os.environ["RATE_LIMIT_ENABLED"] = "0"
        self.assertEqual(out.strip().splitlines()[-1], "[400, 400, 400, 429, 429]")


if __name__ == "__main__":
    unittest.main()
