#!/usr/bin/env bash
# Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
# SPDX-License-Identifier: LGPL-3.0-or-later

# DishyWarden — restart the backend service (macOS / Linux)
# Usage: ./restart.sh  or  bash restart.sh
cd "$(dirname "$0")"

PORT=8731

echo "============================================"
echo "  DishyWarden — restart the backend ($(uname -s))"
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
    echo "lsof / fuser not found; not freeing port $p (if the start fails, stop the process using port $p first)"
    return 0
  fi
  if [ -n "$pids" ]; then
    for pid in $pids; do
      echo "Stopping PID=$pid (port $p)"
      kill -9 "$pid" 2>/dev/null || true
    done
    sleep 1
  else
    echo "Port $p is free"
  fi
}

kill_port "$PORT"

# Make sure dependencies and build output exist (fallback when restart.sh runs before install-deps.sh)
if [ ! -d node_modules ]; then
  echo "node_modules not found; installing dependencies..."
  npm install --ignore-scripts --no-audit || { echo "[X] Dependency install failed; run ./install-deps.sh first"; exit 1; }
fi
if [ ! -f server/dist/index.js ]; then
  echo "No build output found; building (npm run build)..."
  npm run build || { echo "[X] Build failed"; exit 1; }
fi

# Start the backend service (in the background; closing the terminal doesn't stop it)
mkdir -p "$HOME/.config/sl-monitor/logs"
echo "Starting the backend..."
# Run the compiled production build (start.mjs → server/dist/index.js), more stable than tsx watch.
# Note: the manager process (npm start) must log to launcher.log, not server.log —
# service.mjs reopens server.log to take over worker output, and on Windows a shell
# redirect holding that file exclusively makes service.mjs openSync fail with EBUSY,
# so the service won't start.
nohup npm start > "$HOME/.config/sl-monitor/logs/launcher.log" 2>&1 &
SERVER_PID=$!
disown "$SERVER_PID" 2>/dev/null || true

# Health check: wait for the port to come up (up to ~15s) to confirm the service started
echo "Waiting for the service..."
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
  echo "[OK] Backend started (PID=$SERVER_PID)"
else
  echo "[!] The service may not have started; check the log:"
  echo "    tail -n 50 \"$HOME/.config/sl-monitor/logs/server.log\""
fi
echo "  URL: http://localhost:$PORT"
echo "  Log: ~/.config/sl-monitor/logs/server.log  (follow it: tail -f \"$HOME/.config/sl-monitor/logs/server.log\")"
echo "  Closing this terminal does not stop the service."
echo ""
echo "To stop the service:"
echo "  kill $SERVER_PID    or run ./restart.sh again"
echo ""
