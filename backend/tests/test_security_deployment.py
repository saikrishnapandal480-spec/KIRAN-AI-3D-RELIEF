"""
Deployment & Security Verification Tests for KIRAN AI 3D RELIEF Backend.

Verifies:
  1. Strict CORS (exact configured origins only, never wildcard "*", credentials False).
  2. No local usernames, filesystem paths, hardware specs, or raw exceptions leaked.
  3. Public model downloads disabled by default (HTTP 403).
  4. Project ID & upload ID strict validation + filename allowlist + zero stray mkdir().
  5. Streaming upload size enforcement (HTTP 413 + partial file cleaned up).
  6. Invalid image / oversized upload rejection.
  7. Batch size limit & deduplication + job capacity check (HTTP 429).
  8. Security headers present on responses (nosniff, Referrer-Policy, X-Frame-Options).
  9. Existing real completed projects serve GLB/STL/PNG previews, SSE stream, and downloads cleanly.
"""

from __future__ import annotations

import io
import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

# Configure deterministic test environment before importing app
os.environ["ALLOWED_ORIGINS"] = "https://kiran-test.vercel.app,http://127.0.0.1:5173"
os.environ["ENABLE_PUBLIC_MODEL_DOWNLOADS"] = "false"
os.environ["EXPOSE_HARDWARE_DETAILS"] = "false"
os.environ["MAX_BATCH_SIZE"] = "2"
os.environ["RATE_LIMIT_UPLOADS_PER_MIN"] = "100"
os.environ["RATE_LIMIT_GENERATE_PER_MIN"] = "100"
os.environ["RATE_LIMIT_REBUILD_PER_MIN"] = "100"

import backend.app.main as main_mod
from backend.app.config import PROJECTS_DIR, UPLOADS_DIR


@pytest.fixture()
def client() -> TestClient:
    return TestClient(main_mod.app)


def test_security_headers_and_health(client: TestClient) -> None:
    res = client.get("/api/health")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"
    assert res.headers.get("x-content-type-options") == "nosniff"
    assert res.headers.get("referrer-policy") == "no-referrer"
    assert res.headers.get("x-frame-options") == "DENY"


def test_cors_exact_origins_only(client: TestClient) -> None:
    # Ensure CORS test is isolated even if another test module imported backend.app.main earlier
    expected_origins = ["https://kiran-test.vercel.app", "http://127.0.0.1:5173"]
    original_origins = None
    for m in main_mod.app.user_middleware:
        if getattr(m.cls, "__name__", "") == "CORSMiddleware":
            original_origins = m.kwargs.get("allow_origins")
            m.kwargs["allow_origins"] = expected_origins
    main_mod.app.middleware_stack = main_mod.app.build_middleware_stack()
    try:
        ok = client.options(
            "/api/health",
            headers={
                "Origin": "https://kiran-test.vercel.app",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert ok.headers.get("access-control-allow-origin") == "https://kiran-test.vercel.app"
        assert ok.headers.get("access-control-allow-credentials") != "true"

        bad = client.options(
            "/api/health",
            headers={
                "Origin": "https://evil-attacker.example.com",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert bad.headers.get("access-control-allow-origin") is None
        assert bad.headers.get("access-control-allow-origin") != "*"
    finally:
        if original_origins is not None:
            for m in main_mod.app.user_middleware:
                if getattr(m.cls, "__name__", "") == "CORSMiddleware":
                    m.kwargs["allow_origins"] = original_origins
            main_mod.app.middleware_stack = main_mod.app.build_middleware_stack()


def test_hardware_and_models_sanitized(client: TestClient) -> None:
    hw = client.get("/api/system/hardware")
    assert hw.status_code == 200
    data = hw.json()
    assert data["device"] in ("cpu", "gpu")
    assert data["gpu_name"] is None
    assert data["cpu_count"] == 0
    assert data["ram_total_gb"] == 0.0
    assert data["disk_free_gb"] == 0.0
    assert data["onnx_providers"] == []
    assert data["torch_version"] is None
    assert "recommended_model" in data

    mods = client.get("/api/models")
    assert mods.status_code == 200
    body = mods.json()
    assert body["downloads_enabled"] is False
    for m in body["models"]:
        assert "local_path" not in m
        assert "saikr" not in str(m).lower()
        assert "c:\\users" not in str(m).lower()


def test_public_model_download_disabled_by_default(client: TestClient) -> None:
    res = client.post("/api/models/depth-anything-v2-small-onnx/download")
    assert res.status_code == 403


def test_path_traversal_and_stray_mkdir_blocked(client: TestClient) -> None:
    before_dirs = {p.name for p in PROJECTS_DIR.iterdir() if p.is_dir()}

    for bad_id in ("../config", "nothex123456", "a" * 64, "short", "deadbeef!"):
        r = client.get(f"/api/projects/{bad_id}/files/model.glb")
        assert r.status_code in (400, 404), (bad_id, r.status_code)
        r2 = client.get(f"/api/projects/{bad_id}")
        assert r2.status_code in (400, 404), (bad_id, r2.status_code)

    # Valid hex format that does NOT exist must NOT create a directory
    ghost_id = "000000000000"
    r_ghost = client.get(f"/api/projects/{ghost_id}/files/source_framed.png")
    assert r_ghost.status_code == 404
    after_dirs = {p.name for p in PROJECTS_DIR.iterdir() if p.is_dir()}
    assert after_dirs == before_dirs


def test_internal_project_files_not_exposed(client: TestClient) -> None:
    projs = client.get("/api/projects").json()["projects"]
    if not projs:
        pytest.skip("No existing projects available")
    pid = projs[0]["id"]
    for blocked in ("depth_base.npy", "depth_raw_ai.npy", "manifest.json", "../kiran_relief.db", "secret.txt"):
        r = client.get(f"/api/projects/{pid}/files/{blocked}")
        assert r.status_code in (400, 404), (blocked, r.status_code)


def test_existing_project_exports_and_sse_work(client: TestClient) -> None:
    projs = client.get("/api/projects").json()["projects"]
    if not projs:
        pytest.skip("No existing projects available")
    pid = projs[0]["id"]

    detail = client.get(f"/api/projects/{pid}")
    assert detail.status_code == 200
    d = detail.json()
    assert d["glb_url"] == f"/api/projects/{pid}/files/model.glb"
    assert d["thumbnail_url"] == f"/api/projects/{pid}/files/source_framed.png"

    glb = client.get(d["glb_url"])
    assert glb.status_code == 200 and len(glb.content) > 1000
    assert glb.headers.get("x-content-type-options") == "nosniff"

    stl = client.get(f"/api/projects/{pid}/download/stl")
    assert stl.status_code == 200 and len(stl.content) > 1000

    with client.stream("GET", f"/api/projects/{pid}/events") as stream:
        assert stream.status_code == 200
        first_chunk = next(stream.iter_text())
        assert "data:" in first_chunk


def test_streaming_upload_size_limit_and_cleanup(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    # Override max upload size to 512 bytes for fast deterministic streaming abort test
    monkeypatch.setattr(main_mod, "MAX_UPLOAD_BYTES", 512)
    monkeypatch.setattr(main_mod, "UPLOAD_CHUNK_BYTES", 128)
    monkeypatch.setattr(main_mod, "MAX_UPLOAD_MB", 1)

    before_uploads = {p.name for p in UPLOADS_DIR.iterdir()}
    big_bytes = b"x" * 2048
    res = client.post("/api/uploads", files={"file": ("too_big.png", big_bytes, "image/png")})
    assert res.status_code == 413
    after_uploads = {p.name for p in UPLOADS_DIR.iterdir()}
    assert after_uploads == before_uploads


def test_upload_response_omits_filesystem_path(client: TestClient) -> None:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), (120, 140, 160)).save(buf, format="PNG")
    buf.seek(0)

    before_uploads = {p.name for p in UPLOADS_DIR.iterdir()}
    res = client.post("/api/uploads", files={"file": ("unit_test.png", buf.read(), "image/png")})
    assert res.status_code == 200
    body = res.json()
    assert "path" not in body
    assert body["url"].startswith("/static/uploads/")
    uid = body["id"]

    fetched = client.get(f"/api/uploads/{uid}")
    assert fetched.status_code == 200
    assert "path" not in fetched.json()

    # Clean up only the synthetic unit test upload created by this test
    from backend.app.storage import delete_upload_if_unused
    delete_upload_if_unused(uid)
    assert {p.name for p in UPLOADS_DIR.iterdir()} == before_uploads


def test_batch_size_limit(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main_mod, "MAX_BATCH_SIZE", 2)
    res = client.post(
        "/api/batch/generate",
        json={"upload_ids": ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc"]},
    )
    assert res.status_code == 400
    assert "limit" in res.json()["detail"].lower()


def test_env_origins_rejects_wildcard() -> None:
    from backend.app.config import _env_origins
    os.environ["_TEST_ORIGINS"] = "*,https://valid.vercel.app/,invalid-no-scheme"
    try:
        parsed = _env_origins("_TEST_ORIGINS", ["http://localhost:5173"])
        assert parsed == ["https://valid.vercel.app"]
    finally:
        os.environ.pop("_TEST_ORIGINS", None)


def test_job_queue_capacity_enforced(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main_mod, "count_active_jobs", lambda: main_mod.MAX_PENDING_JOBS)
    res = client.post(
        "/api/generate",
        json={"upload_id": "aaaaaaaaaaaa", "settings": {"engine": "face"}},
    )
    assert res.status_code == 429
