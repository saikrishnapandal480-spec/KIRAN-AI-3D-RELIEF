# KIRAN AI 3D RELIEF — NVIDIA RTX GPU Setup (including RTX 4050 6GB VRAM)
$ErrorActionPreference = "Stop"

Write-Host "=== KIRAN AI 3D RELIEF — NVIDIA RTX CUDA Setup ===" -ForegroundColor Cyan

if (-not (Test-Path ".venv")) {
    python -m venv .venv
}

Write-Host "[1/3] Checking NVIDIA driver / CUDA availability..." -ForegroundColor Yellow
nvidia-smi

Write-Host "[2/3] Installing PyTorch CUDA 12.4 wheels..." -ForegroundColor Yellow
.\.venv\Scripts\python.exe -m pip uninstall -y torch torchvision onnxruntime
.\.venv\Scripts\python.exe -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124

Write-Host "[3/3] Installing GPU-accelerated ONNX Runtime & Marigold Diffusers..." -ForegroundColor Yellow
.\.venv\Scripts\python.exe -m pip install -r backend\requirements-gpu.txt

Write-Host "`nChecking CUDA acceleration from PyTorch & ONNX Runtime..." -ForegroundColor Yellow
.\.venv\Scripts\python.exe -c "import torch, onnxruntime as ort; print('CUDA:', torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'none'); print('ONNX Providers:', ort.get_available_providers())"

Write-Host "`nRTX GPU setup complete!" -ForegroundColor Green
