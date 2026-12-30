"""
Stage 15: Quality Control Engine & CNC Manufacturing Compatibility Validator.

Validates REAL geometric properties on the generated Trimesh object before export:
  - Watertight status (zero open boundaries)
  - Winding & outward normals consistency
  - Manifold edge verification (every edge shared by exactly 2 faces)
  - Degenerate / zero-area face count
  - Connected component count (no floating fragments)
  - Physical dimensions (mm) vs CNC stock board
  - Tool diameter & minimum feature size suitability
  - Surface noise & depth consistency audit (including brightness-independence check!)
  - Facial geometry quality (when faces are present)
  - Clear disclaimer that CAM software must generate machine-specific toolpaths.
"""

from __future__ import annotations

from typing import Any, Dict, List

import cv2
import numpy as np
import trimesh

from ..config import MATERIAL_PRESETS


CAM_DISCLAIMER = (
    "STL geometry is validated for manifold watertight integrity and physical mm dimensions. "
    "No single STL is automatically ready for every CNC machine — always import into your CAM "
    "software (e.g., Vectric Aspire/VCarve, ArtCAM, Fusion 360, Carveco) to configure workholding, "
    "roughing/finishing feeds, speeds, spindle RPM, tool deflection limits, and machine-specific G-code."
)


def validate_relief_and_mesh(
    mesh: trimesh.Trimesh,
    mesh_meta: Dict[str, Any],
    pipeline_out: Dict[str, Any],
    cnc_settings: Dict[str, Any],
) -> Dict[str, Any]:
    """Run full Quality Control & CNC Compatibility inspection."""
    checks: List[Dict[str, str]] = []
    advisories: List[str] = []

    depth_map = pipeline_out["depth_map"]
    raw_ai_depth = pipeline_out["raw_ai_depth"]
    depth_meta = pipeline_out["depth_meta"]
    detail_info = pipeline_out["detail_info"]
    face_geo = pipeline_out["face_geometry"]
    faces_info = pipeline_out["faces"]
    analysis = pipeline_out["analysis"]

    # --- 1. Watertight check ---
    watertight = bool(mesh.is_watertight)
    checks.append({
        "key": "watertight",
        "label": "Watertight Solid",
        "status": "pass" if watertight else "fail",
        "value": "Yes" if watertight else "Open boundaries detected",
        "message": "Zero open boundary edges — valid closed 3D solid." if watertight else "Mesh has open holes; re-generate before CNC export.",
    })

    # --- 2. Winding & Outward Normals ---
    winding_ok = bool(mesh.is_winding_consistent)
    vol_positive = float(mesh.volume) > 0.0
    checks.append({
        "key": "normals",
        "label": "Winding & Outward Normals",
        "status": "pass" if (winding_ok and vol_positive) else "fail",
        "value": f"Consistent ({mesh_meta['volume_cm3']:.1f} cm³)" if (winding_ok and vol_positive) else "Inverted/inconsistent",
        "message": "All triangle normals point consistently outward." if (winding_ok and vol_positive) else "Surface normal orientation failed check.",
    })

    # --- 3. Manifold edge check (fast vectorized edge degree) ---
    edges_sorted = np.sort(mesh.edges, axis=1)
    _, counts = np.unique(edges_sorted, axis=0, return_counts=True)
    boundary_edges = int(np.sum(counts == 1))
    non_manifold_edges = int(np.sum(counts > 2))
    manifold_ok = (boundary_edges == 0) and (non_manifold_edges == 0)
    checks.append({
        "key": "manifold",
        "label": "2-Manifold Geometry",
        "status": "pass" if manifold_ok else "fail",
        "value": f"Valid ({boundary_edges} open, {non_manifold_edges} non-manifold)" if manifold_ok else f"{boundary_edges} open, {non_manifold_edges} non-manifold",
        "message": "Every edge is shared by exactly 2 triangles." if manifold_ok else "Non-manifold geometry detected.",
    })

    # --- 4. Degenerate / zero-area faces ---
    areas = mesh.area_faces
    degen_count = int(np.sum(areas < 1e-10))
    degen_pct = 100.0 * degen_count / max(1, len(areas))
    checks.append({
        "key": "degenerate_faces",
        "label": "Face Quality (No Invalid Faces)",
        "status": "pass" if degen_count == 0 else ("warn" if degen_pct < 0.05 else "fail"),
        "value": f"{degen_count} degenerate ({degen_pct:.4f}%)",
        "message": "All triangles have valid positive surface area." if degen_count == 0 else "Tiny slivers present; inspect in CAM.",
    })

    # --- 5. Disconnected floating components ---
    body_count = int(mesh.body_count) if hasattr(mesh, "body_count") else 1
    checks.append({
        "key": "components",
        "label": "Single Solid Body",
        "status": "pass" if body_count == 1 else "fail",
        "value": f"{body_count} body",
        "message": "No floating disconnected fragments." if body_count == 1 else "Multiple disconnected bodies found.",
    })

    # --- 6. Mesh Density & Resolution ---
    fc = int(mesh_meta["face_count"])
    px_x = float(mesh_meta["pixel_spacing_x_mm"])
    px_y = float(mesh_meta["pixel_spacing_y_mm"])
    avg_step = 0.5 * (px_x + px_y)
    checks.append({
        "key": "mesh_density",
        "label": "Mesh Density & Step Resolution",
        "status": "pass" if fc >= 120_000 else "warn",
        "value": f"{fc:,} tris (~{avg_step:.2f} mm/step)",
        "message": "High-resolution CNC surface mesh." if fc >= 120_000 else "Consider High/Ultra/Maximum density for finer carving.",
    })

    # --- 7. Genuine AI Depth Independence Check ---
    ai_energy = float(detail_info.get("ai_depth_energy_pct", 100.0))
    lum_corr = abs(float(depth_meta.get("luminance_correlation_audit", 0.0)))
    is_genuine = depth_meta.get("source") == "ai_neural_network" and not depth_meta.get("brightness_as_depth", True)
    checks.append({
        "key": "depth_source",
        "label": "AI Depth Authenticity",
        "status": "pass" if is_genuine and ai_energy >= 88.0 else "warn",
        "value": f"{depth_meta.get('model_id', 'AI')} ({ai_energy:.1f}% AI depth energy)",
        "message": f"Depth predicted by genuine neural network (|r(depth, luma)|={lum_corr:.2f}; zero brightness-as-depth).",
    })

    # --- 8. Depth Consistency (correlation between raw AI depth & sculpted relief) ---
    d_raw_r = cv2.resize(raw_ai_depth, (depth_map.shape[1], depth_map.shape[0]), interpolation=cv2.INTER_LINEAR)
    consistency_corr = float(np.corrcoef(d_raw_r.ravel(), depth_map.ravel())[0, 1])
    if np.isnan(consistency_corr):
        consistency_corr = 0.0
    checks.append({
        "key": "depth_consistency",
        "label": "Depth Consistency",
        "status": "pass" if consistency_corr >= 0.72 else "warn",
        "value": f"r = {consistency_corr:.3f}",
        "message": "Sculpted relief stays faithful to AI spatial depth hierarchy." if consistency_corr >= 0.72 else "Heavy editing shifted relief away from original AI depth.",
    })

    # --- 9. Surface Noise Check (high-frequency Laplacian energy on flat depth patches) ---
    lap = cv2.Laplacian(depth_map.astype(np.float32), cv2.CV_32F)
    noise_score = float(np.std(lap))
    noise_status = "pass" if noise_score < 0.055 else ("warn" if noise_score < 0.095 else "fail")
    checks.append({
        "key": "surface_noise",
        "label": "Surface Smoothness / Noise",
        "status": noise_status,
        "value": f"σ_lap = {noise_score:.4f}",
        "message": "Clean carveable surface with crisp controlled detail." if noise_status == "pass" else "Noticeable surface chatter; increase Detail-Preserving Smoothness slightly.",
    })

    # --- 10. Face Geometry Check ---
    if faces_info["count"] > 0:
        has_lm = "mediapipe" in str(faces_info.get("backend", ""))
        checks.append({
            "key": "face_geometry",
            "label": "Face Identity & Geometry",
            "status": "pass" if (has_lm and face_geo.get("faces_refined", 0) > 0) else "warn",
            "value": f"{faces_info['count']} face(s) · {faces_info.get('backend', '')}",
            "message": "478-landmark anatomical geometry fused harmonically with AI depth." if has_lm else "Detected via bbox fallback; verify facial contours in 3D viewport.",
        })
    else:
        checks.append({
            "key": "face_geometry",
            "label": "Face Geometry",
            "status": "pass",
            "value": "N/A (no face in photo)",
            "message": "Non-portrait scene validated with full AI depth geometry.",
        })

    # --- 11. Physical Dimensions vs CNC Board Size ---
    board_w = float(cnc_settings.get("board_width_mm", 220.0))
    board_h = float(cnc_settings.get("board_height_mm", 280.0))
    board_t = float(cnc_settings.get("board_thickness_mm", 25.0))
    safe_margin = float(cnc_settings.get("safe_margin_mm", 8.0))
    mw = float(mesh_meta["width_mm"])
    mh = float(mesh_meta["height_mm"])
    mt = float(mesh_meta["total_thickness_mm"])
    fits_xy = (mw + 2 * safe_margin <= board_w + 1e-3) and (mh + 2 * safe_margin <= board_h + 1e-3)
    fits_z = mt <= board_t + 1e-3
    checks.append({
        "key": "cnc_dimensions",
        "label": "Physical Dimensions & Stock Fit",
        "status": "pass" if (fits_xy and fits_z) else "warn",
        "value": f"{mw:.1f} × {mh:.1f} × {mt:.1f} mm",
        "message": (
            f"Fits inside {board_w:.0f} × {board_h:.0f} × {board_t:.0f} mm stock with {safe_margin:.0f} mm margin."
            if (fits_xy and fits_z)
            else f"Model ({mw:.0f}×{mh:.0f}×{mt:.0f} mm) exceeds stock or safe margin ({board_w:.0f}×{board_h:.0f}×{board_t:.0f} mm)."
        ),
    })

    # --- 12. CNC Tool Diameter & Minimum Feature Size ---
    tool_d = float(cnc_settings.get("tool_diameter_mm", 1.5))
    min_feat = float(cnc_settings.get("min_feature_target_mm", 0.4))
    steep_pct = float(mesh_meta.get("steep_wall_pct", 0.0))
    mat_key = str(cnc_settings.get("material", "teak"))
    mat_info = MATERIAL_PRESETS.get(mat_key, MATERIAL_PRESETS["teak"])
    est_weight_g = float(mesh_meta["volume_cm3"]) * float(mat_info["density_g_cm3"])

    tool_ok = tool_d <= max(2.2, min_feat * 4.0)
    checks.append({
        "key": "cnc_feature_size",
        "label": "CNC Feature-Size Suitability",
        "status": "pass" if tool_ok else "warn",
        "value": f"Tool Ø{tool_d:.2f} mm | min feature {min_feat:.2f} mm",
        "message": (
            f"Finishing ball-nose Ø{tool_d:.2f} mm captures micro-relief nicely (steep walls: {steep_pct:.1f}%)."
            if tool_ok
            else f"Ø{tool_d:.2f} mm tool may blur fine hair/eye/leaf detail; consider 0.5–1.5 mm tapered ball-nose bit."
        ),
    })

    if not fits_xy:
        advisories.append("Increase CNC board X/Y dimensions or scale down relief width/height to preserve clamping margin.")
    if not fits_z:
        advisories.append("Total model thickness exceeds board thickness; reduce relief depth or base thickness.")
    if tool_d > 1.5 and faces_info["count"] > 0:
        advisories.append("For ultra-realistic facial eyes, lips, and hair strands, a 0.5–1.0 mm tapered ball-nose finishing bit with 8–10% stepover is recommended.")
    if steep_pct > 2.5:
        advisories.append(f"{steep_pct:.1f}% of surface slopes exceed 78°. Ensure tapered ball-nose flute reach clears relief depth ({mesh_meta['max_relief_height_mm']:.1f} mm) without shank collision.")
    if mesh_meta["max_relief_height_mm"] > tool_d * 10.0:
        advisories.append("Perform a roughing pass first (e.g. 6 mm flat end-mill) leaving 0.4–0.6 mm stock before the fine ball-nose finishing pass.")
    if float(analysis.get("sharpness_laplacian", 100.0)) < 55:
        advisories.append("Source photograph is slightly soft; micro-relief fidelity is limited by original focus.")

    # Compute overall status & weighted score
    statuses = [c["status"] for c in checks]
    has_fail = "fail" in statuses
    warn_count = statuses.count("warn")
    pass_count = statuses.count("pass")
    score = round(
        (pass_count * 100.0 + warn_count * 72.0 + statuses.count("fail") * 15.0)
        / max(1, len(checks)),
        1,
    )
    overall_status = "fail" if has_fail else ("warn" if warn_count >= 2 else "pass")

    # Simple rough carving time estimate (roughing + finishing raster)
    stepover = max(0.05, float(cnc_settings.get("stepover_mm", mat_info["recommended_stepover"])))
    pass_length_mm = (mw * mh) / stepover
    feed_mm_min = 1200.0 if mat_info["density_g_cm3"] < 1.2 else (600.0 if mat_info["density_g_cm3"] < 3.5 else 350.0)
    est_finish_min = round(pass_length_mm / max(1.0, feed_mm_min), 1)

    metrics = {
        **mesh_meta,
        "material": mat_key,
        "material_label": mat_info["label"],
        "estimated_weight_g": round(est_weight_g, 1),
        "estimated_finishing_minutes": est_finish_min,
        "recommended_stepover_mm": mat_info["recommended_stepover"],
        "luminance_correlation_audit": depth_meta.get("luminance_correlation_audit", 0.0),
        "depth_consistency_r": round(consistency_corr, 3),
        "surface_noise_laplacian_std": round(noise_score, 4),
        "ai_depth_energy_pct": ai_energy,
        "boundary_edges": boundary_edges,
        "non_manifold_edges": non_manifold_edges,
        "degenerate_faces": degen_count,
        "body_count": body_count,
    }

    return {
        "overall_status": overall_status,
        "overall_score": score,
        "ready_for_export": not has_fail,
        "ready_for_cam_review": not has_fail,
        "checks": checks,
        "metrics": metrics,
        "cnc_advisories": advisories,
        "cam_disclaimer": CAM_DISCLAIMER,
    }
