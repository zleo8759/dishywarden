// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { classifyInstall, compareVersions, npmEnv, updatePackage } from './index.js';

test('compareVersions orders releases numerically', () => {
  assert.ok(compareVersions('0.7.1', '0.7.0') > 0);
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0);
  assert.ok(compareVersions('1.0.0', '0.99.99') > 0);
  assert.equal(compareVersions('0.7.0', '0.7.0'), 0);
  assert.ok(compareVersions('0.6.6', '0.7.0') < 0);
  assert.ok(compareVersions('1.2', '1.2.1') < 0);
  // A pre-release of the same number is not newer.
  assert.equal(compareVersions('0.7.0-beta.1', '0.7.0'), 0);
});

test('classifyInstall tells the three kinds of install apart', () => {
  const has = (files: string[]) => (p: string) => files.includes(p);
  const portable = path.join('/opt', 'dw', 'app');
  assert.equal(
    classifyInstall(
      portable,
      'dishywarden',
      null,
      has([path.join('/opt', 'dw', 'runtime', 'node')]),
    ),
    'portable',
  );
  // A folder that merely is called app is not a portable install.
  assert.equal(classifyInstall(portable, 'dishywarden', null, has([])), 'manual');
  const globalRoot = path.join('/usr', 'lib', 'node_modules');
  assert.equal(
    classifyInstall(path.join(globalRoot, 'dishywarden'), 'dishywarden', globalRoot, has([])),
    'npm',
  );
  // A local install in some project, a source checkout, no npm at all.
  assert.equal(
    classifyInstall(
      path.join('/srv', 'x', 'node_modules', 'dishywarden'),
      'dishywarden',
      globalRoot,
      has([]),
    ),
    'manual',
  );
  assert.equal(classifyInstall('/opt/dishywarden', 'dishywarden', globalRoot, has([])), 'manual');
  // npm could not be asked: a package in a node_modules folder without a
  // project beside it is the global one; with a project's package.json, local.
  assert.equal(
    classifyInstall(path.join(globalRoot, 'dishywarden'), 'dishywarden', null, has([])),
    'npm',
  );
  const local = path.join('/srv', 'x', 'node_modules', 'dishywarden');
  assert.equal(
    classifyInstall(local, 'dishywarden', null, has([path.join('/srv', 'x', 'package.json')])),
    'manual',
  );
  assert.equal(classifyInstall('/opt/dishywarden', 'dishywarden', null, has([])), 'manual');
});

test('an install under the former package name is updated to dishywarden', () => {
  assert.equal(updatePackage('sl-monitor'), 'dishywarden');
  assert.equal(updatePackage('dishywarden'), 'dishywarden');
  assert.equal(updatePackage('a-fork'), 'a-fork');
});

test('npmEnv puts the folder of the running node first on PATH', () => {
  const nodeDir = path.dirname(process.execPath);
  assert.equal(npmEnv({ PATH: '/x' }).PATH, nodeDir + path.delimiter + '/x');
  // Windows names the variable "Path"; it must not end up with two of them.
  const win = npmEnv({ Path: 'C:\\x' });
  assert.deepEqual(Object.keys(win), ['Path']);
  assert.equal(npmEnv({}).PATH, nodeDir);
});
