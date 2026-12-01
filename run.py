#!/usr/bin/env python3
"""Local development entry point: python run.py

In production run it through gunicorn instead (see Dockerfile).
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from backend.app_factory import create_app
from backend.config import DEBUG, PORT

app = create_app()

if __name__ == "__main__":
    host = os.environ.get("HOST", "127.0.0.1")
    print(f"PDF Editor → http://{host}:{PORT}")
    app.run(debug=DEBUG, port=PORT, host=host)
