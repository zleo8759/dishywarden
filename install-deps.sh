#!/usr/bin/env bash
# Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
# SPDX-License-Identifier: LGPL-3.0-or-later

# SL Monitor quick dependency install (macOS / Linux)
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
echo "  SL Monitor 依赖快速安装 ($OS${PKG:+ / $PKG})"
echo "================================================"
echo ""

# [1/5] Check the environment
echo "[1/5] 检查环境..."
if ! command -v node >/dev/null 2>&1; then
    echo "[X] 错误: 未找到 Node.js"
    echo "    请安装 Node.js 22 或更高版本: https://nodejs.org/  (NodeSource 提供各发行版新版)"
    case "$PKG" in
      apt)    echo "    或: sudo apt install nodejs npm" ;;
      dnf)    echo "    或: sudo dnf install nodejs npm" ;;
      apk)    echo "    或: sudo apk add nodejs npm" ;;
      pacman) echo "    或: sudo pacman -S nodejs npm" ;;
      zypper) echo "    或: sudo zypper install nodejs npm" ;;
      *)      [ "$OS" = "Darwin" ] && echo "    或使用 Homebrew: brew install node" ;;
    esac
    read -r -p "按 Enter 退出..."
    exit 1
fi
NODE_VERSION="$(node --version)"
echo "[OK] Node.js $NODE_VERSION"

if ! command -v npm >/dev/null 2>&1; then
    echo "[X] 错误: 未找到 npm"
    exit 1
fi
echo "[OK] npm $(npm --version)"
echo ""

# [2/5] Remove the old node_modules
echo "[2/5] 清理旧的 node_modules..."
if [ -d node_modules ]; then
    echo "    正在删除 node_modules..."
    rm -rf node_modules
fi
echo "[OK] 清理完成"
echo ""

# [3/5] Install dependencies
#
# --ignore-scripts on purpose. better-sqlite3 ships a prebuilt binary for every
# supported platform inside its npm package (prebuilds/<platform>-<arch>.node),
# so nothing has to be compiled or downloaded. Without the flag npm still sees
# the package's binding.gyp and runs `node-gyp rebuild`, which fails on any
# machine that has no C++ toolchain — for a build that was never needed.
echo "[3/5] 安装依赖（可能需要 1-3 分钟）..."
echo ""

# Filter out npm warn / deprecated noise; PIPESTATUS[0] is still npm's exit code
npm install --ignore-scripts --prefer-offline --no-audit 2>&1 | grep -vE "npm warn|deprecated|^$"
INSTALL_RC=${PIPESTATUS[0]}

if [ "$INSTALL_RC" -ne 0 ]; then
    echo ""
    echo "[X] npm install 失败（退出码 $INSTALL_RC），请检查上面的错误输出与网络连接"
    read -r -p "按 Enter 退出..."
    exit 1
fi
echo ""
echo "[OK] 依赖安装成功"

# [4/5] Check that the SQLite binary actually loads. A directory existing proves
# nothing: the prebuilt binary can be present and still refuse to load (glibc
# too old, unsupported CPU). Opening an in-memory database is the real test.
echo ""
echo "[4/5] 检查 better-sqlite3..."
echo ""

SQLITE_ERR="$(node -e "new (require('better-sqlite3'))(':memory:').close()" 2>&1)"
SQLITE_RC=$?

echo "================================================"
echo "  安装结果"
echo "================================================"
echo ""

if [ "$SQLITE_RC" -eq 0 ]; then
    echo "[OK] better-sqlite3 可以正常加载"
    echo ""

    # [5/5] Build + initialise + start the service
    echo "[5/5] 构建并启动服务..."
    echo ""
    echo "  构建服务端 (npm run build)..."
    if npm run build; then
        echo "  [OK] 构建完成"
    else
        echo "  [X] 构建失败，请检查上面的错误输出"
        read -r -p "按 Enter 退出..."
        exit 1
    fi

    echo "  初始化配置与数据库 (npm run setup)..."
    npm run setup || echo "  [!] setup 出现问题，服务仍会尝试启动（首次启动会自动跑迁移）"

    echo ""
    echo "  正在后台拉起服务..."
    # Reuse restart.sh: stop the old process -> start the production build in the background -> health check
    if [ -x ./restart.sh ]; then
        ./restart.sh
    else
        bash ./restart.sh
    fi

    echo ""
    echo "================================================"
    echo "  安装并启动完成"
    echo "================================================"
    echo "  浏览器打开: http://localhost:8731"
    echo "  重启服务:   ./restart.sh"
    echo ""
else
    echo "[X] 依赖已安装，但 better-sqlite3 的预编译二进制无法加载："
    echo ""
    echo "$SQLITE_ERR" | grep -m 3 -E "Error|GLIBC|not found|invalid" | sed 's/^/      /'
    echo ""
    if echo "$SQLITE_ERR" | grep -q "GLIBC"; then
        echo "   原因: 系统的 glibc 太旧（预编译二进制需要 glibc 2.34 以上，"
        echo "         例如 Debian 12 / Ubuntu 22.04 / RHEL 9 及更新版本）。"
        echo ""
        echo "   解决方案（任选其一）:"
        echo "     1. 用容器运行（无需升级系统）:"
        echo "          npm run build"
        echo "          docker run --rm -p 8731:8731 -e HOST=0.0.0.0 -v \"\$PWD\":/app:ro -w /app \\"
        echo "            -v sl-monitor-data:/root/.config/sl-monitor \\"
        echo "            node:22-bookworm-slim node server/dist/index.js"
        echo "     2. 换到较新的发行版上运行"
        echo "     3. 从源码编译（需要支持 C++20 的编译器、make 和 Python 3.8+）:"
        echo "          npm rebuild better-sqlite3"
    else
        echo "   可能的原因:"
        echo "     - Node.js 版本低于 22（当前 $NODE_VERSION）"
        echo "     - 当前平台或 CPU 架构没有预编译二进制（$OS / $(uname -m)）"
        echo ""
        echo "   没有预编译二进制时，可以安装编译工具链后从源码编译:"
        case "$OS" in
          Darwin) echo "        xcode-select --install" ;;
          Linux)
            case "$PKG" in
              apt)    echo "        sudo apt install build-essential python3 make g++" ;;
              dnf)    echo "        sudo dnf install gcc-c++ make python3" ;;
              apk)    echo "        sudo apk add build-base python3 make g++" ;;
              pacman) echo "        sudo pacman -S base-devel python" ;;
              zypper) echo "        sudo zypper install -t pattern devel_basis python3" ;;
              *)      echo "        安装本发行版的 C++ 编译器、make 与 python3" ;;
            esac ;;
          *) echo "        安装本平台的 C++ 编译器、make 与 python3" ;;
        esac
        echo "        npm rebuild better-sqlite3"
    fi
    echo ""
    exit 1
fi
