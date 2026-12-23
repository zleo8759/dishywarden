// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// The transition package from the former npm name `sl-monitor` to `dishywarden`:
//
//   npm run pack && npm run pack:transition     -> dist-pack/sl-monitor-<version>/
//   cd dist-pack/sl-monitor-<version> && npm publish --ignore-scripts
//
// Installed copies up to 0.10.1 look for updates under `sl-monitor`. They
// install this package like any update; it is the present program under the old
// name, and looks for its own updates under `dishywarden` (updatePackage in
// server/src/update/index.ts), so its next update completes the move.
//
// The updater of a portable 0.9.0 – 0.10.1 accepts only a package with exactly
// the dependencies it has. So this one declares those (checked below), without
// undici, which the program can do without (server/src/collector/heartbeat.ts).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Above the last sl-monitor (0.10.1), below the first dishywarden it moves to (0.11.0).
const VERSION = '0.10.2';
const PREVIOUS = '0.10.1';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const { version } = read(path.join(root, 'package.json'));
const stage = path.join(root, 'dist-pack', `dishywarden-${version}`);
const out = path.join(root, 'dist-pack', `sl-monitor-${VERSION}`);
const fail = (m) => {
  console.error(m);
  process.exit(1);
};
if (!fs.existsSync(path.join(stage, 'package.json'))) fail(`No ${stage}: run npm run pack first.`);

const pkg = read(path.join(stage, 'package.json'));
pkg.name = 'sl-monitor';
pkg.version = VERSION;
pkg.description = 'Renamed to dishywarden: this version moves an installed sl-monitor there';
pkg.bin = { 'sl-monitor': 'scripts/start.mjs' };
delete pkg.dependencies.undici;
delete pkg.optionalDependencies;

const registry = (process.env.UPDATE_REGISTRY || 'https://registry.npmjs.org').replace(/\/+$/, '');
const res = await fetch(`${registry}/sl-monitor/${PREVIOUS}`);
if (!res.ok) fail(`Could not read sl-monitor@${PREVIOUS} from ${registry}: HTTP ${res.status}`);
const sorted = (o) => JSON.stringify(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
const before = (await res.json()).dependencies;
if (sorted(before) !== sorted(pkg.dependencies)) {
  fail(
    `Portable installs would refuse this package: its dependencies differ from sl-monitor@${PREVIOUS}.\n` +
      `  ${sorted(before)}\n  ${sorted(pkg.dependencies)}`,
  );
}

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(stage, out, { recursive: true });
fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
fs.writeFileSync(
  path.join(out, 'README.md'),
  [
    '# sl-monitor is now dishywarden',
    '',
    'Install [`dishywarden`](https://www.npmjs.com/package/dishywarden) instead:',
    '',
    '```bash',
    'npm install -g dishywarden --ignore-scripts',
    '```',
    '',
    'This version only moves installed copies of `sl-monitor` to `dishywarden`, with their',
    'settings and data. With automatic updates on it does so by itself within minutes;',
    'otherwise use "Upgrade and restart now" in the settings. The command is then',
    '`dishywarden` instead of `sl-monitor`.',
    '',
  ].join('\n'),
);
console.log(`staged: ${out}`);
