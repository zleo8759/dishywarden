// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = process.argv[2] ? path.resolve(process.argv[2]) : root;
// The platform implementations are taken from the source tree; with a packaged
// main package as argument, manageAutostart finds them only if its platform
// package is installed beside it, so the lifecycle below runs from source.
const { manageAutostart } = await import(
  pathToFileURL(path.join(root, 'scripts/autostart.mjs')).href
);
const { autostartScript } = await import('./platform/win32.mjs');
const { launchAgentPlist } = await import('./platform/darwin.mjs');
const script = autostartScript(
  'C:\\Program Files\\nodejs\\node.exe',
  "C:\\User's Files\\中文\\start.mjs",
);
assert.ok(script.includes("User''s Files"), 'PowerShell literals must escape apostrophes');
assert.ok(script.includes('& $node $launcher start'));
assert.ok(script.includes('SL_MONITOR_DEBUG'));
assert.ok(!script.includes('--debug'));

mkdirSync(path.join(root, '.package-smoke'), { recursive: true });
const dir = mkdtempSync(path.join(root, '.package-smoke', 'autostart-'));
const home = path.join(dir, 'home');
const calls = [];
let registration = null;
const adapter = {
  platform: 'win32',
  home,
  execPath: process.execPath,
  launcher: path.join(pkg, 'scripts/start.mjs'),
  registry: {
    query: () => registration,
    register: (value) => {
      registration = value;
      calls.push('register');
    },
    unregister: () => {
      registration = null;
      calls.push('unregister');
    },
  },
};
assert.equal(await manageAutostart('status', adapter), false);
await manageAutostart('enable', adapter);
assert.equal(await manageAutostart('status', adapter), true);
assert.ok(registration.includes('-File'));
assert.ok(registration.includes('-WindowStyle Hidden'));
const generated = path.join(home, '.config/sl-monitor/autostart.ps1');
assert.ok(readFileSync(generated, 'utf8').includes(process.execPath));
await manageAutostart('enable', adapter);
await manageAutostart('disable', adapter);
await manageAutostart('disable', adapter);
assert.equal(await manageAutostart('status', adapter), false);
assert.equal(calls.filter((call) => call === 'register').length, 2);
await assert.rejects(manageAutostart('invalid', adapter), /enable.*disable.*status/);
await assert.rejects(
  manageAutostart('enable', { ...adapter, platform: 'freebsd' }),
  /dishywarden-platform-freebsd-\w+, which is not installed/,
);

// macOS: a LaunchAgent file under the (fake) home; nothing is loaded into launchd.
const plist = launchAgentPlist('/Apps/A&B <x>/runtime/node', '/Apps/A&B <x>/start.mjs', '/h');
assert.ok(plist.includes('<string>/Apps/A&amp;B &lt;x&gt;/runtime/node</string>'));
assert.ok(plist.includes('<key>RunAtLoad</key><true/>'));
assert.ok(plist.includes('<key>AbandonProcessGroup</key><true/>'));
assert.ok(plist.includes('<string>start</string>') && !plist.includes('--debug'));
assert.throws(() => launchAgentPlist('/a\nb', '/c', '/h'), /Invalid startup path/);
const mac = {
  platform: 'darwin',
  home: path.join(dir, 'mac-home'),
  execPath: process.execPath,
  launcher: path.join(pkg, 'scripts/start.mjs'),
};
const agent = path.join(mac.home, 'Library/LaunchAgents/com.sl-monitor.autostart.plist');
assert.equal(await manageAutostart('status', mac), false);
await manageAutostart('enable', mac);
assert.equal(await manageAutostart('status', mac), true);
assert.ok(readFileSync(agent, 'utf8').includes(`<string>${process.execPath}</string>`));
// A moved installation leaves a stale file: reported as needing repair.
assert.equal(await manageAutostart('status', { ...mac, execPath: mac.launcher }), false);
await assert.rejects(manageAutostart('enable', { ...mac, execPath: '/no/such/node' }), /not found/);
await manageAutostart('disable', mac);
await manageAutostart('disable', mac);
assert.ok(!existsSync(agent));
assert.equal(await manageAutostart('status', mac), false);
// Linux: a systemd user unit under the (fake) home; systemctl is stubbed.
const { systemdUnit } = await import('./platform/linux.mjs');
const unitText = systemdUnit(
  '/opt/My Apps/runtime/node',
  '/opt/My Apps/app/scripts/start.mjs',
  '/h',
);
assert.ok(
  unitText.includes(
    'ExecStart="/opt/My Apps/runtime/node" "/opt/My Apps/app/scripts/start.mjs" start',
  ),
);
assert.ok(
  unitText.includes(
    'ExecStop="/opt/My Apps/runtime/node" "/opt/My Apps/app/scripts/start.mjs" stop',
  ),
);
assert.ok(unitText.includes('WantedBy=default.target') && !unitText.includes('--debug'));
assert.throws(() => systemdUnit('/a%b', '/c', '/h'), /Invalid startup path/);
assert.throws(() => systemdUnit('/a\nb', '/c', '/h'), /Invalid startup path/);
const enabledUnits = new Set();
const lx = {
  platform: 'linux',
  home: path.join(dir, 'linux-home'),
  execPath: process.execPath,
  launcher: path.join(pkg, 'scripts/start.mjs'),
  systemctl: (cmd, ...rest) => {
    const unitName = rest.at(-1);
    if (cmd === 'enable') enabledUnits.add(unitName);
    if (cmd === 'disable') enabledUnits.delete(unitName);
    if (cmd === 'is-enabled') return enabledUnits.has(unitName);
    return true;
  },
};
const unitFile = path.join(lx.home, '.config/systemd/user/sl-monitor.service');
assert.equal(await manageAutostart('status', lx), false);
await manageAutostart('enable', lx);
assert.equal(await manageAutostart('status', lx), true);
assert.ok(readFileSync(unitFile, 'utf8').includes(process.execPath));
assert.equal(await manageAutostart('status', { ...lx, execPath: lx.launcher }), false);
await assert.rejects(manageAutostart('enable', { ...lx, execPath: '/no/such/node' }), /not found/);
await assert.rejects(
  manageAutostart('enable', { ...lx, systemctl: () => false }),
  /systemctl --user enable/,
);
await manageAutostart('disable', lx);
await manageAutostart('disable', lx);
assert.ok(!existsSync(unitFile));
assert.equal(await manageAutostart('status', lx), false);

if (process.platform === 'darwin') {
  const file = path.join(dir, 'agent.plist');
  writeFileSync(file, plist);
  const lint = spawnSync('plutil', ['-lint', file], { encoding: 'utf8' });
  assert.equal(lint.status, 0, lint.stdout + lint.stderr);
}

if (process.platform === 'win32') {
  const file = path.join(dir, 'quoted-paths.ps1');
  writeFileSync(file, '\ufeff' + script);
  const parse =
    '$tokens=$null; $errors=$null; [System.Management.Automation.Language.Parser]::ParseFile($env:SL_TEST_SCRIPT,[ref]$tokens,[ref]$errors) | Out-Null; if ($errors.Count) { $errors | Out-String | Write-Error; exit 1 }';
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(parse, 'utf16le').toString('base64'),
    ],
    { encoding: 'utf8', env: { ...process.env, SL_TEST_SCRIPT: file }, windowsHide: true },
  );
  assert.equal(result.status, 0, result.stderr);
  const wrapper = path.join(dir, 'actual-startup.ps1');
  writeFileSync(
    wrapper,
    '\ufeff' + autostartScript(process.execPath, path.join(pkg, 'scripts/start.mjs')),
  );
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    HOST: '127.0.0.1',
    PORT: '18734',
    DB_PATH: path.join(dir, 'actual.db'),
  };
  try {
    // Logon startup has no terminal pipes. Do not attach capture pipes that
    // detached descendants can keep open on Windows.
    const launched = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', wrapper],
      { stdio: 'ignore', env, windowsHide: true, timeout: 30000 },
    );
    assert.equal(launched.status, 0, String(launched.error ?? 'Hidden startup failed'));
    const health = await (await fetch('http://127.0.0.1:18734/health')).json();
    const state = JSON.parse(readFileSync(path.join(home, '.config/sl-monitor/service.json')));
    assert.equal(health.instance, state.instance);
    assert.equal(health.pid, state.pid);
    assert.ok(
      !readFileSync(path.join(home, '.config/sl-monitor/logs/server.log'), 'utf8').includes(
        'incoming request',
      ),
    );
  } finally {
    const stopped = spawnSync(process.execPath, [path.join(pkg, 'scripts/start.mjs'), 'stop'], {
      encoding: 'utf8',
      env,
      timeout: 15000,
    });
    assert.equal(stopped.status, 0, stopped.stderr);
  }
}
console.log(
  'Autostart lifecycle (Windows + macOS), quoted paths, PowerShell syntax and hidden startup OK; real registration untouched',
);
