"""
KIRAN AI 3D RELIEF — FastAPI Backend Server (Deployment-Hardened).

Endpoints:
  GET    /api/health
  GET    /api/system/hardware
  GET    /api/models
  POST   /api/models/{model_id}/download       (disabled by default; ENABLE_PUBLIC_MODEL_DOWNLOADS=true)
  GET    /api/presets
  POST   /api/uploads                          (streaming size limit, image validation)
  GET    /api/uploads/{upload_id}
  POST   /api/generate                         (job & rate limits)
  POST   /api/batch/generate                   (batch, job & rate limits)
  GET    /api/projects
  GET    /api/projects/{project_id}
  GET    /api/projects/{project_id}/events     (SSE live 16-stage progress + keepalive)
  POST   /api/projects/{project_id}/cancel
  POST   /api/projects/{project_id}/rebuild    (Depth Editor + Geometry/CNC rebuild)
  GET    /api/projects/{project_id}/files/{name}
  GET    /api/projects/{project_id}/download/{fmt}
  DELETE /api/projects/{project_id}
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import json
import logging
import mimetypes
import threading
import time
import uuid
from collections import defaultdict, deque
from pathlib import Path
from typing import Any, Deque, Dict, List

from fastapi import FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image

from .config import (
    ALLOWED_ORIGINS,
    APP_NAME,
    APP_VERSION,
    ENABLE_PUBLIC_MODEL_DOWNLOADS,
    MATERIAL_PRESETS,
    MAX_BATCH_SIZE,
    MAX_IMAGE_DIMENSION,
    MAX_IMAGE_PIXELS,
    MAX_PENDING_JOBS,
    MAX_UPLOAD_BYTES,
    MAX_UPLOAD_MB,
    MODEL_REGISTRY,
    PUBLIC_PROJECT_FILES,
    QUALITY_PRESETS,
    RATE_LIMIT_GENERATE_PER_MIN,
    RATE_LIMIT_REBUILD_PER_MIN,
    RATE_LIMIT_UPLOADS_PER_MIN,
    SSE_KEEPALIVE_SEC,
    TRUST_PROXY_HEADERS,
    UPLOAD_CHUNK_BYTES,
    UPLOADS_DIR,
)
from .pipelines.hardware import get_public_hardware_status
from .pipelines.image_analysis import analyze_image, load_image_rgb
from .pipelines.job_manager import job_manager
from .pipelines.model_manager import download_model, list_public_models
from .schemas import BatchGenerateRequest, DepthEditRequest, GenerateRequest
from .storage import (
    count_active_jobs,
    delete_project,
    delete_upload_if_unused,
    get_project,
    get_upload,
    is_valid_id,
    list_projects,
    resolve_existing_project_dir,
    save_upload_record,
)

logger = logging.getLogger(__name__)

# Protect Pillow against decompression-bomb images
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS

@asynccontextmanager
async def lifespan(_app: FastAPI):
    yield
    job_manager.shutdown(wait=False)


app = FastAPI(
    title=APP_NAME,
    version=APP_VERSION,
    description="Ultra Photorealistic AI Photo-to-3D Bas-Relief Generator (Engine A: Face Relief + Engine B: Complete Photo Relief)",
    lifespan=lifespan,
)

# Strict CORS: exact configured origins only — never wildcard "*"
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Accept", "Cache-Control"],
)


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    return response


# Mount uploads statically for preview thumbnails
app.mount("/static/uploads", StaticFiles(directory=str(UPLOADS_DIR)), name="uploads")

_ALLOWED_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}

# Lightweight in-memory per-IP sliding-window rate limiter
_RATE_LOCK = threading.Lock()
_RATE_BUCKETS: Dict[str, Deque[float]] = defaultdict(deque)


def _client_key(request: Request) -> str:
    if TRUST_PROXY_HEADERS:
        cf_ip = request.headers.get("cf-connecting-ip", "").strip()
        if cf_ip:
            return cf_ip
    return request.client.host if request.client else "unknown"


def _enforce_rate_limit(request: Request, bucket: str, max_per_minute: int) -> None:
    key = f"{bucket}:{_client_key(request)}"
    now = time.monotonic()
    cutoff = now - 60.0
    with _RATE_LOCK:
        dq = _RATE_BUCKETS[key]
        while dq and dq[0] < cutoff:
            dq.popleft()
        if len(dq) >= max_per_minute:
            raise HTTPException(
                status_code=429,
                detail="Too many requests. Please wait a moment and try again.",
            )
        dq.append(now)


def _require_valid_id(value: str, label: str = "ID") -> str:
    if not is_valid_id(value):
        raise HTTPException(status_code=400, detail=f"Invalid {label}.")
    return value


def _sanitize_error_message(raw_error: Any) -> str | None:
    if not raw_error:
        return None
    msg = str(raw_error)
    # Never leak Windows/POSIX filesystem paths or tracebacks to public clients
    if any(tok in msg for tok in ("\\", "C:/", "/Users/", "/home/", "Traceback", "File \"")):
        return "Processing failed due to an internal server error."
    return msg[:240]


def _public_upload_record(rec: Dict[str, Any], filename: str | None = None) -> Dict[str, Any]:
    fname = filename or Path(rec["path"]).name
    return {
        "id": rec["id"],
        "filename": rec["filename"],
        "content_type": rec["content_type"],
        "width": rec["width"],
        "height": rec["height"],
        "size_bytes": rec["size_bytes"],
        "analysis": rec["analysis"],
        "created_at": rec["created_at"],
        "url": f"/static/uploads/{fname}",
    }


def _project_urls(proj: Dict[str, Any]) -> Dict[str, Any]:
    pid = proj["id"]
    pdir = resolve_existing_project_dir(pid)
    out = dict(proj)
    out["error"] = _sanitize_error_message(out.get("error"))
    out["thumbnail_url"] = (
        f"/api/projects/{pid}/files/source_framed.png"
        if pdir and (pdir / "source_framed.png").is_file()
        else None
    )
    out["depth_preview_url"] = (
        f"/api/projects/{pid}/files/depth_preview.png"
        if pdir and (pdir / "depth_preview.png").is_file()
        else None
    )
    out["depth_editable_url"] = (
        f"/api/projects/{pid}/files/depth_editable.png"
        if pdir and (pdir / "depth_editable.png").is_file()
        else None
    )
    out["normal_preview_url"] = (
        f"/api/projects/{pid}/files/normal_preview.png"
        if pdir and (pdir / "normal_preview.png").is_file()
        else None
    )
    out["glb_url"] = (
        f"/api/projects/{pid}/files/model.glb"
        if pdir and (pdir / "model.glb").is_file()
        else None
    )
    out["stl_url"] = (
        f"/api/projects/{pid}/download/stl"
        if pdir and (pdir / "model.stl").is_file()
        else None
    )
    out["masks"] = (
        {
            mk: f"/api/projects/{pid}/files/{mk}.png"
            for mk in ("subject_mask", "face_skin_mask", "hair_mask", "clothing_mask", "foliage_mask")
            if (pdir / f"{mk}.png").is_file()
        }
        if pdir
        else {}
    )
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
        "error": enriched["error"],
    }


def _check_job_capacity(additional_jobs: int) -> None:
    active = count_active_jobs()
    if active + additional_jobs > MAX_PENDING_JOBS:
        raise HTTPException(
            status_code=429,
            detail=f"Processing queue is busy ({active}/{MAX_PENDING_JOBS} active jobs). Please wait for current jobs to finish.",
        )


@app.get("/api/health")
def health() -> Dict[str, Any]:
    return {"status": "ok", "app": APP_NAME, "version": APP_VERSION}


@app.get("/api/system/hardware")
def hardware_status() -> Dict[str, Any]:
    return get_public_hardware_status()


@app.get("/api/models")
def get_models() -> Dict[str, Any]:
    return {
        "models": list_public_models(),
        "downloads_enabled": ENABLE_PUBLIC_MODEL_DOWNLOADS,
    }


@app.post("/api/models/{model_id}/download")
def trigger_model_download(model_id: str) -> Dict[str, Any]:
    if not ENABLE_PUBLIC_MODEL_DOWNLOADS:
        raise HTTPException(
            status_code=403,
            detail="Public model downloads are disabled on this server. Download models locally using scripts/download_models.py.",
        )
    if model_id not in MODEL_REGISTRY:
        raise HTTPException(status_code=404, detail="Unknown model ID.")
    try:
        info = download_model(model_id)
        info.pop("local_path", None)
        return {"model": info}
    except Exception:
        logger.exception("Model download failed for %s", model_id)
        raise HTTPException(status_code=500, detail="Model download failed. Check server logs.")


@app.get("/api/presets")
def get_presets() -> Dict[str, Any]:
    return {
        "quality_presets": QUALITY_PRESETS,
        "materials": MATERIAL_PRESETS,
    }


@app.post("/api/uploads")
async def upload_photo(request: Request, file: UploadFile = File(...)) -> Dict[str, Any]:
    _enforce_rate_limit(request, "upload", RATE_LIMIT_UPLOADS_PER_MIN)

    orig_name = Path(file.filename or "photo.png").name[:180]
    ext = Path(orig_name).suffix.lower()
    if ext not in _ALLOWED_EXT:
        raise HTTPException(
            status_code=400,
            detail="Unsupported file format. Upload JPG, PNG, WebP, BMP, or TIFF.",
        )

    # Reject obviously oversized Content-Length before streaming
    content_length = request.headers.get("content-length")
    if content_length:
        try:
            # Allow tiny multipart overhead (+2 MB)
            if int(content_length) > MAX_UPLOAD_BYTES + 2 * 1024 * 1024:
                raise HTTPException(
                    status_code=413,
                    detail=f"File exceeds {MAX_UPLOAD_MB} MB upload limit.",
                )
        except ValueError:
            pass

    upload_id = uuid.uuid4().hex[:12]
    safe_name = f"{upload_id}{ext}"
    save_path = (UPLOADS_DIR / safe_name).resolve()
    try:
        save_path.relative_to(UPLOADS_DIR.resolve())
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid upload path.")

    # Stream upload in bounded chunks straight to disk instead of buffering in RAM
    total_bytes = 0
    try:
        with save_path.open("wb") as out_f:
            while True:
                chunk = await file.read(UPLOAD_CHUNK_BYTES)
                if not chunk:
                    break
                total_bytes += len(chunk)
                if total_bytes > MAX_UPLOAD_BYTES:
                    out_f.close()
                    save_path.unlink(missing_ok=True)
                    raise HTTPException(
                        status_code=413,
                        detail=f"File exceeds {MAX_UPLOAD_MB} MB upload limit.",
                    )
                out_f.write(chunk)
    except HTTPException:
        raise
    except Exception:
        save_path.unlink(missing_ok=True)
        logger.exception("Upload stream failed")
        raise HTTPException(status_code=500, detail="Failed to save uploaded file.")
    finally:
        await file.close()

    if total_bytes == 0:
        save_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    try:
        with Image.open(save_path) as probe:
            pw, ph = probe.size
            if pw < 16 or ph < 16:
                raise ValueError("Image dimensions too small.")
            if pw > MAX_IMAGE_DIMENSION or ph > MAX_IMAGE_DIMENSION or (pw * ph) > MAX_IMAGE_PIXELS:
                raise ValueError("Image resolution exceeds server limit.")
            probe.verify()
        rgb = load_image_rgb(save_path)
        analysis = analyze_image(rgb)
    except Image.DecompressionBombError:
        save_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="Image resolution exceeds safe processing limit.")
    except ValueError as exc:
        save_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception:
        save_path.unlink(missing_ok=True)
        logger.warning("Invalid image upload rejected: %s", safe_name)
        raise HTTPException(status_code=400, detail="Could not decode uploaded image.")

    rec = save_upload_record(
        upload_id=upload_id,
        filename=orig_name,
        content_type=file.content_type or mimetypes.guess_type(orig_name)[0] or "image/jpeg",
        path=save_path,
        width=analysis["width"],
        height=analysis["height"],
        size_bytes=total_bytes,
        analysis=analysis,
    )
    return _public_upload_record(rec, filename=safe_name)


@app.get("/api/uploads/{upload_id}")
def fetch_upload(upload_id: str) -> Dict[str, Any]:
    _require_valid_id(upload_id, "upload ID")
    rec = get_upload(upload_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Upload not found")
    return _public_upload_record(rec)


@app.post("/api/generate")
def generate_relief(request: Request, req: GenerateRequest) -> Dict[str, Any]:
    _enforce_rate_limit(request, "generate", RATE_LIMIT_GENERATE_PER_MIN)
    _require_valid_id(req.upload_id, "upload ID")

    jobs_needed = 2 if req.settings.engine.value == "both" else 1
    _check_job_capacity(jobs_needed)

    try:
        projects = job_manager.submit_generation(
            upload_id=req.upload_id,
            engine=req.settings.engine.value,
            settings=req.settings.model_dump(mode="json"),
            geometry=req.geometry.model_dump(mode="json"),
            cnc=req.cnc.model_dump(mode="json"),
            project_name=(req.project_name[:100].strip() if req.project_name else None),
        )
        return {"projects": [_project_urls(p) for p in projects]}
    except ValueError:
        raise HTTPException(status_code=404, detail="Upload not found.")
    except Exception:
        logger.exception("Failed to submit generation job")
        raise HTTPException(status_code=500, detail="Failed to queue generation job.")


@app.post("/api/batch/generate")
def batch_generate(request: Request, req: BatchGenerateRequest) -> Dict[str, Any]:
    _enforce_rate_limit(request, "generate", RATE_LIMIT_GENERATE_PER_MIN)

    # Deduplicate while preserving order
    unique_ids: List[str] = []
    for uid in req.upload_ids:
        _require_valid_id(uid, "upload ID")
        if uid not in unique_ids:
            unique_ids.append(uid)

    if not unique_ids:
        raise HTTPException(status_code=400, detail="upload_ids must not be empty.")
    if len(unique_ids) > MAX_BATCH_SIZE:
        raise HTTPException(
            status_code=400,
            detail=f"Batch size limit exceeded (max {MAX_BATCH_SIZE} unique photos per batch).",
        )

    # Verify all uploads exist before queueing any work
    for uid in unique_ids:
        if get_upload(uid) is None:
            raise HTTPException(status_code=404, detail="One or more uploads were not found.")

    per_photo_jobs = 2 if req.settings.engine.value == "both" else 1
    _check_job_capacity(len(unique_ids) * per_photo_jobs)

    batch_id = uuid.uuid4().hex[:10]
    all_created: List[Dict[str, Any]] = []
    for uid in unique_ids:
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
        except ValueError:
            raise HTTPException(status_code=404, detail="Upload not found.")
    return {"batch_id": batch_id, "projects": all_created}


@app.get("/api/projects")
def get_projects(limit: int = Query(default=100, ge=1, le=100)) -> Dict[str, Any]:
    return {"projects": [_project_summary(p) for p in list_projects(limit=limit)]}


@app.get("/api/projects/{project_id}")
def get_project_detail(project_id: str) -> Dict[str, Any]:
    _require_valid_id(project_id, "project ID")
    proj = get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    return _project_urls(proj)


@app.get("/api/projects/{project_id}/events")
async def project_events(project_id: str):
    _require_valid_id(project_id, "project ID")
    proj = get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")

    async def event_stream():
        last_sig = ""
        last_sent = time.monotonic()
        for _ in range(3600):
            p = get_project(project_id)
            if not p:
                break
            sig = f"{p['status']}:{p['progress']}:{p['updated_at']}"
            now = time.monotonic()
            if sig != last_sig:
                last_sig = sig
                last_sent = now
                payload = _project_urls(p)
                yield f"data: {json.dumps(payload)}\n\n"
            elif now - last_sent >= SSE_KEEPALIVE_SEC:
                last_sent = now
                yield ": keepalive\n\n"
            if p["status"] in ("completed", "failed", "cancelled"):
                break
            await asyncio.sleep(0.4)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/api/projects/{project_id}/cancel")
def cancel_project(project_id: str) -> Dict[str, Any]:
    _require_valid_id(project_id, "project ID")
    proj = get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    job_manager.request_cancel(project_id)
    return {"status": "cancelled", "project_id": project_id}


@app.post("/api/projects/{project_id}/rebuild")
def rebuild_project(request: Request, project_id: str, req: DepthEditRequest) -> Dict[str, Any]:
    _enforce_rate_limit(request, "rebuild", RATE_LIMIT_REBUILD_PER_MIN)
    _require_valid_id(project_id, "project ID")
    try:
        updated = job_manager.rebuild_from_depth_edit(
            project_id,
            req.model_dump(mode="json"),
        )
        return _project_urls(updated)
    except ValueError as exc:
        msg = str(exc)
        safe_status = 404 if "not found" in msg.lower() else 400
        safe_msg = msg if msg in (
            "Project not found",
            "Project must be completed before editing depth",
            "Project data directory missing",
            "Base depth arrays missing for project",
            "Edited depth map payload exceeds size limit",
            "Invalid edited depth map image",
        ) else "Invalid rebuild request."
        raise HTTPException(status_code=safe_status, detail=safe_msg)
    except Exception:
        logger.exception("Rebuild failed for project %s", project_id)
        raise HTTPException(status_code=500, detail="Mesh rebuild failed. Check server logs.")


@app.get("/api/projects/{project_id}/files/{filename}")
def get_project_file(project_id: str, filename: str):
    _require_valid_id(project_id, "project ID")
    if filename not in PUBLIC_PROJECT_FILES:
        raise HTTPException(status_code=404, detail="File not found")
    proj = get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    pdir = resolve_existing_project_dir(project_id)
    if pdir is None:
        raise HTTPException(status_code=404, detail="File not found")
    fpath = (pdir / filename).resolve()
    try:
        fpath.relative_to(pdir)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid filename")
    if not fpath.is_file():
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
    _require_valid_id(project_id, "project ID")
    if fmt not in _FMT_MAP:
        raise HTTPException(status_code=400, detail="Unknown export format.")
    proj = get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    pdir = resolve_existing_project_dir(project_id)
    if pdir is None:
        raise HTTPException(status_code=404, detail="Export file not found.")
    fname, media, dl_suffix = _FMT_MAP[fmt]
    fpath = (pdir / fname).resolve()
    try:
        fpath.relative_to(pdir)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid export path.")
    if not fpath.is_file():
        raise HTTPException(status_code=404, detail="Export file not found.")

    safe_stem = "".join(c if c.isalnum() or c in "-_" else "_" for c in proj["name"])[:64].strip("_") or project_id
    dl_name = f"KIRAN_{safe_stem}{dl_suffix}"
    return FileResponse(str(fpath), media_type=media, filename=dl_name)


@app.delete("/api/projects/{project_id}")
def remove_project(project_id: str) -> Dict[str, Any]:
    _require_valid_id(project_id, "project ID")
    proj = get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    upload_id = proj["upload_id"]
    delete_project(project_id)
    delete_upload_if_unused(upload_id)
    return {"deleted": True, "project_id": project_id}
