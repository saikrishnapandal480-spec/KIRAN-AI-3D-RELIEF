"""Model discovery, Hugging Face cache lookup, runtime readiness checks, and on-demand downloads."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..config import HF_HUB_CACHE, MODEL_REGISTRY, MODELS_DIR


def _pkg_installed(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


def resolve_local_hf_snapshot(repo_id: str, expected_subpath: Optional[str] = None) -> Optional[Path]:
    """Locate a cached Hugging Face model snapshot without touching the network."""
    slug = repo_id.replace("/", "--")

    def _matches(snap: Path) -> bool:
        if expected_subpath:
            target = snap / expected_subpath
            return target.is_file() and target.stat().st_size > 1024
        return any(
            snap.rglob(pat)
            for pat in ("*.safetensors", "*.bin", "*.onnx", "*.pt", "*.pth")
        )

    # 1. Check configured KIRAN_MODELS_DIR / DATA_DIR/models (supports multiple layouts)
    candidates = [
        MODELS_DIR / slug,
        MODELS_DIR / f"models--{slug}",
    ]
    for custom_dir in candidates:
        if custom_dir.is_dir():
            if _matches(custom_dir):
                return custom_dir
            snap_root = custom_dir / "snapshots"
            if snap_root.is_dir():
                for snap in sorted(
                    (p for p in snap_root.iterdir() if p.is_dir()),
                    key=lambda p: p.stat().st_mtime,
                    reverse=True,
                ):
                    if _matches(snap):
                        return snap

    # 2. Check standard Hugging Face Hub cache (reuses developer/user cache without redownloading)
    hub_dir = HF_HUB_CACHE / f"models--{slug}" / "snapshots"
    if not hub_dir.exists():
        return None
    snapshots = sorted(
        (p for p in hub_dir.iterdir() if p.is_dir()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    for snap in snapshots:
        if _matches(snap):
            return snap
    return None


def get_model_status(model_id: str) -> Dict[str, Any]:
    spec = MODEL_REGISTRY[model_id]
    backend = spec["backend"]
    local_snap = resolve_local_hf_snapshot(spec["repo_id"], spec.get("onnx_subpath"))

    runtime_ready = False
    status_note = ""
    if backend == "onnxruntime":
        runtime_ready = _pkg_installed("onnxruntime")
        if local_snap:
            status_note = "Cached locally and ready for immediate offline inference."
        else:
            status_note = "Requires downloading ONNX weights from Hugging Face."
    elif backend == "transformers":
        runtime_ready = _pkg_installed("transformers") and _pkg_installed("torch")
        status_note = (
            "Cached locally." if local_snap else "Will download on demand via Hugging Face Transformers."
        )
    elif backend == "diffusers":
        runtime_ready = _pkg_installed("diffusers") and _pkg_installed("torch")
        if not runtime_ready:
            status_note = "Install diffusers + RTX CUDA GPU (see requirements-gpu.txt) for Marigold diffusion depth."
        elif not local_snap:
            status_note = "Ready to download Marigold v1.1 (~3.4 GB) on RTX 4050+ GPUs."
        else:
            status_note = "Cached locally and ready."
    elif backend == "torchvision":
        runtime_ready = _pkg_installed("torchvision") and _pkg_installed("torch")
        status_note = "Available via Torchvision (downloads weights automatically on first use)."
    elif backend == "mediapipe":
        runtime_ready = _pkg_installed("mediapipe")
        local_snap = Path("builtin") if runtime_ready else None
        status_note = (
            "Built-in MediaPipe 478-landmark Face Mesh ready."
            if runtime_ready
            else "Install mediapipe package (fallback: OpenCV anatomical landmarks)."
        )

    return {
        "id": spec["id"],
        "name": spec["name"],
        "family": spec["family"],
        "task": spec["task"],
        "repo_id": spec["repo_id"],
        "backend": backend,
        "license": spec["license"],
        "vram_gb": spec["vram_gb"],
        "ram_gb": spec["ram_gb"],
        "size_mb": spec["size_mb"],
        "quality_rank": spec["quality_rank"],
        "description": spec["description"],
        "available_local": local_snap is not None,
        "local_path": str(local_snap) if local_snap and str(local_snap) != "builtin" else None,
        "runtime_ready": runtime_ready,
        "status_note": status_note,
    }


def list_all_models() -> List[Dict[str, Any]]:
    return [get_model_status(mid) for mid in MODEL_REGISTRY]


def list_public_models() -> List[Dict[str, Any]]:
    """Return model metadata safe for public APIs (never leaks local filesystem paths)."""
    items: List[Dict[str, Any]] = []
    for mid in MODEL_REGISTRY:
        info = get_model_status(mid)
        info.pop("local_path", None)
        items.append(info)
    return items


def select_best_depth_model(requested: str = "auto", prefer_quality: str = "high") -> str:
    """
    Pick the highest-performing actually-available AI depth model.
    Never falls back to brightness/grayscale fake 3D.
    """
    if requested and requested != "auto" and requested in MODEL_REGISTRY:
        info = get_model_status(requested)
        if info["runtime_ready"] and info["available_local"]:
            return requested
        if info["runtime_ready"] and info["backend"] in ("onnxruntime", "transformers", "diffusers"):
            # Caller may attempt download if online; otherwise fall through to best local
            pass

    if prefer_quality == "draft":
        order = [
            "depth-anything-v2-small-onnx",
            "depth-anything-v2-large-onnx",
            "depth-anything-v2-small-hf",
            "midas-dpt-hybrid",
        ]
    else:
        order = [
            "depth-anything-v2-large-onnx",
            "depth-anything-v2-large-hf",
            "marigold-depth-v1-1",
            "zoedepth-nyu-kitti",
            "depth-anything-v2-small-onnx",
            "depth-anything-v2-small-hf",
            "midas-dpt-hybrid",
        ]

    # Prefer locally cached + runtime-ready first (zero download stall, 100% real AI!)
    for mid in order:
        st = get_model_status(mid)
        if st["runtime_ready"] and st["available_local"]:
            return mid

    # Next prefer runtime-ready (will download if internet is enabled)
    for mid in order:
        st = get_model_status(mid)
        if st["runtime_ready"]:
            return mid

    raise RuntimeError(
        "Required AI depth model weights were not found locally. "
        "Install the model pack into your KIRAN_MODELS_DIR folder or Hugging Face cache "
        "(onnx-community/depth-anything-v2-large or onnx-community/depth-anything-v2-small)."
    )


def download_model(model_id: str) -> Dict[str, Any]:
    """Download a registered model into backend/data/models or Hugging Face cache."""
    if model_id not in MODEL_REGISTRY:
        raise ValueError(f"Unknown model ID: {model_id}")
    spec = MODEL_REGISTRY[model_id]
    if spec["backend"] == "mediapipe":
        return get_model_status(model_id)
    if spec["backend"] == "torchvision":
        import torchvision  # type: ignore
        torchvision.models.segmentation.deeplabv3_resnet50(weights="DEFAULT")
        return get_model_status(model_id)

    from huggingface_hub import snapshot_download  # type: ignore

    allow_patterns = None
    if spec["backend"] == "onnxruntime" and spec.get("onnx_subpath"):
        allow_patterns = [spec["onnx_subpath"], "*.json"]

    local_path = snapshot_download(
        repo_id=spec["repo_id"],
        allow_patterns=allow_patterns,
        resume_download=True,
    )
    info = get_model_status(model_id)
    info["local_path"] = local_path
    return info
