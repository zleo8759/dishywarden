// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  extractPem,
  getServerKey,
  matchesPinnedKey,
  open,
  packagedKeyPem,
  seal,
  serverKeySource,
  setFetchedServerKey,
} from './crypto.js';

const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = (key: crypto.KeyObject) => key.export({ type: 'spki', format: 'pem' }).toString();

test('seal and open round-trip a JSON body', () => {
  const body = { device_code: 'abc', timestamp: 1_800_000_000, status: 'ok' };
  const sealed = seal(body, pair.publicKey);
  assert.deepEqual(open(sealed, pair.privateKey), body);
  assert.equal(Buffer.from(sealed.nonce, 'base64').length, 12);
  assert.equal(Buffer.from(sealed.encrypted_key, 'base64').length, 256);
});

test('every envelope uses a fresh key and nonce', () => {
  const a = seal({ x: 1 }, pair.publicKey);
  const b = seal({ x: 1 }, pair.publicKey);
  assert.notEqual(a.nonce, b.nonce);
  assert.notEqual(a.encrypted_data, b.encrypted_data);
});

test('the plaintext does not appear in the envelope', () => {
  const sealed = seal({ email_address: 'someone@example.com' }, pair.publicKey);
  const raw = Buffer.from(sealed.encrypted_data, 'base64').toString('latin1');
  assert.equal(raw.includes('someone@example.com'), false);
});

test('a tampered payload fails authentication', () => {
  const sealed = seal({ x: 1 }, pair.publicKey);
  const data = Buffer.from(sealed.encrypted_data, 'base64');
  data[0] ^= 0xff;
  assert.throws(() =>
    open({ ...sealed, encrypted_data: data.toString('base64') }, pair.privateKey),
  );
});

test('the wrong private key cannot open an envelope', () => {
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  assert.throws(() => open(seal({ x: 1 }, pair.publicKey), other.privateKey));
});

test('getServerKey reads HEARTBEAT_PUBKEY, including one-line PEM with literal \\n', (t) => {
  const saved = process.env.HEARTBEAT_PUBKEY;
  t.after(() => {
    if (saved === undefined) delete process.env.HEARTBEAT_PUBKEY;
    else process.env.HEARTBEAT_PUBKEY = saved;
  });

  delete process.env.HEARTBEAT_PUBKEY;
  assert.equal(getServerKey(), null);

  process.env.HEARTBEAT_PUBKEY = pem(pair.publicKey).trim().replace(/\n/g, '\\n');
  const key = getServerKey();
  assert.ok(key);
  assert.deepEqual(open(seal({ ok: true }, key), pair.privateKey), { ok: true });
});

test('getServerKey rejects short RSA keys and non-RSA keys', (t) => {
  const saved = process.env.HEARTBEAT_PUBKEY;
  t.after(() => {
    if (saved === undefined) delete process.env.HEARTBEAT_PUBKEY;
    else process.env.HEARTBEAT_PUBKEY = saved;
  });

  process.env.HEARTBEAT_PUBKEY = pem(
    crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey,
  );
  assert.throws(() => getServerKey(), /RSA >= 2048/);

  process.env.HEARTBEAT_PUBKEY = pem(crypto.generateKeyPairSync('ed25519').publicKey);
  assert.throws(() => getServerKey(), /RSA >= 2048/);
});

test('extractPem accepts PEM text and JSON wrappers', () => {
  const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = (publicKey.export({ type: 'spki', format: 'pem' }) as string).trim();
  assert.equal(extractPem(pem + '\n'), pem);
  assert.equal(extractPem(JSON.stringify({ public_key: pem })), pem);
  assert.equal(extractPem(JSON.stringify({ data: { publicKey: pem } })), pem);
  assert.equal(extractPem(JSON.stringify({ key: pem.replace(/\n/g, '\\n') })), pem);
  assert.equal(extractPem('<html>Cannot GET</html>'), null);
  assert.equal(extractPem('{"ok":true}'), null);
});

test('a fetched key is used only when none is pinned, and must be RSA >= 2048', (t) => {
  const saved = process.env.HEARTBEAT_PUBKEY;
  delete process.env.HEARTBEAT_PUBKEY;
  t.after(() => {
    setFetchedServerKey('');
    if (saved !== undefined) process.env.HEARTBEAT_PUBKEY = saved;
  });
  const pemOf = (bits: number) =>
    crypto
      .generateKeyPairSync('rsa', { modulusLength: bits })
      .publicKey.export({ type: 'spki', format: 'pem' }) as string;
  assert.equal(getServerKey(), null);
  assert.throws(() => setFetchedServerKey(pemOf(1024)));
  assert.equal(serverKeySource(), null);
  setFetchedServerKey(pemOf(2048));
  assert.equal(serverKeySource(), 'fetched');
  assert.ok(getServerKey());
  process.env.HEARTBEAT_PUBKEY = pemOf(2048);
  assert.equal(serverKeySource(), 'env');
  // The pinned key wins, and a published key is compared against it as a key.
  const pinnedPemText = process.env.HEARTBEAT_PUBKEY as string;
  assert.equal(matchesPinnedKey(pinnedPemText), true);
  assert.equal(matchesPinnedKey(pemOf(2048)), false);
  delete process.env.HEARTBEAT_PUBKEY;
});

test('packagedKeyPem reads the key file of the package, or nothing', () => {
  assert.equal(packagedKeyPem('/nonexistent/cloud-public-key.pem'), '');
  assert.equal(matchesPinnedKey('x'), false); // nothing pinned: nothing to match
});
