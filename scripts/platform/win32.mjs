// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Windows platform package (shipped as dishywarden-platform-win32-<arch>).
// Implements the platform interface the main package calls through
// scripts/platform.mjs; see that file for the contract. Self-contained: only
// node: imports, because it is copied into the sub-package as index.mjs.
//
// Native modules: the better-sqlite3 binary (see `sqlite` below).
// Autostart: current-user logon startup through a Run-key entry that runs a
// generated PowerShell script. No machine-wide service or admin rights.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, unlinkSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const api = 2;
export const os = 'win32';

// Native modules the packagers put beside this file: native/manifest.json maps
// a name to { file, version }. `sqlite` is the better-sqlite3 binary for this
// OS + CPU and the better-sqlite3 version it was built from, or null when the
// package carries none (a source checkout).
const here = path.dirname(fileURLToPath(import.meta.url));
function nativeModule(name) {
  const manifest = path.join(here, 'native', 'manifest.json');
  if (!existsSync(manifest)) return null;
  const entry = JSON.parse(readFileSync(manifest, 'utf8'))[name];
  return entry ? { binding: path.join(here, 'native', entry.file), version: entry.version } : null;
}
export const sqlite = nativeModule('sqlite');

const key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const name = 'SLMonitor';
const literal = (value) => "'" + value.replaceAll("'", "''") + "'";
function powershell(code) {
  return execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from("$ErrorActionPreference = 'Stop'; " + code, 'utf16le').toString('base64'),
    ],
    {
      encoding: 'utf8',
      windowsHide: true,
    },
  ).trim();
}
const windowsRegistry = {
  query: () =>
    powershell(
      `if (Test-Path ${literal(key)}) { $p = (Get-ItemProperty -LiteralPath ${literal(key)}).PSObject.Properties[${literal(name)}]; if ($p) { $p.Value } }`,
    ) || null,
  register: (value) =>
    powershell(
      `New-Item -Path ${literal(key)} -Force | Out-Null; New-ItemProperty -LiteralPath ${literal(key)} -Name ${literal(name)} -Value ${literal(value)} -PropertyType String -Force | Out-Null`,
    ),
  unregister: () =>
    powershell(
      `if (Test-Path ${literal(key)}) { $p = (Get-ItemProperty -LiteralPath ${literal(key)}).PSObject.Properties[${literal(name)}]; if ($p) { Remove-ItemProperty -LiteralPath ${literal(key)} -Name ${literal(name)} } }`,
    ),
};
export function autostartScript(execPath, launcher) {
  if ([execPath, launcher].some((value) => /["\r\n]/.test(value)))
    throw new Error('Invalid startup path.');
  return [
    "$ErrorActionPreference = 'Stop'",
    "$env:SL_MONITOR_DEBUG = 'false'",
    `$node = ${literal(execPath)}`,
    `$launcher = ${literal(launcher)}`,
    'if (!(Test-Path -LiteralPath $node) -or !(Test-Path -LiteralPath $launcher)) { throw "DishyWarden installation missing; reinstall and run dishywarden autostart enable." }',
    '$outLog = Join-Path $PSScriptRoot "autostart.log"',
    '$errLog = Join-Path $PSScriptRoot "autostart-error.log"',
    // The registered PowerShell process already has -WindowStyle Hidden.
    // Invoke the short-lived CLI directly; it detaches the actual server.
    '& $node $launcher start 1> $outLog 2> $errLog',
    'if ($LASTEXITCODE -ne 0) { throw "DishyWarden autostart failed. See $errLog" }',
    '',
  ].join('\r\n');
}

// ctx.registry ({query, register, unregister}) replaces the real Run key in tests.
const setup = (ctx) => {
  const scriptFile = path.join(ctx.home, '.config/sl-monitor/autostart.ps1');
  return {
    registry: ctx.registry ?? windowsRegistry,
    scriptFile,
    command: `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${scriptFile}"`,
  };
};
export const autostart = {
  enable(ctx) {
    const { registry, scriptFile, command } = setup(ctx);
    if (command.length > 260)
      throw new Error('Startup command exceeds the Windows Run-key 260-character limit.');
    if (!existsSync(ctx.execPath) || !existsSync(ctx.launcher))
      throw new Error('Node.js or DishyWarden launcher not found.');
    mkdirSync(path.dirname(scriptFile), { recursive: true });
    // UTF-8 BOM is required for non-ASCII paths under Windows PowerShell 5.1.
    writeFileSync(scriptFile, '﻿' + autostartScript(ctx.execPath, ctx.launcher), 'utf8');
    registry.register(command);
    console.log(
      'Autostart enabled: DishyWarden starts in the background when this Windows user signs in.',
    );
    return true;
  },
  disable(ctx) {
    const { registry, scriptFile } = setup(ctx);
    registry.unregister();
    if (existsSync(scriptFile)) unlinkSync(scriptFile);
    console.log('Autostart disabled. The currently running service is unchanged.');
    return false;
  },
  status(ctx) {
    const { registry, scriptFile, command } = setup(ctx);
    const enabled = registry.query() === command && existsSync(scriptFile);
    console.log(
      enabled
        ? 'Autostart enabled (Windows user sign-in)'
        : 'Autostart disabled or registration needs repair',
    );
    return enabled;
  },
};
