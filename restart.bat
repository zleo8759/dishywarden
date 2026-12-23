@rem Copyright (C) 2026 Leo Zhang (zleo8759@gmail.com)
@rem SPDX-License-Identifier: LGPL-3.0-or-later

@echo off
title DishyWarden Restart
setlocal
echo ============================================
echo   DishyWarden - Restart Backend
echo ============================================
echo.

cd /d "%~dp0"

REM Kill any process listening on port 8731
for /f "tokens=5" %%a in ('netstat -ano ^| findstr :8731 ^| findstr LISTENING 2^>nul') do (
    echo Killing PID %%a on port 8731
    taskkill /PID %%a /F >nul 2>&1
)

timeout /t 1 /nobreak >nul

REM Ensure deps and build output exist (fallback if install-deps was skipped)
if not exist node_modules (
    echo node_modules not found, installing dependencies...
    call npm install --no-audit
    if errorlevel 1 (
        echo [X] Dependency install failed. Run install-deps.bat first.
        pause
        exit /b 1
    )
)
REM Always rebuild: a stale server\dist would keep running old code after src edits.
echo Building ^(npm run build^)...
call npm run build
if errorlevel 1 (
    echo [X] Build failed
    pause
    exit /b 1
)

REM Log directory
set "LOGDIR=%USERPROFILE%\.config\sl-monitor\logs"
if not exist "%LOGDIR%" mkdir "%LOGDIR%" >nul 2>&1
set "LOGFILE=%LOGDIR%\launcher.log"
set "SERVERLOG=%LOGDIR%\server.log"

echo Starting backend...
REM Run the compiled production build (npm start -> server\dist\index.js) in a
REM minimized background window. Redirection note: do NOT wrap the inner command
REM as cmd /c "npm start > "%LOGFILE%" 2>&1" -- with more than two quotes cmd
REM keeps the outer quotes and mis-parses the tail of 2>&1. Escape the redirect
REM operators with ^ so they pass through to the child cmd verbatim.
REM Send the launcher (npm start) output to launcher.log, NOT server.log:
REM service.mjs reopens server.log for the worker, and on Windows this shell
REM redirect holds server.log exclusively, causing an EBUSY openSync failure.
start "DishyWarden" /min cmd /c npm start ^> "%LOGFILE%" 2^>^&1

echo.
echo Waiting for service...
timeout /t 3 /nobreak >nul

echo.
echo Backend started: http://localhost:8731
echo   Log: %SERVERLOG%
echo   Closing this window does not stop the service.
echo.
pause
