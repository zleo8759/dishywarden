// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseSqliteBinding } from './native.js';

const fromPlatform = { binding: '/p/native/better-sqlite3.node', version: '13.0.3' };

test('the platform package binary is used when it matches the installed better-sqlite3', () => {
  assert.equal(chooseSqliteBinding(fromPlatform, '13.0.3', true), fromPlatform.binding);
  assert.equal(chooseSqliteBinding(fromPlatform, '13.0.3', false), fromPlatform.binding);
});

test('a binary from another better-sqlite3 version gives way to the bundled prebuild', () => {
  assert.equal(chooseSqliteBinding(fromPlatform, '13.1.0', true), undefined);
});

test('a version mismatch with no bundled prebuild names the package to update', () => {
  assert.throws(
    () => chooseSqliteBinding(fromPlatform, '13.1.0', false),
    /better-sqlite3 13\.0\.3.*uses better-sqlite3 13\.1\.0.*Update the platform package/,
  );
});

test('without a platform package better-sqlite3 loads its own binary', () => {
  assert.equal(chooseSqliteBinding(null, '13.0.3', true), undefined);
  assert.equal(chooseSqliteBinding(undefined, '13.0.3', false), undefined);
});
