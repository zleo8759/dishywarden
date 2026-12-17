#!/usr/bin/env bash
# Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
# SPDX-License-Identifier: LGPL-3.0-or-later

# DishyWarden quick dependency install (macOS / Linux)
# Usage: ./install-deps.sh  or  bash install-deps.sh
set -u

# Switch to the script's directory (the project root)
cd "$(dirname "$0")"

OS="$(uname -s)"   # Darwin / Linux (or MINGW*/MSYS* when running Git Bash on Windows)
PKG=""             # apt | dnf | apk | pacman | zypper
if [ "$OS" = "Linux" ] && [ -f /etc/os-release ]; then
  # /etc/os-release provides ID / ID_LIKE, used to pick the package manager
  . /etc/os-release 2>/dev/null
  idc="$(printf '%s %s' "${ID:-}" "${ID_LIKE:-}" | tr 'A-Z' 'a-z')"
  case "$idc" in
    *ubuntu*|*debian*|*raspbian*|*linuxmint*|*pop*)  PKG=apt ;;
    *fedora*|*rhel*|*centos*|*rocky*|*alma*|*amzn*)   PKG=dnf ;;
    *alpine*)                                          PKG=apk ;;
    *arch*|*manjaro*|*endeavouros*)                    PKG=pacman ;;
    *opensuse*|*suse*|*sles*)                          PKG=zypper ;;
  esac
fi

echo ""
echo "================================================"
echo "  DishyWarden quick dependency install ($OS${PKG:+ / $PKG})"
echo "================================================"
echo ""

# [1/5] Check the environment
echo "[1/5] Checking the environment..."
if ! command -v node >/dev/null 2>&1; then
    echo "[X] Error: Node.js not found"
    echo "    Install Node.js 22 or later: https://nodejs.org/  (NodeSource has current builds for most distributions)"
    case "$PKG" in
      apt)    echo "    or: sudo apt install nodejs npm" ;;
      dnf)    echo "    or: sudo dnf install nodejs npm" ;;
      apk)    echo "    or: sudo apk add nodejs npm" ;;
      pacman) echo "    or: sudo pacman -S nodejs npm" ;;
      zypper) echo "    or: sudo zypper install nodejs npm" ;;
      *)      [ "$OS" = "Darwin" ] && echo "    or with Homebrew: brew install node" ;;
    esac
    read -r -p "Press Enter to exit..."
    exit 1
fi
NODE_VERSION="$(node --version)"
echo "[OK] Node.js $NODE_VERSION"

if ! command -v npm >/dev/null 2>&1; then
    echo "[X] Error: npm not found"
    exit 1
fi
echo "[OK] npm $(npm --version)"
echo ""

# [2/5] Remove the old node_modules
echo "[2/5] Removing the old node_modules..."
if [ -d node_modules ]; then
    echo "    Deleting node_modules..."
    rm -rf node_modules
fi
echo "[OK] Done"
echo ""

# [3/5] Install dependencies
#
# --ignore-scripts on purpose. better-sqlite3 ships a prebuilt binary for every
# supported platform inside its npm package (prebuilds/<platform>-<arch>.node),
# so nothing has to be compiled or downloaded. Without the flag npm still sees
# the package's binding.gyp and runs `node-gyp rebuild`, which fails on any
# machine that has no C++ toolchain — for a build that was never needed.
echo "[3/5] Installing dependencies (this can take 1-3 minutes)..."
echo ""

# Filter out npm warn / deprecated noise; PIPESTATUS[0] is still npm's exit code
npm install --ignore-scripts --prefer-offline --no-audit 2>&1 | grep -vE "npm warn|deprecated|^$"
INSTALL_RC=${PIPESTATUS[0]}

if [ "$INSTALL_RC" -ne 0 ]; then
    echo ""
    echo "[X] npm install failed (exit code $INSTALL_RC). Check the errors above and your network connection."
    read -r -p "Press Enter to exit..."
    exit 1
fi
echo ""
echo "[OK] Dependencies installed"

# [4/5] Check that the SQLite binary actually loads. A directory existing proves
# nothing: the prebuilt binary can be present and still refuse to load (glibc
# too old, unsupported CPU). Opening an in-memory database is the real test.
echo ""
echo "[4/5] Checking better-sqlite3..."
echo ""

SQLITE_ERR="$(node -e "new (require('better-sqlite3'))(':memory:').close()" 2>&1)"
SQLITE_RC=$?

echo "================================================"
echo "  Result"
echo "================================================"
echo ""

if [ "$SQLITE_RC" -eq 0 ]; then
    echo "[OK] better-sqlite3 loads"
    echo ""

    # [5/5] Build + initialise + start the service
    echo "[5/5] Building and starting the service..."
    echo ""
    echo "  Building the server (npm run build)..."
    if npm run build; then
        echo "  [OK] Build done"
    else
        echo "  [X] Build failed; check the errors above"
        read -r -p "Press Enter to exit..."
        exit 1
    fi

    echo "  Setting up configuration and database (npm run setup)..."
    npm run setup || echo "  [!] setup had a problem; the service will still try to start (the first start runs the migrations)"

    echo ""
    echo "  Starting the service in the background..."
    # Reuse restart.sh: stop the old process -> start the production build in the background -> health check
    if [ -x ./restart.sh ]; then
        ./restart.sh
    else
        bash ./restart.sh
    fi

    echo ""
    echo "================================================"
    echo "  Installed and started"
    echo "================================================"
    echo "  Open in a browser: http://localhost:8731"
    echo "  Restart:            ./restart.sh"
    echo ""
else
    echo "[X] Dependencies are installed, but the prebuilt better-sqlite3 binary does not load:"
    echo ""
    echo "$SQLITE_ERR" | grep -m 3 -E "Error|GLIBC|not found|invalid" | sed 's/^/      /'
    echo ""
    if echo "$SQLITE_ERR" | grep -q "GLIBC"; then
        echo "   Cause: the system glibc is too old (the prebuilt binary needs glibc 2.34 or later,"
        echo "         e.g. Debian 12 / Ubuntu 22.04 / RHEL 9 or newer)."
        echo ""
        echo "   Fixes (pick one):"
        echo "     1. Run it in a container (no system upgrade needed):"
        echo "          npm run build"
        echo "          docker run --rm -p 8731:8731 -e HOST=0.0.0.0 -v \"\$PWD\":/app:ro -w /app \\"
        echo "            -v sl-monitor-data:/root/.config/sl-monitor \\"
        echo "            node:22-bookworm-slim node server/dist/index.js"
        echo "     2. Run it on a newer distribution"
        echo "     3. Build from source (needs a C++20 compiler, make and Python 3.8+):"
        echo "          npm rebuild better-sqlite3"
    else
        echo "   Possible causes:"
        echo "     - Node.js is older than 22 (found $NODE_VERSION)"
        echo "     - no prebuilt binary for this platform or CPU ($OS / $(uname -m))"
        echo ""
        echo "   Without a prebuilt binary, install a build toolchain and build from source:"
        case "$OS" in
          Darwin) echo "        xcode-select --install" ;;
          Linux)
            case "$PKG" in
              apt)    echo "        sudo apt install build-essential python3 make g++" ;;
              dnf)    echo "        sudo dnf install gcc-c++ make python3" ;;
              apk)    echo "        sudo apk add build-base python3 make g++" ;;
              pacman) echo "        sudo pacman -S base-devel python" ;;
              zypper) echo "        sudo zypper install -t pattern devel_basis python3" ;;
              *)      echo "        install a C++ compiler, make and python3 for your distribution" ;;
            esac ;;
          *) echo "        install a C++ compiler, make and python3 for your platform" ;;
        esac
        echo "        npm rebuild better-sqlite3"
    fi
    echo ""
    exit 1
fi
