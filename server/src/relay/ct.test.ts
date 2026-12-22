// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CT_INTERVAL_MS, CtChecker, ctNames, emptyCtState, type CtState } from './ct.js';

// The certificate-transparency check (remote-access design §6.1): crt.sh is
// replaced by a fake that lists one certificate with our key and one without.

const here = dirname(fileURLToPath(import.meta.url));
const OURS = readFileSync(join(here, 'testdata', 'cert.pem'), 'utf8');
const FOREIGN = readFileSync(join(here, 'testdata', 'foreign-cert.pem'), 'utf8');
const HOST = 'abcdefghijklmnop.relay.test';
const spki = (pem: string) =>
  crypto
    .createHash('sha256')
    .update(new crypto.X509Certificate(pem).publicKey.export({ type: 'spki', format: 'der' }))
    .digest('base64');

function crtsh(lists: Record<string, Array<{ id: number }>>, pems: Record<number, string>) {
  const asked: string[] = [];
  const fetchFn = (async (input: string | URL) => {
    const url = new URL(String(input));
    asked.push(url.search);
    const q = url.searchParams.get('q');
    if (q !== null) return Response.json(lists[q] ?? []);
    const id = Number(url.searchParams.get('d'));
    return pems[id] ? new Response(pems[id]) : new Response('no', { status: 404 });
  }) as typeof fetch;
  return { fetchFn, asked };
}

function checker(fetchFn: typeof fetch, now: () => number) {
  let state: CtState = emptyCtState();
  const found: Array<{ id: number; spkiSha256: string }> = [];
  const c = new CtChecker({
    loadState: () => structuredClone(state),
    saveState: (s) => {
      state = structuredClone(s);
    },
    hostname: () => HOST,
    ownSpkis: () => [spki(OURS)],
    onUnexpected: (f) => found.push(f),
    fetch: fetchFn,
    baseUrl: 'https://crt.example',
    now,
  });
  return { c, found, state: () => state };
}

test('the names checked: our host and the relay wildcard', () => {
  assert.deepEqual(ctNames(HOST), [HOST, '*.relay.test']);
});

test('a certificate with another key is reported once; ours is not', async () => {
  let now = 1_000_000;
  const { fetchFn, asked } = crtsh(
    { [HOST]: [{ id: 1 }, { id: 2 }], '*.relay.test': [{ id: 2 }] },
    { 1: OURS, 2: FOREIGN },
  );
  const { c, found, state } = checker(fetchFn, () => now);
  await c.check();
  assert.deepEqual(
    found.map((f) => f.id),
    [2],
  );
  assert.equal(found[0].spkiSha256, spki(FOREIGN));
  assert.equal(state().unexpected.length, 1);
  assert.deepEqual(state().seen.sort(), [1, 2]);
  assert.ok(asked.some((q) => q.includes('exclude=expired')));
  // Not again within a day...
  await c.check();
  assert.equal(asked.length, 4, '2 lists + 2 downloads');
  // ...and a day later the known ids are not fetched or reported again.
  now += CT_INTERVAL_MS;
  await c.check();
  assert.equal(found.length, 1);
  assert.equal(asked.length, 6, 'only the two lists');
});

test('a failed check is kept and retried within the hour', async () => {
  let now = 1_000_000;
  let fail = true;
  const fetchFn = (async () =>
    fail ? new Response('busy', { status: 502 }) : Response.json([])) as unknown as typeof fetch;
  const { c, state } = checker(fetchFn, () => now);
  await c.check();
  assert.match(state().lastError ?? '', /502/);
  assert.equal(state().lastOkAt, null);
  now += 3_600_000;
  fail = false;
  assert.ok(c.due());
  await c.check();
  assert.equal(state().lastError, null);
  assert.equal(state().lastOkAt, now);
});
