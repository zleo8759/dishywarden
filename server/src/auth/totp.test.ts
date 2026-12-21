// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  base32Decode,
  base32Encode,
  hotp,
  newTotpSecret,
  otpauthUri,
  totpAt,
  totpStep,
  verifyTotp,
} from './totp.js';

// RFC 6238 appendix B, SHA-1 column (8 digits).
const RFC_SECRET = Buffer.from('12345678901234567890', 'ascii');
const RFC_VECTORS: Array<[number, string]> = [
  [59, '94287082'],
  [1111111109, '07081804'],
  [1111111111, '14050471'],
  [1234567890, '89005924'],
  [2000000000, '69279037'],
  [20000000000, '65353130'],
];

test('RFC 6238 test vectors (SHA-1)', () => {
  for (const [t, code] of RFC_VECTORS) {
    assert.equal(hotp(RFC_SECRET, totpStep(t * 1000), 8), code, `T=${t}`);
  }
  // Google Authenticator shows the last 6 digits of the same value.
  assert.equal(totpAt(RFC_SECRET, 59_000), '287082');
});

test('base32 round trip and RFC 4648 alphabet', () => {
  assert.equal(base32Encode(Buffer.from('foobar')), 'MZXW6YTBOI');
  assert.equal(base32Decode('mzxw6ytboi').toString(), 'foobar');
  assert.equal(base32Decode('MZXW 6YTB OI==').toString(), 'foobar');
  assert.throws(() => base32Decode('MZXW1'));
  const s = newTotpSecret();
  assert.match(s, /^[A-Z2-7]{32}$/);
  assert.equal(base32Decode(s).length, 20);
});

test('verifyTotp accepts ±1 step and returns the matching step', () => {
  const now = 1_700_000_015_000;
  const step = totpStep(now);
  assert.equal(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, now), now, null), step);
  assert.equal(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, now - 30_000), now, null), step - 1);
  assert.equal(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, now + 30_000), now, null), step + 1);
  assert.equal(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, now - 60_000), now, null), null);
  assert.equal(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, now + 60_000), now, null), null);
});

test('verifyTotp refuses a replayed or older step', () => {
  const now = 1_700_000_015_000;
  const step = totpStep(now);
  const code = totpAt(RFC_SECRET, now);
  assert.equal(verifyTotp(RFC_SECRET, code, now, step), null);
  assert.equal(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, now - 30_000), now, step - 1), null);
  assert.equal(verifyTotp(RFC_SECRET, code, now, step - 1), step);
});

test('verifyTotp rejects malformed codes', () => {
  const now = 1_700_000_015_000;
  for (const bad of ['', '12345', '1234567', 'abcdef', '12 34 5']) {
    assert.equal(verifyTotp(RFC_SECRET, bad, now, null), null, bad);
  }
  // Spaces inside a real code are ignored ("123 456" as some apps show it).
  const code = totpAt(RFC_SECRET, now);
  assert.equal(
    verifyTotp(RFC_SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, now, null),
    totpStep(now),
  );
});

test('otpauth URI for Google Authenticator', () => {
  const uri = otpauthUri('admin', 'JBSWY3DPEHPK3PXP');
  assert.ok(uri.startsWith('otpauth://totp/DishyWarden%3Aadmin?'));
  const q = new URL(uri).searchParams;
  assert.equal(q.get('secret'), 'JBSWY3DPEHPK3PXP');
  assert.equal(q.get('issuer'), 'DishyWarden');
  assert.equal(q.get('digits'), '6');
  assert.equal(q.get('period'), '30');
});
