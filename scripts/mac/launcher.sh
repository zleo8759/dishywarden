#!/bin/sh
# Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
# SPDX-License-Identifier: LGPL-3.0-or-later

# DishyWarden macOS launcher (shipped as DishyWarden.command by scripts/pack-mac.mjs).
#
# Runs the bundled runtime/node on app/scripts/start.mjs:
#   no arguments -> start the background service (or reuse a running one), then
#                   open the dashboard in the default browser;
#   arguments    -> passed through (stop, status, restart, autostart enable|...,
#                   uninstall [--purge]).
# SL_MONITOR_HEADLESS=1 opens no browser (pack smoke test).
DIR="$(cd "$(dirname "$0")" && pwd)"
NODE="$DIR/runtime/node"
SCRIPT="$DIR/app/scripts/start.mjs"

if [ ! -x "$NODE" ] || [ ! -f "$SCRIPT" ]; then
    echo "Required files are missing:"
    echo "  $NODE"
    echo "  $SCRIPT"
    echo "Unpack the complete archive and run it again."
    exit 2
fi

cd "$DIR/app" || exit 2

if [ "$#" -gt 0 ]; then
    exec "$NODE" "$SCRIPT" "$@"
fi

OUTPUT="$("$NODE" "$SCRIPT" start 2>&1)"
CODE=$?
echo "$OUTPUT"
if [ "$CODE" -ne 0 ]; then
    echo ""
    echo "DishyWarden failed to start."
    echo "If macOS says it cannot be opened or the developer cannot be verified, follow \"Before the first run\" in README.txt."
    exit "$CODE"
fi

# start.mjs prints "Started <url> (PID n)" or "Already running <url> (PID n)".
URL="$(printf '%s\n' "$OUTPUT" | sed -n -E 's/^(Started|Already running) (https?:[^ ]+).*/\2/p' | head -n 1)"
[ -n "$URL" ] || URL="http://localhost:8731"
if [ "$SL_MONITOR_HEADLESS" != "1" ]; then
    open "$URL"
fi
echo ""
echo "DishyWarden is running in the background: $URL"
echo "You can close this window."
