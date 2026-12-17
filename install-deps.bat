@rem Copyright (C) 2026 Leo Zhang (zleo8759@gmail.com)
@rem SPDX-License-Identifier: LGPL-3.0-or-later

@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

:: DishyWarden dependency install (Windows cmd)
::
:: This file is plain ASCII on purpose. cmd.exe mis-reads batch files that
:: contain multi-byte (UTF-8) text: inside a parenthesised block it can split
:: a line in the middle of a character and try to run the rest as a command
:: ("'...' is not recognized as an internal or external command").
::
:: Installs with --ignore-scripts on purpose. better-sqlite3 ships a prebuilt
:: binary for every supported platform inside its npm package
:: (prebuilds\win32-x64.node), so nothing has to be compiled or downloaded.
:: Without the flag npm still sees the package's binding.gyp and runs
:: "node-gyp rebuild", which fails on any machine without Visual Studio Build
:: Tools - for a build that was never needed.

echo.
echo ================================================
echo DishyWarden - install dependencies
echo ================================================
echo.

:: Check Node.js
echo [1/4] Checking environment...
node --version >nul 2>&1
if errorlevel 1 goto :no_node
for /f "tokens=*" %%v in ('node --version') do set NODE_VERSION=%%v
echo [OK] Node.js %NODE_VERSION%
echo.

:: Clean node_modules. A running server keeps files in it open (the SQLite
:: module above all), and Windows will not delete a file that is in use - so
:: stop the service first: ask it to stop, then end whatever still listens on
:: the service port.
echo [2/4] Removing the old node_modules...
if not exist node_modules goto :clean_done

echo     Stopping the running service, if any...
if exist "scripts\start.mjs" node "scripts\start.mjs" stop >nul 2>&1
for /f "tokens=5" %%a in ('netstat -ano ^| findstr :8731 ^| findstr LISTENING 2^>nul') do taskkill /PID %%a /F >nul 2>&1
timeout /t 2 /nobreak >nul

echo     Deleting node_modules...
rd /s /q node_modules 2>nul
if not exist node_modules goto :clean_done

:: Still there: empty it with robocopy, which gets through long paths.
echo     Forcing the cleanup...
set "EMPTY_DIR=%TEMP%\sl_empty_%RANDOM%"
mkdir "!EMPTY_DIR!" 2>nul
robocopy "!EMPTY_DIR!" node_modules /MIR /R:0 /W:0 /NFL /NDL /NJH /NJS >nul 2>&1
rd /s /q "!EMPTY_DIR!" 2>nul
rd /s /q node_modules 2>nul
if exist node_modules goto :clean_failed

:clean_done
echo [OK] Clean
echo.

:: Install
echo [3/4] Installing dependencies - this can take 1 to 3 minutes...
echo.
call npm install --ignore-scripts --prefer-offline --no-audit
if errorlevel 1 goto :install_failed
echo.
echo [OK] Dependencies installed
echo.

:: Check that the SQLite binary actually loads. The directory existing proves
:: nothing; opening an in-memory database is the real test.
echo [4/4] Checking better-sqlite3...
echo.
node -e "new (require('better-sqlite3'))(':memory:').close()"
if errorlevel 1 goto :sqlite_failed

echo ================================================
echo Result
echo ================================================
echo.
echo [OK] better-sqlite3 loads
echo.
echo    Building server - npm run build...
call npm run build
if errorlevel 1 goto :build_failed
echo    [OK] Build complete
echo.
echo    Initializing config and database - npm run setup...
call npm run setup
echo.
echo    Launching service in background...
call "%~dp0restart.bat"
echo.
echo ================================================
echo    Install and start complete
echo ================================================
echo    Open in browser: http://localhost:8731
echo    Restart service: restart.bat
echo.
pause
exit /b 0

:no_node
echo [X] Node.js was not found. Install Node.js 22 or newer: https://nodejs.org
pause
exit /b 1

:clean_failed
echo [X] node_modules could not be deleted: a program still has files in it open.
echo     Close every terminal, editor and file-manager window that is inside this
echo     folder, end any remaining node.exe in Task Manager, then run this script
echo     again.
pause
exit /b 1

:install_failed
echo.
echo [X] npm install failed. See the error above, and check the network connection.
pause
exit /b 1

:build_failed
echo    [X] Build failed. Check the error output above.
pause
exit /b 1

:sqlite_failed
echo.
echo ================================================
echo Result
echo ================================================
echo.
echo [X] Dependencies are installed, but the prebuilt better-sqlite3 binary does not load.
echo.
echo    Possible causes:
echo      - Node.js is older than 22, or so new that no prebuilt binary exists for it yet.
echo        Install Node.js 22 LTS and run this script again.
echo      - There is no prebuilt binary for this CPU - x64 and arm64 are supported.
echo.
echo    To compile it from source instead: install Visual Studio Build Tools
echo      Download: https://aka.ms/vs/17/release/vs_BuildTools.exe
echo      Select:   Desktop development with C++
echo      Then, in a new terminal: npm rebuild better-sqlite3
echo.
pause
exit /b 1
