FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=7860 \
    TRUST_PROXY=1 \
    DATA_DIR=/tmp/pdf-editor

# Run as an unprivileged user (UID 1000 is also what Hugging Face Spaces expects).
RUN useradd --create-home --uid 1000 app
WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY --chown=app:app backend ./backend
COPY --chown=app:app static ./static
COPY --chown=app:app templates ./templates

USER app
EXPOSE 7860

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD python -c "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/healthz' % os.environ.get('PORT','7860'), timeout=4)"

# One worker on purpose: editing sessions live in memory, so every request must reach the same
# process. Threads handle concurrency; API calls are serialised inside the app (PyMuPDF is not thread-safe).
CMD ["sh", "-c", "exec gunicorn 'backend.app_factory:create_app()' --bind 0.0.0.0:${PORT} --workers 1 --threads 4 --timeout 120 --worker-tmp-dir /dev/shm --access-logfile -"]
