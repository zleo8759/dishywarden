// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'secret-key-'));
process.env.DB_PATH = join(dir, 'test.db');
const { loadSecretKey } = await import('./secret-key.js');
const { closeDb } = await import('../db/connection.js');

after(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

/** An in-memory stand-in for app_config's agent_token_key. */
function store(file: string, legacy: string | null) {
  const state = { legacy, dropped: 0 };
  return {
    state,
    s: {
      file,
      legacy: () => state.legacy,
      dropLegacy: () => {
        state.legacy = null;
        state.dropped++;
      },
    },
  };
}

const LEGACY = 'ab'.repeat(32);

test('a fresh install gets a new random key file, owner-only', () => {
  const file = join(dir, 'fresh.key');
  const { s, state } = store(file, null);
  const key = loadSecretKey(s);
  assert.equal(key.length, 32);
  assert.equal(readFileSync(file, 'utf8').trim(), key.toString('hex'));
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(state.dropped, 0);
  // Read back, not regenerated.
  assert.deepEqual(loadSecretKey(s), key);
});

test('the key an earlier version kept in the database moves to the file', () => {
  const file = join(dir, 'migrated.key');
  const { s, state } = store(file, LEGACY);
  const key = loadSecretKey(s);
  assert.equal(key.toString('hex'), LEGACY, 'same key, so issued tokens still decode');
  assert.equal(readFileSync(file, 'utf8').trim(), LEGACY);
  assert.equal(state.legacy, null, 'removed from the database');
  assert.equal(state.dropped, 1);
});

test('a leftover database copy is dropped once the file exists', () => {
  const file = join(dir, 'leftover.key');
  writeFileSync(file, 'cd'.repeat(32) + '\n');
  const { s, state } = store(file, LEGACY);
  assert.equal(loadSecretKey(s).toString('hex'), 'cd'.repeat(32), 'the file wins');
  assert.equal(state.legacy, null);
});

test('an unwritable location keeps using the database key, untouched', () => {
  // A path under a plain file: no folder can be made there, even as root.
  writeFileSync(join(dir, 'a-file'), '');
  const file = join(dir, 'a-file', 'x.key');
  const { s, state } = store(file, LEGACY);
  assert.equal(loadSecretKey(s).toString('hex'), LEGACY);
  assert.equal(state.legacy, LEGACY, 'kept for the next start to move');
});

test('an unwritable location with nothing to fall back on is an error', () => {
  writeFileSync(join(dir, 'another-file'), '');
  const file = join(dir, 'another-file', 'x.key');
  const { s } = store(file, null);
  assert.throws(() => loadSecretKey(s));
});

test('a missing config folder is created, owner only', () => {
  const file = join(dir, 'fresh', 'conf', 'x.key');
  const { s } = store(file, null);
  const key = loadSecretKey(s);
  assert.equal(key.length, 32);
  assert.equal(readFileSync(file, 'utf8').trim(), key.toString('hex'));
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(dir, 'fresh', 'conf')).mode & 0o777, 0o700);
  }
});

test('a damaged key file is an error, not silently replaced', () => {
  const sub = join(dir, 'bad');
  mkdirSync(sub);
  const file = join(sub, 'bad.key');
  writeFileSync(file, 'not hex\n');
  const { s } = store(file, LEGACY);
  assert.throws(() => loadSecretKey(s), /not a 32-byte hex key/);
});
