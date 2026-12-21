// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hashSecret,
  looksLikeRecoveryCode,
  newRecoveryCode,
  normalizeRecoveryCode,
  verifySecret,
} from './password.js';

const FAST = { N: 2 ** 10, r: 8, p: 1 };

test('scrypt hash: format, verify, wrong secret', async () => {
  const h = await hashSecret('correct horse battery', FAST);
  assert.match(h, /^scrypt\$1024\$8\$1\$[\w-]+\$[\w-]+$/);
  assert.ok(await verifySecret('correct horse battery', h));
  assert.equal(await verifySecret('correct horse batterz', h), false);
  // A random salt: the same secret never hashes the same twice.
  assert.notEqual(await hashSecret('correct horse battery', FAST), h);
});

test('the default cost is the design value and still verifies', async () => {
  const h = await hashSecret('another password!');
  assert.ok(h.startsWith('scrypt$32768$8$1$'));
  assert.ok(await verifySecret('another password!', h));
});

test('verifySecret is false for malformed hashes, never throws', async () => {
  for (const bad of ['', 'plain', 'scrypt$1$8$1$x$y', 'bcrypt$1$2$3$4$5', 'scrypt$a$b$c$d$e']) {
    assert.equal(await verifySecret('x', bad), false, bad);
  }
});

test('Unicode passwords compare in NFKC form', async () => {
  const h = await hashSecret('caf\u00e9-password', FAST);
  assert.ok(await verifySecret('cafe\u0301-password', h));
});

test('recovery codes', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 50; i++) {
    const c = newRecoveryCode();
    assert.match(c, /^[a-z2-9]{5}-[a-z2-9]{5}$/);
    assert.doesNotMatch(c, /[ilo01]/);
    seen.add(c);
  }
  assert.equal(seen.size, 50);
  assert.equal(normalizeRecoveryCode(' ABCDE-fghjk '), 'abcdefghjk');
  assert.ok(looksLikeRecoveryCode('abcde-fghjk'));
  assert.ok(looksLikeRecoveryCode('ABCDEFGHJK'));
  assert.equal(looksLikeRecoveryCode('123456'), false);
});
