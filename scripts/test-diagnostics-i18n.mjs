// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(
  new URL('../web/assets/js/pages/diagnostics.js', import.meta.url),
  'utf8',
);
const i18n = readFileSync(new URL('../web/assets/js/core/i18n.js', import.meta.url), 'utf8');
assert.ok(source.includes("name: t('minutes')"));
assert.ok(source.includes('toLocaleDateString(SL.lang || undefined)'));
assert.match(i18n, /total_outage: '总中断',[\s\S]{0,80}minutes: '分钟'/);
assert.match(i18n, /total_outage: 'Total outages',[\s\S]{0,80}minutes: 'min'/);
console.log('Diagnostics chart labels and date formatting follow the active locale');
