#!/usr/bin/env node
// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Cross-platform launcher: background by default; --foreground for consoles.
//
// Runs the compiled server (server/dist/index.js) with cwd=server/ so .env
// resolves under server/, matching the file-relative assets (web/, migrations/,
// data/*.txt, the reflection proto) which resolve via import.meta regardless
// of cwd. The DB defaults to ~/.config/sl-monitor/data/ (not cwd-relative). Works
// both in the repo (after `npm run build`) and inside the packaged
// distribution, since both keep server/dist/ one level under server/.
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url)); // .../scripts
const pkgDir = path.resolve(here, '..'); // package root
const serverDir = path.resolve(pkgDir, 'server');

try {
  const args = process.argv.slice(2);
  const command = args.find((arg) => !arg.startsWith('--')) || 'start';
  if (command === 'autostart') {
    if (args[0] !== 'autostart' || args.length > 2)
      throw new Error('Usage: dishywarden autostart [enable|disable|status]');
    const { manageAutostart } = await import('./autostart.mjs');
    await manageAutostart(args[1]);
  } else if (command === 'uninstall') {
    if (args[0] !== 'uninstall' || args.slice(1).some((arg) => arg !== '--purge'))
      throw new Error('Usage: dishywarden uninstall [--purge]');
    const { uninstall } = await import('./uninstall.mjs');
    await uninstall({ purge: args.includes('--purge') });
  } else {
    if (
      !['start', 'stop', 'restart', 'status'].includes(command) ||
      args.some(
        (arg) =>
          arg.startsWith('--') && !['--foreground', '--debug', '--service-worker'].includes(arg),
      )
    ) {
      throw new Error(
        'Usage: dishywarden [start|stop|restart|status|autostart|uninstall] [--foreground] [--debug]',
      );
    }
    if (
      args.includes('--service-worker') ||
      (command === 'start' && args.includes('--foreground'))
    ) {
      if (!args.includes('--service-worker'))
        process.env.SL_MONITOR_DEBUG = args.includes('--debug') ? 'true' : 'false';
      process.chdir(serverDir);
      // With the two [start] lines of server/src/index.ts, shows in the log where a slow start
      // spends its time.
      console.log(`[start] ${new Date().toISOString()} loading the program`);
      // Dynamic import needs a file:// URL on Windows (a bare "D:\..." path is
      // rejected as an unsupported URL scheme).
      await import(pathToFileURL(path.resolve(serverDir, 'dist/index.js')).href);
    } else {
      const { manageService } = await import('./service.mjs');
      await manageService(command, args.includes('--debug'));
    }
  }
} catch (err) {
  console.error('Failed to start server:', err);
  process.exit(1);
}
