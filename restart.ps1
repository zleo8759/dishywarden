# Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
# SPDX-License-Identifier: LGPL-3.0-or-later

# SL Monitor — restart the backend service (Windows)
$ErrorActionPreference = "Stop"
Write-Host "============================================" -ForegroundColor Cyan
Write-Host "  SL Monitor — 重启后端服务" -ForegroundColor Cyan
Write-Host "============================================" -ForegroundColor Cyan
Write-Host ""

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $scriptDir

$port = 8731

# Kill whatever holds the port
$pidOnPort = (Get-NetTCPConnection -LocalPort $port -ErrorAction SilentlyContinue | Where-Object State -eq Listen).OwningProcess
if ($pidOnPort) {
    Write-Host "终止进程 PID=$pidOnPort (端口 $port)" -ForegroundColor Yellow
    Stop-Process -Id $pidOnPort -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 1
}

# Make sure dependencies and build output exist (fallback when install-deps hasn't run)
if (-not (Test-Path "node_modules")) {
    Write-Host "未发现 node_modules，正在安装依赖..." -ForegroundColor Yellow
    npm install --no-audit
    if ($LASTEXITCODE -ne 0) { Write-Host "[X] 依赖安装失败，请先运行 install-deps.ps1" -ForegroundColor Red; Read-Host "按 Enter 退出"; exit 1 }
}
# Always rebuild: a stale server\dist would keep running old code after src edits.
if ($true) {
    Write-Host "正在构建 (npm run build)..." -ForegroundColor Yellow
    npm run build
    if ($LASTEXITCODE -ne 0) { Write-Host "[X] 构建失败" -ForegroundColor Red; Read-Host "按 Enter 退出"; exit 1 }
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

Write-Host "启动后端服务..." -ForegroundColor Green
# Run the compiled production build (npm start → server/dist/index.js) in the background without a window.
# Invoked via cmd.exe: npm on Windows is npm.cmd, and Start-Process -FilePath "npm" may
# resolve to the .ps1 and fail with "not a valid Win32 application". Logs are redirected to files.
# Note: don't split Start-Process across lines with backticks — any trailing space after a
# backtick breaks the continuation, -ArgumentList then runs as a separate command and the
# service doesn't start. Keeping it on one line is the safest.
$cmdArgs = @("/c", "npm start > `"$logFile`" 2>&1")
Start-Process -FilePath "cmd.exe" -ArgumentList $cmdArgs -WorkingDirectory $scriptDir -WindowStyle Hidden

# Health check: wait for the port to listen (up to ~15s)
Write-Host "等待服务就绪..." -ForegroundColor Gray
$up = $false
for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep -Seconds 1
    if (Get-NetTCPConnection -LocalPort $port -ErrorAction SilentlyContinue | Where-Object State -eq Listen) {
        $up = $true; break
    }
}

Write-Host ""
if ($up) {
    Write-Host "[OK] 后端服务已启动 (http://localhost:$port)" -ForegroundColor Green
} else {
    Write-Host "[!] 服务可能未成功启动，请查看日志：" -ForegroundColor Yellow
    Write-Host "    $serverLog" -ForegroundColor Gray
    Write-Host "    $logFile (启动器日志)" -ForegroundColor Gray
}
Write-Host "  日志: $serverLog" -ForegroundColor Gray
Write-Host "  关闭此窗口不影响服务运行。" -ForegroundColor Gray
Write-Host ""
Read-Host "按 Enter 退出"
