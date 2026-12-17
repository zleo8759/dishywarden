// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// `dishywarden autostart enable|disable|status`: start at user login.
// The work is done by the platform package (see platform.mjs); this file is the
// same on every platform.
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadPlatform, platformPackageName } from './platform.mjs';

export async function manageAutostart(action = 'status', options = {}) {
  if (!['enable', 'disable', 'status'].includes(action))
    throw new Error('Usage: dishywarden autostart [enable|disable|status]');
  const os = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const platform = await loadPlatform(os, arch);
  if (!platform)
    throw new Error(
      `Autostart needs the platform package ${platformPackageName(os, arch)}, which is not installed. ` +
        'Platform packages exist for Windows, macOS and Linux.',
    );
  return platform.autostart[action]({
    ...options,
    home: options.home ?? homedir(),
    execPath: options.execPath ?? process.execPath,
    launcher: options.launcher ?? fileURLToPath(new URL('./start.mjs', import.meta.url)),
  });
}
