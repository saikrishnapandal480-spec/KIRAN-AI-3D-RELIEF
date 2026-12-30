"""
Stages 6, 9 & 11: Edge-Aware Depth Refinement, Anti-Halo Clamping, and Bas-Relief Compression.

Uses pure edge-aware Guided Filtering (He et al.) guided by RGB chrominance-aware structure
to snap AI depth edges cleanly to real object boundaries (hair, leaves, shoulders, architecture)
without smearing across depth discontinuities or converting brightness to height.
"""

from __future__ import annotations

from typing import Tuple

import cv2
import numpy as np


def _box_filter(img: np.ndarray, radius: int) -> np.ndarray:
    k = max(3, int(radius) * 2 + 1)
    return cv2.boxFilter(img, cv2.CV_32F, (k, k), borderType=cv2.BORDER_REFLECT)


def guided_filter_gray(guide: np.ndarray, src: np.ndarray, radius: int = 8, eps: float = 0.002) -> np.ndarray:
    """Fast edge-aware He et al. Guided Filter using normalized float32 arrays."""
    I = guide.astype(np.float32)
    p = src.astype(np.float32)
    mean_I = _box_filter(I, radius)
    mean_p = _box_filter(p, radius)
    corr_I = _box_filter(I * I, radius)
    corr_Ip = _box_filter(I * p, radius)

    var_I = np.maximum(0.0, corr_I - mean_I * mean_I)
    cov_Ip = corr_Ip - mean_I * mean_p

    a = cov_Ip / (var_I + float(eps))
    b = mean_p - a * mean_I

    mean_a = _box_filter(a, radius)
    mean_b = _box_filter(b, radius)
    return (mean_a * I + mean_b).astype(np.float32)


def refine_depth_edges(
    rgb: np.ndarray,
    depth: np.ndarray,
    edge_preservation: float = 0.80,
    smoothness: float = 0.18,
    face_mask: np.ndarray | None = None,
) -> np.ndarray:
    """
    Apply multi-radius edge-aware guided filtering to sharpen silhouettes and suppress
    neural upsampling noise while protecting facial contours from over-smoothing.
    """
    h, w = depth.shape[:2]
    # Build photometric guide strictly for edge snapping (never injected as height!)
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32) / 255.0
    # Combine luminance and chrominance edges so equal-brightness objects still split cleanly
    guide = 0.65 * lab[:, :, 0] + 0.175 * lab[:, :, 1] + 0.175 * lab[:, :, 2]

    base_radius = max(3, int(round(min(h, w) * 0.010)))
    eps = float(0.0006 + (1.0 - edge_preservation) * 0.015)

    refined = guided_filter_gray(guide, depth, radius=base_radius, eps=eps)
    # Tight fine pass for sharp hair/leaf/ear/ornament boundaries
    if edge_preservation > 0.35:
        fine_r = max(2, base_radius // 2)
        fine = guided_filter_gray(guide, refined, radius=fine_r, eps=eps * 0.35)
        blend_w = 0.35 + 0.35 * float(edge_preservation)
        refined = (1.0 - blend_w) * refined + blend_w * fine

    # Optional gentle detail-preserving bilateral noise removal on depth itself
    if smoothness > 0.04:
        sigma_s = max(1.5, float(smoothness) * 7.0)
        sigma_c = max(0.02, float(smoothness) * 0.10)
        bilat = cv2.bilateralFilter(
            np.clip(refined, 0.0, 1.0).astype(np.float32),
            d=0,
            sigmaColor=sigma_c,
            sigmaSpace=sigma_s,
        )
        # Keep faces extra crisp — reduce smoothing by 55% inside face mask!
        if face_mask is not None and face_mask.max() > 0.1:
            local_w = float(smoothness) * 0.65 * (1.0 - 0.55 * face_mask)
            refined = refined * (1.0 - local_w) + bilat * local_w
        else:
            refined = refined * (1.0 - float(smoothness) * 0.55) + bilat * (float(smoothness) * 0.55)

    # Anti-halo clamp against local neighborhood of original AI depth
    k = max(5, int(base_radius * 1.5) | 1)
    d_min = cv2.erode(depth, np.ones((k, k), np.uint8))
    d_max = cv2.dilate(depth, np.ones((k, k), np.uint8))
    refined = np.clip(refined, d_min - 0.03, d_max + 0.03)
    return np.clip(refined, 0.0, 1.0).astype(np.float32)


def compress_for_bas_relief(
    depth: np.ndarray,
    subject_mask: np.ndarray,
    natural_depth_enhancement: float = 0.55,
    background_scale: float = 0.25,
    foreground_gain: float = 1.0,
    is_face_engine: bool = False,
    background_fade: float = 0.0,
) -> np.ndarray:
    """
    Professional Bas-Relief Depth Compression (inspired by classical sculptural relief mathematics):
      - Separates macro depth (broad perspective distance) from local 3D form (convex curves).
      - Compresses huge perspective depth jumps so a face 2m closer than a tree doesn't flatten
        the face into a pancake while preserving full spatial depth hierarchy!
      - In Complete Photo mode (Engine B), NEVER removes background! It compresses background
        cleanly into a readable sculptural rear plane (buildings, trees, leaves remain sculpted).
      - In Face Relief mode (Engine A), softly recedes distracting distant background behind the bust.
    """
    h, w = depth.shape[:2]
    d = np.clip(depth.astype(np.float32), 0.0, 1.0)
    # Smooth subject mask strongly so spatial plane balancing NEVER creates mask boundary ridges!
    sub = cv2.GaussianBlur(
        np.clip(subject_mask.astype(np.float32), 0.0, 1.0),
        (0, 0),
        sigmaX=max(6.0, min(h, w) * 0.024),
    )

    # Multi-scale decomposition of AI DEPTH ITSELF (not RGB image!)
    sig_macro = max(12.0, min(h, w) * 0.085)
    sig_mid = max(4.0, min(h, w) * 0.025)
    d_macro = cv2.GaussianBlur(d, (0, 0), sigmaX=sig_macro)
    d_mid = cv2.GaussianBlur(d, (0, 0), sigmaX=sig_mid)

    band_mid = d_mid - d_macro       # Convex head curvature, limb roundness, torso, buildings
    band_fine = d - d_mid            # Predicted nose/eyelids/folds/branch relief from AI

    # Non-linear dynamic range expansion favoring foreground sculptural volume
    enh = float(np.clip(natural_depth_enhancement, 0.0, 1.0))
    macro_comp = np.power(np.clip(d_macro, 0.0, 1.0), 0.85 + 0.25 * (1.0 - enh))

    # Recombine with stronger mid/fine 3D form so relief pops like carved sculpture
    relief = (
        macro_comp * (0.76 - 0.14 * enh)
        + band_mid * (1.08 + 0.35 * enh)
        + band_fine * (1.15 + 0.45 * enh)
    )

    # Robust normalize before applying foreground/background spatial balance
    lo, hi = np.percentile(relief, [0.5, 99.5])
    if hi - lo > 1e-5:
        relief = np.clip((relief - lo) / (hi - lo), 0.0, 1.0)

    if is_face_engine:
        # Gently pull distant background down while keeping shoulders, hair, and face proud!
        bg_factor = 1.0 - float(background_fade) * 0.72 * (1.0 - sub)
        relief = relief * bg_factor
        # Boost subject sculptural presence
        relief = np.where(
            sub > 0.05,
            relief * (1.0 + 0.18 * sub) + 0.08 * sub,
            relief,
        )
    else:
        # Engine B: preserve EVERY background object clearly — remap background gently into [bg_min..bg_max]
        bg_lift = max(0.06, float(background_scale) * 0.36)
        bg_weight = (1.0 - sub)
        bg_remapped = bg_lift * 0.35 + relief * (0.55 + 0.45 * float(background_scale))
        fg_remapped = relief * float(foreground_gain)
        relief = bg_remapped * bg_weight + fg_remapped * sub

    # Subtle gentle S-curve protecting highlights (nose tip/forehead) and shadows (background)
    lo2, hi2 = np.percentile(relief, [0.4, 99.6])
    if hi2 - lo2 > 1e-5:
        relief = np.clip((relief - lo2) / (hi2 - lo2), 0.0, 1.0)
    return relief.astype(np.float32)


def enhance_multiscale_depth_consistency(
    depth: np.ndarray,
    rgb: np.ndarray,
    passes: int = 2,
) -> np.ndarray:
    """
    Iteratively suppress tiny AI depth ripples on smooth surfaces (cheeks, sky, walls)
    while keeping sharp genuine depth steps intact.
    """
    out = depth.astype(np.float32).copy()
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
    for i in range(max(1, passes)):
        rad = 3 + i * 2
        eps = 0.0012 / (i + 1)
        out = guided_filter_gray(gray, out, radius=rad, eps=eps)
    return np.clip(out, 0.0, 1.0).astype(np.float32)
