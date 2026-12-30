"""
ENGINE B: COMPLETE PHOTO 3D RELIEF ENGINE (Independent Backend Module)

Transforms the ENTIRE uploaded photograph into a deep, richly layered 3D bas-relief.
Preserves EVERYTHING:
  - All people (faces, expressions, bodies, hands)
  - Clothing, drapery, and fabric folds
  - Jewellery and fine ornaments
  - Trees, trunks, branches, and individual leaves
  - Flowers, petals, plants, and grass
  - Animals and birds
  - Buildings, arches, carvings, and architecture
  - Background objects and spatial depth hierarchy

STRICT RULE:
  - NEVER removes the background in Complete Photo mode!
  - Uses genuine AI foundation depth + tiled local depth fusion + semantic layer balance
    + gentle multi-face landmark enhancement + bounded zero-mean micro-detail preservation.
"""

from __future__ import annotations

import time
from typing import Any, Callable, Dict, Optional

import numpy as np

from .depth_models import estimate_depth_ai
from .depth_refinement import (
    compress_for_bas_relief,
    enhance_multiscale_depth_consistency,
    refine_depth_edges,
)
from .detail_engine import apply_detail_preservation_engine
from .face_geometry import apply_facial_geometry_refinement, detect_faces
from .image_analysis import (
    analyze_image,
    apply_optional_photo_corrections,
    resize_max_dim,
)
from .segmentation import run_semantic_segmentation


StageCb = Optional[Callable[[str, str, float, str, float], None]]


def run_complete_photo_relief_engine(
    rgb_full: np.ndarray,
    settings: Dict[str, Any],
    preset: Dict[str, Any],
    background_scale: float = 0.25,
    foreground_gain: float = 1.0,
    stage_cb: StageCb = None,
) -> Dict[str, Any]:
    """
    Execute Engine B (Complete Photo 3D Relief) Stages 1-12 independently.
    Preserves the full scene without cropping or deleting background elements.
    """
    def _emit(stage_id: str, status: str, progress: float, detail: str = "", t0: Optional[float] = None) -> None:
        if stage_cb:
            dur = (time.perf_counter() - t0) * 1000.0 if t0 is not None else 0.0
            stage_cb(stage_id, status, progress, detail, dur)

    # --- Stage 1: Full Scene Image Analysis ---
    t = time.perf_counter()
    _emit("stage_01_analysis", "running", 0.2, "Analyzing full photograph composition, detail density, and noise")
    analysis = analyze_image(rgb_full)
    work_rgb = resize_max_dim(rgb_full, int(preset["max_image_dim"]))
    do_denoise = bool(settings.get("photo_denoise", False) or analysis.get("auto_denoise_recommended", False))
    work_rgb = apply_optional_photo_corrections(
        work_rgb,
        brightness_corr=float(settings.get("photo_brightness_corr", 0.0)),
        contrast_corr=float(settings.get("photo_contrast_corr", 1.0)),
        denoise=do_denoise,
    )
    _emit("stage_01_analysis", "done", 1.0, f"Full frame {work_rgb.shape[1]}x{work_rgb.shape[0]}px preserved", t)

    # --- Stage 3: Detect all visible faces (group/family photos, full-body portraits) ---
    t = time.perf_counter()
    _emit("stage_03_face", "running", 0.3, "Scanning full scene for all visible faces")
    face_res = detect_faces(work_rgb, max_faces=12)
    _emit(
        "stage_03_face",
        "done",
        1.0,
        f"Found {face_res['count']} face(s) ({face_res['backend']}) — full scene preserved",
        t,
    )

    # --- Stage 5: Tiled Full-Scene AI Depth Estimation ---
    t = time.perf_counter()
    _emit("stage_05_ai_depth", "running", 0.05, "Estimating full-scene AI depth (global + overlapping tiles)")

    def _depth_prog(frac: float, msg: str) -> None:
        _emit("stage_05_ai_depth", "running", frac, msg)

    raw_ai_depth, depth_meta = estimate_depth_ai(
        work_rgb,
        requested_model=str(settings.get("depth_model", "auto")),
        quality=str(settings.get("quality", "high")),
        inference_size=int(preset["inference_size"]),
        enable_tiling=True if max(work_rgb.shape[:2]) > 700 else bool(preset["tile_enabled"]),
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

    # --- Stages 2 & 4: Full-Scene Subject & Semantic Segmentation ---
    t = time.perf_counter()
    _emit("stage_02_subject", "running", 0.35, "Mapping foreground, midground, and background layers")
    _emit("stage_04_segmentation", "running", 0.35, "Classifying people, clothing, foliage, flowers, and architecture")
    seg = run_semantic_segmentation(work_rgb, depth=raw_ai_depth, face_boxes=face_res["bboxes"])
    _emit("stage_02_subject", "done", 1.0, f"Foreground {seg['stats']['subject_coverage_pct']}% | Background {seg['stats']['background_coverage_pct']}% (kept)", t)
    _emit("stage_04_segmentation", "done", 1.0, f"{seg['backend']} ({', '.join(seg['labels']) or 'scene'})", t)

    # --- Stage 6: Edge-Aware Scene Depth Refinement ---
    t = time.perf_counter()
    _emit("stage_06_depth_refinement", "running", 0.35, "Sharpening leaves, branches, fabric edges, and rooflines")
    edge_pres = float(settings.get("edge_preservation", 0.80))
    smoothness = float(settings.get("detail_preserving_smoothness", preset["target_relief_smoothness"]))
    refined_depth = refine_depth_edges(
        work_rgb,
        raw_ai_depth,
        edge_preservation=edge_pres,
        smoothness=smoothness,
        face_mask=seg["face_skin_mask"],
    )
    _emit("stage_06_depth_refinement", "done", 1.0, f"Sharp object edges locked (edge_preservation={edge_pres:.2f})", t)

    # --- Stage 7: Multi-Face Gentle Landmark Harmony (preserves family/full-body identity) ---
    t = time.perf_counter()
    _emit("stage_07_face_geometry", "running", 0.35, "Enhancing any detected faces within the full scene")
    face_strength = float(settings.get("face_detail_enhancement", 0.75))
    geo_depth, face_oval_mask, face_geo_info = apply_facial_geometry_refinement(
        refined_depth,
        face_res,
        strength=face_strength,
        is_face_engine=False,
    )
    if face_oval_mask.max() > 0.1:
        seg["face_skin_mask"] = np.maximum(seg["face_skin_mask"], face_oval_mask)
    _emit("stage_07_face_geometry", "done", 1.0, f"Harmonized {face_geo_info['faces_refined']} face(s) in full scene", t)

    # --- Stage 9: Full-Scene Background Depth Reconstruction (NEVER deletes background!) ---
    t = time.perf_counter()
    _emit("stage_09_background", "running", 0.4, "Compressing spatial planes while preserving all background objects")
    nat_enh = float(settings.get("natural_depth_enhancement", 0.55))
    sculpt_depth = compress_for_bas_relief(
        geo_depth,
        seg["subject_mask"],
        natural_depth_enhancement=nat_enh,
        background_scale=max(0.22, float(background_scale)),
        foreground_gain=float(foreground_gain),
        is_face_engine=False,
        background_fade=0.0,  # Strictly zero deletion in Engine B!
    )
    _emit("stage_09_background", "done", 1.0, "Full background depth preserved and balanced", t)

    # --- Stages 8 & 10: Hair, Clothing, Leaves, Flowers, Ornaments Micro-Detail ---
    t = time.perf_counter()
    _emit("stage_08_hair_clothing", "running", 0.4, "Carving cloth folds, foliage, branches, hair, and ornaments")
    _emit("stage_10_fine_detail", "running", 0.4, "Applying multi-scale zero-mean detail preservation engine")
    detailed_depth, detail_info = apply_detail_preservation_engine(
        sculpt_depth,
        work_rgb,
        seg,
        micro_detail_strength=float(settings.get("micro_detail_preservation", 0.65)),
        fine_surface_refinement=float(settings.get("fine_surface_refinement", 0.60)),
        face_detail_enhancement=face_strength,
        is_face_engine=False,
    )
    _emit("stage_08_hair_clothing", "done", 1.0, f"Foliage {seg['stats']['foliage_coverage_pct']}% + clothing folds preserved", t)
    _emit(
        "stage_10_fine_detail",
        "done",
        1.0,
        f"AI depth energy={detail_info.get('ai_depth_energy_pct', 99)}% (zero-mean micro-relief)",
        t,
    )

    # --- Stage 11: Multi-Scale Depth Refinement ---
    t = time.perf_counter()
    _emit("stage_11_multiscale", "running", 0.5, "Stabilizing multi-scale architectural and organic depth gradients")
    passes = max(1, min(3, int(preset["detail_passes"]))) if preset["enable_multi_scale"] else 1
    ms_depth = enhance_multiscale_depth_consistency(detailed_depth, work_rgb, passes=passes)
    final_depth = np.clip(0.32 * ms_depth + 0.68 * detailed_depth, 0.0, 1.0).astype(np.float32)
    _emit("stage_11_multiscale", "done", 1.0, f"{passes} multi-scale consistency pass(es)", t)

    # --- Stage 12: Continuous Surface Reconstruction Field ---
    t = time.perf_counter()
    _emit("stage_12_surface", "running", 0.5, "Finalizing complete-scene elevation field for CNC meshing")
    lo, hi = np.percentile(final_depth, [0.25, 99.75])
    if hi - lo > 1e-5:
        final_depth = np.clip((final_depth - lo) / (hi - lo), 0.0, 1.0)
    _emit("stage_12_surface", "done", 1.0, "Complete-photo relief elevation field ready", t)

    return {
        "engine": "complete",
        "engine_label": "Engine B: Complete Photo 3D Relief",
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
            "crop_box": None,
        },
        "analysis": analysis,
        "depth_meta": depth_meta,
        "segmentation_backend": seg["backend"],
        "segmentation_labels": seg["labels"],
        "face_geometry": face_geo_info,
        "detail_info": detail_info,
    }
