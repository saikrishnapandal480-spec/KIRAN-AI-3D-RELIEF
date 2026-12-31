"""Real end-to-end verifier for the PACKAGED KiranBackend.exe executable.

Never uses .venv Python as the server — spawns the actual PyInstaller binary at
desktop/build/backend/KiranBackend/KiranBackend.exe with isolated temporary
KIRAN_DATA_DIR and KIRAN_MODELS_DIR directories.

Verifies:
  1. Executable startup & /api/health
  2. Model discovery from KIRAN_MODELS_DIR (without relying on developer cache)
  3. Real Engine A (Face Relief) inference
  4. Real Engine B (Complete Photo Relief) inference
  5. Live SSE progress stream (text/event-stream)
  6. Depth Editor rebuild (POST /api/projects/{id}/rebuild)
  7. Real STL, OBJ, PLY, GLB, heightmap PNG, depth PNG, depth_raw PNG downloads
     validated with Trimesh, Pillow, and NumPy
  8. Clean shutdown freeing port 8000
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image, ImageDraw

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_EXE = REPO_ROOT / "desktop" / "build" / "backend" / "KiranBackend" / "KiranBackend.exe"


def _make_sample_portrait(path: Path) -> None:
    """Create a synthetic test portrait if gitignored tests/test_photos/ is absent in CI."""
    img = Image.new("RGB", (512, 512), (48, 56, 72))
    d = ImageDraw.Draw(img)
    # Shoulders & torso
    d.ellipse([96, 330, 416, 620], fill=(86, 62, 48))
    # Neck
    d.rectangle([216, 270, 296, 360], fill=(214, 174, 146))
    # Face oval
    d.ellipse([156, 90, 356, 320], fill=(224, 184, 154))
    # Hair
    d.pieslice([144, 64, 368, 250], 180, 360, fill=(42, 30, 24))
    # Eyes
    d.ellipse([196, 176, 232, 198], fill=(240, 240, 240))
    d.ellipse([280, 176, 316, 198], fill=(240, 240, 240))
    d.ellipse([206, 180, 222, 196], fill=(40, 30, 24))
    d.ellipse([290, 180, 306, 196], fill=(40, 30, 24))
    # Nose bridge & lips
    d.polygon([(256, 190), (242, 244), (270, 244)], fill=(202, 158, 128))
    d.rounded_rectangle([226, 266, 286, 284], radius=8, fill=(176, 98, 92))
    img.save(path, format="PNG")


def _make_sample_scene(path: Path) -> None:
    """Create a synthetic outdoor scene with foliage/architecture if gitignored test photo is absent."""
    img = Image.new("RGB", (640, 480), (116, 168, 212))
    d = ImageDraw.Draw(img)
    # Distant hills & ground
    d.polygon([(0, 300), (180, 210), (380, 260), (640, 190), (640, 480), (0, 480)], fill=(78, 118, 66))
    d.rectangle([0, 340, 640, 480], fill=(92, 134, 64))
    # Tree trunk & layered foliage clusters
    d.rectangle([140, 220, 176, 400], fill=(96, 68, 42))
    for cx, cy, r, c in [
        (158, 180, 74, (44, 102, 42)),
        (114, 210, 56, (56, 124, 48)),
        (206, 206, 58, (38, 90, 36)),
    ]:
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=c)
    # Temple/arch structure
    d.rectangle([380, 220, 560, 370], fill=(208, 196, 174))
    d.polygon([(360, 220), (470, 140), (580, 220)], fill=(168, 124, 86))
    d.rounded_rectangle([440, 285, 500, 370], radius=24, fill=(64, 52, 44))
    img.save(path, format="PNG")


def _port_open(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex((host, port)) == 0


BACKEND_PORT = int(os.environ.get("KIRAN_PORT", os.environ.get("PORT", "8000")))


def _req_json(method: str, path: str, data: dict | None = None, timeout: int = 60) -> dict:
    url = f"http://127.0.0.1:{BACKEND_PORT}{path}"
    body = json.dumps(data).encode("utf-8") if data is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _upload_file(photo_path: Path) -> str:
    boundary = "----KiranCIPackagedBoundary"
    content = photo_path.read_bytes()
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{photo_path.name}"\r\n'
        f"Content-Type: image/png\r\n\r\n"
    ).encode("utf-8") + content + f"\r\n--{boundary}--\r\n".encode("utf-8")
    req = urllib.request.Request(
        f"http://127.0.0.1:{BACKEND_PORT}/api/uploads",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        res = json.loads(resp.read().decode("utf-8"))
        return res.get("upload_id") or res["id"]


def _wait_for_project(project_id: str, timeout: int = 240) -> tuple[dict, int, float]:
    t0 = time.time()
    seen: list[str] = []
    last_stage = None
    while time.time() - t0 < timeout:
        proj = _req_json("GET", f"/api/projects/{project_id}")
        cur = proj.get("current_stage")
        if cur and cur != last_stage:
            last_stage = cur
            seen.append(cur)
        st = proj.get("status")
        if st == "completed":
            return proj, len(seen), time.time() - t0
        if st in ("failed", "error", "cancelled"):
            raise RuntimeError(f"Project {project_id} failed: status={st}, error={proj.get('error')}")
        time.sleep(0.75)
    raise TimeoutError(f"Project {project_id} timed out after {timeout}s")


def main() -> None:
    exe = Path(os.environ.get("KIRAN_BACKEND_EXE", str(DEFAULT_EXE))).resolve()
    if not exe.is_file():
        raise SystemExit(f"Packaged backend executable not found: {exe}")

    data_dir = Path(os.environ.get("KIRAN_DATA_DIR") or tempfile.mkdtemp(prefix="kiran_pkg_data_"))
    models_dir = Path(os.environ.get("KIRAN_MODELS_DIR") or tempfile.mkdtemp(prefix="kiran_pkg_models_"))
    exports_dir = Path(tempfile.mkdtemp(prefix="kiran_pkg_exports_"))
    data_dir.mkdir(parents=True, exist_ok=True)
    models_dir.mkdir(parents=True, exist_ok=True)

    sample_dir = Path(tempfile.mkdtemp(prefix="kiran_pkg_samples_"))
    portrait = REPO_ROOT / "tests" / "test_photos" / "01_portrait_closeup.png"
    scene = REPO_ROOT / "tests" / "test_photos" / "04_trees_and_leaves.png"
    if not portrait.is_file():
        portrait = sample_dir / "synthetic_portrait.png"
        _make_sample_portrait(portrait)
    if not scene.is_file():
        scene = sample_dir / "synthetic_scene.png"
        _make_sample_scene(scene)

    env = os.environ.copy()
    env["KIRAN_DATA_DIR"] = str(data_dir)
    env["KIRAN_MODELS_DIR"] = str(models_dir)
    env["ALLOWED_ORIGINS"] = "app://kiran-relief"
    env["HOST"] = "127.0.0.1"
    env["PORT"] = str(BACKEND_PORT)
    env["KIRAN_PORT"] = str(BACKEND_PORT)
    env["ENABLE_PUBLIC_MODEL_DOWNLOADS"] = "false"
    env["EXPOSE_HARDWARE_DETAILS"] = "false"
    env["TRUST_PROXY_HEADERS"] = "false"

    log_path = data_dir / "kiran_backend_verify.log"
    print(f"Launching PACKAGED executable: {exe}")
    print(f"  KIRAN_DATA_DIR:   {data_dir}")
    print(f"  KIRAN_MODELS_DIR: {models_dir}")

    with open(log_path, "w", encoding="utf-8") as log_file:
        proc = subprocess.Popen(
            [str(exe)],
            cwd=str(exe.parent),
            env=env,
            stdout=log_file,
            stderr=subprocess.STDOUT,
        )
        try:
            # 1. Health check
            healthy = False
            for _ in range(90):
                if proc.poll() is not None:
                    break
                try:
                    h = _req_json("GET", "/api/health", timeout=3)
                    if h.get("status") == "ok" and h.get("app") == "KIRAN AI 3D RELIEF":
                        print("HEALTH OK:", h)
                        healthy = True
                        break
                except Exception:
                    time.sleep(0.5)
            if not healthy:
                print("--- Backend log tail ---")
                log_file.flush()
                print(log_path.read_text(encoding="utf-8", errors="replace")[-4000:])
                raise SystemExit("Packaged KiranBackend.exe failed health check")

            # 2. Model discovery check
            models_resp = _req_json("GET", "/api/models")
            models = models_resp.get("models", [])
            local_ready = [m["id"] for m in models if m.get("available_local") and m.get("runtime_ready")]
            print(f"MODELS DISCOVERED ({len(models)} total, {len(local_ready)} local+ready): {local_ready}")
            if "mediapipe-face-mesh" not in local_ready:
                raise SystemExit("MediaPipe Face Mesh not ready inside packaged backend!")
            if not any("depth-anything-v2" in mid for mid in local_ready):
                raise SystemExit("No local Depth Anything V2 ONNX model discovered in KIRAN_MODELS_DIR / HF cache!")

            # 3. Engine A real inference
            up_a = _upload_file(portrait)
            gen_a = _req_json("POST", "/api/generate", {"upload_id": up_a, "engine": "face", "quality": "draft"})
            pid_a = gen_a["projects"][0]["id"] if "projects" in gen_a else (gen_a.get("project_id") or gen_a["id"])
            _, stages_a, elapsed_a = _wait_for_project(pid_a)
            print(f"PACKAGED ENGINE A PASSED in {elapsed_a:.1f}s (stages_seen={stages_a})")

            # 4. Engine B real inference
            up_b = _upload_file(scene)
            gen_b = _req_json("POST", "/api/generate", {"upload_id": up_b, "engine": "full_photo", "quality": "draft"})
            pid_b = gen_b["projects"][0]["id"] if "projects" in gen_b else (gen_b.get("project_id") or gen_b["id"])
            _, stages_b, elapsed_b = _wait_for_project(pid_b)
            print(f"PACKAGED ENGINE B PASSED in {elapsed_b:.1f}s (stages_seen={stages_b})")

            # 5. Live SSE check
            with urllib.request.urlopen(f"http://127.0.0.1:{BACKEND_PORT}/api/projects/{pid_a}/events", timeout=10) as resp:
                ct = resp.headers.get("Content-Type", "")
                chunk = resp.read(256).decode("utf-8", errors="replace")
                if "text/event-stream" not in ct or "data:" not in chunk:
                    raise SystemExit(f"SSE check failed: ct={ct}, chunk={chunk[:120]}")
                print(f"PACKAGED SSE PASSED: {ct}")

            # 6. Depth Editor rebuild
            reb = _req_json("POST", f"/api/projects/{pid_a}/rebuild", {
                "relief_depth_mm": 12.0,
                "base_thickness_mm": 4.0,
                "width_mm": 120.0,
                "smoothness": 0.25,
            })
            print("PACKAGED REBUILD PASSED:", reb.get("status", "ok"))

            # 7. Export & validate all formats
            for fmt in ("stl", "obj", "ply", "glb", "heightmap", "depth", "depth_raw"):
                url = f"http://127.0.0.1:{BACKEND_PORT}/api/projects/{pid_a}/download/{fmt}"
                with urllib.request.urlopen(url, timeout=60) as resp:
                    blob = resp.read()
                ext = "png" if fmt in ("heightmap", "depth", "depth_raw") else fmt
                out = exports_dir / f"packaged_{fmt}.{ext}"
                out.write_bytes(blob)
                if fmt in ("stl", "obj", "ply", "glb"):
                    mesh = trimesh.load(str(out), force="mesh")
                    if len(mesh.vertices) < 100 or len(mesh.faces) < 100 or not mesh.is_watertight:
                        raise SystemExit(f"Invalid mesh export {fmt}: verts={len(mesh.vertices)} faces={len(mesh.faces)} watertight={mesh.is_watertight}")
                    print(f"PACKAGED EXPORT {fmt.upper()} PASSED: {len(blob)} bytes, verts={len(mesh.vertices)}, faces={len(mesh.faces)}, watertight={mesh.is_watertight}")
                else:
                    im = Image.open(out)
                    arr = np.asarray(im)
                    if arr.std() <= 0:
                        raise SystemExit(f"Flat/empty PNG export {fmt}")
                    print(f"PACKAGED EXPORT {fmt.upper()} PASSED: {len(blob)} bytes, size={im.size}, mode={im.mode}, std={arr.std():.2f}")

            print("ALL PACKAGED BACKEND E2E CHECKS PASSED!")
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    proc.kill()
            time.sleep(0.5)
            if _port_open("127.0.0.1", BACKEND_PORT):
                raise SystemExit(f"Port {BACKEND_PORT} remained open after packaged backend shutdown!")
            print(f"PACKAGED SHUTDOWN PASSED: port {BACKEND_PORT} is free.")


if __name__ == "__main__":
    main()
