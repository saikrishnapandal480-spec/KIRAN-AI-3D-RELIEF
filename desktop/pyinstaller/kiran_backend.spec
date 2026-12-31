# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller onedir spec for KIRAN AI 3D RELIEF FastAPI AI Backend.

Bundles the real FastAPI app, Engine A (Face Relief), Engine B (Complete Photo Relief),
ONNX Runtime, MediaPipe 478-landmark Face Mesh assets, OpenCV, SciPy, NumPy, Pillow,
Trimesh, Shapely/earcut/rtree (if installed), and SQLite/Uvicorn runtime.

Excludes optional heavy dev/unused adapters (torch, torchvision, transformers, diffusers,
jax, bpy, pytest, etc.) so the packaged desktop app stays fast and lean while preserving
100% of the active ONNX Depth Anything V2 Large/Small + MediaPipe pipelines.
"""

from pathlib import Path
from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_submodules

SPEC_DIR = Path(SPECPATH).resolve()
DESKTOP_DIR = SPEC_DIR.parent
REPO_ROOT = DESKTOP_DIR.parent

datas = []
binaries = []
hiddenimports = []

# Collect runtime data/binaries/submodules for native AI & geometry libraries
for pkg in (
    "mediapipe",
    "onnxruntime",
    "cv2",
    "trimesh",
    "shapely",
    "mapbox_earcut",
    "rtree",
    "huggingface_hub",
    "uvicorn",
    "fastapi",
    "starlette",
    "pydantic",
    "pydantic_core",
    "anyio",
    "multipart",
    "psutil",
    "PIL",
):
    try:
        pkg_datas, pkg_binaries, pkg_hidden = collect_all(pkg)
        datas.extend(pkg_datas)
        binaries.extend(pkg_binaries)
        hiddenimports.extend(pkg_hidden)
    except Exception:
        # Optional geometry package not installed in this environment
        pass

# Extra SciPy/NumPy submodules dynamically loaded by depth/surface refinement
hiddenimports.extend([
    "scipy.ndimage",
    "scipy.signal",
    "scipy.sparse",
    "scipy.sparse.csgraph",
    "scipy.spatial",
    "scipy.spatial.transform",
    "scipy.interpolate",
    "scipy.optimize",
    "scipy.linalg",
    "scipy.special",
    "scipy._lib.messagestream",
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "uvicorn.lifespan.off",
    "h11",
    "sqlite3",
    "email.mime.multipart",
    "email.mime.text",
    "backend",
    "backend.app",
    "backend.app.main",
    "backend.app.config",
    "backend.app.storage",
    "backend.app.schemas",
    "backend.app.pipelines",
])
hiddenimports.extend(collect_submodules("backend.app"))

# Exclude optional unused mega-packages & test tooling
excludes = [
    "torch",
    "torchvision",
    "torchaudio",
    "transformers",
    "diffusers",
    "accelerate",
    "jax",
    "jaxlib",
    "tensorflow",
    "tensorboard",
    "keras",
    "bpy",
    "matplotlib",
    "tkinter",
    "pytest",
    "IPython",
    "jupyter",
    "notebook",
    "sympy",
    "pandas",
]

a = Analysis(
    [str(DESKTOP_DIR / "backend_entry.py")],
    pathex=[str(REPO_ROOT), str(DESKTOP_DIR)],
    binaries=binaries,
    datas=datas,
    hiddenimports=sorted(set(hiddenimports)),
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=excludes,
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="KiranBackend",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,  # Electron spawns with windowsHide: true and captures stdout/stderr logs
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="KiranBackend",
)
