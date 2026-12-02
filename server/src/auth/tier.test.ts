// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appConfig } from '../config/index.js';
import { currentTier, requireTier, unlockExpert } from './tier.js';

const req = (token?: string | string[]) => ({
  headers: token === undefined ? {} : { 'x-tier-token': token },
});

test('a request without a token is the normal tier', () => {
  assert.equal(currentTier(req()), 'normal');
  assert.equal(currentTier(req('not-a-real-token')), 'normal');
});

test('a wrong password does not unlock', () => {
  const r = unlockExpert(appConfig.tiers.expertPassword + 'x');
  assert.deepEqual(r, { ok: false });
});

test('the right password mints an expert token', () => {
  const r = unlockExpert(appConfig.tiers.expertPassword);
  assert.equal(r.ok, true);
  assert.match(r.token ?? '', /^[0-9a-f]{48}$/);
  assert.equal(currentTier(req(r.token)), 'expert');
  assert.equal(currentTier(req([r.token as string, 'ignored'])), 'expert');
});

test('each unlock mints a distinct token', () => {
  const a = unlockExpert(appConfig.tiers.expertPassword);
  const b = unlockExpert(appConfig.tiers.expertPassword);
  assert.notEqual(a.token, b.token);
});

test('requireTier passes only a matching tier', () => {
  const guard = requireTier('expert');
  const run = (r: ReturnType<typeof req>) => {
    let result: Error | undefined | null = null;
    guard(r, {}, (err?: Error) => (result = err));
    return result as Error | undefined | null;
  };
  assert.ok(run(req()) instanceof Error);
  const { token } = unlockExpert(appConfig.tiers.expertPassword);
  assert.equal(run(req(token)), undefined);
});
