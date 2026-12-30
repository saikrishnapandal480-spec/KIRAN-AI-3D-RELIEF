"""
Stages 2 & 4: Real Subject Detection & Semantic Segmentation.

Priority order:
  1. SegFormer human/face/hair/clothing parsing (mattmdjaga/segformer_b2_clothes) if cached or online.
  2. Torchvision DeepLabV3 ResNet-50 (people, animals, plants, birds, objects, background).
  3. AI-depth-prior + color-coherence GrabCut segmentation (never raw brightness thresholding!).

Produces soft float32 [0..1] masks:
  - subject_mask: main foreground subject(s)
  - people_mask: human figures / faces / torso
  - hair_mask: hair regions (when human parser available or face-crown heuristic)
  - clothing_mask: clothing / fabric regions (when human parser available or torso prior)
  - face_skin_mask: facial skin & neck region
  - foliage_hint_mask: organic plant/leaf/flower high-texture semantic hint (chrominance + texture + depth)
  - background_mask: 1 - subject_mask
"""

from __future__ import annotations

import logging
import threading
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

from .model_manager import resolve_local_hf_snapshot

logger = logging.getLogger(__name__)

_SEG_LOCK = threading.Lock()
_SEG_CACHE: Dict[str, Any] = {}

# SegFormer mattmdjaga/segformer_b2_clothes labels
_SF_HAIR = {2}
_SF_FACE = {11}
_SF_SKIN_EXT = {11, 14, 15}  # face, arms, legs
_SF_CLOTHES = {1, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 16, 17}  # hat, glasses, upper/skirt/pants/dress/belt/shoes/bag/scarf

# COCO/VOC DeepLabV3 labels
_VOC_PERSON = {15}
_VOC_ANIMALS = {3, 8, 10, 12, 13, 17}  # bird, cat, cow, dog, horse, sheep
_VOC_PLANTS = {16}  # potted plant
_VOC_BG = {0}


def _try_load_segformer() -> Optional[Dict[str, Any]]:
    repo_id = "mattmdjaga/segformer_b2_clothes"
    if "segformer" in _SEG_CACHE:
        return _SEG_CACHE["segformer"]
    # Only auto-load if already cached locally to prevent unexpected long offline stalls
    if resolve_local_hf_snapshot(repo_id) is None:
        return None
    try:
        import torch  # type: ignore
        from transformers import AutoImageProcessor, AutoModelForSemanticSegmentation  # type: ignore

        device = "cuda" if torch.cuda.is_available() else "cpu"
        proc = AutoImageProcessor.from_pretrained(repo_id, local_files_only=True)
        model = AutoModelForSemanticSegmentation.from_pretrained(
            repo_id, local_files_only=True
        ).to(device)
        model.eval()
        entry = {"proc": proc, "model": model, "device": device}
        _SEG_CACHE["segformer"] = entry
        return entry
    except Exception as exc:
        logger.warning("SegFormer load skipped: %s", exc)
        return None


def _try_load_deeplabv3() -> Optional[Dict[str, Any]]:
    if "deeplab" in _SEG_CACHE:
        return _SEG_CACHE["deeplab"]
    # Check if torchvision weights are cached locally
    try:
        from pathlib import Path
        import torch  # type: ignore

        hub_ckpt = Path(torch.hub.get_dir()) / "checkpoints"
        has_ckpt = hub_ckpt.exists() and any("deeplabv3_resnet50" in p.name for p in hub_ckpt.glob("*.pth"))
        if not has_ckpt:
            return None
        import torchvision  # type: ignore

        device = "cuda" if torch.cuda.is_available() else "cpu"
        weights = torchvision.models.segmentation.DeepLabV3_ResNet50_Weights.DEFAULT
        model = torchvision.models.segmentation.deeplabv3_resnet50(weights=weights).to(device)
        model.eval()
        entry = {"model": model, "transforms": weights.transforms(), "device": device}
        _SEG_CACHE["deeplab"] = entry
        return entry
    except Exception as exc:
        logger.warning("DeepLabV3 load skipped: %s", exc)
        return None


def _soft_feather(mask: np.ndarray, sigma: float = 2.0) -> np.ndarray:
    m = np.clip(mask.astype(np.float32), 0.0, 1.0)
    if sigma > 0.3:
        m = cv2.GaussianBlur(m, (0, 0), sigmaX=sigma)
    return np.clip(m, 0.0, 1.0).astype(np.float32)


def _depth_prior_subject_mask(
    rgb: np.ndarray,
    depth: Optional[np.ndarray],
    face_boxes: List[Tuple[int, int, int, int]],
) -> np.ndarray:
    """
    Build a clean foreground subject mask strictly from AI depth + spatial face priors + GrabCut
    (never from pixel brightness!).
    """
    h, w = rgb.shape[:2]
    if depth is None:
        mask = np.zeros((h, w), dtype=np.float32)
        if face_boxes:
            for (x, y, bw, bh) in face_boxes:
                cx = x + bw * 0.5
                cy = y + bh * 0.95
                cv2.ellipse(
                    mask,
                    (int(cx), int(cy)),
                    (int(bw * 1.45), int(bh * 1.95)),
                    0, 0, 360, 1.0, -1,
                )
        else:
            cv2.ellipse(
                mask,
                (w // 2, h // 2),
                (int(w * 0.36), int(h * 0.42)),
                0, 0, 360, 1.0, -1,
            )
        return _soft_feather(mask, max(6.0, min(h, w) * 0.03))

    # Primary cue: AI depth distribution (Otsu/adaptive quantile separation on predicted depth)
    d_blur = cv2.GaussianBlur(depth.astype(np.float32), (0, 0), sigmaX=max(2.0, min(h, w) * 0.006))
    p_bg = float(np.percentile(d_blur, 32))
    p_fg = float(np.percentile(d_blur, 82))
    denom = max(0.08, p_fg - p_bg)
    depth_prob = np.clip((d_blur - p_bg) / denom, 0.0, 1.0)
    # Smooth sigmoid push
    depth_prob = 1.0 / (1.0 + np.exp(-7.0 * (depth_prob - 0.48)))

    # Anchor detected face + soft Gaussian bust prior strictly weighted by AI depth coherence
    # (NEVER stamp hard overlapping ellipses that could imprint arcs across cheeks/chests!)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    face_anchor = np.zeros((h, w), dtype=np.float32)
    for (x, y, bw, bh) in face_boxes:
        cx = x + bw * 0.5
        # Smooth continuous Gaussian covering head + neck
        cy_head = y + bh * 0.52
        rx_h = max(12.0, bw * 0.85)
        ry_h = max(12.0, bh * 0.95)
        g_head = np.exp(-0.5 * (((xx - cx) / rx_h) ** 2 + ((yy - cy_head) / ry_h) ** 2))
        # Soft shoulder falloff only when there is actual body space below the face
        if y + bh < h * 0.92:
            cy_body = y + bh * 1.65
            rx_b = max(20.0, bw * 1.55)
            ry_b = max(20.0, bh * 1.25)
            g_body = 0.65 * np.exp(-0.5 * (((xx - cx) / rx_b) ** 2 + ((yy - cy_body) / ry_b) ** 2))
            g_total = np.maximum(g_head, g_body)
        else:
            g_total = g_head
        face_anchor = np.maximum(face_anchor, g_total)

    subject = np.maximum(depth_prob, face_anchor * np.clip(depth_prob + 0.25, 0.0, 1.0))

    # Optional GrabCut boundary tightening on downsampled image for speed
    scale = min(1.0, 320.0 / max(h, w))
    sw, sh = max(32, int(w * scale)), max(32, int(h * scale))
    small_rgb = cv2.resize(rgb, (sw, sh), interpolation=cv2.INTER_AREA)
    small_sub = cv2.resize(subject, (sw, sh), interpolation=cv2.INTER_AREA)
    try:
        gc_mask = np.full((sh, sw), cv2.GC_PR_BGD, dtype=np.uint8)
        gc_mask[small_sub > 0.42] = cv2.GC_PR_FGD
        gc_mask[small_sub > 0.85] = cv2.GC_FGD
        gc_mask[small_sub < 0.12] = cv2.GC_BGD
        if np.any(gc_mask == cv2.GC_FGD) and np.any(gc_mask == cv2.GC_BGD):
            bgd_model = np.zeros((1, 65), np.float64)
            fgd_model = np.zeros((1, 65), np.float64)
            cv2.grabCut(small_rgb, gc_mask, None, bgd_model, fgd_model, 2, cv2.GC_INIT_WITH_MASK)
            gc_fg = ((gc_mask == cv2.GC_FGD) | (gc_mask == cv2.GC_PR_FGD)).astype(np.float32)
            gc_up = cv2.resize(gc_fg, (w, h), interpolation=cv2.INTER_LINEAR)
            subject = 0.62 * subject + 0.38 * gc_up
    except Exception:
        pass

    return _soft_feather(subject, max(2.0, min(h, w) * 0.006))


def _estimate_foliage_hint(rgb: np.ndarray) -> np.ndarray:
    """
    Detect vegetation / leaves / flower organic detail zones using HSV green/petal
    chrominance + local multi-scale gradient energy (NOT raw brightness!).
    """
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    sat = hsv[:, :, 1].astype(np.float32) / 255.0
    hue = hsv[:, :, 0].astype(np.float32)  # 0..179

    # Green foliage hue band (26..92) + saturated floral hues
    green_like = np.exp(-0.5 * ((hue - 58.0) / 22.0) ** 2) * np.clip((sat - 0.16) / 0.35, 0.0, 1.0)
    floral_like = ((hue < 20) | (hue > 140)).astype(np.float32) * np.clip((sat - 0.38) / 0.35, 0.0, 1.0)

    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    grad = cv2.GaussianBlur(np.hypot(gx, gy), (0, 0), sigmaX=2.2)
    tex_gate = np.clip(grad / (float(np.percentile(grad, 80)) + 1e-5), 0.0, 1.0)

    hint = np.clip((green_like + 0.55 * floral_like) * (0.45 + 0.55 * tex_gate), 0.0, 1.0)
    return _soft_feather(hint, 2.5)


def run_semantic_segmentation(
    rgb: np.ndarray,
    depth: Optional[np.ndarray] = None,
    face_boxes: Optional[List[Tuple[int, int, int, int]]] = None,
) -> Dict[str, Any]:
    """
    Run semantic segmentation combining neural parsers (SegFormer / DeepLabV3 when available)
    with AI-depth + spatial priors. Always returns valid normalized masks in [0..1].
    """
    h, w = rgb.shape[:2]
    fboxes = face_boxes or []
    backend_used = "depth_prior_grabcut"
    labels_summary: List[str] = []

    subject_mask = np.zeros((h, w), dtype=np.float32)
    people_mask = np.zeros((h, w), dtype=np.float32)
    hair_mask = np.zeros((h, w), dtype=np.float32)
    clothing_mask = np.zeros((h, w), dtype=np.float32)
    face_skin_mask = np.zeros((h, w), dtype=np.float32)
    animal_mask = np.zeros((h, w), dtype=np.float32)
    plant_mask = np.zeros((h, w), dtype=np.float32)

    with _SEG_LOCK:
        sf = _try_load_segformer() if fboxes else None
        dl = _try_load_deeplabv3()

    if sf is not None:
        try:
            import torch  # type: ignore
            from PIL import Image

            inputs = sf["proc"](images=Image.fromarray(rgb), return_tensors="pt")
            inputs = {k: v.to(sf["device"]) for k, v in inputs.items()}
            with torch.inference_mode():
                logits = sf["model"](**inputs).logits
                upsampled = torch.nn.functional.interpolate(
                    logits, size=(h, w), mode="bilinear", align_corners=False
                )
                seg = upsampled.argmax(dim=1)[0].cpu().numpy()

            hair_mask = _soft_feather(np.isin(seg, list(_SF_HAIR)).astype(np.float32), 2.0)
            face_skin_mask = _soft_feather(np.isin(seg, list(_SF_SKIN_EXT)).astype(np.float32), 2.0)
            clothing_mask = _soft_feather(np.isin(seg, list(_SF_CLOTHES)).astype(np.float32), 2.0)
            people_mask = _soft_feather((seg > 0).astype(np.float32), 2.5)
            subject_mask = people_mask.copy()
            backend_used = "segformer-b2-human"
            if hair_mask.mean() > 0.005:
                labels_summary.append("hair")
            if face_skin_mask.mean() > 0.005:
                labels_summary.append("face/skin")
            if clothing_mask.mean() > 0.01:
                labels_summary.append("clothing")
        except Exception as exc:
            logger.warning("SegFormer inference failed: %s", exc)

    if dl is not None:
        try:
            import torch  # type: ignore
            from PIL import Image

            inp = dl["transforms"](Image.fromarray(rgb)).unsqueeze(0).to(dl["device"])
            with torch.inference_mode():
                out = dl["model"](inp)["out"]
                up = torch.nn.functional.interpolate(
                    out, size=(h, w), mode="bilinear", align_corners=False
                )
                seg = up.argmax(dim=1)[0].cpu().numpy()

            p_m = _soft_feather(np.isin(seg, list(_VOC_PERSON)).astype(np.float32), 2.5)
            a_m = _soft_feather(np.isin(seg, list(_VOC_ANIMALS)).astype(np.float32), 2.5)
            pl_m = _soft_feather(np.isin(seg, list(_VOC_PLANTS)).astype(np.float32), 2.5)
            fg_m = _soft_feather((seg > 0).astype(np.float32), 2.5)

            if sf is None:
                people_mask = p_m
                subject_mask = fg_m
                backend_used = "deeplabv3-resnet50"
            else:
                subject_mask = np.maximum(subject_mask, fg_m)
                backend_used = "segformer-b2-human+deeplabv3-resnet50"
            animal_mask = a_m
            plant_mask = pl_m
            if p_m.mean() > 0.01 and "person" not in labels_summary:
                labels_summary.append("person")
            if a_m.mean() > 0.005:
                labels_summary.append("animal/bird")
            if pl_m.mean() > 0.005:
                labels_summary.append("plant")
        except Exception as exc:
            logger.warning("DeepLabV3 inference failed: %s", exc)

    # Ensure robust subject mask even when neural segmentation weights aren't cached
    if subject_mask.max() < 0.15:
        subject_mask = _depth_prior_subject_mask(rgb, depth, fboxes)
        if backend_used == "depth_prior_grabcut":
            labels_summary.append("depth-guided-foreground")

    # Fill smooth face/hair/clothing priors from detected faces if SegFormer wasn't loaded
    if fboxes and face_skin_mask.max() < 0.1:
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        for (x, y, bw, bh) in fboxes:
            cx = x + bw * 0.5
            g_face = np.exp(-0.5 * (((xx - cx) / max(8.0, bw * 0.44)) ** 2 + ((yy - (y + bh * 0.52)) / max(8.0, bh * 0.55)) ** 2))
            g_crown = np.exp(-0.5 * (((xx - cx) / max(10.0, bw * 0.65)) ** 2 + ((yy - (y + bh * 0.22)) / max(10.0, bh * 0.62)) ** 2))
            # Smoothly suppress hair gain over central face skin
            g_hair = np.clip(g_crown * (1.0 - 0.92 * g_face), 0.0, 1.0)
            face_skin_mask = np.maximum(face_skin_mask, g_face)
            hair_mask = np.maximum(hair_mask, g_hair)
            if y + bh < h * 0.92:
                g_cloth = np.exp(-0.5 * (((xx - cx) / max(14.0, bw * 1.35)) ** 2 + ((yy - (y + bh * 1.65)) / max(14.0, bh * 1.05)) ** 2))
                clothing_mask = np.maximum(clothing_mask, g_cloth * subject_mask)
            people_mask = np.maximum(people_mask, np.maximum(g_face, g_hair))
        face_skin_mask = _soft_feather(face_skin_mask, max(5.0, min(h, w) * 0.018))
        hair_mask = _soft_feather(hair_mask, max(5.0, min(h, w) * 0.018))
        clothing_mask = _soft_feather(clothing_mask, max(6.0, min(h, w) * 0.022))
        people_mask = _soft_feather(people_mask, max(5.0, min(h, w) * 0.018))
        if "face/skin" not in labels_summary:
            labels_summary.extend(["face/skin", "hair-zone", "clothing-zone"])

    foliage_hint = _estimate_foliage_hint(rgb)
    foliage_mask = np.clip(np.maximum(plant_mask, foliage_hint), 0.0, 1.0).astype(np.float32)
    if foliage_mask.mean() > 0.03 and "foliage/flora" not in labels_summary:
        labels_summary.append("foliage/flora")

    background_mask = np.clip(1.0 - subject_mask, 0.0, 1.0).astype(np.float32)

    return {
        "backend": backend_used,
        "labels": labels_summary,
        "subject_mask": subject_mask,
        "people_mask": people_mask,
        "face_skin_mask": face_skin_mask,
        "hair_mask": hair_mask,
        "clothing_mask": clothing_mask,
        "animal_mask": animal_mask,
        "foliage_mask": foliage_mask,
        "background_mask": background_mask,
        "stats": {
            "subject_coverage_pct": round(float(subject_mask.mean() * 100.0), 1),
            "background_coverage_pct": round(float(background_mask.mean() * 100.0), 1),
            "hair_coverage_pct": round(float(hair_mask.mean() * 100.0), 1),
            "foliage_coverage_pct": round(float(foliage_mask.mean() * 100.0), 1),
        },
    }
