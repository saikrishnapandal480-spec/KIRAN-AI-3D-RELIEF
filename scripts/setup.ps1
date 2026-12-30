# KIRAN AI 3D RELIEF — Automated Windows Setup Script
$ErrorActionPreference = "Stop"

Write-Host "=== KIRAN AI 3D RELIEF Setup ===" -ForegroundColor Cyan

if (-not (Test-Path ".venv")) {
    Write-Host "[1/4] Creating Python 3.11 virtual environment (.venv)..." -ForegroundColor Yellow
    python -m venv .venv
}

Write-Host "[2/4] Upgrading pip and installing backend dependencies..." -ForegroundColor Yellow
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt

Write-Host "[3/4] Installing PyTorch (CPU default; run scripts/setup_gpu.ps1 for NVIDIA RTX CUDA)..." -ForegroundColor Yellow
.\.venv\Scripts\python.exe -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu

Write-Host "[4/4] Installing frontend dependencies and building..." -ForegroundColor Yellow
npm --prefix frontend install
npm --prefix frontend run build

Write-Host "`nSetup complete! Launch with: .\scripts\start_all.ps1" -ForegroundColor Green
