# Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
# SPDX-License-Identifier: LGPL-3.0-or-later

# SL Monitor dependency install (Windows PowerShell)
#
# Installs with --ignore-scripts on purpose. better-sqlite3 ships a prebuilt
# binary for every supported platform inside its npm package
# (prebuilds\win32-x64.node), so nothing has to be compiled or downloaded.
# Without the flag npm still sees the package's binding.gyp and runs
# `node-gyp rebuild`, which fails on any machine without Visual Studio Build
# Tools - for a build that was never needed.

Set-Location -Path $PSScriptRoot

Write-Host "================================================" -ForegroundColor Cyan
Write-Host "SL Monitor 依赖安装脚本" -ForegroundColor Cyan
Write-Host "================================================" -ForegroundColor Cyan
Write-Host ""

# Check Node.js
$nodeVersion = $null
try { $nodeVersion = node --version } catch { }
if (-not $nodeVersion) {
    Write-Host "[X] 未找到 Node.js，请先安装 Node.js 22 或更高版本: https://nodejs.org/" -ForegroundColor Red
    Read-Host "按 Enter 退出"
    exit 1
}
Write-Host "[OK] Node.js 版本: $nodeVersion" -ForegroundColor Green

# 1. Remove the old node_modules. A running server (or an editor) keeps files in
#    it locked, which makes npm fail with EPERM, so say so if it will not go away.
Write-Host ""
Write-Host "[1/3] 清理旧的 node_modules..." -ForegroundColor Yellow

if (Test-Path "node_modules") {
    # Stop the running service first: it keeps the SQLite module open, and
    # Windows will not delete a file that is in use.
    if (Test-Path "scripts\start.mjs") { node "scripts\start.mjs" stop *> $null }
    Get-NetTCPConnection -LocalPort 8731 -State Listen -ErrorAction SilentlyContinue |
        ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
    Write-Host "  正在删除 node_modules（可能需要几秒钟）..." -ForegroundColor Gray
    Remove-Item -Path "node_modules" -Recurse -Force -ErrorAction SilentlyContinue

    # If it still exists, empty it with robocopy (handles long paths)
    if (Test-Path "node_modules") {
        Write-Host "  使用 robocopy 强制清理..." -ForegroundColor Gray
        $emptyDir = "$env:TEMP\empty_$(Get-Random)"
        New-Item -ItemType Directory -Path $emptyDir -Force | Out-Null
        robocopy $emptyDir "node_modules" /MIR /R:0 /W:0 /NFL /NDL /NJH /NJS | Out-Null
        Remove-Item -Path $emptyDir -Force
        Remove-Item -Path "node_modules" -Recurse -Force -ErrorAction SilentlyContinue
    }

    if (Test-Path "node_modules") {
        Write-Host "  [X] node_modules 无法删除：有进程正在占用其中的文件。" -ForegroundColor Red
        Write-Host "      请先停止正在运行的服务（sl-monitor stop，或关闭 npm run dev 的终端），" -ForegroundColor Yellow
        Write-Host "      并关闭打开了该目录的编辑器，然后重新运行本脚本。" -ForegroundColor Yellow
        Read-Host "按 Enter 退出"
        exit 1
    }
}
Write-Host "  [OK] node_modules 已清理" -ForegroundColor Green

# 2. Install dependencies
Write-Host ""
Write-Host "[2/3] 安装依赖（可能需要 1-3 分钟）..." -ForegroundColor Yellow
Write-Host ""

npm install --ignore-scripts --prefer-offline --no-audit
if ($LASTEXITCODE -ne 0) {
    Write-Host ""
    Write-Host "[X] npm install 失败（退出码 $LASTEXITCODE），请检查上面的错误输出与网络连接" -ForegroundColor Red
    Read-Host "按 Enter 退出"
    exit 1
}
Write-Host ""
Write-Host "  [OK] 依赖安装成功" -ForegroundColor Green

# 3. Check that the SQLite binary actually loads. The directory existing proves
#    nothing; opening an in-memory database is the real test.
Write-Host ""
Write-Host "[3/3] 检查 better-sqlite3..." -ForegroundColor Yellow

$sqliteErr = node -e "new (require('better-sqlite3'))(':memory:').close()" 2>&1
$sqliteOk = ($LASTEXITCODE -eq 0)

Write-Host ""
Write-Host "================================================" -ForegroundColor Cyan
Write-Host "安装结果" -ForegroundColor Cyan
Write-Host "================================================" -ForegroundColor Cyan
Write-Host ""

if ($sqliteOk) {
    Write-Host "[OK] better-sqlite3 可以正常加载" -ForegroundColor Green
    Write-Host ""
    Write-Host "[构建并启动服务]" -ForegroundColor Yellow
    Write-Host "  构建服务端 (npm run build)..." -ForegroundColor Gray
    npm run build
    if ($LASTEXITCODE -ne 0) {
        Write-Host "  [X] 构建失败，请检查上面的错误输出" -ForegroundColor Red
        Read-Host "按 Enter 退出"
        exit 1
    }
    Write-Host "  [OK] 构建完成" -ForegroundColor Green

    Write-Host "  初始化配置与数据库 (npm run setup)..." -ForegroundColor Gray
    npm run setup

    Write-Host "  正在后台拉起服务..." -ForegroundColor Gray
    & "$PSScriptRoot\restart.ps1"

    Write-Host ""
    Write-Host "================================================" -ForegroundColor Cyan
    Write-Host "安装并启动完成" -ForegroundColor Cyan
    Write-Host "================================================" -ForegroundColor Cyan
    Write-Host "  浏览器打开: http://localhost:8731" -ForegroundColor White
    Write-Host "  重启服务:   .\restart.ps1" -ForegroundColor White
    Write-Host ""
} else {
    Write-Host "[X] 依赖已安装，但 better-sqlite3 的预编译二进制无法加载：" -ForegroundColor Red
    Write-Host ""
    $sqliteErr | Select-String -Pattern "Error" | Select-Object -First 3 | ForEach-Object {
        Write-Host "      $_" -ForegroundColor Gray
    }
    Write-Host ""
    Write-Host "可能的原因：" -ForegroundColor Cyan
    Write-Host "  - Node.js 版本低于 22，或是尚未被预编译二进制支持的新版本（当前 $nodeVersion）" -ForegroundColor White
    Write-Host "    建议改用 Node.js 22 LTS 后重新运行本脚本" -ForegroundColor Gray
    Write-Host "  - 当前 CPU 架构没有预编译二进制（支持 x64 与 arm64）" -ForegroundColor White
    Write-Host ""
    Write-Host "如果确实需要从源码编译：安装 Visual Studio Build Tools" -ForegroundColor Cyan
    Write-Host "  （https://aka.ms/vs/17/release/vs_BuildTools.exe，勾选 Desktop development with C++），" -ForegroundColor Gray
    Write-Host "  重启终端后执行: npm rebuild better-sqlite3" -ForegroundColor Gray
    Write-Host ""
    Read-Host "按 Enter 退出"
    exit 1
}
