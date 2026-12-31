"""
Stage 5: Genuine AI Monocular Depth Estimation Hub.

Supports:
  - Depth Anything V2 Large (ONNX Runtime — cached locally, high fidelity ViT-L)
  - Depth Anything V2 Small (ONNX Runtime — cached locally, fast ViT-S Apache-2.0)
  - Depth Anything V2 Large / Small (PyTorch HuggingFace Transformers, FP16 on CUDA)
  - Marigold Depth v1.1 (Diffusers, FP16 with CPU offload for RTX 4050 6GB+)
  - ZoeDepth NYU-KITTI (HuggingFace Transformers metric depth)
  - MiDaS DPT-Hybrid (HuggingFace Transformers)

Features:
  - Seamless tiled high-resolution inference with robust affine least-squares alignment
    (a * tile + b ≈ global_depth) and cosine/Hann feather blending.
  - Multi-model ensemble fusion (e.g. DA-V2 Large + Small multi-scale blend).
  - Strict thread-safe LRU session caching with automatic OOM recovery.
  - ZERO brightness/grayscale fake 3D. Every depth map comes from real neural inference.
"""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import cv2
import numpy as np

from ..config import MODEL_REGISTRY
from .hardware import free_memory
from .image_analysis import plan_tiles
from .model_manager import get_model_status, resolve_local_hf_snapshot, select_best_depth_model

logger = logging.getLogger(__name__)

# ImageNet normalization used by Depth Anything V2 (DINOv2 backbone)
_IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
_IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


def _normalize_robust(depth: np.ndarray, low_pct: float = 0.5, high_pct: float = 99.5) -> np.ndarray:
    """Robustly normalize raw AI disparity/depth to float32 [0, 1] where 1.0 = closest."""
    arr = np.asarray(depth, dtype=np.float32)
    arr = np.nan_to_num(arr, nan=0.0, posinf=0.0, neginf=0.0)
    lo, hi = np.percentile(arr, [low_pct, high_pct])
    if hi - lo < 1e-6:
        lo, hi = float(arr.min()), float(arr.max())
    if hi - lo < 1e-6:
        return np.zeros_like(arr, dtype=np.float32)
    out = (arr - lo) / (hi - lo)
    return np.clip(out, 0.0, 1.0).astype(np.float32)


def _compute_multiple_of_14(h: int, w: int, target_size: int = 518) -> Tuple[int, int]:
    """Depth Anything V2 (ViT patch size 14) requires H, W to be multiples of 14."""
    scale = target_size / float(min(h, w))
    # Cap upper side to avoid excessive compute on extreme aspect ratios
    max_side = int(round(target_size * 1.45))
    nh = int(round(h * scale))
    nw = int(round(w * scale))
    if max(nh, nw) > max_side:
        s2 = max_side / float(max(nh, nw))
        nh = int(round(nh * s2))
        nw = int(round(nw * s2))
    nh = max(252, int(round(nh / 14.0)) * 14)
    nw = max(252, int(round(nw / 14.0)) * 14)
    return nh, nw


def _affine_align_to_reference(tile: np.ndarray, ref: np.ndarray) -> np.ndarray:
    """
    Align local tile relative depth to global reference depth via robust IRLS/Huber-like
    scale+shift fitting: min_{a,b} sum |a * tile + b - ref|.
    Ensures seamless scale consistency across overlapping high-res tiles.
    """
    t = tile.reshape(-1).astype(np.float64)
    r = ref.reshape(-1).astype(np.float64)
    # Trim extreme 3% tails to resist boundary outliers
    t_lo, t_hi = np.percentile(t, [3, 97])
    r_lo, r_hi = np.percentile(r, [3, 97])
    mask = (t >= t_lo) & (t <= t_hi) & (r >= r_lo) & (r <= r_hi)
    if np.count_nonzero(mask) < 64:
        mask = np.ones_like(t, dtype=bool)
    tm = t[mask]
    rm = r[mask]
    t_std = float(np.std(tm))
    r_std = float(np.std(rm))
    if t_std < 1e-6:
        return np.full_like(tile, float(np.median(rm)), dtype=np.float32)

    # Initial OLS fit
    A = np.vstack([tm, np.ones_like(tm)]).T
    scale, shift = np.linalg.lstsq(A, rm, rcond=None)[0]
    # Keep positive orientation (higher = closer)
    if scale <= 0.05:
        scale = max(0.15, r_std / t_std)
        shift = float(np.median(rm) - scale * np.median(tm))
    else:
        # One IRLS Huber refinement step
        resid = (scale * tm + shift) - rm
        delta = max(0.02, float(np.median(np.abs(resid))) * 1.5)
        weights = np.where(np.abs(resid) <= delta, 1.0, delta / (np.abs(resid) + 1e-9))
        sw = np.sqrt(weights)
        scale, shift = np.linalg.lstsq(A * sw[:, None], rm * sw, rcond=None)[0]
        if scale <= 0.05:
            scale = max(0.15, r_std / t_std)
            shift = float(np.median(rm) - scale * np.median(tm))
        # Prevent runaway contrast amplification on flat tiles (e.g., sky/wall)
        max_scale = max(1.8, (r_std / t_std) * 1.35)
        scale = float(np.clip(scale, 0.15, max_scale))

    aligned = tile.astype(np.float32) * float(scale) + float(shift)
    return aligned


def _feather_window(h: int, w: int) -> np.ndarray:
    """Smooth raised-cosine (Hann-like) blending window with non-zero floor."""
    wy = np.hanning(h + 2)[1:-1].astype(np.float32)
    wx = np.hanning(w + 2)[1:-1].astype(np.float32)
    win = np.outer(wy, wx)
    win = np.power(np.clip(win, 0.0, 1.0), 0.75) + 0.02
    return win.astype(np.float32)


class _DepthModelRunner:
    """Loads and caches genuine neural depth models with thread-safe inference."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sessions: Dict[str, Any] = {}
        self._active_order: List[str] = []

    def _evict_if_needed(self, max_cached: int = 2) -> None:
        while len(self._active_order) > max_cached:
            old_id = self._active_order.pop(0)
            self._sessions.pop(old_id, None)
            free_memory()

    def _touch(self, model_id: str) -> None:
        if model_id in self._active_order:
            self._active_order.remove(model_id)
        self._active_order.append(model_id)

    def _load_onnx_session(self, model_id: str) -> Dict[str, Any]:
        import onnxruntime as ort  # type: ignore

        spec = MODEL_REGISTRY[model_id]
        snap = resolve_local_hf_snapshot(spec["repo_id"], spec.get("onnx_subpath"))
        if snap is None:
            from huggingface_hub import hf_hub_download  # type: ignore
            onnx_path = Path(
                hf_hub_download(repo_id=spec["repo_id"], filename=spec["onnx_subpath"])
            )
        else:
            onnx_path = snap / spec["onnx_subpath"]

        avail = ort.get_available_providers()
        providers = []
        if "CUDAExecutionProvider" in avail:
            providers.append("CUDAExecutionProvider")
        if "DmlExecutionProvider" in avail:
            providers.append("DmlExecutionProvider")
        providers.append("CPUExecutionProvider")

        sess_opts = ort.SessionOptions()
        sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        sess_opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL

        session = ort.InferenceSession(str(onnx_path), sess_options=sess_opts, providers=providers)
        input_name = session.get_inputs()[0].name
        output_name = session.get_outputs()[0].name
        active_provider = session.get_providers()[0] if session.get_providers() else "CPUExecutionProvider"
        logger.info("Loaded ONNX depth model %s (%s) on %s", model_id, onnx_path, active_provider)
        return {
            "kind": "onnx",
            "session": session,
            "input_name": input_name,
            "output_name": output_name,
            "provider": active_provider,
            "path": str(onnx_path),
        }

    def _load_transformers_model(self, model_id: str) -> Dict[str, Any]:
        import torch  # type: ignore
        from transformers import AutoImageProcessor, AutoModelForDepthEstimation  # type: ignore

        spec = MODEL_REGISTRY[model_id]
        device = "cuda" if torch.cuda.is_available() else "cpu"
        dtype = torch.float16 if device == "cuda" else torch.float32
        processor = AutoImageProcessor.from_pretrained(spec["repo_id"])
        model = AutoModelForDepthEstimation.from_pretrained(
            spec["repo_id"], torch_dtype=dtype
        ).to(device)
        model.eval()
        return {
            "kind": "transformers",
            "processor": processor,
            "model": model,
            "device": device,
            "dtype": dtype,
            "provider": f"PyTorch-{device.upper()}",
        }

    def _load_marigold_model(self, model_id: str) -> Dict[str, Any]:
        import torch  # type: ignore
        from diffusers import MarigoldDepthPipeline  # type: ignore

        spec = MODEL_REGISTRY[model_id]
        device = "cuda" if torch.cuda.is_available() else "cpu"
        dtype = torch.float16 if device == "cuda" else torch.float32
        pipe = MarigoldDepthPipeline.from_pretrained(
            spec["repo_id"],
            variant="fp16" if device == "cuda" else None,
            torch_dtype=dtype,
        )
        if device == "cuda":
            # Optimized for 6 GB RTX 4050 VRAM
            pipe.enable_model_cpu_offload()
            if hasattr(pipe, "enable_attention_slicing"):
                pipe.enable_attention_slicing()
        else:
            pipe = pipe.to("cpu")
        return {
            "kind": "diffusers",
            "pipe": pipe,
            "device": device,
            "provider": f"Diffusers-{device.upper()}",
        }

    def get_loaded(self, model_id: str) -> Dict[str, Any]:
        with self._lock:
            if model_id in self._sessions:
                self._touch(model_id)
                return self._sessions[model_id]
            spec = MODEL_REGISTRY[model_id]
            backend = spec["backend"]
            if backend == "onnxruntime":
                entry = self._load_onnx_session(model_id)
            elif backend == "transformers":
                entry = self._load_transformers_model(model_id)
            elif backend == "diffusers":
                entry = self._load_marigold_model(model_id)
            else:
                raise ValueError(f"Unsupported depth backend: {backend}")
            self._sessions[model_id] = entry
            self._touch(model_id)
            self._evict_if_needed(max_cached=2)
            return entry

    def predict_single(
        self,
        model_id: str,
        rgb: np.ndarray,
        inference_size: int = 518,
    ) -> Tuple[np.ndarray, Dict[str, Any]]:
        """Run one genuine neural forward pass returning relative disparity [0..1] (1 = closest)."""
        h, w = rgb.shape[:2]
        entry = self.get_loaded(model_id)
        kind = entry["kind"]

        if kind == "onnx":
            ih, iw = _compute_multiple_of_14(h, w, target_size=inference_size)
            resized = cv2.resize(rgb, (iw, ih), interpolation=cv2.INTER_CUBIC)
            inp = resized.astype(np.float32) / 255.0
            inp = (inp - _IMAGENET_MEAN) / _IMAGENET_STD
            inp = np.transpose(inp, (2, 0, 1))[None, ...]  # (1, 3, H, W)
            out = entry["session"].run([entry["output_name"]], {entry["input_name"]: inp})[0]
            depth_raw = np.squeeze(out).astype(np.float32)
            depth_up = cv2.resize(depth_raw, (w, h), interpolation=cv2.INTER_CUBIC)
            return _normalize_robust(depth_up), {
                "model_id": model_id,
                "model_name": MODEL_REGISTRY[model_id]["name"],
                "provider": entry["provider"],
                "inference_resolution": f"{iw}x{ih}",
                "source": "ai_neural_network",
                "brightness_as_depth": False,
            }

        if kind == "transformers":
            import torch  # type: ignore
            from PIL import Image

            pil = Image.fromarray(rgb)
            inputs = entry["processor"](images=pil, return_tensors="pt")
            inputs = {k: v.to(entry["device"]) for k, v in inputs.items()}
            if entry["dtype"] == torch.float16:
                inputs["pixel_values"] = inputs["pixel_values"].half()
            with torch.inference_mode():
                outputs = entry["model"](**inputs)
                pred = outputs.predicted_depth
                pred = torch.nn.functional.interpolate(
                    pred.unsqueeze(1),
                    size=(h, w),
                    mode="bicubic",
                    align_corners=False,
                ).squeeze()
                depth_raw = pred.float().cpu().numpy()

            # ZoeDepth predicts metric distance (larger = farther), invert to proximity
            if "zoedepth" in model_id:
                depth_raw = -depth_raw
            return _normalize_robust(depth_raw), {
                "model_id": model_id,
                "model_name": MODEL_REGISTRY[model_id]["name"],
                "provider": entry["provider"],
                "inference_resolution": f"{w}x{h}",
                "source": "ai_neural_network",
                "brightness_as_depth": False,
            }

        if kind == "diffusers":
            from PIL import Image

            pil = Image.fromarray(rgb)
            out = entry["pipe"](
                pil,
                denoising_steps=4,
                ensemble_size=1,
                processing_resolution=min(768, max(512, inference_size)),
            )
            # Marigold outputs depth in [0..1] where 0 = near, 1 = far; invert to proximity
            pred = np.asarray(out.prediction, dtype=np.float32).squeeze()
            if pred.ndim > 2:
                pred = pred[0]
            pred = cv2.resize(pred, (w, h), interpolation=cv2.INTER_CUBIC)
            return _normalize_robust(1.0 - pred), {
                "model_id": model_id,
                "model_name": MODEL_REGISTRY[model_id]["name"],
                "provider": entry["provider"],
                "inference_resolution": f"{min(768, max(512, inference_size))}",
                "source": "ai_neural_network",
                "brightness_as_depth": False,
            }

        raise ValueError(f"Unknown runner kind: {kind}")


_RUNNER = _DepthModelRunner()


def estimate_depth_ai(
    rgb: np.ndarray,
    requested_model: str = "auto",
    quality: str = "high",
    inference_size: int = 518,
    enable_tiling: bool = True,
    tile_size: int = 518,
    tile_overlap: float = 0.30,
    enable_ensemble: bool = False,
    progress_cb: Optional[Callable[[float, str], None]] = None,
) -> Tuple[np.ndarray, Dict[str, Any]]:
    """
    Full multi-scale tiled AI depth estimation with automatic OOM/fallback recovery.
    Returns (depth_0_1_float32, metadata_dict).
    """
    h, w = rgb.shape[:2]
    chosen_model = select_best_depth_model(requested_model, prefer_quality=quality)
    fallback_note = ""

    # Explicitly inform users whenever a lower-quality model is selected instead of the requested/preferred model
    preferred_for_quality = "depth-anything-v2-small-onnx" if quality == "draft" else "depth-anything-v2-large-onnx"
    if requested_model and requested_model != "auto" and requested_model in MODEL_REGISTRY and chosen_model != requested_model:
        fallback_note = (
            f"Requested model '{MODEL_REGISTRY[requested_model]['name']}' is not installed locally; "
            f"using '{MODEL_REGISTRY[chosen_model]['name']}' instead. "
            "Install the requested weights into KIRAN_MODELS_DIR or Hugging Face cache for full fidelity."
        )
        logger.warning(fallback_note)
        if progress_cb:
            progress_cb(0.12, f"Notice: {fallback_note}")
    elif quality in ("high", "ultra", "maximum") and chosen_model != preferred_for_quality:
        fallback_note = (
            f"Preset '{quality}' prefers '{MODEL_REGISTRY[preferred_for_quality]['name']}', which is not installed locally. "
            f"Using lower-capacity model '{MODEL_REGISTRY[chosen_model]['name']}' instead (no silent downgrade). "
            "Install Depth Anything V2 Large weights into KIRAN_MODELS_DIR or Hugging Face cache for maximum quality."
        )
        logger.warning(fallback_note)
        if progress_cb:
            progress_cb(0.12, f"Notice: {fallback_note}")

    def _run_with_recovery(mid: str, img: np.ndarray, size: int) -> Tuple[np.ndarray, Dict[str, Any]]:
        nonlocal fallback_note
        try:
            return _RUNNER.predict_single(mid, img, inference_size=size)
        except Exception as exc:
            logger.warning("Depth model %s failed (%s). Trying recovery...", mid, exc)
            free_memory()
            # First retry smaller resolution on same model
            if size > 392:
                try:
                    fallback_note = f"Recovered at reduced inference size (392px) after: {type(exc).__name__}"
                    return _RUNNER.predict_single(mid, img, inference_size=392)
                except Exception:
                    free_memory()
            # Fall back to Apache-2.0 Small ONNX model
            alt = "depth-anything-v2-small-onnx"
            if mid != alt and get_model_status(alt)["runtime_ready"]:
                fallback_note = f"Recovered using {alt} after {mid} error: {type(exc).__name__}"
                return _RUNNER.predict_single(alt, img, inference_size=min(size, 518))
            raise

    if progress_cb:
        progress_cb(0.15, f"Running global AI depth pass ({MODEL_REGISTRY[chosen_model]['name']})")

    # 1. Global full-frame AI depth pass (establishes coherent macro perspective!)
    global_depth, meta = _run_with_recovery(chosen_model, rgb, inference_size)
    actual_model = meta["model_id"]
    tiles = plan_tiles(h, w, tile_size=tile_size, overlap_frac=tile_overlap) if enable_tiling else []

    # 2. Overlapping high-resolution tiled AI passes aligned to global depth
    fused_depth = global_depth.copy()
    tiles_run = 0
    if tiles:
        acc = global_depth.astype(np.float32) * 1.15
        w_acc = np.full((h, w), 1.15, dtype=np.float32)
        total = len(tiles)
        for idx, (y0, y1, x0, x1) in enumerate(tiles):
            if progress_cb:
                frac = 0.25 + 0.55 * (idx / max(total, 1))
                progress_cb(frac, f"AI depth tile {idx + 1}/{total} ({x1 - x0}x{y1 - y0}px)")
            patch = rgb[y0:y1, x0:x1]
            # Use compact tile inference size on CPU for speed while keeping crisp local details
            t_size = inference_size if meta["provider"] != "CPUExecutionProvider" else min(inference_size, 392)
            t_depth, _ = _run_with_recovery(actual_model, patch, t_size)
            ref_patch = global_depth[y0:y1, x0:x1]
            aligned = _affine_align_to_reference(t_depth, ref_patch)
            win = _feather_window(y1 - y0, x1 - x0) * 0.75
            acc[y0:y1, x0:x1] += aligned * win
            w_acc[y0:y1, x0:x1] += win
            tiles_run += 1

        tiled_mean = acc / np.maximum(w_acc, 1e-6)
        # Preserve global macro hierarchy while injecting sharper tiled local geometry
        global_low = cv2.GaussianBlur(global_depth, (0, 0), sigmaX=max(6.0, min(h, w) * 0.03))
        tiled_low = cv2.GaussianBlur(tiled_mean, (0, 0), sigmaX=max(6.0, min(h, w) * 0.03))
        fused_depth = np.clip(global_low + (tiled_mean - tiled_low) * 1.10, 0.0, 1.0)
        fused_depth = _normalize_robust(fused_depth, 0.3, 99.7)

    # 3. Optional multi-model ensemble fusion (Large + Small for ultra-stable boundaries)
    ensemble_models = [actual_model]
    if enable_ensemble and actual_model != "depth-anything-v2-small-onnx":
        small_status = get_model_status("depth-anything-v2-small-onnx")
        if small_status["runtime_ready"] and small_status["available_local"]:
            if progress_cb:
                progress_cb(0.85, "Running ensemble verification pass (Depth Anything V2 Small)")
            try:
                small_d, _ = _RUNNER.predict_single(
                    "depth-anything-v2-small-onnx", rgb, inference_size=518
                )
                small_aligned = _affine_align_to_reference(small_d, fused_depth)
                fused_depth = _normalize_robust(0.76 * fused_depth + 0.24 * small_aligned, 0.3, 99.7)
                ensemble_models.append("depth-anything-v2-small-onnx")
            except Exception as exc:
                logger.warning("Ensemble pass skipped: %s", exc)

    if progress_cb:
        progress_cb(1.0, "AI depth estimation complete")

    # Compute correlation against raw grayscale luminance strictly as an audit metric
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
    corr = float(np.corrcoef(fused_depth.ravel(), gray.ravel())[0, 1])
    if np.isnan(corr):
        corr = 0.0

    meta.update(
        {
            "tiles_processed": tiles_run,
            "ensemble_models": ensemble_models,
            "fallback_note": fallback_note,
            "luminance_correlation_audit": round(corr, 4),
            "depth_dynamic_std": round(float(fused_depth.std()), 4),
        }
    )
    return fused_depth.astype(np.float32), meta
