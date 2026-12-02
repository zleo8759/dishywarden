// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Put the copyright and license lines at the top of every source file, or
// check that they are there.
//
//   npm run license:headers            add the lines where they are missing
//   npm run license:headers -- --check list files without them; exit 1 if any
//
// The lines are the copyright notice and the SPDX identifier of the project's
// license (see COPYING.LESSER). They go first, after a shebang or an HTML
// doctype when the file has one.
// Not touched: third-party code (web/assets/vendor, server/protos), build
// output, documents and data files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COPYRIGHT = 'Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>';
const ID = 'SPDX-License-Identifier: LGPL-3.0-or-later';

/** How the line is written in each kind of file. */
const STYLE = {
  '.ts': (s) => `// ${s}`,
  '.js': (s) => `// ${s}`,
  '.mjs': (s) => `// ${s}`,
  '.cjs': (s) => `// ${s}`,
  '.cs': (s) => `// ${s}`,
  '.css': (s) => `/* ${s} */`,
  '.html': (s) => `<!-- ${s} -->`,
  '.sql': (s) => `-- ${s}`,
  '.sh': (s) => `# ${s}`,
  '.ps1': (s) => `# ${s}`,
  // No angle brackets in a batch file: cmd reads < and > as redirection.
  '.bat': (s) => `@rem ${s.replace('<', '(').replace('>', ')')}`,
};

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-pack',
  'vendor',
  'protos',
  'docs',
  '.git',
  '.github',
  '.claude',
  '.npm-test-cache',
  '.package-smoke',
  '_diag',
]);

function* sources(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* sources(path.join(dir, entry.name));
    } else if (entry.isFile() && STYLE[path.extname(entry.name)]) {
      yield path.join(dir, entry.name);
    }
  }
}

/** The file's text with the header added; null when it already has it. */
export function withHeader(file, text) {
  const head = text.slice(0, 600);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const style = STYLE[path.extname(file)];
  const line = style(COPYRIGHT) + eol + style(ID);
  if (head.includes(style(ID)) && head.includes(style(COPYRIGHT))) return null;
  // A file that has only the license line gets the copyright line above it.
  if (head.includes(style(ID))) return text.replace(style(ID), () => line);
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const body = text.slice(bom.length);
  // A shebang and an HTML doctype must stay on the first line.
  const first = body.split(eol, 1)[0];
  if (first.startsWith('#!') || /^<!doctype/i.test(first)) {
    const rest = body.slice(first.length + eol.length);
    return bom + first + eol + line + eol + (first.startsWith('#!') ? eol : '') + rest;
  }
  return bom + line + eol + eol + body;
}

const check = process.argv.includes('--check');
const missing = [];
for (const file of sources(root)) {
  const next = withHeader(file, fs.readFileSync(file, 'utf8'));
  if (next === null) continue;
  missing.push(path.relative(root, file));
  if (!check) fs.writeFileSync(file, next);
}
if (check && missing.length) {
  console.error(
    `No copyright and license lines in ${missing.length} file(s):\n  ${missing.join('\n  ')}`,
  );
  console.error('Run: npm run license:headers');
  process.exit(1);
}
console.log(
  check
    ? 'every source file has the copyright and license lines'
    : `header added to ${missing.length} file(s)`,
);
