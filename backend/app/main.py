"""
KIRAN AI 3D RELIEF — FastAPI Backend Server.

Endpoints:
  GET  /api/health
  GET  /api/system/hardware
  GET  /api/models
  POST /api/models/{model_id}/download
  GET  /api/presets
  POST /api/uploads
  GET  /api/uploads/{upload_id}
  POST /api/generate
  POST /api/batch/generate
  GET  /api/projects
  GET  /api/projects/{project_id}
  GET  /api/projects/{project_id}/events        (SSE live 16-stage progress)
  POST /api/projects/{project_id}/cancel
  POST /api/projects/{project_id}/rebuild       (Depth Editor + Geometry/CNC rebuild)
  GET  /api/projects/{project_id}/files/{name}
  GET  /api/projects/{project_id}/download/{fmt} (stl|obj|ply|glb|heightmap|depth|depth_raw|normal|manifest)
  DELETE /api/projects/{project_id}
"""

from __future__ import annotations

import asyncio
import json
import mimetypes
import uuid
from pathlib import Path
from typing import Any, Dict, List

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from .config import (
    APP_NAME,
    APP_VERSION,
    MATERIAL_PRESETS,
    PROJECTS_DIR,
    QUALITY_PRESETS,
    UPLOADS_DIR,
)
from .pipelines.hardware import detect_hardware
from .pipelines.image_analysis import analyze_image, load_image_rgb
from .pipelines.job_manager import job_manager
from .pipelines.model_manager import download_model, list_all_models
from .schemas import BatchGenerateRequest, DepthEditRequest, GenerateRequest
from .storage import (
    delete_project,
    delete_upload_if_unused,
    get_project,
    get_upload,
    list_projects,
    project_dir,
    save_upload_record,
)

app = FastAPI(
    title=APP_NAME,
    version=APP_VERSION,
    description="Ultra Photorealistic AI Photo-to-3D Bas-Relief Generator (Engine A: Face Relief + Engine B: Complete Photo Relief)",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Mount uploads statically for crisp instant preview thumbnails
app.mount("/static/uploads", StaticFiles(directory=str(UPLOADS_DIR)), name="uploads")

_ALLOWED_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}


def _project_urls(proj: Dict[str, Any]) -> Dict[str, Any]:
    pid = proj["id"]
    pdir = PROJECTS_DIR / pid
    out = dict(proj)
    out["thumbnail_url"] = f"/api/projects/{pid}/files/source_framed.png" if (pdir / "source_framed.png").exists() else None
    out["depth_preview_url"] = f"/api/projects/{pid}/files/depth_preview.png" if (pdir / "depth_preview.png").exists() else None
    out["depth_editable_url"] = f"/api/projects/{pid}/files/depth_editable.png" if (pdir / "depth_editable.png").exists() else None
    out["normal_preview_url"] = f"/api/projects/{pid}/files/normal_preview.png" if (pdir / "normal_preview.png").exists() else None
    out["glb_url"] = f"/api/projects/{pid}/files/model.glb" if (pdir / "model.glb").exists() else None
    out["stl_url"] = f"/api/projects/{pid}/download/stl" if (pdir / "model.stl").exists() else None
    out["masks"] = {
        mk: f"/api/projects/{pid}/files/{mk}.png"
        for mk in ("subject_mask", "face_skin_mask", "hair_mask", "clothing_mask", "foliage_mask")
        if (pdir / f"{mk}.png").exists()
    }
    return out


def _project_summary(proj: Dict[str, Any]) -> Dict[str, Any]:
    enriched = _project_urls(proj)
    report = proj.get("report") or {}
    metrics = report.get("metrics") or {}
    dims = None
    if metrics.get("width_mm"):
        dims = {
            "width_mm": metrics["width_mm"],
            "height_mm": metrics["height_mm"],
            "total_thickness_mm": metrics["total_thickness_mm"],
        }
    return {
        "id": proj["id"],
        "name": proj["name"],
        "upload_id": proj["upload_id"],
        "engine": proj["engine"],
        "quality": proj["quality"],
        "status": proj["status"],
        "progress": proj.get("progress", 0.0),
        "current_stage": proj.get("current_stage", ""),
        "created_at": proj["created_at"],
        "updated_at": proj["updated_at"],
        "model_used": proj.get("model_used", ""),
        "thumbnail_url": enriched["thumbnail_url"],
        "depth_preview_url": enriched["depth_preview_url"],
        "overall_score": report.get("overall_score"),
        "watertight": (metrics.get("boundary_edges", 1) == 0) if report else None,
        "dimensions_mm": dims,
        "batch_id": proj.get("batch_id"),
        "error": proj.get("error"),
    }


@app.get("/api/health")
def health() -> Dict[str, Any]:
    return {"status": "ok", "app": APP_NAME, "version": APP_VERSION}


@app.get("/api/system/hardware")
def hardware_status() -> Dict[str, Any]:
    return detect_hardware()


@app.get("/api/models")
def get_models() -> Dict[str, Any]:
    return {"models": list_all_models()}


@app.post("/api/models/{model_id}/download")
def trigger_model_download(model_id: str) -> Dict[str, Any]:
    try:
        info = download_model(model_id)
        return {"model": info}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/presets")
def get_presets() -> Dict[str, Any]:
    return {
        "quality_presets": QUALITY_PRESETS,
        "materials": MATERIAL_PRESETS,
    }


@app.post("/api/uploads")
async def upload_photo(file: UploadFile = File(...)) -> Dict[str, Any]:
    orig_name = file.filename or "photo.png"
    ext = Path(orig_name).suffix.lower()
    if ext not in _ALLOWED_EXT:
        raise HTTPException(status_code=400, detail=f"Unsupported file format: {ext}. Upload JPG, PNG, WebP, BMP, or TIFF.")

    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(content) > 60 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File exceeds 60 MB limit.")

    upload_id = uuid.uuid4().hex[:12]
    safe_name = f"{upload_id}{ext}"
    save_path = UPLOADS_DIR / safe_name
    save_path.write_bytes(content)

    try:
        rgb = load_image_rgb(save_path)
        analysis = analyze_image(rgb)
    except Exception as exc:
        save_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=f"Could not decode image: {exc}")

    rec = save_upload_record(
        upload_id=upload_id,
        filename=orig_name,
        content_type=file.content_type or mimetypes.guess_type(orig_name)[0] or "image/jpeg",
        path=save_path,
        width=analysis["width"],
        height=analysis["height"],
        size_bytes=len(content),
        analysis=analysis,
    )
    rec["url"] = f"/static/uploads/{safe_name}"
    return rec


@app.get("/api/uploads/{upload_id}")
def fetch_upload(upload_id: str) -> Dict[str, Any]:
    rec = get_upload(upload_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Upload not found")
    rec["url"] = f"/static/uploads/{Path(rec['path']).name}"
    return rec


@app.post("/api/generate")
def generate_relief(req: GenerateRequest) -> Dict[str, Any]:
    try:
        projects = job_manager.submit_generation(
            upload_id=req.upload_id,
            engine=req.settings.engine.value,
            settings=req.settings.model_dump(mode="json"),
            geometry=req.geometry.model_dump(mode="json"),
            cnc=req.cnc.model_dump(mode="json"),
            project_name=req.project_name,
        )
        return {"projects": [_project_urls(p) for p in projects]}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/api/batch/generate")
def batch_generate(req: BatchGenerateRequest) -> Dict[str, Any]:
    if not req.upload_ids:
        raise HTTPException(status_code=400, detail="upload_ids must not be empty")
    batch_id = uuid.uuid4().hex[:10]
    all_created: List[Dict[str, Any]] = []
    for uid in req.upload_ids:
        try:
            projs = job_manager.submit_generation(
                upload_id=uid,
                engine=req.settings.engine.value,
                settings=req.settings.model_dump(mode="json"),
                geometry=req.geometry.model_dump(mode="json"),
                cnc=req.cnc.model_dump(mode="json"),
                batch_id=batch_id,
            )
            all_created.extend([_project_urls(p) for p in projs])
        except ValueError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
    return {"batch_id": batch_id, "projects": all_created}


@app.get("/api/projects")
def get_projects(limit: int = 100) -> Dict[str, Any]:
    return {"projects": [_project_summary(p) for p in list_projects(limit=limit)]}


@app.get("/api/projects/{project_id}")
def get_project_detail(project_id: str) -> Dict[str, Any]:
    proj = get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    return _project_urls(proj)


@app.get("/api/projects/{project_id}/events")
async def project_events(project_id: str):
    proj = get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")

    async def event_stream():
        last_sig = ""
        for _ in range(3600):
            p = get_project(project_id)
            if not p:
                break
            payload = _project_urls(p)
            sig = f"{p['status']}:{p['progress']}:{p['updated_at']}"
            if sig != last_sig:
                last_sig = sig
                yield f"data: {json.dumps(payload)}\n\n"
            if p["status"] in ("completed", "failed", "cancelled"):
                break
            await asyncio.sleep(0.4)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive"},
    )


@app.post("/api/projects/{project_id}/cancel")
def cancel_project(project_id: str) -> Dict[str, Any]:
    proj = get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    job_manager.request_cancel(project_id)
    return {"status": "cancelled", "project_id": project_id}


@app.post("/api/projects/{project_id}/rebuild")
def rebuild_project(project_id: str, req: DepthEditRequest) -> Dict[str, Any]:
    try:
        updated = job_manager.rebuild_from_depth_edit(
            project_id,
            req.model_dump(mode="json"),
        )
        return _project_urls(updated)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/api/projects/{project_id}/files/{filename}")
def get_project_file(project_id: str, filename: str):
    if "/" in filename or "\\" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="Invalid filename")
    pdir = project_dir(project_id)
    fpath = pdir / filename
    if not fpath.exists():
        raise HTTPException(status_code=404, detail="File not found")
    media = mimetypes.guess_type(fpath.name)[0] or "application/octet-stream"
    if fpath.suffix.lower() == ".glb":
        media = "model/gltf-binary"
    return FileResponse(str(fpath), media_type=media, headers={"Cache-Control": "no-store"})


_FMT_MAP = {
    "stl": ("model.stl", "application/sla", ".stl"),
    "obj": ("model.obj", "text/plain", ".obj"),
    "ply": ("model.ply", "application/octet-stream", ".ply"),
    "glb": ("model.glb", "model/gltf-binary", ".glb"),
    "heightmap": ("heightmap_16bit.png", "image/png", "_heightmap_16bit.png"),
    "depth": ("depth_preview.png", "image/png", "_depth_preview.png"),
    "depth_raw": ("depth_raw_16bit.png", "image/png", "_depth_raw_16bit.png"),
    "normal": ("normal_preview.png", "image/png", "_normal_map.png"),
    "manifest": ("manifest.json", "application/json", "_manifest.json"),
}


@app.get("/api/projects/{project_id}/download/{fmt}")
def download_project_export(project_id: str, fmt: str):
    proj = get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    if fmt not in _FMT_MAP:
        raise HTTPException(status_code=400, detail=f"Unknown export format: {fmt}")
    fname, media, dl_suffix = _FMT_MAP[fmt]
    fpath = project_dir(project_id) / fname
    if not fpath.exists():
        raise HTTPException(status_code=404, detail=f"Export file missing: {fname}")

    safe_stem = "".join(c if c.isalnum() or c in "-_" else "_" for c in proj["name"])[:64].strip("_") or project_id
    dl_name = f"KIRAN_{safe_stem}{dl_suffix}"
    return FileResponse(str(fpath), media_type=media, filename=dl_name)


@app.delete("/api/projects/{project_id}")
def remove_project(project_id: str) -> Dict[str, Any]:
    proj = get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    upload_id = proj["upload_id"]
    delete_project(project_id)
    delete_upload_if_unused(upload_id)
    return {"deleted": True, "project_id": project_id}
