<#
.SYNOPSIS
    Builds the KIRAN AI 3D RELIEF FastAPI backend using PyInstaller (onedir mode).
.DESCRIPTION
    Outputs desktop/build/backend/KiranBackend/KiranBackend.exe using the existing
    project Python 3.11 virtual environment (.venv\Scripts\python.exe).
#>
$ErrorActionPreference = "Stop"

$DesktopDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot   = Resolve-Path (Join-Path $DesktopDir "..")
$VenvPython = Join-Path $RepoRoot ".venv\Scripts\python.exe"
$SpecFile   = Join-Path $DesktopDir "pyinstaller\kiran_backend.spec"
$DistDir    = Join-Path $DesktopDir "build\backend"
$WorkDir    = Join-Path $DesktopDir "build\pyinstaller_work"

if (-not (Test-Path $VenvPython)) {
    throw "Python virtual environment not found at $VenvPython"
}
if (-not (Test-Path $SpecFile)) {
    throw "PyInstaller spec not found at $SpecFile"
}

New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null

Write-Host "==> Building KiranBackend.exe (PyInstaller onedir)..." -ForegroundColor Cyan
Write-Host "    Python:   $VenvPython"
Write-Host "    Spec:     $SpecFile"
Write-Host "    DistDir:  $DistDir"

& $VenvPython -m PyInstaller `
    --noconfirm `
    --clean `
    --distpath $DistDir `
    --workpath $WorkDir `
    $SpecFile

if ($LASTEXITCODE -ne 0) {
    throw "PyInstaller build failed with exit code $LASTEXITCODE"
}

$ExePath = Join-Path $DistDir "KiranBackend\KiranBackend.exe"
if (-not (Test-Path $ExePath)) {
    throw "Expected output executable missing: $ExePath"
}

$SizeMB = [math]::Round(((Get-ChildItem -Path (Join-Path $DistDir "KiranBackend") -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1MB), 1)
Write-Host "==> Build complete: $ExePath ($SizeMB MB total folder)" -ForegroundColor Green
