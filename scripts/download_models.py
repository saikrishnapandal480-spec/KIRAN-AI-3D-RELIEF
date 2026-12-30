"""CLI helper to download and verify AI foundation models for KIRAN AI 3D RELIEF."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend.app.config import MODEL_REGISTRY
from backend.app.pipelines.model_manager import download_model, list_all_models


def main() -> None:
    parser = argparse.ArgumentParser(description="Download AI models for KIRAN AI 3D RELIEF")
    parser.add_argument(
        "models",
        nargs="*",
        help="Model IDs to download (omit to list all models and their cache status)",
    )
    parser.add_argument("--recommended", action="store_true", help="Download Depth Anything V2 Large + Small ONNX + SegFormer")
    args = parser.parse_args()

    if not args.models and not args.recommended:
        print("=== KIRAN AI 3D RELIEF — Registered AI Models ===")
        for m in list_all_models():
            state = "CACHED" if m["available_local"] else "MISSING"
            rt = "READY" if m["runtime_ready"] else "NO_RUNTIME"
            print(f"  [{state:7}] [{rt:10}] {m['id']:30} ~{m['size_mb']:4}MB  ({m['license']})")
        print("\nRun: python scripts/download_models.py --recommended")
        return

    targets = args.models
    if args.recommended:
        targets = [
            "depth-anything-v2-large-onnx",
            "depth-anything-v2-small-onnx",
            "segformer-b2-human",
        ]

    for mid in targets:
        if mid not in MODEL_REGISTRY:
            print(f"ERROR: Unknown model ID '{mid}'")
            continue
        print(f"Downloading {mid} ({MODEL_REGISTRY[mid]['repo_id']})...")
        info = download_model(mid)
        print(f"  -> Ready at: {info.get('local_path')}")


if __name__ == "__main__":
    main()
