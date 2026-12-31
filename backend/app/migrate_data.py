"""
Safe, non-destructive KIRAN AI 3D RELIEF data directory migration helper.

Copies an existing recognized KIRAN data directory (kiran_relief.db, uploads/, projects/)
into a target directory (e.g. %APPDATA%\\KiranAI3DRelief\\data).

Safety guarantees:
  - NEVER deletes or modifies the source directory.
  - Creates a timestamped backup of the destination BEFORE copying if destination has data.
  - Never silently overwrites existing files (requires explicit --overwrite).
"""

from __future__ import annotations

import argparse
import os
import shutil
import sqlite3
from datetime import datetime
from pathlib import Path


def _is_kiran_data_dir(path: Path) -> bool:
    return path.is_dir() and (path / "kiran_relief.db").is_file()


def _verify_sqlite(db_path: Path) -> tuple[bool, int]:
    try:
        conn = sqlite3.connect(str(db_path))
        cur = conn.execute("SELECT COUNT(*) FROM projects")
        count = int(cur.fetchone()[0])
        conn.close()
        return True, count
    except Exception:
        return False, 0


def migrate_data_directory(
    source_dir: Path,
    dest_dir: Path,
    *,
    overwrite: bool = False,
) -> dict:
    src = source_dir.expanduser().resolve()
    dst = dest_dir.expanduser().resolve()

    if not _is_kiran_data_dir(src):
        raise ValueError(f"Source is not a recognized KIRAN data directory (missing kiran_relief.db): {src}")
    if src == dst:
        raise ValueError("Source and destination directories are identical.")

    ok_src, src_projects = _verify_sqlite(src / "kiran_relief.db")
    if not ok_src:
        raise ValueError("Source kiran_relief.db could not be verified as a valid KIRAN SQLite database.")

    backup_path = None
    if dst.exists() and any(dst.iterdir()):
        if not overwrite:
            raise FileExistsError(
                f"Destination already contains data: {dst}. "
                "Re-run with --overwrite to create a backup and replace."
            )
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        backup_path = dst.parent / f"{dst.name}.backup-{stamp}"
        shutil.copytree(dst, backup_path)

    dst.mkdir(parents=True, exist_ok=True)
    copied_files = 0

    # Copy SQLite database (and preserve integrity check)
    src_db = src / "kiran_relief.db"
    dst_db = dst / "kiran_relief.db"
    shutil.copy2(src_db, dst_db)
    copied_files += 1

    # Copy uploads/ and projects/ non-destructively
    for sub in ("uploads", "projects"):
        src_sub = src / sub
        if not src_sub.is_dir():
            continue
        dst_sub = dst / sub
        dst_sub.mkdir(parents=True, exist_ok=True)
        for root, _, files in os.walk(src_sub):
            rel_root = Path(root).relative_to(src_sub)
            target_root = dst_sub / rel_root
            target_root.mkdir(parents=True, exist_ok=True)
            for fn in files:
                s_file = Path(root) / fn
                t_file = target_root / fn
                if t_file.exists() and not overwrite:
                    continue
                shutil.copy2(s_file, t_file)
                copied_files += 1

    ok_dst, dst_projects = _verify_sqlite(dst_db)
    if not ok_dst:
        raise RuntimeError("Destination database integrity check failed after copy.")

    return {
        "source": str(src),
        "destination": str(dst),
        "backup": str(backup_path) if backup_path else None,
        "copied_files": copied_files,
        "source_projects": src_projects,
        "destination_projects": dst_projects,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Non-destructively migrate KIRAN AI 3D RELIEF data directory.")
    parser.add_argument("--source", required=True, help="Existing KIRAN data directory (containing kiran_relief.db)")
    default_dst = Path(os.environ.get("APPDATA", Path.home())) / "KiranAI3DRelief" / "data"
    parser.add_argument("--dest", default=str(default_dst), help=f"Destination directory (default: {default_dst})")
    parser.add_argument("--overwrite", action="store_true", help="Back up existing destination data before importing")
    args = parser.parse_args()

    res = migrate_data_directory(Path(args.source), Path(args.dest), overwrite=args.overwrite)
    print("Migration complete:")
    for k, v in res.items():
        print(f"  {k}: {v}")


if __name__ == "__main__":
    main()
