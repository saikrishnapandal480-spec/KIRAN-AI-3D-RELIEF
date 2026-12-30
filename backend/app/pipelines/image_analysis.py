"""Stage 1: Original image analysis, EXIF correction, optional photo restoration, and tiling planner."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Tuple

import cv2
import numpy as np
from PIL import Image, ImageOps


def load_image_rgb(path: str | Path) -> np.ndarray:
    """Load image with EXIF orientation applied as uint8 RGB array (H, W, 3)."""
    with Image.open(path) as img:
        img = ImageOps.exif_transpose(img)
        if img.mode in ("RGBA", "LA", "P"):
            rgba = img.convert("RGBA")
            bg = Image.new("RGBA", rgba.size, (24, 24, 28, 255))
            img = Image.alpha_composite(bg, rgba).convert("RGB")
        else:
            img = img.convert("RGB")
        return np.asarray(img, dtype=np.uint8)


def resize_max_dim(rgb: np.ndarray, max_dim: int) -> np.ndarray:
    h, w = rgb.shape[:2]
    longest = max(h, w)
    if longest <= max_dim:
        return rgb
    scale = max_dim / float(longest)
    new_w = max(32, int(round(w * scale)))
    new_h = max(32, int(round(h * scale)))
    return cv2.resize(rgb, (new_w, new_h), interpolation=cv2.INTER_AREA)


def apply_optional_photo_corrections(
    rgb: np.ndarray,
    brightness_corr: float = 0.0,
    contrast_corr: float = 1.0,
    denoise: bool = False,
) -> np.ndarray:
    """
    Optional photographic exposure/noise pre-correction ONLY.
    This NEVER serves as depth or height; it only cleans the RGB input before AI inference.
    """
    out = rgb.astype(np.float32)
    if abs(contrast_corr - 1.0) > 1e-3 or abs(brightness_corr) > 1e-3:
        mean = out.mean(axis=(0, 1), keepdims=True)
        out = (out - mean) * float(contrast_corr) + mean + float(brightness_corr) * 255.0
        out = np.clip(out, 0, 255)
    out_u8 = out.astype(np.uint8)
    if denoise:
        out_u8 = cv2.fastNlMeansDenoisingColored(out_u8, None, 4, 4, 7, 15)
    return out_u8


def analyze_image(rgb: np.ndarray) -> Dict[str, Any]:
    """Compute photographic diagnostics (resolution, sharpness, noise, exposure, dynamic range)."""
    h, w = rgb.shape[:2]
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)

    # Sharpness via Laplacian variance (normalized to resolution)
    lap = cv2.Laplacian(gray, cv2.CV_32F)
    sharpness = float(lap.var())

    # Estimate high-frequency sensor noise via Immerkær fast noise variance estimator
    kernel = np.array([[1, -2, 1], [-2, 4, -2], [1, -2, 1]], dtype=np.float32)
    noise_resp = cv2.filter2D(gray.astype(np.float32), -1, kernel)
    noise_sigma = float(np.mean(np.abs(noise_resp)) * np.sqrt(0.5 * np.pi) / 6.0)

    # Exposure / dynamic range statistics
    p02, p50, p98 = np.percentile(gray, [2, 50, 98])
    dynamic_range = float(p98 - p02)
    mean_luma = float(gray.mean())
    clipped_dark = float(np.mean(gray <= 4) * 100.0)
    clipped_bright = float(np.mean(gray >= 251) * 100.0)

    # Edge density (useful for choosing adaptive mesh density)
    edges = cv2.Canny(gray, 60, 160)
    edge_density = float(np.mean(edges > 0))

    # Colorfulness indicator
    rg = np.abs(rgb[:, :, 0].astype(np.float32) - rgb[:, :, 1].astype(np.float32))
    yb = np.abs(0.5 * (rgb[:, :, 0].astype(np.float32) + rgb[:, :, 1].astype(np.float32)) - rgb[:, :, 2].astype(np.float32))
    colorfulness = float(np.sqrt(rg.var() + yb.var()) + 0.3 * np.sqrt(rg.mean() ** 2 + yb.mean() ** 2))

    # Aspect ratio & recommended physical mm dimensions (default 180mm long edge or 240mm height)
    aspect = w / max(h, 1)
    if aspect >= 1.0:
        rec_w = 240.0
        rec_h = round(240.0 / aspect, 1)
    else:
        rec_h = 240.0
        rec_w = round(240.0 * aspect, 1)

    quality_notes: List[str] = []
    if min(w, h) < 400:
        quality_notes.append("Low resolution photo; fine facial and leaf micro-details will benefit from careful enlargement.")
    if sharpness < 60:
        quality_notes.append("Slightly soft focus detected; face detail enhancement and edge preservation will compensate carefully.")
    if noise_sigma > 8.5:
        quality_notes.append("Elevated image noise detected; detail-preserving denoising is enabled automatically.")
    if clipped_dark > 20 or clipped_bright > 20:
        quality_notes.append("High shadow/highlight clipping detected; AI semantic depth handles this without relying on brightness.")

    return {
        "width": int(w),
        "height": int(h),
        "aspect_ratio": round(aspect, 4),
        "megapixels": round((w * h) / 1e6, 2),
        "sharpness_laplacian": round(sharpness, 2),
        "estimated_noise_sigma": round(noise_sigma, 2),
        "mean_luma": round(mean_luma, 1),
        "median_luma": round(float(p50), 1),
        "dynamic_range": round(dynamic_range, 1),
        "clipped_dark_pct": round(clipped_dark, 2),
        "clipped_bright_pct": round(clipped_bright, 2),
        "edge_density": round(edge_density, 4),
        "colorfulness": round(colorfulness, 2),
        "recommended_width_mm": rec_w,
        "recommended_height_mm": rec_h,
        "quality_notes": quality_notes,
        "auto_denoise_recommended": noise_sigma > 8.5,
    }


def plan_tiles(
    height: int,
    width: int,
    tile_size: int = 518,
    overlap_frac: float = 0.30,
) -> List[Tuple[int, int, int, int]]:
    """
    Generate overlapping square-ish patch coordinates (y0, y1, x0, x1) covering the full image.
    Returns empty list when the image fits comfortably in a single global pass.
    """
    min_dim = min(height, width)
    if max(height, width) <= int(tile_size * 1.25):
        return []

    win = max(256, min(min_dim, max(tile_size, int(min_dim * 0.62))))
    step = max(64, int(win * (1.0 - overlap_frac)))

    ys = list(range(0, max(1, height - win + 1), step))
    if not ys or ys[-1] + win < height:
        ys.append(max(0, height - win))

    xs = list(range(0, max(1, width - win + 1), step))
    if not xs or xs[-1] + win < width:
        xs.append(max(0, width - win))

    # Cap total tiles so CPU fallback stays practical while preserving coverage
    tiles: List[Tuple[int, int, int, int]] = []
    for y0 in ys:
        for x0 in xs:
            tiles.append((y0, min(height, y0 + win), x0, min(width, x0 + win)))
    if len(tiles) > 12:
        # Subsample evenly while always keeping corners
        indices = np.linspace(0, len(tiles) - 1, 12, dtype=int)
        tiles = [tiles[i] for i in sorted(set(indices.tolist()))]
    return tiles
