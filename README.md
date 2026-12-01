# PDF Editor

A small web app for working with PDFs, built with Flask and PyMuPDF.

- **Text editor** (`/`) – upload a PDF, click any text to change it, drag it to move it, add new text, undo/redo, edit the document properties, download.
- **Compose** (`/compose`) – a Paint-style canvas. Paste screenshots and copied text, drop in images or whole PDFs, cut an area from one page and drop it on another, draw shapes, then export a PDF. Useful for merging the contents of two PDFs.

Works on desktop and phones (touch drag, double-tap to edit, bottom toolbar). No account, no database, no third-party scripts or fonts.

## Run locally

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python run.py            # http://127.0.0.1:5001
python -m unittest discover -s tests
```

To run it the way production does:

```bash
gunicorn 'backend.app_factory:create_app()' --bind 127.0.0.1:5001 --workers 1 --threads 4 --timeout 120
```

> **Keep it at one worker.** Sessions and uploads live in the process's memory, and PyMuPDF is not thread-safe (requests are serialised internally). Several workers would lose sessions.

## Deploy (free)

The repo contains a `Dockerfile` (listens on `$PORT`, runs as a non-root user) and a Render blueprint.

| Host | Notes |
| --- | --- |
| **Render** (free web service, recommended) | In the Render dashboard choose *New → Blueprint*, select this repo, and apply. `render.yaml` sets up the Docker service, health check and limits. Free instances sleep after ~15 minutes idle (the first request then takes about a minute) and have 512 MB RAM. |
| **Hugging Face Spaces** (Docker) | Free Docker Spaces currently need a PRO subscription. Create a Docker Space, add `sdk: docker` and `app_port: 7860` to the Space's README front matter, and set `FRAME_ANCESTORS=https://huggingface.co`. |
| **Google Cloud Run / Koyeb** | Also work with the same Dockerfile. |

On every free host the disk is temporary and the app restarts or sleeps, so **uploaded files and open sessions are lost on restart** – this is by design: nothing is kept long-term. Downloaded PDFs are never affected.

## Configuration

All settings are environment variables (see `backend/config.py`).

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `5001` | Port to listen on |
| `TRUST_PROXY` | `0` | Number of reverse proxies in front (set `1` on Render, Hugging Face or Cloud Run) so rate limits see the real client IP |
| `MAX_UPLOAD_MB` | `25` | Largest accepted file |
| `MAX_PDF_PAGES` | `150` | Largest accepted PDF |
| `SESSION_TTL_MIN` | `60` | Idle minutes before an editor session is deleted |
| `ASSET_TTL_HOURS` | `24` | Idle hours before a Compose upload is deleted |
| `MAX_SESSIONS` / `MAX_ASSETS` | `25` / `400` | Caps on stored sessions / uploads (oldest idle is evicted) |
| `RATE_LIMIT_DEFAULT` / `_UPLOAD` / `_HEAVY` | `600/min`, `30/min`, `40/min` | Per-client request limits |
| `FRAME_ANCESTORS` | `'none'` | Who may embed the app in an iframe |
| `FLASK_DEBUG` | off | Development only – never on a public server |

## Security

- Strict Content-Security-Policy (no inline scripts or styles, nothing loaded from other sites), `nosniff`, clickjacking protection, `no-referrer`, HSTS over HTTPS, `no-store` on API responses.
- Uploads are checked by content (not file name), size, page count and pixel count; file names are sanitised; stored files get random IDs and are deleted automatically.
- Per-client rate limiting, bounded memory for undo history and uploads, and a request lock so a heavy request can't corrupt another.
- There are no accounts: anyone who holds a session ID can access that session, so treat the app as a personal tool or put it behind your host's access control if the documents are sensitive.

## Known limits

- *Cut area* in Compose covers the original with a white box; it does not delete the text underneath in the source PDF.
- The text editor works on text that is already in the PDF (not scanned images) and re-uses the closest of the 14 standard PDF fonts.

## macOS app

`desktop/` contains a PyInstaller spec for a standalone `.app`/DMG. Rebuild it after dependency changes.

> `src/`, `index.html`, `vite.config.js`, `package.json` at the repository root are leftovers from an earlier prototype and are not used by the app.

## License

Copyright (C) 2026 Vikash. Licensed under the [GNU Affero General Public License v3.0](LICENSE).

The AGPL is required because the app uses [PyMuPDF](https://github.com/pymupdf/PyMuPDF), which is AGPL-licensed. Because the app is offered over a network, AGPL section 13 applies: if you run a modified version as a public service, you must offer its source to its users.
