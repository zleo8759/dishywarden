// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REMOTE_REPORTED, agentErrorText, pickRemoteGroup } from './agent-providers.js';

const groups = [
  { id: 'a', name: 'Home', method: 'grpc' },
  { id: 'b', name: 'Cabin', method: 'ssh' },
  { id: 'c', name: 'Relay', method: 'agent' },
  { id: 'd', name: 'Old' }, // a listing without a method
];

test('the remote group is found by name and must use the grpc method', () => {
  assert.equal(pickRemoteGroup(groups, 'Home', 'h:1').id, 'a');

  assert.throws(
    () => pickRemoteGroup(groups, 'Cabin', '10.0.0.5:8731'),
    /remote group "Cabin" on 10\.0\.0\.5:8731 uses the ssh method; agent mode requires the grpc method/,
  );
  assert.throws(() => pickRemoteGroup(groups, 'Relay', 'h:1'), /uses the agent method/);
  // Unknown is not grpc: refused rather than assumed.
  assert.throws(() => pickRemoteGroup(groups, 'Old', 'h:1'), /uses the unknown method/);
});

test('a name with no remote group is reported as such', () => {
  assert.throws(() => pickRemoteGroup(groups, 'Nope', 'h:1'), /no device group named "Nope"/);
  assert.throws(() => pickRemoteGroup(undefined, 'Home', 'h:1'), /no device group named "Home"/);
  // Names match exactly.
  assert.throws(() => pickRemoteGroup(groups, 'home', 'h:1'), /no device group named/);
});

test('an error from the remote instance keeps the reason it gave', () => {
  const reason = '[grpc] 192.168.100.1:9200 unreachable: connection refused (ECONNREFUSED)';
  const text = agentErrorText({ error: 'group.configInvalid', errorParams: { reason } });
  assert.equal(text, `group.configInvalid: ${reason} (${REMOTE_REPORTED})`);

  // No reason: the key, with any other parameters; never "undefined".
  assert.equal(agentErrorText({ error: 'group.notFound' }), 'group.notFound');
  assert.equal(
    agentErrorText({ error: 'validation.probeLimit', errorParams: { max: 50 } }),
    'validation.probeLimit {"max":50}',
  );
  assert.equal(agentErrorText({ error: 'x', errorParams: { reason: '  ' } }), 'x {"reason":"  "}');
  assert.equal(agentErrorText({ error: 'x', errorParams: { reason: 42 } }), 'x {"reason":42}');
  assert.ok(!agentErrorText({ error: 'group.notFound' }).includes(REMOTE_REPORTED));
});
