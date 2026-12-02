// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Print the exact set of USED keys missing from the partial locales, with the
// en value for each — the canonical list to translate into es/fr/de/pt/ja/ko.
// Per-locale key sets + en values are read from web/assets/js/core/locales/<code>.json.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const LOCALES = path.join(WEB, 'assets', 'js', 'core', 'locales');
const codes = ['zh', 'zh-TW', 'en', 'es', 'fr', 'de', 'pt', 'ja', 'ko'];

// --- load each locale JSON (keys + values); en is the source of truth for meaning ---
const localeKeys = {};
const localeObj = {};
for (const code of codes) {
  try {
    localeObj[code] = JSON.parse(fs.readFileSync(path.join(LOCALES, `${code}.json`), 'utf8'));
  } catch {
    localeObj[code] = {};
  }
  localeKeys[code] = new Set(Object.keys(localeObj[code]));
}
const enVal = localeObj.en; // en value lookup
const enOrder = Object.keys(localeObj.en); // preserve JSON file order

// used keys (re-scan consumers)
const usedKeys = new Set();
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'vendor' && e.name !== 'node_modules') walk(p);
    } else if (
      e.isFile() &&
      (p.endsWith('.html') || p.endsWith('.js')) &&
      !p.endsWith('core/i18n.js')
    ) {
      const txt = fs.readFileSync(p, 'utf8');
      txt.split('\n').forEach((line) => {
        let mm;
        const a = /data-i18n=["']([^"']+)["']/g;
        while ((mm = a.exec(line))) usedKeys.add(mm[1]);
        const b = /data-title-key=["']([^"']+)["']/g;
        while ((mm = b.exec(line))) usedKeys.add(mm[1]);
        const c = /\bt\(["']([^"']+)["']\)/g;
        while ((mm = c.exec(line))) usedKeys.add(mm[1]);
      });
    }
  }
}
walk(WEB);

// Partial locales — everything except the full source sets (zh, zh-TW, en).
const PARTIALS = ['es', 'fr', 'de', 'pt', 'ja', 'ko'];

// For each USED key, which partials it's still missing from. A key only counts
// as "missing" if it's absent from at least one partial — so a key present in
// all six (or only ever used by the full sets) is not reported.
const missing = enOrder
  .filter((k) => usedKeys.has(k))
  .map((k) => ({
    key: k,
    value: enVal[k] || '',
    absent: PARTIALS.filter((c) => !localeKeys[c].has(k)),
  }))
  .filter((r) => r.absent.length);

console.log(`Missing USED keys in partials: ${missing.length}\n`);
for (const r of missing) {
  console.log(`${r.key}\t[${r.absent.join(',')}]\t${r.value}`);
}
