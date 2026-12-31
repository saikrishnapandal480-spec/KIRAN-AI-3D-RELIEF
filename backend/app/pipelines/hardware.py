"""Hardware profiler for NVIDIA RTX GPUs (including RTX 4050 6GB), CUDA, and CPU fallback."""

from __future__ import annotations

import gc
import os
import subprocess
from typing import Any, Dict, List, Optional

import psutil

from ..config import PROJECTS_DIR


def _query_nvidia_smi() -> Optional[Dict[str, Any]]:
    try:
        out = subprocess.check_output(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.total,memory.free",
                "--format=csv,noheader,nounits",
            ],
            stderr=subprocess.DEVNULL,
            timeout=3,
        ).decode("utf-8", errors="ignore").strip()
        if not out:
            return None
        first = out.splitlines()[0].split(",")
        if len(first) >= 3:
            return {
                "name": first[0].strip(),
                "total_gb": round(float(first[1].strip()) / 1024.0, 2),
                "free_gb": round(float(first[2].strip()) / 1024.0, 2),
            }
    except Exception:
        return None
    return None


def get_onnx_providers() -> List[str]:
    try:
        import onnxruntime as ort
        return list(ort.get_available_providers())
    except Exception:
        return []


def detect_hardware() -> Dict[str, Any]:
    cpu_count = os.cpu_count() or 4
    vm = psutil.virtual_memory()
    ram_total_gb = round(vm.total / (1024 ** 3), 2)
    ram_available_gb = round(vm.available / (1024 ** 3), 2)
    disk_free_gb = round(psutil.disk_usage(str(PROJECTS_DIR)).free / (1024 ** 3), 2)

    cuda_available = False
    gpu_name: Optional[str] = None
    vram_total_gb = 0.0
    vram_free_gb = 0.0
    torch_version: Optional[str] = None
    warnings: List[str] = []

    try:
        import torch  # type: ignore
        torch_version = getattr(torch, "__version__", None)
        if torch.cuda.is_available():
            cuda_available = True
            props = torch.cuda.get_device_properties(0)
            gpu_name = props.name
            vram_total_gb = round(props.total_memory / (1024 ** 3), 2)
            free_b, _ = torch.cuda.mem_get_info(0)
            vram_free_gb = round(free_b / (1024 ** 3), 2)
    except Exception:
        pass

    if not cuda_available:
        smi = _query_nvidia_smi()
        if smi:
            gpu_name = f"{smi['name']} (CUDA runtime not installed in Python)"
            vram_total_gb = smi["total_gb"]
            vram_free_gb = smi["free_gb"]
            warnings.append(
                "NVIDIA GPU detected, but PyTorch CUDA / onnxruntime-gpu is not installed. Run scripts/setup_gpu.ps1 to enable RTX acceleration."
            )

    onnx_providers = get_onnx_providers()
    has_onnx_cuda = "CUDAExecutionProvider" in onnx_providers
    has_dml = "DmlExecutionProvider" in onnx_providers

    if cuda_available or has_onnx_cuda:
        device = "cuda"
        if vram_total_gb >= 8.0:
            recommended_quality = "maximum"
            recommended_model = "depth-anything-v2-large-onnx"
            recommended_tile_size = 518
        elif vram_total_gb >= 5.0:
            # Tuned specifically for RTX 4050 (6 GB VRAM)
            recommended_quality = "ultra"
            recommended_model = "depth-anything-v2-large-onnx"
            recommended_tile_size = 518
        else:
            recommended_quality = "high"
            recommended_model = "depth-anything-v2-small-onnx"
            recommended_tile_size = 518
    elif has_dml:
        device = "directml"
        recommended_quality = "high"
        recommended_model = "depth-anything-v2-large-onnx"
        recommended_tile_size = 518
    else:
        device = "cpu"
        if ram_total_gb >= 12.0:
            recommended_quality = "high"
            recommended_model = "depth-anything-v2-large-onnx"
            recommended_tile_size = 518
        else:
            recommended_quality = "draft"
            recommended_model = "depth-anything-v2-small-onnx"
            recommended_tile_size = 392
        warnings.append(
            "Running on CPU fallback. Depth Anything V2 Large runs accurately on CPU; GPU (NVIDIA RTX 4050+) accelerates Ultra/Maximum tiled inference by ~10-25x."
        )

    return {
        "device": device,
        "cuda_available": cuda_available,
        "gpu_name": gpu_name,
        "vram_total_gb": vram_total_gb,
        "vram_free_gb": vram_free_gb,
        "cpu_count": cpu_count,
        "ram_total_gb": ram_total_gb,
        "ram_available_gb": ram_available_gb,
        "disk_free_gb": disk_free_gb,
        "onnx_providers": onnx_providers,
        "torch_version": torch_version,
        "recommended_quality": recommended_quality,
        "recommended_model": recommended_model,
        "recommended_tile_size": recommended_tile_size,
        "warnings": warnings,
    }


def get_public_hardware_status() -> Dict[str, Any]:
    """
    Return sanitized compute capability profile safe for public API responses.
    Omits host GPU name, CPU count, RAM/disk sizes, driver details, and library versions
    unless EXPOSE_HARDWARE_DETAILS=true is explicitly set server-side.
    """
    from ..config import EXPOSE_HARDWARE_DETAILS

    full = detect_hardware()
    if EXPOSE_HARDWARE_DETAILS:
        return full

    is_gpu = full["device"] in ("cuda", "directml")
    public_warnings: List[str] = []
    if not is_gpu:
        public_warnings.append(
            "Backend is operating in CPU mode. Generation takes slightly longer than GPU-accelerated processing."
        )
    return {
        "device": "gpu" if is_gpu else "cpu",
        "cuda_available": bool(full["cuda_available"]),
        "gpu_name": None,
        "vram_total_gb": 0.0,
        "vram_free_gb": 0.0,
        "cpu_count": 0,
        "ram_total_gb": 0.0,
        "ram_available_gb": 0.0,
        "disk_free_gb": 0.0,
        "onnx_providers": [],
        "torch_version": None,
        "recommended_quality": full["recommended_quality"],
        "recommended_model": full["recommended_model"],
        "recommended_tile_size": full["recommended_tile_size"],
        "warnings": public_warnings,
    }


def free_memory() -> None:
    """Release unused Python/CUDA memory between heavy pipeline stages."""
    gc.collect()
    try:
        import torch  # type: ignore
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass
