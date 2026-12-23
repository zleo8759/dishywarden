// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// macOS platform package (shipped as dishywarden-platform-darwin-<arch>).
// Implements the platform interface the main package calls through
// scripts/platform.mjs; see that file for the contract. Self-contained: only
// node: imports, because it is copied into the sub-package as index.mjs.
//
// Native modules: the better-sqlite3 binary (see `sqlite` below).
// Autostart: a LaunchAgent in ~/Library/LaunchAgents, which launchd loads at
// every login of this user. No machine-wide service or admin rights.
import { mkdirSync, writeFileSync, existsSync, unlinkSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const api = 2;
export const os = 'darwin';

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

export const LAUNCH_AGENT_LABEL = 'com.sl-monitor.autostart';
const xml = (value) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
/** The LaunchAgent that runs `node start.mjs start` once at login. */
export function launchAgentPlist(execPath, launcher, logDir) {
  if ([execPath, launcher, logDir].some((value) => /[\r\n\0]/.test(value)))
    throw new Error('Invalid startup path.');
  const str = (value) => `<string>${xml(value)}</string>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key>${str(LAUNCH_AGENT_LABEL)}`,
    '  <key>ProgramArguments</key>',
    `  <array>${str(execPath)}${str(launcher)}${str('start')}</array>`,
    '  <key>EnvironmentVariables</key>',
    `  <dict><key>SL_MONITOR_DEBUG</key>${str('false')}</dict>`,
    '  <key>RunAtLoad</key><true/>',
    // The CLI exits once the detached server is up; launchd must not then kill
    // what the job left running.
    '  <key>AbandonProcessGroup</key><true/>',
    '  <key>ProcessType</key><string>Background</string>',
    `  <key>StandardOutPath</key>${str(path.join(logDir, 'autostart.log'))}`,
    `  <key>StandardErrorPath</key>${str(path.join(logDir, 'autostart-error.log'))}`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

const setup = (ctx) => {
  const logDir = path.join(ctx.home, '.config/sl-monitor');
  return {
    logDir,
    agentFile: path.join(ctx.home, 'Library/LaunchAgents', LAUNCH_AGENT_LABEL + '.plist'),
    plist: launchAgentPlist(ctx.execPath, ctx.launcher, logDir),
  };
};
export const autostart = {
  enable(ctx) {
    const { logDir, agentFile, plist } = setup(ctx);
    if (!existsSync(ctx.execPath) || !existsSync(ctx.launcher))
      throw new Error('Node.js or DishyWarden launcher not found.');
    mkdirSync(logDir, { recursive: true });
    mkdirSync(path.dirname(agentFile), { recursive: true });
    // Written, not loaded: launchd picks it up at the next login, so enabling
    // does not start a second instance now.
    writeFileSync(agentFile, plist, 'utf8');
    console.log(
      'Autostart enabled: DishyWarden starts in the background when this macOS user logs in.',
    );
    return true;
  },
  disable(ctx) {
    const { agentFile } = setup(ctx);
    if (existsSync(agentFile)) unlinkSync(agentFile);
    console.log('Autostart disabled. The currently running service is unchanged.');
    return false;
  },
  status(ctx) {
    const { agentFile, plist } = setup(ctx);
    const enabled = existsSync(agentFile) && readFileSync(agentFile, 'utf8') === plist;
    console.log(
      enabled ? 'Autostart enabled (macOS user login)' : 'Autostart disabled or needs repair',
    );
    return enabled;
  },
};
