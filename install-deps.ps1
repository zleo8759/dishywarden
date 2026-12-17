# Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
# SPDX-License-Identifier: LGPL-3.0-or-later

# DishyWarden dependency install (Windows PowerShell)
#
# Installs with --ignore-scripts on purpose. better-sqlite3 ships a prebuilt
# binary for every supported platform inside its npm package
# (prebuilds\win32-x64.node), so nothing has to be compiled or downloaded.
# Without the flag npm still sees the package's binding.gyp and runs
# `node-gyp rebuild`, which fails on any machine without Visual Studio Build
# Tools - for a build that was never needed.

Set-Location -Path $PSScriptRoot

Write-Host "================================================" -ForegroundColor Cyan
Write-Host "DishyWarden dependency install" -ForegroundColor Cyan
Write-Host "================================================" -ForegroundColor Cyan
Write-Host ""

# Check Node.js
$nodeVersion = $null
try { $nodeVersion = node --version } catch { }
if (-not $nodeVersion) {
    Write-Host "[X] Node.js not found. Install Node.js 22 or later: https://nodejs.org/" -ForegroundColor Red
    Read-Host "Press Enter to exit"
    exit 1
}
Write-Host "[OK] Node.js $nodeVersion" -ForegroundColor Green

# 1. Remove the old node_modules. A running server (or an editor) keeps files in
#    it locked, which makes npm fail with EPERM, so say so if it will not go away.
Write-Host ""
Write-Host "[1/3] Removing the old node_modules..." -ForegroundColor Yellow

if (Test-Path "node_modules") {
    # Stop the running service first: it keeps the SQLite module open, and
    # Windows will not delete a file that is in use.
    if (Test-Path "scripts\start.mjs") { node "scripts\start.mjs" stop *> $null }
    Get-NetTCPConnection -LocalPort 8731 -State Listen -ErrorAction SilentlyContinue |
        ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
    Write-Host "  Deleting node_modules (this can take a few seconds)..." -ForegroundColor Gray
    Remove-Item -Path "node_modules" -Recurse -Force -ErrorAction SilentlyContinue

    # If it still exists, empty it with robocopy (handles long paths)
    if (Test-Path "node_modules") {
        Write-Host "  Forcing removal with robocopy..." -ForegroundColor Gray
        $emptyDir = "$env:TEMP\empty_$(Get-Random)"
        New-Item -ItemType Directory -Path $emptyDir -Force | Out-Null
        robocopy $emptyDir "node_modules" /MIR /R:0 /W:0 /NFL /NDL /NJH /NJS | Out-Null
        Remove-Item -Path $emptyDir -Force
        Remove-Item -Path "node_modules" -Recurse -Force -ErrorAction SilentlyContinue
    }

    if (Test-Path "node_modules") {
        Write-Host "  [X] node_modules cannot be deleted: a process is using files in it." -ForegroundColor Red
        Write-Host "      Stop the running service first (dishywarden stop, or close the npm run dev terminal)," -ForegroundColor Yellow
        Write-Host "      close editors that have the folder open, then run this script again." -ForegroundColor Yellow
        Read-Host "Press Enter to exit"
        exit 1
    }
}
Write-Host "  [OK] node_modules removed" -ForegroundColor Green

# 2. Install dependencies
Write-Host ""
Write-Host "[2/3] Installing dependencies (this can take 1-3 minutes)..." -ForegroundColor Yellow
Write-Host ""

npm install --ignore-scripts --prefer-offline --no-audit
if ($LASTEXITCODE -ne 0) {
    Write-Host ""
    Write-Host "[X] npm install failed (exit code $LASTEXITCODE). Check the errors above and your network connection." -ForegroundColor Red
    Read-Host "Press Enter to exit"
    exit 1
}
Write-Host ""
Write-Host "  [OK] Dependencies installed" -ForegroundColor Green

# 3. Check that the SQLite binary actually loads. The directory existing proves
#    nothing; opening an in-memory database is the real test.
Write-Host ""
Write-Host "[3/3] Checking better-sqlite3..." -ForegroundColor Yellow

$sqliteErr = node -e "new (require('better-sqlite3'))(':memory:').close()" 2>&1
$sqliteOk = ($LASTEXITCODE -eq 0)

Write-Host ""
Write-Host "================================================" -ForegroundColor Cyan
Write-Host "Result" -ForegroundColor Cyan
Write-Host "================================================" -ForegroundColor Cyan
Write-Host ""

if ($sqliteOk) {
    Write-Host "[OK] better-sqlite3 loads" -ForegroundColor Green
    Write-Host ""
    Write-Host "[Build and start the service]" -ForegroundColor Yellow
    Write-Host "  Building the server (npm run build)..." -ForegroundColor Gray
    npm run build
    if ($LASTEXITCODE -ne 0) {
        Write-Host "  [X] Build failed; check the errors above" -ForegroundColor Red
        Read-Host "Press Enter to exit"
        exit 1
    }
    Write-Host "  [OK] Build done" -ForegroundColor Green

    Write-Host "  Setting up configuration and database (npm run setup)..." -ForegroundColor Gray
    npm run setup

    Write-Host "  Starting the service in the background..." -ForegroundColor Gray
    & "$PSScriptRoot\restart.ps1"

    Write-Host ""
    Write-Host "================================================" -ForegroundColor Cyan
    Write-Host "Installed and started" -ForegroundColor Cyan
    Write-Host "================================================" -ForegroundColor Cyan
    Write-Host "  Open in a browser: http://localhost:8731" -ForegroundColor White
    Write-Host "  Restart:            .\restart.ps1" -ForegroundColor White
    Write-Host ""
} else {
    Write-Host "[X] Dependencies are installed, but the prebuilt better-sqlite3 binary does not load:" -ForegroundColor Red
    Write-Host ""
    $sqliteErr | Select-String -Pattern "Error" | Select-Object -First 3 | ForEach-Object {
        Write-Host "      $_" -ForegroundColor Gray
    }
    Write-Host ""
    Write-Host "Possible causes:" -ForegroundColor Cyan
    Write-Host "  - Node.js is older than 22, or newer than the prebuilt binaries support (found $nodeVersion)" -ForegroundColor White
    Write-Host "    Switch to Node.js 22 LTS and run this script again" -ForegroundColor Gray
    Write-Host "  - no prebuilt binary for this CPU (x64 and arm64 are supported)" -ForegroundColor White
    Write-Host ""
    Write-Host "To build from source: install Visual Studio Build Tools" -ForegroundColor Cyan
    Write-Host "  (https://aka.ms/vs/17/release/vs_BuildTools.exe, with "Desktop development with C++")," -ForegroundColor Gray
    Write-Host "  then reopen the terminal and run: npm rebuild better-sqlite3" -ForegroundColor Gray
    Write-Host ""
    Read-Host "Press Enter to exit"
    exit 1
}
