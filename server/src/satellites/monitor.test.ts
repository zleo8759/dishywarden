// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A throwaway database: set before the DB modules load and read the path.
const dir = mkdtempSync(join(tmpdir(), 'sl-satswitch-'));
process.env.DB_PATH = join(dir, 'test.db');

const { runWithDevice } = await import('../config/device-context.js');
const { insertSatSwitch, querySatSwitches } = await import('../db/dao.js');
const { closeDb } = await import('../db/connection.js');
const { isConfirmed } = await import('./monitor.js');

after(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

test('a switch counts as confirmed only on a latency spike SNR does not contradict', () => {
  assert.equal(
    isConfirmed(true, () => null),
    true,
  );
  assert.equal(
    isConfirmed(true, () => true),
    true,
  );
  assert.equal(
    isConfirmed(true, () => false),
    false,
  );
  assert.equal(
    isConfirmed(false, () => true),
    false,
  );
  // No latency data yet: stored as predicted, upgraded later if it confirms.
  assert.equal(
    isConfirmed(null, () => true),
    false,
  );
  // SNR is not read unless latency agrees.
  let read = false;
  isConfirmed(false, () => {
    read = true;
    return true;
  });
  assert.equal(read, false);
});

test('predicted switches are stored, upgraded once confirmed, never downgraded', () => {
  runWithDevice('g1', () => {
    const base = 1_800_000_000_000;
    assert.equal(insertSatSwitch({ ts: base, norad_id: '1', name: 'A', confirmed: 0 }), true);
    // The same prediction in the next overlapping run: nothing changes.
    assert.equal(insertSatSwitch({ ts: base, norad_id: '1', name: 'A', confirmed: 0 }), false);
    // A later run confirms it.
    assert.equal(insertSatSwitch({ ts: base, norad_id: '1', name: 'A', confirmed: 1 }), true);
    // And a run that no longer sees the spike does not take it back.
    assert.equal(insertSatSwitch({ ts: base, norad_id: '1', name: 'A', confirmed: 0 }), false);
    assert.equal(insertSatSwitch({ ts: base, norad_id: '1', name: 'A', confirmed: 1 }), false);
    // Omitted means confirmed, as rows written before the flag existed.
    insertSatSwitch({ ts: base + 15_000, norad_id: '2', name: null });
    insertSatSwitch({ ts: base + 30_000, norad_id: '3', name: 'C', confirmed: 0 });

    const rows = querySatSwitches(base - 1, base + 60_000);
    assert.deepEqual(
      rows.map((r) => [r.ts - base, r.norad_id, r.confirmed]),
      [
        [0, '1', 1],
        [15_000, '2', 1],
        [30_000, '3', 0],
      ],
    );
  });
  // Another device's switches are its own.
  runWithDevice('g2', () => {
    assert.deepEqual(querySatSwitches(0, Number.MAX_SAFE_INTEGER), []);
  });
});
