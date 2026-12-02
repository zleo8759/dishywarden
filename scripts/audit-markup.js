// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Check that every page section in index.html has balanced tags, and that the
 * classes used in class attributes are actually defined in app.css (this project
 * has no Tailwind, so Tailwind class names have no effect).
 *
 * Usage: node scripts/audit-markup.js
 */
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'web/assets/css/app.css'), 'utf8');

// Set of class names defined in app.css
const defined = new Set();
for (const m of css.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) defined.add(m[1]);

const lines = html.split('\n');
const starts = [];
lines.forEach((l, i) => {
  const m = l.match(/x-show="page==='([a-z]+)'"/);
  if (m && /<section/.test(l)) starts.push({ page: m[1], from: i });
});
// The last section must end at its own </section>; otherwise the page shell's
// closing divs and <script> get counted too (those 2 extra </div> don't belong to it).
starts.forEach((s, i) => {
  if (i + 1 < starts.length) {
    s.to = starts[i + 1].from;
    return;
  }
  let j = s.from;
  for (; j < lines.length; j++) if (/<\/section>/.test(lines[j])) break;
  s.to = j + 1;
});

const PAIRED = [
  'div',
  'section',
  'table',
  'thead',
  'tbody',
  'tr',
  'td',
  'th',
  'span',
  'template',
  'p',
  'button',
  'label',
  'select',
];
const VOID = new Set(['input', 'br', 'hr', 'img', 'i', 'canvas', 'meta', 'link']);
let failed = 0;

for (const s of starts) {
  const seg = lines
    .slice(s.from, s.to)
    .join('\n')
    .replace(/<!--[\s\S]*?-->/g, '');
  const problems = [];

  for (const tag of PAIRED) {
    const o = (seg.match(new RegExp('<' + tag + '(?=[\\s>])', 'g')) || []).length;
    const c = (seg.match(new RegExp('</' + tag + '\\s*>', 'g')) || []).length;
    if (o !== c) problems.push(`${tag} open ${o} / close ${c}`);
  }

  // Static class names inside class="..." (skipping :class bindings and FontAwesome)
  const unknown = new Set();
  for (const m of seg.matchAll(/(^|[^:\w-])class="([^"]*)"/g)) {
    for (const c of m[2].split(/\s+/)) {
      if (!c || /^fa-/.test(c) || c === 'fa') continue;
      if (!defined.has(c)) unknown.add(c);
    }
  }

  const ok = !problems.length && !unknown.size;
  if (!ok) failed++;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + s.page.padEnd(12) + ` lines ${s.from + 1}-${s.to}`);
  if (problems.length) console.log('        unbalanced tags: ' + problems.join(', '));
  if (unknown.size)
    console.log('        undefined classes (' + unknown.size + '): ' + [...unknown].join(' '));
}

// Void elements must not have closing tags
for (const v of VOID) {
  const n = (html.match(new RegExp('</' + v + '>', 'g')) || []).length;
  if (n && v !== 'i' && v !== 'canvas') {
    console.log(`FAIL  <${v}> has ${n} closing tags`);
    failed++;
  }
}

console.log(failed ? `\n${failed} problem(s) to fix` : '\nAll passed');
process.exit(failed ? 1 : 0);
