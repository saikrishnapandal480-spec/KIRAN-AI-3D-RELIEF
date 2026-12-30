# Start KIRAN AI 3D RELIEF Backend (FastAPI + Uvicorn)
$ErrorActionPreference = "Stop"
$env:PYTHONUNBUFFERED = "1"
Write-Host "Starting KIRAN AI 3D RELIEF backend at http://127.0.0.1:8000 ..." -ForegroundColor Cyan
.\.venv\Scripts\python.exe -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8000 --reload
