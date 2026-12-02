// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Per-file javascript-obfuscator for staged ESM builds. Obfuscates each .js
// file in place (read -> obfuscate -> write) so cross-file import/export names
// stay intact: renameGlobals:false preserves a module's public surface (named
// exports + imported bindings), so `import { paths } from '../paths.js'` keeps
// working file-to-file. Only module-private + function-scoped identifiers get
// hex names. Vendored code (web/assets/vendor) is outside the obfuscated trees
// and is never touched.
//
// Imported by pack.mjs; also CLI-runnable for debugging a single tree:
//   node scripts/obfuscate.mjs <dir> [node|browser] [ex1,ex2]
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import JavaScriptObfuscator from 'javascript-obfuscator';

// Shared base config; `target` is injected per call ('node' for server/dist,
// 'browser' for web/assets/js). Every option here is chosen to preserve
// runtime correctness for multi-file ESM — see pack.mjs for the rationale.
function baseConfig(target) {
  return {
    compact: true,
    controlFlowFlattening: true,
    controlFlowFlatteningThreshold: 0.5,
    stringArray: true,
    stringArrayEncoding: ['base64'],
    stringArrayThreshold: 0.75,
    identifierNames: 'hex',
    renameGlobals: false, // CRITICAL: keep cross-file named exports/imports intact
    renameProperties: false, // CRITICAL: DOM/proto/JSON/gRPC keys untouched
    transformObjectKeys: true,
    selfDefending: false, // hostile for an on-prem deploy; breaks on reformat
    debugProtection: false,
    sourceMap: false,
    target, // 'node' | 'browser'
  };
}

// Obfuscate every .js under `dir` (recursive), in place. `excludes` is an array
// of POSIX-style relative paths (e.g. ['core/i18n.js']) matched against the
// path relative to `dir`. Returns the count of processed files. A parse/obfuscate
// failure on any file aborts with a clear message — never ship a half-obfuscated
// tree silently.
export function obfuscateDir(dir, target = 'node', excludes = []) {
  const entries = fs.readdirSync(dir, { recursive: true });
  let n = 0;
  for (const relRaw of entries) {
    if (typeof relRaw !== 'string' || !relRaw.endsWith('.js')) continue;
    // readdirSync uses path.sep on win32; normalize to posix for matching.
    const rel = relRaw.split(path.sep).join('/');
    if (excludes.some((p) => rel === p)) continue;
    const abs = path.join(dir, rel);
    const code = fs.readFileSync(abs, 'utf8');
    let out;
    try {
      out = JavaScriptObfuscator.obfuscate(code, baseConfig(target));
    } catch (err) {
      throw new Error(`obfuscate failed on ${abs}: ${err.message}`);
    }
    fs.writeFileSync(abs, out.getObfuscatedCode());
    n++;
  }
  return n;
}

// ---- CLI (debugging) ---------------------------------------------------------
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [dir, target = 'node', excludeCsv = ''] = process.argv.slice(2);
  if (!dir) {
    console.error('usage: node scripts/obfuscate.mjs <dir> [node|browser] [ex1,ex2]');
    process.exit(1);
  }
  const excludes = excludeCsv
    ? excludeCsv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const n = obfuscateDir(path.resolve(dir), target, excludes);
  console.log(`obfuscated ${n} file(s) in ${dir} (target=${target}, excluded=${excludes.length})`);
}
