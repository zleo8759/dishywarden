# Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
# SPDX-License-Identifier: LGPL-3.0-or-later

# DishyWarden — restart the backend service (Windows)
$ErrorActionPreference = "Stop"
Write-Host "============================================" -ForegroundColor Cyan
Write-Host "  DishyWarden — restart the backend" -ForegroundColor Cyan
Write-Host "============================================" -ForegroundColor Cyan
Write-Host ""

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $scriptDir

$port = 8731

# Kill whatever holds the port
$pidOnPort = (Get-NetTCPConnection -LocalPort $port -ErrorAction SilentlyContinue | Where-Object State -eq Listen).OwningProcess
if ($pidOnPort) {
    Write-Host "Stopping PID=$pidOnPort (port $port)" -ForegroundColor Yellow
    Stop-Process -Id $pidOnPort -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 1
}

# Make sure dependencies and build output exist (fallback when install-deps hasn't run)
if (-not (Test-Path "node_modules")) {
    Write-Host "node_modules not found; installing dependencies..." -ForegroundColor Yellow
    npm install --ignore-scripts --no-audit
    if ($LASTEXITCODE -ne 0) { Write-Host "[X] Dependency install failed; run install-deps.ps1 first" -ForegroundColor Red; Read-Host "Press Enter to exit"; exit 1 }
}
# Always rebuild: a stale server\dist would keep running old code after src edits.
if ($true) {
    Write-Host "Building (npm run build)..." -ForegroundColor Yellow
    npm run build
    if ($LASTEXITCODE -ne 0) { Write-Host "[X] Build failed" -ForegroundColor Red; Read-Host "Press Enter to exit"; exit 1 }
}

# Log directory
$logDir = Join-Path $env:USERPROFILE ".config\sl-monitor\logs"
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
# The manager process (npm start) logs to launcher.log, not server.log:
# service.mjs reopens server.log via openSync to take over worker output, and a shell
# redirect holding that file exclusively on Windows triggers EBUSY, so the service
# can't start.
$logFile = Join-Path $logDir "launcher.log"
$serverLog = Join-Path $logDir "server.log"

Write-Host "Starting the backend..." -ForegroundColor Green
# Run the compiled production build (npm start → server/dist/index.js) in the background without a window.
# Invoked via cmd.exe: npm on Windows is npm.cmd, and Start-Process -FilePath "npm" may
# resolve to the .ps1 and fail with "not a valid Win32 application". Logs are redirected to files.
# Note: don't split Start-Process across lines with backticks — any trailing space after a
# backtick breaks the continuation, -ArgumentList then runs as a separate command and the
# service doesn't start. Keeping it on one line is the safest.
$cmdArgs = @("/c", "npm start > `"$logFile`" 2>&1")
Start-Process -FilePath "cmd.exe" -ArgumentList $cmdArgs -WorkingDirectory $scriptDir -WindowStyle Hidden

# Health check: wait for the port to listen (up to ~15s)
Write-Host "Waiting for the service..." -ForegroundColor Gray
$up = $false
for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep -Seconds 1
    if (Get-NetTCPConnection -LocalPort $port -ErrorAction SilentlyContinue | Where-Object State -eq Listen) {
        $up = $true; break
    }
}

Write-Host ""
if ($up) {
    Write-Host "[OK] Backend started (http://localhost:$port)" -ForegroundColor Green
} else {
    Write-Host "[!] The service may not have started; check the log:" -ForegroundColor Yellow
    Write-Host "    $serverLog" -ForegroundColor Gray
    Write-Host "    $logFile (launcher log)" -ForegroundColor Gray
}
Write-Host "  Log: $serverLog" -ForegroundColor Gray
Write-Host "  Closing this window does not stop the service." -ForegroundColor Gray
Write-Host ""
Read-Host "Press Enter to exit"
