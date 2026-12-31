<#
.SYNOPSIS
    Installs KIRAN-AI-3D-RELIEF-Setup-x64.exe into an isolated temp directory and
    runs three consecutive smoke tests (including a live port-8000 conflict test).
.DESCRIPTION
    Verifies:
      - Silent NSIS installation succeeds
      - Run 1 & 2: Installed KIRAN AI 3D RELIEF.exe starts on preferred port 8000,
        loads app://kiran-relief, preload bridge works, nodeIntegration disabled,
        owns packaged KiranBackend.exe (not .venv), /api/health ok,
        KIRAN_DATA_DIR outside install dir, IndexedDB persists (first-write -> persisted-ok),
        and clean shutdown frees port 8000.
      - Run 3: Unrelated dummy TCP listener occupies 127.0.0.1:8000 ->
        installed app automatically selects an alternative port (backendPort != 8000),
        apiBaseUrl matches dynamic port, /api/health ok, IndexedDB still persisted-ok,
        shutdown frees ONLY its own dynamic port, and dummy port-8000 listener stays alive!
#>
$ErrorActionPreference = "Stop"

$DesktopDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Installer  = Join-Path $DesktopDir "release\KIRAN-AI-3D-RELIEF-Setup-x64.exe"
$InstallDir = Join-Path $env:RUNNER_TEMP "kiran_installed_test_app"
if (-not $env:RUNNER_TEMP) {
    $InstallDir = Join-Path $env:TEMP "kiran_installed_test_app"
}
$RootTmp       = [System.IO.Path]::GetDirectoryName($InstallDir)
$TestDataDir   = Join-Path $RootTmp "kiran_installed_test_data"
$TestModelsDir = if ($env:KIRAN_MODELS_DIR) { $env:KIRAN_MODELS_DIR } else { Join-Path $RootTmp "kiran_installed_test_models" }
$SmokeOut1     = Join-Path $RootTmp "kiran_smoke_1.json"
$SmokeOut2     = Join-Path $RootTmp "kiran_smoke_2.json"
$SmokeOut3     = Join-Path $RootTmp "kiran_smoke_3_conflict.json"

if (-not (Test-Path $Installer)) {
    throw "Installer not found: $Installer"
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
New-Item -ItemType Directory -Force -Path $TestDataDir | Out-Null
New-Item -ItemType Directory -Force -Path $TestModelsDir | Out-Null
Remove-Item -Force -ErrorAction SilentlyContinue $SmokeOut1, $SmokeOut2, $SmokeOut3

Write-Host "==> Installing silently to $InstallDir ..." -ForegroundColor Cyan
$installProc = Start-Process -FilePath $Installer -ArgumentList "/S", "/D=$InstallDir" -Wait -PassThru
if ($installProc.ExitCode -ne 0) {
    throw "NSIS installer failed with exit code $($installProc.ExitCode)"
}

$InstalledExe = Join-Path $InstallDir "KIRAN AI 3D RELIEF.exe"
if (-not (Test-Path $InstalledExe)) {
    throw "Installed executable missing: $InstalledExe"
}

function Invoke-SmokeRun([string]$OutFile, [string]$ExpectedMarker, [bool]$ExpectFallbackPort = $false) {
    $env:KIRAN_DATA_DIR   = $TestDataDir
    $env:KIRAN_MODELS_DIR = $TestModelsDir
    $env:KIRAN_SMOKE_OUT  = $OutFile

    Write-Host "==> Launching installed app smoke run (expect marker=$ExpectedMarker, fallbackPort=$ExpectFallbackPort)..." -ForegroundColor Cyan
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

    $usedPort = [int]$result.backendPort
    if ($ExpectFallbackPort) {
        if ($usedPort -eq 8000) { throw "Expected automatic fallback port != 8000 when port 8000 is occupied!" }
        if ($result.apiBaseUrl -ne "http://127.0.0.1:$usedPort") { throw "apiBaseUrl mismatch: $($result.apiBaseUrl)" }
    } else {
        if ($usedPort -ne 8000) { throw "Expected preferred port 8000 when available, got $usedPort" }
    }

    Start-Sleep -Milliseconds 600
    $portOpen = (Test-NetConnection -ComputerName 127.0.0.1 -Port $usedPort -WarningAction SilentlyContinue).TcpTestSucceeded
    if ($portOpen) { throw "Owned backend port $usedPort remained open after installed app shutdown!" }
    Write-Host "    PASS: port=$usedPort, origin, bridge, packaged backend, data dir outside install dir, IndexedDB ($ExpectedMarker), port $usedPort freed." -ForegroundColor Green
    return $usedPort
}

# Run 1 & 2: Preferred port 8000 free
Invoke-SmokeRun -OutFile $SmokeOut1 -ExpectedMarker "first-write" -ExpectFallbackPort $false | Out-Null
Invoke-SmokeRun -OutFile $SmokeOut2 -ExpectedMarker "persisted-ok" -ExpectFallbackPort $false | Out-Null

# Run 3: Unrelated dummy TCP listener occupies 127.0.0.1:8000
Write-Host "==> Starting unrelated dummy TCP listener on 127.0.0.1:8000..." -ForegroundColor Cyan
$dummyListener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 8000)
$dummyListener.Start()
try {
    $fallbackPort = Invoke-SmokeRun -OutFile $SmokeOut3 -ExpectedMarker "persisted-ok" -ExpectFallbackPort $true
    # Confirm unrelated dummy listener on port 8000 is STILL ALIVE and untouched!
    $dummyStillAlive = (Test-NetConnection -ComputerName 127.0.0.1 -Port 8000 -WarningAction SilentlyContinue).TcpTestSucceeded
    if (-not $dummyStillAlive) {
        throw "CRITICAL: Unrelated dummy listener on port 8000 was terminated!"
    }
    Write-Host "    PASS: Port-8000 conflict resolved automatically (used port $fallbackPort); dummy listener on 8000 remained alive!" -ForegroundColor Green
} finally {
    $dummyListener.Stop()
}

Write-Host "==> ALL 3 INSTALLED APPLICATION SMOKE TESTS (INCLUDING PORT CONFLICT) PASSED!" -ForegroundColor Green
