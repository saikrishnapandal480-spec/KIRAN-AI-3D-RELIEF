<#
.SYNOPSIS
    Installs KIRAN-AI-3D-RELIEF-Setup-x64.exe into an isolated temp directory and
    runs two consecutive smoke tests against the installed desktop executable.
.DESCRIPTION
    Verifies:
      - Silent NSIS installation succeeds
      - Installed KIRAN AI 3D RELIEF.exe launches packaged frontend at app://kiran-relief
      - Preload bridge works & Node integration is disabled
      - Electron automatically starts packaged KiranBackend.exe (not .venv)
      - /api/health responds ok
      - KIRAN_DATA_DIR is stored outside the installation directory
      - IndexedDB persists across restart (first-write -> persisted-ok)
      - Clean shutdown terminates owned backend & frees port 8000
#>
$ErrorActionPreference = "Stop"

$DesktopDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Installer  = Join-Path $DesktopDir "release\KIRAN-AI-3D-RELIEF-Setup-x64.exe"
$InstallDir = Join-Path $env:RUNNER_TEMP "kiran_installed_test_app"
if (-not $env:RUNNER_TEMP) {
    $InstallDir = Join-Path $env:TEMP "kiran_installed_test_app"
}
$TestDataDir   = Join-Path ([System.IO.Path]::GetDirectoryName($InstallDir)) "kiran_installed_test_data"
$TestModelsDir = if ($env:KIRAN_MODELS_DIR) { $env:KIRAN_MODELS_DIR } else { Join-Path ([System.IO.Path]::GetDirectoryName($InstallDir)) "kiran_installed_test_models" }
$SmokeOut1     = Join-Path ([System.IO.Path]::GetDirectoryName($InstallDir)) "kiran_smoke_1.json"
$SmokeOut2     = Join-Path ([System.IO.Path]::GetDirectoryName($InstallDir)) "kiran_smoke_2.json"

if (-not (Test-Path $Installer)) {
    throw "Installer not found: $Installer"
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
New-Item -ItemType Directory -Force -Path $TestDataDir | Out-Null
New-Item -ItemType Directory -Force -Path $TestModelsDir | Out-Null
Remove-Item -Force -ErrorAction SilentlyContinue $SmokeOut1, $SmokeOut2

Write-Host "==> Installing silently to $InstallDir ..." -ForegroundColor Cyan
$installProc = Start-Process -FilePath $Installer -ArgumentList "/S", "/D=$InstallDir" -Wait -PassThru
if ($installProc.ExitCode -ne 0) {
    throw "NSIS installer failed with exit code $($installProc.ExitCode)"
}

$InstalledExe = Join-Path $InstallDir "KIRAN AI 3D RELIEF.exe"
if (-not (Test-Path $InstalledExe)) {
    throw "Installed executable missing: $InstalledExe"
}

function Invoke-SmokeRun([string]$OutFile, [string]$ExpectedMarker) {
    $env:KIRAN_DATA_DIR   = $TestDataDir
    $env:KIRAN_MODELS_DIR = $TestModelsDir
    $env:KIRAN_SMOKE_OUT  = $OutFile

    Write-Host "==> Launching installed app smoke run (expect marker=$ExpectedMarker)..." -ForegroundColor Cyan
    $proc = Start-Process -FilePath $InstalledExe -ArgumentList "--smoke-test" -PassThru
    $finished = $proc.WaitForExit(90000)
    if (-not $finished) {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
        throw "Installed app smoke test timed out after 90s"
    }
    if ($proc.ExitCode -ne 0) {
        throw "Installed app smoke test exited with code $($proc.ExitCode)"
    }
    if (-not (Test-Path $OutFile)) {
        throw "Smoke test output JSON was not written: $OutFile"
    }

    $result = Get-Content $OutFile -Raw | ConvertFrom-Json
    Write-Host ("    Result: " + ($result | ConvertTo-Json -Compress))

    if ($result.origin -ne "app://kiran-relief") { throw "Unexpected origin: $($result.origin)" }
    if (-not $result.bridgeOk) { throw "Preload bridge check failed" }
    if (-not $result.noNode) { throw "nodeIntegration leak detected" }
    if (-not $result.isPackaged) { throw "App did not detect packaged mode" }
    if (-not $result.ownsBackend) { throw "Installed app did not own its spawned backend" }
    if ($result.backendCommand -match '\.venv') { throw "Backend used .venv instead of packaged KiranBackend.exe!" }
    if ($result.backendCommand -notmatch 'KiranBackend\.exe$') { throw "Unexpected backend command: $($result.backendCommand)" }
    if ($result.health.status -ne "ok") { throw "Backend /api/health failed" }
    if ($result.markerVal -ne $ExpectedMarker) { throw "IndexedDB marker mismatch: got $($result.markerVal), expected $ExpectedMarker" }
    if ($result.dataDir.StartsWith($InstallDir, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "KIRAN_DATA_DIR must be outside installation directory! dataDir=$($result.dataDir)"
    }

    Start-Sleep -Milliseconds 600
    $portOpen = (Test-NetConnection -ComputerName 127.0.0.1 -Port 8000 -WarningAction SilentlyContinue).TcpTestSucceeded
    if ($portOpen) { throw "Port 8000 remained open after installed app shutdown!" }
    Write-Host "    PASS: origin, bridge, packaged backend, data dir outside install dir, IndexedDB ($ExpectedMarker), port 8000 freed." -ForegroundColor Green
}

Invoke-SmokeRun -OutFile $SmokeOut1 -ExpectedMarker "first-write"
Invoke-SmokeRun -OutFile $SmokeOut2 -ExpectedMarker "persisted-ok"

Write-Host "==> INSTALLED APPLICATION SMOKE TESTS PASSED!" -ForegroundColor Green
