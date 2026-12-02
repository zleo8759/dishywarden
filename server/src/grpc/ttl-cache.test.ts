// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withVersionedTtlCache } from './ttl-cache.js';

test('serves the cached value until the TTL expires', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  let calls = 0;
  const get = withVersionedTtlCache(
    async () => ++calls,
    1000,
    () => 1,
  );
  assert.equal(await get(), 1);
  t.mock.timers.setTime(999);
  assert.equal(await get(), 1);
  t.mock.timers.setTime(1000);
  assert.equal(await get(), 2);
  assert.equal(calls, 2);
});

test('concurrent callers share one in-flight load', async () => {
  let calls = 0;
  let release!: (v: string) => void;
  const get = withVersionedTtlCache(
    () => {
      calls++;
      return new Promise<string>((resolve) => (release = resolve));
    },
    1000,
    () => 1,
  );
  const a = get();
  const b = get();
  await Promise.resolve();
  release('v');
  assert.deepEqual(await Promise.all([a, b]), ['v', 'v']);
  assert.equal(calls, 1);
});

test('a failed refresh serves the stale value', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  let fail = false;
  const get = withVersionedTtlCache(
    async () => {
      if (fail) throw new Error('link down');
      return 'fresh';
    },
    1000,
    () => 1,
  );
  assert.equal(await get(), 'fresh');
  fail = true;
  t.mock.timers.setTime(5000);
  assert.equal(await get(), 'fresh');
});

test('a failed first load rejects, and the next call retries', async () => {
  let fail = true;
  const get = withVersionedTtlCache(
    async () => {
      if (fail) throw new Error('link down');
      return 'ok';
    },
    1000,
    () => 1,
  );
  await assert.rejects(get(), /link down/);
  fail = false;
  assert.equal(await get(), 'ok');
});

test('a version change drops the cache immediately', async () => {
  let version = 1;
  let calls = 0;
  const get = withVersionedTtlCache(
    async () => `group${version}#${++calls}`,
    60_000,
    () => version,
  );
  assert.equal(await get(), 'group1#1');
  assert.equal(await get(), 'group1#1');
  version = 2;
  assert.equal(await get(), 'group2#2');
});

test('a version change does not serve the previous group as stale', async () => {
  let version = 1;
  const get = withVersionedTtlCache(
    async () => {
      if (version === 2) throw new Error('new group unreachable');
      return 'old group data';
    },
    60_000,
    () => version,
  );
  assert.equal(await get(), 'old group data');
  version = 2;
  await assert.rejects(get(), /new group unreachable/);
});

test('invalidate forces a reload inside the TTL', async () => {
  let calls = 0;
  const get = withVersionedTtlCache(
    async () => ++calls,
    60_000,
    () => 1,
  );
  assert.equal(await get(), 1);
  get.invalidate();
  assert.equal(await get(), 2);
});
