// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, cpSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
mkdirSync(path.join(root, '.package-smoke'), { recursive: true });
const fixture = mkdtempSync(path.join(root, '.package-smoke', 'version-'));
mkdirSync(path.join(fixture, 'server/dist'), { recursive: true });
writeFileSync(
  path.join(fixture, 'package.json'),
  JSON.stringify({ type: 'module', version: '9.8.7' }),
);
writeFileSync(path.join(fixture, 'server/package.json'), JSON.stringify({ version: '0.0.1' }));
cpSync(path.join(root, 'server/dist/version.js'), path.join(fixture, 'server/dist/version.js'));
process.env.npm_package_version = '1.2.3';
const { appVersion } = await import(
  pathToFileURL(path.join(fixture, 'server/dist/version.js')).href
);
assert.equal(
  appVersion,
  '9.8.7',
  'use installed package version, not npm environment or workspace version',
);
console.log('Version follows installed package.json regardless of npm environment');
