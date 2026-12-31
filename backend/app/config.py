"""Central configuration, paths, quality presets, and AI model registry."""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Set

APP_NAME = "KIRAN AI 3D RELIEF"
APP_VERSION = "1.0.0"


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _env_int(name: str, default: int, *, min_val: int = 1, max_val: int | None = None) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        val = int(raw.strip())
    except ValueError:
        return default
    val = max(min_val, val)
    if max_val is not None:
        val = min(max_val, val)
    return val


def _env_origins(name: str, default: List[str]) -> List[str]:
    raw = os.environ.get(name)
    if not raw or not raw.strip():
        return list(default)
    origins: List[str] = []
    for item in raw.split(","):
        cleaned = item.strip().rstrip("/")
        # Strictly forbid wildcard origins for secure cross-origin deployment
        if not cleaned or cleaned == "*" or "://" not in cleaned:
            continue
        if cleaned not in origins:
            origins.append(cleaned)
    return origins or list(default)


if getattr(sys, "frozen", False):
    ROOT_DIR = Path(sys.executable).resolve().parent
    BACKEND_DIR = ROOT_DIR
else:
    ROOT_DIR = Path(__file__).resolve().parents[2]
    BACKEND_DIR = ROOT_DIR / "backend"

# Production-safe configurable data directory (defaults to backend/data/ in dev)
_data_dir_env = os.environ.get("KIRAN_DATA_DIR", "").strip()
DATA_DIR = (
    Path(_data_dir_env).expanduser().resolve()
    if _data_dir_env
    else (BACKEND_DIR / "data").resolve()
)
UPLOADS_DIR = DATA_DIR / "uploads"
PROJECTS_DIR = DATA_DIR / "projects"

# Configurable AI model directory (defaults to DATA_DIR/models; HF cache also searched)
_models_dir_env = os.environ.get("KIRAN_MODELS_DIR", "").strip()
MODELS_DIR = (
    Path(_models_dir_env).expanduser().resolve()
    if _models_dir_env
    else (DATA_DIR / "models").resolve()
)
DB_PATH = DATA_DIR / "kiran_relief.db"

for _d in (DATA_DIR, UPLOADS_DIR, PROJECTS_DIR, MODELS_DIR):
    _d.mkdir(parents=True, exist_ok=True)

# Security & deployment settings (server-side only; never expose secrets to frontend)
ALLOWED_ORIGINS: List[str] = _env_origins(
    "ALLOWED_ORIGINS",
    ["http://127.0.0.1:5173", "http://localhost:5173"],
)
ENABLE_PUBLIC_MODEL_DOWNLOADS: bool = _env_bool("ENABLE_PUBLIC_MODEL_DOWNLOADS", False)
EXPOSE_HARDWARE_DETAILS: bool = _env_bool("EXPOSE_HARDWARE_DETAILS", False)
TRUST_PROXY_HEADERS: bool = _env_bool("TRUST_PROXY_HEADERS", False)

MAX_UPLOAD_MB: int = _env_int("MAX_UPLOAD_MB", 60, min_val=1, max_val=200)
MAX_UPLOAD_BYTES: int = MAX_UPLOAD_MB * 1024 * 1024
UPLOAD_CHUNK_BYTES: int = 1024 * 1024  # 1 MB streaming chunks
MAX_IMAGE_PIXELS: int = _env_int("MAX_IMAGE_PIXELS", 48_000_000, min_val=1_000_000, max_val=120_000_000)
MAX_IMAGE_DIMENSION: int = _env_int("MAX_IMAGE_DIMENSION", 12000, min_val=512, max_val=20000)
MAX_REBUILD_B64_BYTES: int = _env_int("MAX_REBUILD_MB", 16, min_val=1, max_val=48) * 1024 * 1024

MAX_BATCH_SIZE: int = _env_int("MAX_BATCH_SIZE", 5, min_val=1, max_val=20)
MAX_PENDING_JOBS: int = _env_int("MAX_PENDING_JOBS", 12, min_val=1, max_val=100)
RATE_LIMIT_UPLOADS_PER_MIN: int = _env_int("RATE_LIMIT_UPLOADS_PER_MIN", 20, min_val=1, max_val=600)
RATE_LIMIT_GENERATE_PER_MIN: int = _env_int("RATE_LIMIT_GENERATE_PER_MIN", 15, min_val=1, max_val=600)
RATE_LIMIT_REBUILD_PER_MIN: int = _env_int("RATE_LIMIT_REBUILD_PER_MIN", 30, min_val=1, max_val=600)
SSE_KEEPALIVE_SEC: float = 15.0

PUBLIC_PROJECT_FILES: Set[str] = {
    "source_framed.png",
    "depth_preview.png",
    "depth_editable.png",
    "normal_preview.png",
    "model.glb",
    "subject_mask.png",
    "face_skin_mask.png",
    "hair_mask.png",
    "clothing_mask.png",
    "foliage_mask.png",
}

# Hugging Face cache discovery (reuses existing cached models automatically)
HF_CACHE_HOME = Path(
    os.environ.get("HF_HOME", Path.home() / ".cache" / "huggingface")
)
HF_HUB_CACHE = Path(
    os.environ.get("HUGGINGFACE_HUB_CACHE", HF_CACHE_HOME / "hub")
)

# Quality presets controlling AI resolution, tiling, detail refinement, and mesh density
QUALITY_PRESETS: Dict[str, Dict[str, Any]] = {
    "draft": {
        "label": "Draft Preview",
        "description": "Fast interactive preview using compact AI inference and lower mesh grid.",
        "inference_size": 518,
        "tile_enabled": False,
        "tile_size": 518,
        "tile_overlap": 0.25,
        "preferred_model": "depth-anything-v2-small-onnx",
        "mesh_grid_max": 260,
        "detail_passes": 1,
        "enable_multi_scale": False,
        "enable_face_refinement": True,
        "target_relief_smoothness": 0.28,
        "max_image_dim": 1280,
    },
    "high": {
        "label": "High Quality",
        "description": "Balanced photographic detail and depth fidelity using Depth Anything V2 Large.",
        "inference_size": 518,
        "tile_enabled": True,
        "tile_size": 518,
        "tile_overlap": 0.30,
        "preferred_model": "depth-anything-v2-large-onnx",
        "mesh_grid_max": 420,
        "detail_passes": 2,
        "enable_multi_scale": True,
        "enable_face_refinement": True,
        "target_relief_smoothness": 0.18,
        "max_image_dim": 1920,
    },
    "ultra": {
        "label": "Ultra Quality",
        "description": "Multi-scale tiled AI depth fusion, enhanced facial geometry, and high-res mesh.",
        "inference_size": 518,
        "tile_enabled": True,
        "tile_size": 518,
        "tile_overlap": 0.35,
        "preferred_model": "depth-anything-v2-large-onnx",
        "mesh_grid_max": 620,
        "detail_passes": 3,
        "enable_multi_scale": True,
        "enable_face_refinement": True,
        "target_relief_smoothness": 0.12,
        "max_image_dim": 2560,
    },
    "maximum": {
        "label": "Maximum Detail",
        "description": "Full tiled Depth Anything V2 ensemble, micro-detail preservation, CNC-grade dense mesh.",
        "inference_size": 518,
        "tile_enabled": True,
        "tile_size": 518,
        "tile_overlap": 0.40,
        "preferred_model": "depth-anything-v2-large-onnx",
        "mesh_grid_max": 860,
        "detail_passes": 4,
        "enable_multi_scale": True,
        "enable_face_refinement": True,
        "target_relief_smoothness": 0.08,
        "max_image_dim": 3072,
    },
}

# Supported AI model registry (accurate licensing, VRAM/RAM guidance, backend type)
MODEL_REGISTRY: Dict[str, Dict[str, Any]] = {
    "depth-anything-v2-large-onnx": {
        "id": "depth-anything-v2-large-onnx",
        "name": "Depth Anything V2 Large (ONNX)",
        "family": "Depth Anything V2",
        "task": "depth_estimation",
        "repo_id": "onnx-community/depth-anything-v2-large",
        "onnx_subpath": "onnx/model.onnx",
        "backend": "onnxruntime",
        "license": "CC-BY-NC-4.0 (research/non-commercial; check Apache-2.0 Small/Base for commercial)",
        "vram_gb": 2.5,
        "ram_gb": 4.0,
        "size_mb": 1275,
        "quality_rank": 100,
        "description": "Highest-accuracy monocular relative depth foundation model (ViT-L backbone). Best for faces, anatomy, clothing folds, foliage, and complex scenes.",
    },
    "depth-anything-v2-small-onnx": {
        "id": "depth-anything-v2-small-onnx",
        "name": "Depth Anything V2 Small (ONNX)",
        "family": "Depth Anything V2",
        "task": "depth_estimation",
        "repo_id": "onnx-community/depth-anything-v2-small",
        "onnx_subpath": "onnx/model.onnx",
        "backend": "onnxruntime",
        "license": "Apache-2.0 (commercial friendly)",
        "vram_gb": 0.8,
        "ram_gb": 1.2,
        "size_mb": 95,
        "quality_rank": 78,
        "description": "Fast, commercially permissive Apache-2.0 Depth Anything V2 model (ViT-S). Ideal for Draft Previews, low-VRAM GPUs, and multi-scale ensemble fusion.",
    },
    "depth-anything-v2-large-hf": {
        "id": "depth-anything-v2-large-hf",
        "name": "Depth Anything V2 Large (PyTorch HF)",
        "family": "Depth Anything V2",
        "task": "depth_estimation",
        "repo_id": "depth-anything/Depth-Anything-V2-Large-hf",
        "backend": "transformers",
        "license": "CC-BY-NC-4.0",
        "vram_gb": 3.5,
        "ram_gb": 4.5,
        "size_mb": 1340,
        "quality_rank": 99,
        "description": "Native PyTorch Transformers checkpoint for Depth Anything V2 Large with FP16 CUDA optimization on RTX GPUs.",
    },
    "depth-anything-v2-small-hf": {
        "id": "depth-anything-v2-small-hf",
        "name": "Depth Anything V2 Small (PyTorch HF)",
        "family": "Depth Anything V2",
        "task": "depth_estimation",
        "repo_id": "depth-anything/Depth-Anything-V2-Small-hf",
        "backend": "transformers",
        "license": "Apache-2.0",
        "vram_gb": 1.0,
        "ram_gb": 1.5,
        "size_mb": 100,
        "quality_rank": 77,
        "description": "Native PyTorch Apache-2.0 Depth Anything V2 Small model.",
    },
    "marigold-depth-v1-1": {
        "id": "marigold-depth-v1-1",
        "name": "Marigold Depth v1.1 (Diffusion)",
        "family": "Marigold",
        "task": "depth_estimation",
        "repo_id": "prs-eth/marigold-depth-v1-1",
        "backend": "diffusers",
        "license": "Apache-2.0",
        "vram_gb": 5.5,
        "ram_gb": 8.0,
        "size_mb": 3400,
        "quality_rank": 98,
        "description": "Diffusion-based affine-invariant monocular depth estimator excelling at sharp micro-edges and hair/foliage boundaries. Recommended on RTX 4050 6GB+ with FP16 slicing.",
    },
    "zoedepth-nyu-kitti": {
        "id": "zoedepth-nyu-kitti",
        "name": "ZoeDepth (Metric Depth)",
        "family": "ZoeDepth",
        "task": "depth_estimation",
        "repo_id": "Intel/zoedepth-nyu-kitti",
        "backend": "transformers",
        "license": "MIT",
        "vram_gb": 3.0,
        "ram_gb": 4.0,
        "size_mb": 1400,
        "quality_rank": 86,
        "description": "Metric depth estimator useful for consistent architectural and outdoor scene depth proportionality.",
    },
    "midas-dpt-hybrid": {
        "id": "midas-dpt-hybrid",
        "name": "MiDaS DPT-Hybrid",
        "family": "MiDaS",
        "task": "depth_estimation",
        "repo_id": "Intel/dpt-hybrid-midas",
        "backend": "transformers",
        "license": "MIT",
        "vram_gb": 1.8,
        "ram_gb": 2.5,
        "size_mb": 490,
        "quality_rank": 74,
        "description": "Classic Intel DPT-Hybrid monocular depth network with permissive MIT license.",
    },
    "segformer-b2-human": {
        "id": "segformer-b2-human",
        "name": "SegFormer Human/Face/Hair Parsing",
        "family": "SegFormer",
        "task": "segmentation",
        "repo_id": "mattmdjaga/segformer_b2_clothes",
        "backend": "transformers",
        "license": "MIT",
        "vram_gb": 1.2,
        "ram_gb": 1.8,
        "size_mb": 110,
        "quality_rank": 92,
        "description": "Semantic parser separating face, hair, skin, upper/lower clothes, hats, scarves, jewelry regions, and background.",
    },
    "deeplabv3-resnet50": {
        "id": "deeplabv3-resnet50",
        "name": "DeepLabV3 ResNet-50 (Torchvision)",
        "family": "DeepLabV3",
        "task": "segmentation",
        "repo_id": "torchvision/deeplabv3_resnet50",
        "backend": "torchvision",
        "license": "BSD-3-Clause",
        "vram_gb": 1.0,
        "ram_gb": 1.5,
        "size_mb": 160,
        "quality_rank": 82,
        "description": "Semantic segmentation separating people, animals, plants, birds, vehicles, furniture, and background layers.",
    },
    "mediapipe-face-mesh": {
        "id": "mediapipe-face-mesh",
        "name": "MediaPipe Face Mesh (478 Landmarks)",
        "family": "MediaPipe",
        "task": "face_geometry",
        "repo_id": "google/mediapipe-face-mesh",
        "backend": "mediapipe",
        "license": "Apache-2.0",
        "vram_gb": 0.1,
        "ram_gb": 0.25,
        "size_mb": 8,
        "quality_rank": 96,
        "description": "Real-time dense 468/478-point 3D facial landmark detector for eyes, eyelids, eyebrows, nose, nostrils, lips, teeth area, jaw, cheeks, and ears.",
    },
}

# Material density lookup (g/cm^3) for CNC weight estimation
MATERIAL_PRESETS: Dict[str, Dict[str, Any]] = {
    "teak": {"label": "Teak Wood", "density_g_cm3": 0.66, "color": "#8b5a2b", "roughness": 0.62, "metalness": 0.04, "recommended_stepover": 0.12},
    "rosewood": {"label": "Rosewood", "density_g_cm3": 0.85, "color": "#54231c", "roughness": 0.45, "metalness": 0.05, "recommended_stepover": 0.10},
    "mdf": {"label": "MDF", "density_g_cm3": 0.72, "color": "#b89f7c", "roughness": 0.88, "metalness": 0.02, "recommended_stepover": 0.15},
    "natural_wood": {"label": "Natural Wood", "density_g_cm3": 0.58, "color": "#c9a473", "roughness": 0.74, "metalness": 0.02, "recommended_stepover": 0.14},
    "marble": {"label": "Marble", "density_g_cm3": 2.71, "color": "#e8e6e1", "roughness": 0.22, "metalness": 0.04, "recommended_stepover": 0.08},
    "stone": {"label": "Stone", "density_g_cm3": 2.50, "color": "#8d8e8a", "roughness": 0.86, "metalness": 0.03, "recommended_stepover": 0.12},
    "brass": {"label": "Brass", "density_g_cm3": 8.50, "color": "#c9a24a", "roughness": 0.26, "metalness": 0.94, "recommended_stepover": 0.06},
    "bronze": {"label": "Bronze", "density_g_cm3": 8.80, "color": "#8c6239", "roughness": 0.30, "metalness": 0.90, "recommended_stepover": 0.06},
    "silver": {"label": "Silver", "density_g_cm3": 10.49, "color": "#d9dde2", "roughness": 0.18, "metalness": 0.98, "recommended_stepover": 0.05},
    "custom": {"label": "Custom Material", "density_g_cm3": 1.20, "color": "#a0a8b4", "roughness": 0.45, "metalness": 0.20, "recommended_stepover": 0.10},
}

PIPELINE_STAGES = [
    ("stage_01_analysis", "Original Image Analysis"),
    ("stage_02_subject", "Subject Detection"),
    ("stage_03_face", "Face Detection & Landmarks"),
    ("stage_04_segmentation", "Semantic Segmentation"),
    ("stage_05_ai_depth", "AI Depth Estimation"),
    ("stage_06_depth_refinement", "Depth Map Refinement"),
    ("stage_07_face_geometry", "Facial Geometry Refinement"),
    ("stage_08_hair_clothing", "Hair & Clothing Detail Reconstruction"),
    ("stage_09_background", "Background Depth Reconstruction"),
    ("stage_10_fine_detail", "Fine-Detail Enhancement"),
    ("stage_11_multiscale", "Multi-Scale Depth Refinement"),
    ("stage_12_surface", "Surface Reconstruction"),
    ("stage_13_mesh", "3D Mesh Generation"),
    ("stage_14_optimize", "Mesh Optimization"),
    ("stage_15_cnc_validate", "CNC Validation"),
    ("stage_16_export", "STL & Multi-Format Export"),
]
