# Start KIRAN AI 3D RELIEF Backend (FastAPI + Uvicorn)
# Defaults to production-safe single-worker loopback without --reload.
# Override host/port via $env:HOST / $env:PORT; pass -Reload only for local development.
param(
    [switch]$Reload
)

$ErrorActionPreference = "Stop"
$env:PYTHONUNBUFFERED = "1"

$bindHost = if ($env:HOST) { $env:HOST } else { "127.0.0.1" }
$bindPort = if ($env:PORT) { $env:PORT } else { "8000" }

$uvicornArgs = @("-m", "uvicorn", "backend.app.main:app", "--host", $bindHost, "--port", $bindPort, "--workers", "1")
if ($Reload) {
    $uvicornArgs += "--reload"
}

Write-Host "Starting KIRAN AI 3D RELIEF backend at http://$bindHost`:$bindPort ..." -ForegroundColor Cyan
.\.venv\Scripts\python.exe @uvicornArgs
