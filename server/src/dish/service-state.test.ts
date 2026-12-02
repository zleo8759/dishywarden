// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countActiveAlerts, hasAlert, readServiceState } from './service-state.js';

test('hasAlert is true only for a flag the dish set', () => {
  const s = { alerts: { thermalThrottle: true, motorsStow: false } };
  assert.equal(hasAlert(s, 'thermalThrottle'), true);
  assert.equal(hasAlert(s, 'motorsStow'), false);
  assert.equal(hasAlert(s, 'roaming'), false);
  assert.equal(hasAlert({}, 'roaming'), false);
});

test('countActiveAlerts counts set flags only', () => {
  assert.equal(countActiveAlerts({ alerts: { a: true, b: false, c: true } }), 2);
  assert.equal(countActiveAlerts({}), 0);
});

test('a normal sample has no service limits', () => {
  assert.deepEqual(readServiceState({ classOfService: 'STANDARD', alerts: {} }), {
    classOfService: 'STANDARD',
    disablementCode: undefined,
    restricted: false,
    notActivated: false,
    suspended: false,
    locationViolation: false,
    limited: false,
  });
});

test('restricted is read from class, disablement code or a dish issue', () => {
  assert.equal(readServiceState({ classOfService: 'RESTRICTED' }).restricted, true);
  assert.equal(readServiceState({ disablementCode: 'SERVICE_RESTRICTED' }).restricted, true);
  assert.equal(
    readServiceState({ dishIssues: [{ type: 'OTHER' }, { type: 'SERVICE_RESTRICTION' }] })
      .restricted,
    true,
  );
  assert.equal(readServiceState({ dishIssues: [{ type: 'OTHER' }] }).restricted, false);
});

test('not activated is read from the disablement code or installPending', () => {
  assert.equal(readServiceState({ disablementCode: 'NOT_ACTIVATED' }).notActivated, true);
  assert.equal(readServiceState({ alerts: { installPending: true } }).notActivated, true);
});

test('suspended is read from class or disablement code', () => {
  assert.equal(readServiceState({ classOfService: 'SUSPENDED' }).suspended, true);
  assert.equal(readServiceState({ disablementCode: 'ACCOUNT_SUSPENDED' }).suspended, true);
});

test('limited covers restricted, not activated and suspended, but not location', () => {
  assert.equal(readServiceState({ classOfService: 'RESTRICTED' }).limited, true);
  assert.equal(readServiceState({ disablementCode: 'NOT_ACTIVATED' }).limited, true);
  assert.equal(readServiceState({ classOfService: 'SUSPENDED' }).limited, true);

  for (const flag of [
    'movingFastInHelloMobile',
    'movingFastWhileNotMobile',
    'unexpectedLocation',
  ]) {
    const st = readServiceState({ alerts: { [flag]: true } });
    assert.equal(st.locationViolation, true, flag);
    assert.equal(st.limited, false, flag);
  }
});
