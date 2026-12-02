// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Linux platform package (shipped as sl-monitor-platform-linux-<arch>).
// Implements the platform interface the main package calls through
// scripts/platform.mjs; see that file for the contract. Self-contained: only
// node: imports, because it is copied into the sub-package as index.mjs.
//
// Native modules: the better-sqlite3 binary (see `sqlite` below; glibc builds).
// Autostart: a systemd user unit in ~/.config/systemd/user, enabled for
// default.target, so it starts when this user's systemd instance starts (at
// login; at boot too once `loginctl enable-linger <user>` has been run). No
// machine-wide service or root rights.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, unlinkSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const api = 2;
export const os = 'linux';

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

export const UNIT_NAME = 'sl-monitor.service';

// systemd unit syntax: a path with spaces must be quoted, and "%" / "\" / '"'
// are specifiers or escapes. Refuse what would need more than plain quoting.
const quote = (value) => {
  if (/[\r\n\0"\\%$]/.test(value)) throw new Error('Invalid startup path.');
  return `"${value}"`;
};
/** The user unit that runs `node start.mjs start` once at login and `stop` on logout. */
export function systemdUnit(execPath, launcher, logDir) {
  const node = quote(execPath);
  const script = quote(launcher);
  return [
    '[Unit]',
    'Description=DishyWarden (SL Monitor) background service',
    'After=network-online.target',
    '',
    '[Service]',
    // start.mjs detaches the real server and exits; the unit stays "active" so
    // that ExecStop runs on logout / disable, and the detached server stays in
    // the unit's cgroup.
    'Type=oneshot',
    'RemainAfterExit=yes',
    'Environment=SL_MONITOR_DEBUG=false',
    `WorkingDirectory=${quote(path.dirname(path.dirname(launcher)))}`,
    `ExecStart=${node} ${script} start`,
    `ExecStop=${node} ${script} stop`,
    `StandardOutput=append:${path.join(logDir, 'autostart.log')}`,
    `StandardError=append:${path.join(logDir, 'autostart-error.log')}`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

const realSystemctl = (...args) => {
  const r = spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8' });
  if (r.error?.code === 'ENOENT')
    throw new Error('systemctl was not found: autostart on Linux needs systemd.');
  return r.status === 0;
};

// ctx.systemctl (args...) -> boolean replaces the real `systemctl --user` in tests.
const setup = (ctx) => {
  const logDir = path.join(ctx.home, '.config/sl-monitor');
  return {
    logDir,
    systemctl: ctx.systemctl ?? realSystemctl,
    unitFile: path.join(ctx.home, '.config/systemd/user', UNIT_NAME),
    unit: systemdUnit(ctx.execPath, ctx.launcher, logDir),
  };
};
export const autostart = {
  enable(ctx) {
    const { logDir, systemctl, unitFile, unit } = setup(ctx);
    if (!existsSync(ctx.execPath) || !existsSync(ctx.launcher))
      throw new Error('Node.js or SL Monitor launcher not found.');
    mkdirSync(logDir, { recursive: true });
    mkdirSync(path.dirname(unitFile), { recursive: true });
    writeFileSync(unitFile, unit, 'utf8');
    // Enabled, not started: it runs at the next login, so enabling does not
    // start a second instance now.
    if (!systemctl('daemon-reload') || !systemctl('enable', UNIT_NAME))
      throw new Error(
        `Wrote ${unitFile}, but "systemctl --user enable ${UNIT_NAME}" failed ` +
          '(is a systemd user session running?).',
      );
    console.log(
      'Autostart enabled: SL Monitor starts in the background when this Linux user logs in.',
    );
    console.log(
      'To start it at boot without logging in, run once: sudo loginctl enable-linger $USER',
    );
    return true;
  },
  disable(ctx) {
    const { systemctl, unitFile } = setup(ctx);
    if (existsSync(unitFile)) {
      systemctl('disable', UNIT_NAME);
      unlinkSync(unitFile);
      systemctl('daemon-reload');
    }
    console.log('Autostart disabled. The currently running service is unchanged.');
    return false;
  },
  status(ctx) {
    const { systemctl, unitFile, unit } = setup(ctx);
    const enabled =
      existsSync(unitFile) &&
      readFileSync(unitFile, 'utf8') === unit &&
      systemctl('is-enabled', '--quiet', UNIT_NAME);
    console.log(
      enabled ? 'Autostart enabled (systemd user unit)' : 'Autostart disabled or needs repair',
    );
    return enabled;
  },
};
