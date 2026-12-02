#!/usr/bin/env bash
# Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
# SPDX-License-Identifier: LGPL-3.0-or-later

# SL Monitor — restart the backend service (macOS / Linux)
# Usage: ./restart.sh  or  bash restart.sh
cd "$(dirname "$0")"

PORT=8731

echo "============================================"
echo "  SL Monitor — 重启后端服务 ($(uname -s))"
echo "============================================"
echo ""

# Kill whatever holds the port: prefer lsof (built into macOS), fall back to fuser (preinstalled on most Linux)
kill_port() {
  local p=$1 pids=""
  if command -v lsof >/dev/null 2>&1; then
    pids="$(lsof -ti tcp:"$p" 2>/dev/null || true)"
  elif command -v fuser >/dev/null 2>&1; then
    pids="$(fuser "$p/tcp" 2>/dev/null | tr -s ' \t\n' '\n' | grep -E '^[0-9]+$' || true)"
  else
    echo "未找到 lsof / fuser，跳过端口 $p 清理（若启动失败请先手动结束占用 $p 的进程）"
    return 0
  fi
  if [ -n "$pids" ]; then
    for pid in $pids; do
      echo "终止进程 PID=$pid (端口 $p)"
      kill -9 "$pid" 2>/dev/null || true
    done
    sleep 1
  else
    echo "端口 $p 空闲"
  fi
}

kill_port "$PORT"

# Make sure dependencies and build output exist (fallback when restart.sh runs before install-deps.sh)
if [ ! -d node_modules ]; then
  echo "未发现 node_modules，正在安装依赖..."
  npm install --no-audit || { echo "[X] 依赖安装失败，请先运行 ./install-deps.sh"; exit 1; }
fi
if [ ! -f server/dist/index.js ]; then
  echo "未发现构建产物，正在构建 (npm run build)..."
  npm run build || { echo "[X] 构建失败"; exit 1; }
fi

# Start the backend service (in the background; closing the terminal doesn't stop it)
mkdir -p "$HOME/.config/sl-monitor/logs"
echo "启动后端服务..."
# Run the compiled production build (start.mjs → server/dist/index.js), more stable than tsx watch.
# Note: the manager process (npm start) must log to launcher.log, not server.log —
# service.mjs reopens server.log to take over worker output, and on Windows a shell
# redirect holding that file exclusively makes service.mjs openSync fail with EBUSY,
# so the service won't start.
nohup npm start > "$HOME/.config/sl-monitor/logs/launcher.log" 2>&1 &
SERVER_PID=$!
disown "$SERVER_PID" 2>/dev/null || true

# Health check: wait for the port to come up (up to ~15s) to confirm the service started
echo "等待服务就绪..."
UP=0
for i in $(seq 1 15); do
  if command -v curl >/dev/null 2>&1; then
    curl -fsS "http://localhost:$PORT/" >/dev/null 2>&1 && { UP=1; break; }
  elif command -v lsof >/dev/null 2>&1; then
    lsof -ti tcp:"$PORT" >/dev/null 2>&1 && { UP=1; break; }
  else
    kill -0 "$SERVER_PID" 2>/dev/null && { UP=1; break; }
  fi
  sleep 1
done

echo ""
if [ "$UP" -eq 1 ]; then
  echo "[OK] 后端服务已启动 (PID=$SERVER_PID)"
else
  echo "[!] 服务可能未成功启动，请查看日志："
  echo "    tail -n 50 \"$HOME/.config/sl-monitor/logs/server.log\""
fi
echo "  地址: http://localhost:$PORT"
echo "  日志: ~/.config/sl-monitor/logs/server.log  (实时查看: tail -f \"$HOME/.config/sl-monitor/logs/server.log\")"
echo "  关闭此终端窗口不影响服务运行。"
echo ""
echo "停止服务:"
echo "  kill $SERVER_PID    或再次运行 ./restart.sh"
echo ""
