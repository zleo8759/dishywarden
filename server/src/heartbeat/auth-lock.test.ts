// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AUTH_RETRY_MS, AuthLocks, isAuthRejection } from './auth-lock.js';

describe('heartbeat auth locks', () => {
  it('recognises only the secret mismatch as an auth rejection', () => {
    assert.equal(isAuthRejection({ status: 401, error: 'device authentication failed' }), true);
    // Clock skew is a different problem with a different fix.
    assert.equal(isAuthRejection({ status: 401, error: 'timestamp out of range' }), false);
    assert.equal(isAuthRejection({ status: 403, error: 'device authentication failed' }), false);
    assert.equal(isAuthRejection({ status: null, error: 'fetch failed' }), false);
  });

  it('waits AUTH_RETRY_MS after a refusal, keeping the first refusal time', () => {
    const l = new AuthLocks();
    assert.equal(l.blocked('a', 0), false);
    l.reject('a', 1_000);
    assert.equal(l.blocked('a', 1_000 + AUTH_RETRY_MS - 1), true);
    assert.equal(l.blocked('a', 1_000 + AUTH_RETRY_MS), false);
    assert.equal(l.blocked('b', 1_000), false);
    l.reject('a', 1_000 + AUTH_RETRY_MS);
    assert.deepEqual(l.info(['b', 'a']), {
      deviceId: 'a',
      since: 1_000,
      retryAt: 1_000 + 2 * AUTH_RETRY_MS,
    });
  });

  it('an accepted ID is unlocked; retryNow lets every ID through once', () => {
    const l = new AuthLocks();
    l.reject('a', 5);
    l.reject('b', 5);
    l.accept('a');
    assert.equal(l.info(['a']), null);
    l.retryNow(6);
    assert.equal(l.blocked('b', 6), false);
    assert.equal(l.blocked('b', 7), false);
    // Still shown until the server accepts it.
    assert.equal(l.info(['b'])?.since, 5);
    l.clear();
    assert.equal(l.info(['b']), null);
  });
});
