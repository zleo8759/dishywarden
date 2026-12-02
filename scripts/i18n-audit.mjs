// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Audit i18n coverage: collect every key USED on the pages (t('k') calls +
// data-i18n/data-title-key attributes) and check which of the 9 locales natively
// define it. Missing keys fall back to en at runtime (functional, not localized).
// Per-locale key sets are read from web/assets/js/core/locales/<code>.json.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const LOCALES = path.join(WEB, 'assets', 'js', 'core', 'locales');

// --- parse per-locale key sets from the JSON locale files ---
const codes = ['zh', 'zh-TW', 'en', 'es', 'fr', 'de', 'pt', 'ja', 'ko'];
const localeKeys = {};
for (const code of codes) {
  try {
    localeKeys[code] = new Set(
      Object.keys(JSON.parse(fs.readFileSync(path.join(LOCALES, `${code}.json`), 'utf8'))),
    );
  } catch {
    localeKeys[code] = new Set();
  }
}

// --- walk web/ for *.html and *.js (skip vendor/, node_modules/, i18n.js) ---
const usedKeys = new Set(); // key -> set of usages
const keyUsage = {}; // key -> [file:line, ...]
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'vendor' || e.name === 'node_modules') continue;
      walk(p);
    } else if (e.isFile() && (p.endsWith('.html') || p.endsWith('.js'))) {
      if (p.endsWith('core/i18n.js')) continue; // the definitions, not a consumer
      scanFile(p);
    }
  }
}
function scanFile(p) {
  const txt = fs.readFileSync(p, 'utf8');
  const lines = txt.split('\n');
  const push = (k, lineNo) => {
    if (!keyUsage[k]) keyUsage[k] = [];
    keyUsage[k].push(`${p.replace(/\\/g, '/')}:${lineNo}`);
    usedKeys.add(k);
  };
  lines.forEach((line, i) => {
    // data-i18n="key"  /  data-i18n='key'
    let m;
    const di = /data-i18n=["']([^"']+)["']/g;
    while ((m = di.exec(line))) push(m[1], i + 1);
    const dt = /data-title-key=["']([^"']+)["']/g;
    while ((m = dt.exec(line))) push(m[1], i + 1);
    // t('key') / t("key")
    const tk = /\bt\(["']([^"']+)["']\)/g;
    while ((m = tk.exec(line))) push(m[1], i + 1);
  });
}
walk(WEB);

// --- report ---
const all = [...usedKeys].sort();
console.log(`Distinct used keys: ${all.length}`);
console.log(`Locales: ${codes.join(', ')}\n`);

// 1. Used but not defined in zh (= undefined → renders the literal key, a bug)
const undefinedKeys = all.filter((k) => !localeKeys.zh.has(k));
console.log('--- USED but NOT DEFINED in zh (would render literal key text) ---');
if (!undefinedKeys.length) console.log('(none)');
undefinedKeys.forEach((k) => console.log(`  ${k}  ← ${keyUsage[k][0]}`));

// 2. Per-locale native coverage of USED keys
console.log('\n--- Per-locale native coverage of USED keys ---');
for (const code of codes) {
  const missing = all.filter((k) => !localeKeys[code].has(k));
  console.log(
    `  ${code.padEnd(6)} defines ${all.length - missing.length}/${all.length} used keys; missing ${missing.length}`,
  );
}

// 3. Keys missing from at least one locale (the actual gaps), with which locales
console.log('\n--- Keys NOT in all 9 locales (gap detail) ---');
const gaps = all
  .map((k) => ({ k, miss: codes.filter((c) => !localeKeys[c].has(k)) }))
  .filter((g) => g.miss.length > 0);
if (!gaps.length) {
  console.log('(all used keys are natively defined in every locale)');
} else {
  // group by the missing-locale set for a compact view
  const groups = {};
  for (const g of gaps) {
    const sig = g.miss.join(',');
    if (!groups[sig]) groups[sig] = [];
    groups[sig].push(g.k);
  }
  for (const [sig, ks] of Object.entries(groups)) {
    console.log(`\n  Missing in [${sig}] (${ks.length} keys):`);
    ks.forEach((k) => console.log(`    ${k}`));
  }
}

// 4. Defined-but-unused (dead keys) for awareness
const definedAll = new Set();
for (const code of codes) for (const k of localeKeys[code]) definedAll.add(k);
const dead = [...definedAll].filter((k) => !usedKeys.has(k)).sort();
console.log(`\n--- Defined but UNUSED (dead keys, ${dead.length}) ---`);
console.log(dead.length ? dead.map((k) => '  ' + k).join('\n') : '(none)');
