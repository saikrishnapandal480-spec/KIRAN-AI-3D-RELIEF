"""Persistent SQLite metadata store and filesystem project artifact manager."""

from __future__ import annotations

import json
import re
import shutil
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from .config import DB_PATH, PROJECTS_DIR, UPLOADS_DIR

_LOCK = threading.Lock()
_SAFE_ID_RE = re.compile(r"^[a-f0-9]{8,32}$")


def is_valid_id(value: str) -> bool:
    """Strictly validate hex upload/project IDs to prevent path traversal or directory spam."""
    return bool(value and _SAFE_ID_RE.fullmatch(value))


def _is_within(child: Path, parent: Path) -> bool:
    try:
        child.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with _LOCK:
        conn = _connect()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS uploads (
                    id TEXT PRIMARY KEY,
                    filename TEXT NOT NULL,
                    content_type TEXT,
                    path TEXT NOT NULL,
                    width INTEGER,
                    height INTEGER,
                    size_bytes INTEGER,
                    analysis_json TEXT,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS projects (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    upload_id TEXT NOT NULL,
                    engine TEXT NOT NULL,
                    quality TEXT NOT NULL,
                    status TEXT NOT NULL,
                    batch_id TEXT,
                    model_used TEXT DEFAULT '',
                    settings_json TEXT,
                    geometry_json TEXT,
                    cnc_json TEXT,
                    stages_json TEXT,
                    report_json TEXT,
                    manifest_json TEXT,
                    error TEXT,
                    progress REAL DEFAULT 0.0,
                    current_stage TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_projects_created ON projects(created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_projects_upload ON projects(upload_id);
                """
            )
            conn.commit()
        finally:
            conn.close()


init_db()


def save_upload_record(
    upload_id: str,
    filename: str,
    content_type: str,
    path: Path,
    width: int,
    height: int,
    size_bytes: int,
    analysis: Dict[str, Any],
) -> Dict[str, Any]:
    now = _now_iso()
    with _LOCK:
        conn = _connect()
        try:
            conn.execute(
                """
                INSERT INTO uploads (id, filename, content_type, path, width, height, size_bytes, analysis_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    upload_id,
                    filename,
                    content_type,
                    str(path),
                    width,
                    height,
                    size_bytes,
                    json.dumps(analysis),
                    now,
                ),
            )
            conn.commit()
        finally:
            conn.close()
    return {
        "id": upload_id,
        "filename": filename,
        "content_type": content_type,
        "path": str(path),
        "width": width,
        "height": height,
        "size_bytes": size_bytes,
        "analysis": analysis,
        "created_at": now,
    }


def get_upload(upload_id: str) -> Optional[Dict[str, Any]]:
    with _LOCK:
        conn = _connect()
        try:
            row = conn.execute("SELECT * FROM uploads WHERE id = ?", (upload_id,)).fetchone()
            if not row:
                return None
            d = dict(row)
            d["analysis"] = json.loads(d.pop("analysis_json") or "{}")
            return d
        finally:
            conn.close()


def project_dir(project_id: str) -> Path:
    if not is_valid_id(project_id):
        raise ValueError("Invalid project ID")
    d = (PROJECTS_DIR / project_id).resolve()
    if not _is_within(d, PROJECTS_DIR):
        raise ValueError("Invalid project path")
    d.mkdir(parents=True, exist_ok=True)
    return d


def resolve_existing_project_dir(project_id: str) -> Optional[Path]:
    """Resolve an existing project folder safely without creating new directories."""
    if not is_valid_id(project_id):
        return None
    d = (PROJECTS_DIR / project_id).resolve()
    if not _is_within(d, PROJECTS_DIR) or not d.is_dir():
        return None
    return d


def count_active_jobs() -> int:
    with _LOCK:
        conn = _connect()
        try:
            return int(
                conn.execute(
                    "SELECT COUNT(*) FROM projects WHERE status IN ('queued', 'processing')"
                ).fetchone()[0]
            )
        finally:
            conn.close()


def create_project(
    name: str,
    upload_id: str,
    engine: str,
    quality: str,
    settings: Dict[str, Any],
    geometry: Dict[str, Any],
    cnc: Dict[str, Any],
    stages: List[Dict[str, Any]],
    batch_id: Optional[str] = None,
    project_id: Optional[str] = None,
) -> Dict[str, Any]:
    pid = project_id or uuid.uuid4().hex[:12]
    now = _now_iso()
    project_dir(pid)
    with _LOCK:
        conn = _connect()
        try:
            conn.execute(
                """
                INSERT INTO projects (
                    id, name, upload_id, engine, quality, status, batch_id,
                    settings_json, geometry_json, cnc_json, stages_json,
                    progress, current_stage, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    pid,
                    name,
                    upload_id,
                    engine,
                    quality,
                    "queued",
                    batch_id,
                    json.dumps(settings),
                    json.dumps(geometry),
                    json.dumps(cnc),
                    json.dumps(stages),
                    0.0,
                    "Queued",
                    now,
                    now,
                ),
            )
            conn.commit()
        finally:
            conn.close()
    return get_project(pid)  # type: ignore[return-value]


def update_project(project_id: str, **fields: Any) -> None:
    if not fields:
        return
    mapping = {
        "settings": "settings_json",
        "geometry": "geometry_json",
        "cnc": "cnc_json",
        "stages": "stages_json",
        "report": "report_json",
        "manifest": "manifest_json",
    }
    cols = []
    vals = []
    for k, v in fields.items():
        if k in mapping:
            cols.append(f"{mapping[k]} = ?")
            vals.append(json.dumps(v))
        else:
            cols.append(f"{k} = ?")
            vals.append(v)
    cols.append("updated_at = ?")
    vals.append(_now_iso())
    vals.append(project_id)
    sql = f"UPDATE projects SET {', '.join(cols)} WHERE id = ?"
    with _LOCK:
        conn = _connect()
        try:
            conn.execute(sql, vals)
            conn.commit()
        finally:
            conn.close()


def _deserialize_project(row: sqlite3.Row) -> Dict[str, Any]:
    d = dict(row)
    d["settings"] = json.loads(d.pop("settings_json") or "{}")
    d["geometry"] = json.loads(d.pop("geometry_json") or "{}")
    d["cnc"] = json.loads(d.pop("cnc_json") or "{}")
    d["stages"] = json.loads(d.pop("stages_json") or "[]")
    d["report"] = json.loads(d.pop("report_json") or "null")
    d["manifest"] = json.loads(d.pop("manifest_json") or "null")
    return d


def get_project(project_id: str) -> Optional[Dict[str, Any]]:
    with _LOCK:
        conn = _connect()
        try:
            row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
            return _deserialize_project(row) if row else None
        finally:
            conn.close()


def list_projects(limit: int = 100) -> List[Dict[str, Any]]:
    with _LOCK:
        conn = _connect()
        try:
            rows = conn.execute(
                "SELECT * FROM projects ORDER BY created_at DESC LIMIT ?", (limit,)
            ).fetchall()
            return [_deserialize_project(r) for r in rows]
        finally:
            conn.close()


def delete_project(project_id: str) -> bool:
    if not is_valid_id(project_id):
        return False
    with _LOCK:
        conn = _connect()
        try:
            cur = conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
            conn.commit()
            deleted = cur.rowcount > 0
        finally:
            conn.close()
    pdir = resolve_existing_project_dir(project_id)
    if pdir is not None:
        shutil.rmtree(pdir, ignore_errors=True)
    return deleted


def delete_upload_if_unused(upload_id: str) -> None:
    if not is_valid_id(upload_id):
        return
    with _LOCK:
        conn = _connect()
        try:
            count = conn.execute(
                "SELECT COUNT(*) FROM projects WHERE upload_id = ?", (upload_id,)
            ).fetchone()[0]
            if count == 0:
                row = conn.execute("SELECT path FROM uploads WHERE id = ?", (upload_id,)).fetchone()
                if row:
                    p = Path(row["path"]).resolve()
                    if p.is_file() and _is_within(p, UPLOADS_DIR):
                        p.unlink(missing_ok=True)
                conn.execute("DELETE FROM uploads WHERE id = ?", (upload_id,))
                conn.commit()
        finally:
            conn.close()
