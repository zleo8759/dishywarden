// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkRequestOrigin,
  hostName,
  isAllowedHost,
  isSameOrigin,
  parseAllowedHosts,
} from './request-origin.js';

test('hostName strips the port and brackets', () => {
  assert.equal(hostName('LocalHost:8731'), 'localhost');
  assert.equal(hostName('127.0.0.1'), '127.0.0.1');
  assert.equal(hostName('[::1]:8731'), '::1');
  assert.equal(hostName('[fe80::1]'), 'fe80::1');
  assert.equal(hostName(''), '');
  assert.equal(hostName(undefined), '');
});

test('allowed hosts: localhost, IP literals, the machine name, the extra list', () => {
  assert.ok(isAllowedHost('localhost:8731'));
  assert.ok(isAllowedHost('127.0.0.1:8731'));
  assert.ok(isAllowedHost('192.168.1.20:8731'));
  assert.ok(isAllowedHost('[::1]:8731'));
  assert.ok(isAllowedHost('nas:8731', [], 'NAS'));
  assert.ok(isAllowedHost('nas.local:8731', [], 'nas'));
  assert.ok(isAllowedHost('nas:8731', [], 'nas.local'));
  assert.ok(isAllowedHost('dish.example.org', parseAllowedHosts(' Dish.Example.org , other:80')));
  // A rebinding attack: the attacker's domain resolves to 127.0.0.1.
  assert.equal(isAllowedHost('evil.example:8731', [], 'nas'), false);
  assert.equal(isAllowedHost('localhost.evil.example', [], 'nas'), false);
  assert.equal(isAllowedHost('', [], 'nas'), false);
  assert.equal(isAllowedHost(undefined, [], 'nas'), false);
});

test('same origin: none, own, default ports, and the rest', () => {
  assert.ok(isSameOrigin(undefined, 'localhost:8731'));
  assert.ok(isSameOrigin('http://localhost:8731', 'localhost:8731'));
  assert.ok(isSameOrigin('http://LOCALHOST:8731', 'localhost:8731'));
  assert.ok(isSameOrigin('http://[::1]:8731', '[::1]:8731'));
  assert.ok(isSameOrigin('http://nas', 'nas:80'));
  assert.ok(isSameOrigin('https://dish.example.org', 'dish.example.org'));
  assert.equal(isSameOrigin('https://evil.example', 'localhost:8731'), false);
  assert.equal(isSameOrigin('http://localhost:3000', 'localhost:8731'), false);
  assert.equal(isSameOrigin('http://127.0.0.1:8731', 'localhost:8731'), false);
  assert.equal(isSameOrigin('null', 'localhost:8731'), false);
  assert.equal(isSameOrigin('file://', 'localhost:8731'), false);
  // Behind a proxy that rewrites Host: the public name is listed.
  assert.ok(isSameOrigin('https://dish.example.org', '127.0.0.1:8731', ['dish.example.org']));
});

test('checkRequestOrigin combines the checks', () => {
  assert.deepEqual(checkRequestOrigin({ host: 'localhost:8731' }), { ok: true });
  assert.deepEqual(
    checkRequestOrigin({ host: 'localhost:8731', origin: 'http://localhost:8731' }),
    { ok: true },
  );
  assert.equal(checkRequestOrigin({ host: 'evil.example:8731' }).error, 'auth.badHost');
  assert.equal(
    checkRequestOrigin({ host: 'localhost:8731', origin: 'https://evil.example' }).error,
    'auth.crossOrigin',
  );
  assert.equal(
    checkRequestOrigin({ host: 'localhost:8731', fetchSite: 'cross-site' }).error,
    'auth.crossOrigin',
  );
  assert.deepEqual(checkRequestOrigin({ host: 'localhost:8731', fetchSite: 'same-origin' }), {
    ok: true,
  });
});
