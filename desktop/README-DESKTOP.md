# KIRAN AI 3D RELIEF — Windows Desktop Guide

**KIRAN AI 3D RELIEF** is a local-first Windows desktop application that transforms photographs into photorealistic, CNC-ready 3D bas-relief meshes using genuine AI depth reconstruction (Depth Anything V2 ONNX + MediaPipe 478-landmark Face Mesh + OpenCV + SciPy + Trimesh).

## System Requirements

- **OS:** Windows 10 or Windows 11 (64-bit, x64)
- **RAM:** 8 GB minimum (16 GB recommended for Ultra / Maximum Detail presets)
- **Disk Space:**
  - Application & runtime: ~1.5 GB
  - Optional `depth-anything-v2-small` Apache-2.0 model pack: ~95 MB
  - Optional `depth-anything-v2-large` model weights: ~1.28 GB
- **CPU / GPU:** Modern multi-core x64 CPU (100% functional on CPU). NVIDIA RTX GPUs improve performance when CUDA execution providers are configured.
- **Internet:** Not required after model files are installed locally.

## Installation

1. Download or locate `KIRAN-AI-3D-RELIEF-Setup-x64.exe` in `desktop/release/`.
2. (Optional) Verify checksum against `SHA256SUMS.txt`:
   ```powershell
   Get-FileHash .\desktop\release\KIRAN-AI-3D-RELIEF-Setup-x64.exe -Algorithm SHA256
   ```
3. Run `KIRAN-AI-3D-RELIEF-Setup-x64.exe` and follow the setup wizard.
   - Creates Start Menu and Desktop shortcuts.
   - Installs per-user by default (no administrator privileges required).
   - **No separate Python installation or virtual environment is required.**

## First Launch & AI Models

When you launch **KIRAN AI 3D RELIEF**:
1. A splash screen opens while the packaged local FastAPI AI backend (`KiranBackend.exe`) starts automatically on `http://127.0.0.1:8000`.
2. The main studio opens once `/api/health` responds successfully.

### AI Model Setup & Licensing

The backend searches for AI models in the following order:
1. `KIRAN_MODELS_DIR` (defaults to `%LOCALAPPDATA%\KiranAI3DRelief\models`)
2. Standard Hugging Face Hub cache (`%USERPROFILE%\.cache\huggingface\hub`)

#### Included Separate Model Pack (`KIRAN-AI-3D-RELIEF-Models-x64.zip`)
Contains the **Apache-2.0** licensed model weights:
- `onnx-community/depth-anything-v2-small` (`onnx/model.onnx`, ~94.5 MB)

To install it, extract the zip into `%LOCALAPPDATA%\KiranAI3DRelief\models\`.

#### Depth Anything V2 Large (CC-BY-NC-4.0)
`onnx-community/depth-anything-v2-large` (`onnx/model.onnx`, ~1.28 GB) carries a **CC-BY-NC-4.0** (non-commercial) license, so it is **not redistributed** inside the installer or commercial model pack.
- If you already have it in `%USERPROFILE%\.cache\huggingface\hub`, KIRAN automatically detects and reuses it offline without redownloading.
- Otherwise, download it into your Hugging Face cache or place it at:
  `%LOCALAPPDATA%\KiranAI3DRelief\models\onnx-community--depth-anything-v2-large\onnx\model.onnx`

MediaPipe 478-landmark Face Mesh assets (Apache-2.0) are **bundled directly inside `KiranBackend.exe`**.

## Where Your Data Is Stored

All user data is stored outside the installation directory so updates and uninstalls never erase your projects:

- **Backend data (SQLite, uploads, generated STLs/GLBs/PNGs):** `%APPDATA%\KiranAI3DRelief\data\`
- **Browser IndexedDB project database (`KiranReliefLocalDB`):** Managed persistently under Electron's `persist:kiran-relief` session in `%APPDATA%\kiran-ai-3d-relief-desktop\Partitions\kiran-relief\`
- **Startup & backend logs:** `%APPDATA%\kiran-ai-3d-relief-desktop\logs\backend.log`
- **Local models directory:** `%LOCALAPPDATA%\KiranAI3DRelief\models\`

## Backup & Migrating Existing Data

To back up your projects, copy `%APPDATA%\KiranAI3DRelief\data\` while the application is closed.

To safely migrate an existing development `backend\data\` folder into the installed desktop data directory (with SQLite integrity checking and automatic backup if `--overwrite` is passed):

```powershell
.\.venv\Scripts\python.exe -m backend.app.migrate_data `
    --source ".\backend\data" `
    --dest "$env:APPDATA\KiranAI3DRelief\data"
```

## Updating & Uninstalling

- **Updating:** Run the new installer. Your data in `%APPDATA%\KiranAI3DRelief\data\` and IndexedDB storage are preserved automatically.
- **Uninstalling:** Use Windows **Settings → Apps → KIRAN AI 3D RELIEF → Uninstall**. The uninstaller sets `deleteAppDataOnUninstall: false`, keeping your saved projects and uploads intact.

## Troubleshooting

- **Port 8000 already in use:** KIRAN refuses to terminate unrelated processes occupying port `8000`. Close the conflicting application and click **Retry Startup**.
- **Missing model error:** Confirm `onnx/model.onnx` exists under `%LOCALAPPDATA%\KiranAI3DRelief\models\<repo-slug>\` or `%USERPROFILE%\.cache\huggingface\hub\`.
- **Startup failure:** Inspect `%APPDATA%\kiran-ai-3d-relief-desktop\logs\backend.log`.

## Developer Commands & Rebuilding the Installer

```powershell
# Development mode (Vite + Electron + .venv Python backend)
cd desktop
npm run dev

# Rebuild production frontend
npm --prefix frontend run build

# Rebuild PyInstaller onedir backend (desktop/build/backend/KiranBackend/KiranBackend.exe)
powershell -ExecutionPolicy Bypass -File desktop\build_backend.ps1

# Build Windows NSIS installer (desktop/release/KIRAN-AI-3D-RELIEF-Setup-x64.exe)
cd desktop
npm run build:installer
```
