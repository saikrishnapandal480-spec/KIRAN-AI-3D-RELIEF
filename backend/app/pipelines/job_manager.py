"""Background job orchestrator, 16-stage progress tracker, batch queue, and interactive rebuilds."""

from __future__ import annotations

import base64
import io
import json
import logging
import threading
import time
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import cv2
import numpy as np
from PIL import Image

from ..config import MAX_IMAGE_PIXELS, MAX_REBUILD_B64_BYTES, PIPELINE_STAGES, QUALITY_PRESETS
from ..storage import (
    create_project,
    get_project,
    get_upload,
    resolve_existing_project_dir,
    update_project,
)
from .complete_photo_engine import run_complete_photo_relief_engine
from .exporters import export_all_artifacts, export_meshes_only
from .face_relief_engine import run_face_relief_engine
from .hardware import free_memory
from .image_analysis import load_image_rgb
from .mesh_generator import generate_bas_relief_mesh
from .mesh_validator import validate_relief_and_mesh

logger = logging.getLogger(__name__)


def initial_stages() -> List[Dict[str, Any]]:
    return [
        {
            "id": sid,
            "label": label,
            "status": "pending",
            "progress": 0.0,
            "duration_ms": 0.0,
            "detail": "",
        }
        for sid, label in PIPELINE_STAGES
    ]


class JobManager:
    def __init__(self) -> None:
        # 1 worker protects 6GB RTX 4050 VRAM and 16GB system RAM during large AI jobs
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="kiran-relief")
        self._cancel_flags: Dict[str, bool] = {}
        self._lock = threading.Lock()

    def request_cancel(self, project_id: str) -> None:
        with self._lock:
            self._cancel_flags[project_id] = True
        update_project(project_id, status="cancelled", current_stage="Cancelled by user")

    def shutdown(self, wait: bool = False) -> None:
        """Gracefully stop background worker executor on application exit."""
        with self._lock:
            for pid in list(self._cancel_flags.keys()):
                self._cancel_flags[pid] = True
        try:
            self._executor.shutdown(wait=wait, cancel_futures=True)
        except Exception:
            pass

    def _is_cancelled(self, project_id: str) -> bool:
        with self._lock:
            return self._cancel_flags.get(project_id, False)

    def submit_generation(
        self,
        upload_id: str,
        engine: str,
        settings: Dict[str, Any],
        geometry: Dict[str, Any],
        cnc: Dict[str, Any],
        project_name: Optional[str] = None,
        batch_id: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """Enqueue Engine A, Engine B, or BOTH independent engines from one photo."""
        upload = get_upload(upload_id)
        if upload is None:
            raise ValueError(f"Upload not found: {upload_id}")

        stem = Path(upload["filename"]).stem
        engines_to_run = ["face", "complete"] if engine == "both" else [engine]
        created: List[Dict[str, Any]] = []

        for eng in engines_to_run:
            suffix = "Face Relief" if eng == "face" else "Complete Photo Relief"
            name = f"{project_name or stem} — {suffix}"
            proj = create_project(
                name=name,
                upload_id=upload_id,
                engine=eng,
                quality=str(settings.get("quality", "high")),
                settings=settings,
                geometry=geometry,
                cnc=cnc,
                stages=initial_stages(),
                batch_id=batch_id,
            )
            pid = proj["id"]
            with self._lock:
                self._cancel_flags[pid] = False
            self._executor.submit(self._run_job, pid)
            created.append(proj)

        return created

    def _compute_overall_progress(self, stages: List[Dict[str, Any]]) -> float:
        if not stages:
            return 0.0
        total = 0.0
        for s in stages:
            if s["status"] in ("done", "skipped"):
                total += 1.0
            elif s["status"] == "running":
                total += float(s.get("progress", 0.0))
        return round(min(100.0, 100.0 * total / len(stages)), 1)

    def _run_job(self, project_id: str) -> None:
        proj = get_project(project_id)
        if not proj:
            return
        if self._is_cancelled(project_id):
            return

        upload = get_upload(proj["upload_id"])
        if not upload:
            update_project(project_id, status="failed", error="Source upload missing on disk.")
            return

        stages = proj["stages"] or initial_stages()
        stage_map = {s["id"]: s for s in stages}
        settings = proj["settings"]
        geometry = proj["geometry"]
        cnc = proj["cnc"]
        engine = proj["engine"]
        quality_key = str(settings.get("quality", "high"))
        preset = dict(QUALITY_PRESETS.get(quality_key, QUALITY_PRESETS["high"]))

        # Honor explicit mesh_density from UI while respecting preset ceiling
        if not geometry.get("mesh_density"):
            geometry["mesh_density"] = preset["mesh_grid_max"]

        update_project(project_id, status="processing", progress=1.0, current_stage="Starting AI relief pipeline")
        t_job = time.perf_counter()

        def _stage_cb(sid: str, status: str, frac: float, detail: str = "", dur_ms: float = 0.0) -> None:
            if self._is_cancelled(project_id):
                raise InterruptedError("Job cancelled by user")
            st = stage_map.get(sid)
            if st is None:
                return
            st["status"] = status
            st["progress"] = round(float(max(0.0, min(1.0, frac))), 3)
            if detail:
                st["detail"] = detail
            if dur_ms > 0:
                st["duration_ms"] = round(float(dur_ms), 1)
            pct = self._compute_overall_progress(stages)
            update_project(
                project_id,
                stages=stages,
                progress=pct,
                current_stage=f"{st['label']}: {detail}" if detail else st["label"],
            )

        try:
            rgb_full = load_image_rgb(upload["path"])

            # Run the selected independent engine (Stages 1–12)
            if engine == "face":
                out = run_face_relief_engine(rgb_full, settings, preset, stage_cb=_stage_cb)
            else:
                out = run_complete_photo_relief_engine(
                    rgb_full,
                    settings,
                    preset,
                    background_scale=float(geometry.get("background_depth", 0.25)),
                    foreground_gain=float(geometry.get("foreground_depth", 1.0)),
                    stage_cb=_stage_cb,
                )

            # Sync aspect-preserving dimensions if keep_aspect_ratio is enabled
            img_h, img_w = out["depth_map"].shape[:2]
            geom_eff = dict(geometry)
            if geom_eff.get("keep_aspect_ratio", True):
                aspect = img_w / max(1, img_h)
                if aspect >= 1.0:
                    geom_eff["height_mm"] = round(float(geom_eff.get("width_mm", 200.0)) / aspect, 2)
                else:
                    geom_eff["width_mm"] = round(float(geom_eff.get("height_mm", 220.0)) * aspect, 2)

            # Importance mask focuses adaptive mesh density onto faces, hair, and fine foliage
            importance_mask = np.clip(
                out["masks"]["face_skin_mask"] * 1.0
                + out["masks"]["hair_mask"] * 0.55
                + out["masks"]["foliage_mask"] * 0.45,
                0.0,
                1.0,
            )

            # --- Stage 13: 3D Mesh Generation ---
            t = time.perf_counter()
            _stage_cb("stage_13_mesh", "running", 0.3, f"Building watertight mesh (grid max {geom_eff.get('mesh_density')}px)")
            mesh, mesh_meta = generate_bas_relief_mesh(
                out["depth_map"],
                geom_eff,
                importance_mask=importance_mask,
                subject_mask=out["masks"]["subject_mask"],
            )
            _stage_cb(
                "stage_13_mesh",
                "done",
                1.0,
                f"{mesh_meta['face_count']:,} tris, {mesh_meta['width_mm']:.1f}×{mesh_meta['height_mm']:.1f}×{mesh_meta['total_thickness_mm']:.1f} mm",
                (time.perf_counter() - t) * 1000.0,
            )

            # --- Stage 14: Mesh Optimization ---
            t = time.perf_counter()
            _stage_cb("stage_14_optimize", "running", 0.4, "Verifying manifold winding, outward normals, and border seams")
            mesh.fix_normals()
            _stage_cb(
                "stage_14_optimize",
                "done",
                1.0,
                f"Watertight={mesh.is_watertight}, Winding={mesh.is_winding_consistent}",
                (time.perf_counter() - t) * 1000.0,
            )

            # --- Stage 15: CNC Validation & Quality Control ---
            t = time.perf_counter()
            _stage_cb("stage_15_cnc_validate", "running", 0.4, "Running 12-point geometric & CNC quality control engine")
            report = validate_relief_and_mesh(mesh, mesh_meta, out, cnc)
            _stage_cb(
                "stage_15_cnc_validate",
                "done",
                1.0,
                f"Status: {report['overall_status'].upper()} ({report['overall_score']}/100)",
                (time.perf_counter() - t) * 1000.0,
            )

            # --- Stage 16: STL & Multi-Format Export ---
            t = time.perf_counter()
            _stage_cb("stage_16_export", "running", 0.4, "Exporting STL, OBJ, PLY, GLB, 16-bit Heightmap & Depth PNGs")
            pdir = resolve_existing_project_dir(project_id)
            if pdir is None:
                raise RuntimeError("Project workspace missing")
            artifacts = export_all_artifacts(
                pdir,
                mesh,
                out["depth_map"],
                out["raw_ai_depth"],
                out["work_rgb"],
                out["masks"],
            )
            total_s = round(time.perf_counter() - t_job, 2)
            manifest = {
                "project_id": project_id,
                "engine": out["engine"],
                "engine_label": out["engine_label"],
                "quality": quality_key,
                "total_runtime_sec": total_s,
                "artifacts": artifacts,
                "analysis": out["analysis"],
                "depth_meta": out["depth_meta"],
                "segmentation_backend": out["segmentation_backend"],
                "segmentation_labels": out["segmentation_labels"],
                "faces": out["faces"],
                "face_geometry": out["face_geometry"],
                "detail_info": out["detail_info"],
                "mesh_meta": mesh_meta,
            }
            (pdir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
            _stage_cb(
                "stage_16_export",
                "done",
                1.0,
                f"Exported STL + 5 formats in {total_s:.1f}s",
                (time.perf_counter() - t) * 1000.0,
            )

            update_project(
                project_id,
                status="completed",
                progress=100.0,
                current_stage="Completed — Ready for 3D review & CAM export",
                model_used=out["depth_meta"]["model_name"],
                geometry=geom_eff,
                stages=stages,
                report=report,
                manifest=manifest,
                error=None,
            )
            free_memory()
        except InterruptedError:
            update_project(project_id, status="cancelled", current_stage="Cancelled")
        except Exception as exc:
            logger.error("Job %s failed: %s\n%s", project_id, exc, traceback.format_exc())
            update_project(
                project_id,
                status="failed",
                current_stage="Failed",
                error="Processing failed. Please retry or try a lower quality preset.",
                stages=stages,
            )
            free_memory()

    def rebuild_from_depth_edit(
        self,
        project_id: str,
        edit_payload: Dict[str, Any],
    ) -> Dict[str, Any]:
        """
        Apply interactive Depth Map Editor adjustments (brushes, foreground/background,
        range remap, face/hair refinement) and rebuild STL/OBJ/PLY/GLB + QC report synchronously.
        """
        proj = get_project(project_id)
        if not proj:
            raise ValueError("Project not found")
        if proj["status"] != "completed":
            raise ValueError("Project must be completed before editing depth")

        pdir = resolve_existing_project_dir(project_id)
        if pdir is None:
            raise ValueError("Project data directory missing")
        base_npy = pdir / "depth_base.npy"
        raw_npy = pdir / "depth_raw_ai.npy"
        if not base_npy.exists() or not raw_npy.exists():
            raise ValueError("Base depth arrays missing for project")

        depth = np.load(str(base_npy)).astype(np.float32)
        raw_ai = np.load(str(raw_npy)).astype(np.float32)
        h, w = depth.shape[:2]

        # If user brushed the canvas editor, load their edited PNG directly (bounded size)
        b64_png = edit_payload.get("edited_depth_png_b64")
        if b64_png:
            if len(b64_png) > MAX_REBUILD_B64_BYTES:
                raise ValueError("Edited depth map payload exceeds size limit")
            raw_b64 = b64_png.split(",", 1)[1] if "," in b64_png else b64_png
            try:
                data = base64.b64decode(raw_b64, validate=True)
                prev_max = Image.MAX_IMAGE_PIXELS
                Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
                try:
                    with Image.open(io.BytesIO(data)) as img:
                        img_l = img.convert("L")
                        arr = np.asarray(img_l, dtype=np.float32) / 255.0
                finally:
                    Image.MAX_IMAGE_PIXELS = prev_max
            except Exception:
                raise ValueError("Invalid edited depth map image")
            if arr.shape != (h, w):
                arr = cv2.resize(arr, (w, h), interpolation=cv2.INTER_CUBIC)
            depth = np.clip(arr, 0.0, 1.0)

        def _load_mask(name: str) -> np.ndarray:
            mp = pdir / f"{name}.png"
            if not mp.exists():
                return np.zeros((h, w), dtype=np.float32)
            m = np.asarray(Image.open(str(mp)).convert("L"), dtype=np.float32) / 255.0
            if m.shape != (h, w):
                m = cv2.resize(m, (w, h), interpolation=cv2.INTER_LINEAR)
            return np.clip(m, 0.0, 1.0)

        sub_m = _load_mask("subject_mask")
        face_m = _load_mask("face_skin_mask")
        hair_m = _load_mask("hair_mask")

        # Range remap
        rmin = float(edit_payload.get("depth_range_min", 0.0))
        rmax = max(rmin + 0.05, float(edit_payload.get("depth_range_max", 1.0)))
        depth = np.clip((depth - rmin) / (rmax - rmin), 0.0, 1.0)

        # Subject separation
        sep = float(edit_payload.get("subject_separation", 0.0))
        if abs(sep) > 1e-3:
            depth = np.clip(depth + sep * (sub_m - 0.5) * 0.45, 0.0, 1.0)

        # Face depth refinement
        fref = float(edit_payload.get("face_depth_refinement", 0.0))
        if abs(fref) > 1e-3 and face_m.max() > 0.05:
            blur_f = cv2.GaussianBlur(depth, (0, 0), sigmaX=max(2.0, min(h, w) * 0.012))
            detail_f = depth - blur_f
            depth = np.clip(depth + face_m * (fref * 0.14 + detail_f * fref * 1.4), 0.0, 1.0)

        # Hair detail refinement
        href = float(edit_payload.get("hair_detail_refinement", 0.0))
        if abs(href) > 1e-3 and hair_m.max() > 0.05:
            blur_h = cv2.GaussianBlur(depth, (0, 0), sigmaX=max(1.5, min(h, w) * 0.008))
            detail_h = depth - blur_h
            depth = np.clip(depth + hair_m * (detail_h * href * 1.8), 0.0, 1.0)

        geometry = edit_payload.get("geometry") or proj["geometry"]
        geometry = dict(geometry)
        geometry["foreground_depth"] = float(edit_payload.get("foreground_depth", geometry.get("foreground_depth", 1.0)))
        geometry["background_depth"] = float(edit_payload.get("background_depth", geometry.get("background_depth", 0.18)))
        cnc = edit_payload.get("cnc") or proj["cnc"]

        importance_mask = np.clip(face_m * 1.0 + hair_m * 0.55, 0.0, 1.0)
        mesh, mesh_meta = generate_bas_relief_mesh(
            depth,
            geometry,
            importance_mask=importance_mask,
            subject_mask=sub_m if sub_m.max() > 0.05 else None,
        )
        mesh.fix_normals()

        manifest = proj["manifest"] or {}
        pipeline_out = {
            "depth_map": depth,
            "raw_ai_depth": raw_ai,
            "depth_meta": manifest.get("depth_meta", {"source": "ai_neural_network", "brightness_as_depth": False}),
            "detail_info": manifest.get("detail_info", {"ai_depth_energy_pct": 97.0}),
            "face_geometry": manifest.get("face_geometry", {"faces_refined": 0}),
            "faces": manifest.get("faces", {"count": 0, "backend": "none"}),
            "analysis": manifest.get("analysis", {}),
        }
        report = validate_relief_and_mesh(mesh, mesh_meta, pipeline_out, cnc)
        exported = export_meshes_only(pdir, mesh, depth)

        manifest["artifacts"] = {**manifest.get("artifacts", {}), **exported}
        manifest["mesh_meta"] = mesh_meta
        (pdir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")

        update_project(
            project_id,
            geometry=geometry,
            cnc=cnc,
            report=report,
            manifest=manifest,
        )
        return get_project(project_id)  # type: ignore[return-value]


job_manager = JobManager()
