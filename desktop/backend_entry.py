"""Frozen executable entrypoint for the KIRAN AI 3D RELIEF FastAPI backend.

Launched by Electron in production mode as KiranBackend.exe.
Runs the exact same FastAPI application (`backend.app.main:app`) as dev mode,
bound strictly to 127.0.0.1 with a single Uvicorn worker.
"""

from __future__ import annotations

import multiprocessing
import os
import sys
from pathlib import Path


def _bootstrap_paths() -> None:
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        # Ensure PyInstaller bundle directory is on sys.path
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass and meipass not in sys.path:
            sys.path.insert(0, meipass)
        exe_str = str(exe_dir)
        if exe_str not in sys.path:
            sys.path.insert(0, exe_str)
    else:
        repo_root = Path(__file__).resolve().parents[1]
        if str(repo_root) not in sys.path:
            sys.path.insert(0, str(repo_root))


def main() -> None:
    multiprocessing.freeze_support()
    _bootstrap_paths()

    # Enforce safe local-only defaults (caller/Electron may override ALLOWED_ORIGINS, KIRAN_DATA_DIR, KIRAN_PORT, etc.)
    host = os.environ.get("HOST", "127.0.0.1").strip() or "127.0.0.1"
    if host not in ("127.0.0.1", "localhost", "::1"):
        host = "127.0.0.1"

    raw_port = (os.environ.get("KIRAN_PORT") or os.environ.get("PORT") or "8000").strip()
    try:
        port = int(raw_port)
        if not (1 <= port <= 65535):
            raise ValueError("port out of range")
    except ValueError:
        port = 8000

    os.environ.setdefault("ENABLE_PUBLIC_MODEL_DOWNLOADS", "false")
    os.environ.setdefault("EXPOSE_HARDWARE_DETAILS", "false")
    os.environ.setdefault("TRUST_PROXY_HEADERS", "false")

    import uvicorn
    from backend.app.main import app  # noqa: E402

    uvicorn.run(
        app,
        host=host,
        port=port,
        workers=1,
        log_level="info",
        access_log=False,
    )


if __name__ == "__main__":
    main()
