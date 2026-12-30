"""
ENGINE A: ULTRA REALISTIC FACE RELIEF ENGINE (Independent Backend Module)

Dedicated solely to museum-grade human portrait & face bas-relief reconstruction.
Preserves:
  - Original facial identity & expression
  - Eyes, eyelids, eyeballs, eyebrows, eyelashes
  - Nose bridge, tip, nostril wings, nostril cavities
  - Lips, mouth parting, subtle visible teeth recess
  - Ears, forehead, cheeks, chin, jawline
  - Skin surface details (natural micro-texture, never plastic or cratered)
  - Beard, moustache, individual hair strand patterns
  - Neck, shoulders, clothing folds, and jewelry

Zero brightness-based fake 3D. Every stage builds on genuine AI neural depth +
478-point 3D MediaPipe facial geometry + semantic parsing + zero-mean micro-relief.
"""

from __future__ import annotations

import time
from typing import Any, Callable, Dict, List, Optional, Tuple

import cv2
import numpy as np

from .depth_models import estimate_depth_ai
from .depth_refinement import (
    compress_for_bas_relief,
    enhance_multiscale_depth_consistency,
    refine_depth_edges,
)
from .detail_engine import apply_detail_preservation_engine
from .face_geometry import (
    apply_facial_geometry_refinement,
    compute_portrait_bust_crop,
    detect_faces,
)
from .image_analysis import (
    analyze_image,
    apply_optional_photo_corrections,
    resize_max_dim,
)
from .segmentation import run_semantic_segmentation


StageCb = Optional[Callable[[str, str, float, str, float], None]]


def run_face_relief_engine(
    rgb_full: np.ndarray,
    settings: Dict[str, Any],
    preset: Dict[str, Any],
    stage_cb: StageCb = None,
) -> Dict[str, Any]:
    """
    Execute Engine A (Ultra Realistic Face Relief) Stages 1-12 independently.
    Returns dictionary containing working RGB, final relief depth [0..1], raw AI depth,
    semantic masks, detected faces, and complete telemetry.
    """
    def _emit(stage_id: str, status: str, progress: float, detail: str = "", t0: Optional[float] = None) -> None:
        if stage_cb:
            dur = (time.perf_counter() - t0) * 1000.0 if t0 is not None else 0.0
            stage_cb(stage_id, status, progress, detail, dur)

    # --- Stage 1: Original Image Analysis ---
    t = time.perf_counter()
    _emit("stage_01_analysis", "running", 0.2, "Analyzing portrait resolution, sharpness, and noise")
    analysis = analyze_image(rgb_full)
    work_rgb = resize_max_dim(rgb_full, int(preset["max_image_dim"]))
    do_denoise = bool(settings.get("photo_denoise", False) or analysis.get("auto_denoise_recommended", False))
    work_rgb = apply_optional_photo_corrections(
        work_rgb,
        brightness_corr=float(settings.get("photo_brightness_corr", 0.0)),
        contrast_corr=float(settings.get("photo_contrast_corr", 1.0)),
        denoise=do_denoise,
    )
    _emit("stage_01_analysis", "done", 1.0, f"{work_rgb.shape[1]}x{work_rgb.shape[0]}px, sharpness={analysis['sharpness_laplacian']}", t)

    # --- Stage 3 preview (early face detection enables smart portrait bust framing!) ---
    t_f = time.perf_counter()
    _emit("stage_03_face", "running", 0.2, "Detecting human faces and 478 3D facial landmarks")
    face_res_initial = detect_faces(work_rgb, max_faces=8)

    crop_box: Optional[Tuple[int, int, int, int]] = None
    if settings.get("face_auto_frame", True) and face_res_initial["count"] > 0:
        crop_box = compute_portrait_bust_crop(
            work_rgb.shape[0], work_rgb.shape[1], face_res_initial["faces"]
        )
        if crop_box is not None:
            y0, y1, x0, x1 = crop_box
            work_rgb = work_rgb[y0:y1, x0:x1].copy()
            # Re-run landmarks on the high-resolution framed bust for maximum landmark fidelity!
            face_res = detect_faces(work_rgb, max_faces=8)
            if face_res["count"] == 0:
                face_res = face_res_initial
        else:
            face_res = face_res_initial
    else:
        face_res = face_res_initial

    if face_res["count"] > 0:
        _emit(
            "stage_03_face",
            "done",
            1.0,
            f"Detected {face_res['count']} face(s) via {face_res['backend']}"
            + (" (bust auto-framed)" if crop_box else ""),
            t_f,
        )
    else:
        _emit(
            "stage_03_face",
            "done",
            1.0,
            "No human face detected — proceeding with primary subject sculpture framing",
            t_f,
        )

    # --- Stage 5: Genuine AI Depth Estimation ---
    t = time.perf_counter()
    _emit("stage_05_ai_depth", "running", 0.05, "Loading AI foundation depth model")

    def _depth_prog(frac: float, msg: str) -> None:
        _emit("stage_05_ai_depth", "running", frac, msg)

    raw_ai_depth, depth_meta = estimate_depth_ai(
        work_rgb,
        requested_model=str(settings.get("depth_model", "auto")),
        quality=str(settings.get("quality", "high")),
        inference_size=int(preset["inference_size"]),
        enable_tiling=bool(preset["tile_enabled"]),
        tile_size=int(preset["tile_size"]),
        tile_overlap=float(preset["tile_overlap"]),
        enable_ensemble=bool(settings.get("enable_ensemble", False)),
        progress_cb=_depth_prog,
    )
    _emit(
        "stage_05_ai_depth",
        "done",
        1.0,
        f"{depth_meta['model_name']} ({depth_meta['provider']}, tiles={depth_meta['tiles_processed']})",
        t,
    )

    # --- Stages 2 & 4: Subject Detection + Semantic Segmentation ---
    t = time.perf_counter()
    _emit("stage_02_subject", "running", 0.4, "Isolating portrait bust, hair, shoulders, and jewelry")
    _emit("stage_04_segmentation", "running", 0.3, "Parsing face, skin, hair, clothing, and background")
    seg = run_semantic_segmentation(work_rgb, depth=raw_ai_depth, face_boxes=face_res["bboxes"])
    _emit("stage_02_subject", "done", 1.0, f"Subject coverage {seg['stats']['subject_coverage_pct']}%", t)
    _emit("stage_04_segmentation", "done", 1.0, f"{seg['backend']} ({', '.join(seg['labels']) or 'bust'})", t)

    # --- Stage 6: Edge-Aware Depth Map Refinement ---
    t = time.perf_counter()
    _emit("stage_06_depth_refinement", "running", 0.3, "Refining silhouettes with chrominance-guided filtering")
    edge_pres = float(settings.get("edge_preservation", 0.80))
    smoothness = float(settings.get("detail_preserving_smoothness", preset["target_relief_smoothness"]))
    refined_depth = refine_depth_edges(
        work_rgb,
        raw_ai_depth,
        edge_preservation=edge_pres,
        smoothness=smoothness * 0.78,  # Less smoothing on portraits to avoid plastic skin!
        face_mask=seg["face_skin_mask"],
    )
    _emit("stage_06_depth_refinement", "done", 1.0, f"Edge preservation={edge_pres:.2f}, anti-halo active", t)

    # --- Stage 7: Facial Geometry Refinement (Engine A core advantage!) ---
    t = time.perf_counter()
    _emit("stage_07_face_geometry", "running", 0.3, "Fusing 3D anatomical nose, eyelid, brow, lip, and jaw relief")
    face_strength = float(settings.get("face_detail_enhancement", 0.75))
    geo_depth, face_oval_mask, face_geo_info = apply_facial_geometry_refinement(
        refined_depth,
        face_res,
        strength=face_strength,
        is_face_engine=True,
    )
    # Feed precise face oval back into masks for tighter skin vs hair protection
    if face_oval_mask.max() > 0.1:
        seg["face_skin_mask"] = np.maximum(seg["face_skin_mask"], face_oval_mask)
    _emit(
        "stage_07_face_geometry",
        "done",
        1.0,
        f"Refined {face_geo_info['faces_refined']} face(s) ({face_geo_info['landmark_backend']})",
        t,
    )

    # --- Stage 9: Portrait Background Depth Compression ---
    t = time.perf_counter()
    _emit("stage_09_background", "running", 0.4, "Compressing distant backdrop behind sculpted portrait bust")
    bg_fade = float(settings.get("face_background_fade", 0.85))
    nat_enh = float(settings.get("natural_depth_enhancement", 0.55))
    sculpt_depth = compress_for_bas_relief(
        geo_depth,
        seg["subject_mask"],
        natural_depth_enhancement=nat_enh,
        background_scale=max(0.08, 1.0 - bg_fade),
        foreground_gain=1.08,
        is_face_engine=True,
        background_fade=bg_fade,
    )
    _emit("stage_09_background", "done", 1.0, f"Bust separation active (backdrop fade={bg_fade:.2f})", t)

    # --- Stages 8 & 10: Hair, Beard, Clothing & Fine Skin Micro-Detail Engine ---
    t = time.perf_counter()
    _emit("stage_08_hair_clothing", "running", 0.4, "Reconstructing hair strands, beard, clothing folds, and jewelry")
    _emit("stage_10_fine_detail", "running", 0.4, "Extracting bounded zero-mean sculptural micro-relief")
    detailed_depth, detail_info = apply_detail_preservation_engine(
        sculpt_depth,
        work_rgb,
        seg,
        micro_detail_strength=float(settings.get("micro_detail_preservation", 0.65)),
        fine_surface_refinement=float(settings.get("fine_surface_refinement", 0.60)),
        face_detail_enhancement=face_strength,
        is_face_engine=True,
    )
    _emit("stage_08_hair_clothing", "done", 1.0, f"Hair {seg['stats']['hair_coverage_pct']}% + clothing enhanced", t)
    _emit(
        "stage_10_fine_detail",
        "done",
        1.0,
        f"AI depth energy={detail_info.get('ai_depth_energy_pct', 99)}% (zero-mean micro-relief)",
        t,
    )

    # --- Stage 11: Multi-Scale Depth Refinement ---
    t = time.perf_counter()
    _emit("stage_11_multiscale", "running", 0.5, "Balancing multi-scale facial transitions without over-smoothing")
    passes = max(1, min(3, int(preset["detail_passes"]) - 1)) if preset["enable_multi_scale"] else 1
    ms_depth = enhance_multiscale_depth_consistency(detailed_depth, work_rgb, passes=passes)
    # Restore crisp hair/eye/lip micro-edges gently blended back so multi-scale polish never creates plastic skin!
    final_depth = np.clip(0.38 * ms_depth + 0.62 * detailed_depth, 0.0, 1.0).astype(np.float32)
    _emit("stage_11_multiscale", "done", 1.0, f"{passes} multi-scale polish pass(es) applied", t)

    # --- Stage 12: Surface Reconstruction prep ---
    t = time.perf_counter()
    _emit("stage_12_surface", "running", 0.5, "Normalizing continuous portrait relief elevation field")
    lo, hi = np.percentile(final_depth, [0.3, 99.7])
    if hi - lo > 1e-5:
        final_depth = np.clip((final_depth - lo) / (hi - lo), 0.0, 1.0)
    # Gentle smooth portrait vignette near top/side edges only if bust auto-framed
    if crop_box is not None:
        hh, ww = final_depth.shape
        yy, xx = np.mgrid[0:hh, 0:ww].astype(np.float32)
        dx = np.clip(np.minimum(xx, ww - 1 - xx) / max(12.0, ww * 0.09), 0.0, 1.0)
        dy = np.clip(yy / max(12.0, hh * 0.08), 0.0, 1.0)
        # Smoothstep curve (zero hard border kink!)
        edge_x = dx * dx * (3.0 - 2.0 * dx)
        edge_y = dy * dy * (3.0 - 2.0 * dy)
        edge_fade = edge_x * edge_y
        final_depth = final_depth * (0.45 + 0.55 * edge_fade)
    _emit("stage_12_surface", "done", 1.0, "Continuous relief surface field ready for watertight meshing", t)

    return {
        "engine": "face",
        "engine_label": "Engine A: Ultra Realistic Face Relief",
        "work_rgb": work_rgb,
        "raw_ai_depth": raw_ai_depth,
        "depth_map": final_depth.astype(np.float32),
        "masks": {
            "subject_mask": seg["subject_mask"],
            "face_skin_mask": seg["face_skin_mask"],
            "hair_mask": seg["hair_mask"],
            "clothing_mask": seg["clothing_mask"],
            "foliage_mask": seg["foliage_mask"],
            "background_mask": seg["background_mask"],
        },
        "faces": {
            "count": face_res["count"],
            "backend": face_res["backend"],
            "bboxes": [list(b) for b in face_res["bboxes"]],
            "crop_box": list(crop_box) if crop_box else None,
        },
        "analysis": analysis,
        "depth_meta": depth_meta,
        "segmentation_backend": seg["backend"],
        "segmentation_labels": seg["labels"],
        "face_geometry": face_geo_info,
        "detail_info": detail_info,
    }
