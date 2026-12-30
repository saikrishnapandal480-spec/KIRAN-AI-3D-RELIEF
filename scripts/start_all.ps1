# Launch both Backend and Frontend in separate PowerShell windows
$root = Split-Path -Parent $PSScriptRoot
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$root'; .\scripts\start_backend.ps1"
Start-Sleep -Seconds 2
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$root'; .\scripts\start_frontend.ps1"
Write-Host "KIRAN AI 3D RELIEF launched! Open http://127.0.0.1:5173" -ForegroundColor Green
