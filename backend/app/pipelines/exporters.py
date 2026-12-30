"""
Stage 16: Real Multi-Format Exporters.

Exports genuine, validated geometry & maps directly from pipeline outputs:
  - model.stl            (Primary CNC binary STL, mm, Z-up, watertight manifold)
  - model.obj            (Wavefront OBJ with vertex normals)
  - model.ply            (Binary PLY mesh)
  - model.glb            (glTF 2.0 binary for high-speed WebGL 3D inspection)
  - heightmap_16bit.png  (16-bit lossless grayscale heightmap PNG for CAM import)
  - depth_raw_16bit.png  (16-bit raw AI depth PNG)
  - depth_preview.png    (High-contrast visual depth preview PNG)
  - normal_preview.png   (Tangent-space normal map preview PNG for micro-detail audit)
  - source_framed.png    (Exact working photo matching the relief frame)
  - mask_subject.png     (Foreground mask for interactive depth map editor)
  - mask_face.png        (Face mask for interactive depth map editor)
  - mask_hair.png        (Hair mask for interactive depth map editor)
"""

from __future__ import annotations

from pathlib import Path
from typing import Dict

import cv2
import numpy as np
import trimesh
from PIL import Image


def _save_u16_png(arr_0_1: np.ndarray, path: Path) -> None:
    u16 = np.clip(np.round(arr_0_1 * 65535.0), 0, 65535).astype(np.uint16)
    cv2.imwrite(str(path), u16)


def _save_u8_gray_png(arr_0_1: np.ndarray, path: Path) -> None:
    u8 = np.clip(np.round(arr_0_1 * 255.0), 0, 255).astype(np.uint8)
    Image.fromarray(u8).save(str(path))


def _save_rgb_png(rgb: np.ndarray, path: Path) -> None:
    Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8)).save(str(path))


def make_normal_map_rgb(depth_0_1: np.ndarray, strength: float = 4.2) -> np.ndarray:
    """Compute tangent-space RGB normal map purely to visualize micro-detail relief quality."""
    gx = cv2.Sobel(depth_0_1.astype(np.float32), cv2.CV_32F, 1, 0, ksize=3) * strength
    gy = cv2.Sobel(depth_0_1.astype(np.float32), cv2.CV_32F, 0, 1, ksize=3) * strength
    nx = -gx
    ny = gy
    nz = np.ones_like(nx)
    norm = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-6
    rgb = np.stack([(nx / norm) * 0.5 + 0.5, (ny / norm) * 0.5 + 0.5, (nz / norm) * 0.5 + 0.5], axis=-1)
    return np.clip(rgb * 255.0, 0, 255).astype(np.uint8)


def export_all_artifacts(
    out_dir: Path,
    mesh: trimesh.Trimesh,
    depth_map: np.ndarray,
    raw_ai_depth: np.ndarray,
    work_rgb: np.ndarray,
    masks: Dict[str, np.ndarray],
) -> Dict[str, str]:
    """Write all real 3D meshes and depth/mask artifacts into out_dir."""
    out_dir.mkdir(parents=True, exist_ok=True)
    paths: Dict[str, str] = {}

    # 1. Primary CNC Binary STL
    stl_path = out_dir / "model.stl"
    mesh.export(str(stl_path), file_type="stl")
    paths["stl"] = stl_path.name

    # 2. Wavefront OBJ
    obj_path = out_dir / "model.obj"
    mesh.export(str(obj_path), file_type="obj")
    paths["obj"] = obj_path.name

    # 3. PLY
    ply_path = out_dir / "model.ply"
    mesh.export(str(ply_path), file_type="ply")
    paths["ply"] = ply_path.name

    # 4. GLB (pure clean geometry, zero material distortion on STL!)
    glb_path = out_dir / "model.glb"
    mesh.export(str(glb_path), file_type="glb")
    paths["glb"] = glb_path.name

    # 5. Heightmap PNG (16-bit lossless)
    hm_path = out_dir / "heightmap_16bit.png"
    _save_u16_png(depth_map, hm_path)
    paths["heightmap_png"] = hm_path.name

    # 6. Raw AI Depth PNG (16-bit lossless)
    dr_path = out_dir / "depth_raw_16bit.png"
    _save_u16_png(raw_ai_depth, dr_path)
    paths["depth_raw_png"] = dr_path.name

    # 7. Visual Depth Map PNG (8-bit grayscale for canvas editor + preview)
    de_path = out_dir / "depth_editable.png"
    _save_u8_gray_png(depth_map, de_path)
    paths["depth_editable_png"] = de_path.name

    dp_path = out_dir / "depth_preview.png"
    u8 = np.clip(np.round(depth_map * 255.0), 0, 255).astype(np.uint8)
    # Use clean bronze-tinted relief visualization (Inferno/cividis-inspired readable ramp)
    colored_bgr = cv2.applyColorMap(u8, cv2.COLORMAP_INFERNO)
    colored_rgb = cv2.cvtColor(colored_bgr, cv2.COLOR_BGR2RGB)
    _save_rgb_png(colored_rgb, dp_path)
    paths["depth_preview_png"] = dp_path.name

    # 8. Normal Map Preview
    nm_path = out_dir / "normal_preview.png"
    _save_rgb_png(make_normal_map_rgb(depth_map, strength=5.0), nm_path)
    paths["normal_preview_png"] = nm_path.name

    # 9. Source framed photo
    src_path = out_dir / "source_framed.png"
    _save_rgb_png(work_rgb, src_path)
    paths["source_framed_png"] = src_path.name

    # 10. Float32 raw arrays for fast lossless depth editor rebuilds
    np.save(str(out_dir / "depth_base.npy"), depth_map.astype(np.float32))
    np.save(str(out_dir / "depth_raw_ai.npy"), raw_ai_depth.astype(np.float32))

    # 11. Semantic masks for interactive editor
    for mk in ("subject_mask", "face_skin_mask", "hair_mask", "clothing_mask", "foliage_mask"):
        if mk in masks:
            mp = out_dir / f"{mk}.png"
            _save_u8_gray_png(masks[mk], mp)
            paths[mk] = mp.name

    return paths


def export_meshes_only(out_dir: Path, mesh: trimesh.Trimesh, depth_map: np.ndarray) -> Dict[str, str]:
    """Fast re-export after interactive Depth Map Editor or Relief Geometry edits."""
    stl_path = out_dir / "model.stl"
    mesh.export(str(stl_path), file_type="stl")
    mesh.export(str(out_dir / "model.obj"), file_type="obj")
    mesh.export(str(out_dir / "model.ply"), file_type="ply")
    mesh.export(str(out_dir / "model.glb"), file_type="glb")
    _save_u16_png(depth_map, out_dir / "heightmap_16bit.png")
    _save_u8_gray_png(depth_map, out_dir / "depth_editable.png")
    u8 = np.clip(np.round(depth_map * 255.0), 0, 255).astype(np.uint8)
    colored_rgb = cv2.cvtColor(cv2.applyColorMap(u8, cv2.COLORMAP_INFERNO), cv2.COLOR_BGR2RGB)
    _save_rgb_png(colored_rgb, out_dir / "depth_preview.png")
    _save_rgb_png(make_normal_map_rgb(depth_map, strength=5.0), out_dir / "normal_preview.png")
    return {
        "stl": "model.stl",
        "obj": "model.obj",
        "ply": "model.ply",
        "glb": "model.glb",
        "heightmap_png": "heightmap_16bit.png",
        "depth_editable_png": "depth_editable.png",
        "depth_preview_png": "depth_preview.png",
        "normal_preview_png": "normal_preview.png",
    }
