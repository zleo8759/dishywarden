// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Static audit of the frontend lifecycle invariants.
 * Run: node scripts/audit-frontend.js   (from the project root)
 *
 * These are the properties that are easy to regress by hand-editing index.html
 * and that a syntax check would not catch: init() running twice, listeners
 * registered per page-visit, charts surviving a theme/language switch, and the
 * page-init delay creeping back into the page modules.
 */
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let failed = 0;
const P = (label, cond) => {
  if (!cond) failed++;
  console.log((cond ? 'PASS  ' : 'FAIL  ') + label);
};

const html = read('web/index.html');
const css = read('web/assets/css/app.css').replace(/\s+/g, '');
const stat = read('server/src/static.ts');
// The root comment deliberately names x-init to explain its absence, so strip
// comments before checking for real attributes.
const markup = html.replace(/<!--[\s\S]*?-->/g, '');

console.log('--- lifecycle ---');
P('no x-init on root (would run init twice)', !/x-init="init\(\)"/.test(markup));
P('exactly one x-data root', (html.match(/x-data=/g) || []).length === 1);
P('no implicit global SL assignment', !/(^|[^.\w])SL\s*=\s*window\.SL/.test(html));
P('window.SL assigned in init', /window\.SL = this/.test(html));
P(
  '_booted guard on language rebuild',
  /_booted/.test(html) && /if \(this\._booted\) this\._rebuildCharts\(\)/.test(html),
);

console.log('--- resize / theme ---');
P(
  'resize listener registered exactly once',
  (html.match(/addEventListener\('resize'/g) || []).length === 1,
);
P('resize handler debounced', /clearTimeout\(rt\)/.test(html));
P('resize skips disposed charts', /isDisposed\(\)\) c\.resize\(\)/.test(html));
P('theme observed via $watch on the store', html.includes("$watch('$store.theme.mode'"));
P(
  '_rebuildCharts disposes and clears the registry',
  /dispose\(\);\s*\n\s*delete this\._charts\[k\]/.test(html),
);

console.log('--- page entry ---');
const onEnter = /^(\s*)_onPageEnter\(p\) \{[\s\S]*?\n\1\},/m.exec(html);
P('_onPageEnter found', !!onEnter);
P('_onPageEnter adds no setTimeout of its own', !!onEnter && !onEnter[0].includes('setTimeout'));
// The wait logic now lives in _afterPaint(), shared by _onPageEnter and setObsTab
P(
  '_afterPaint uses $nextTick + rAF',
  /_afterPaint\(fn\) \{\s*\n\s*this\.\$nextTick\(\(\) => requestAnimationFrame\(fn\)\);/.test(html),
);
P('page init goes through _afterPaint', !!onEnter && onEnter[0].includes('_afterPaint'));
P('page init bails if user navigated away', /if \(this\.page !== p\) return;/.test(html));

console.log('--- Obstruction / alignment page ---');
P('obsTab state declared', /obsTab: 'obs'/.test(html));
P('alignment nav entry removed', !/nav_alignment/.test(html));
P("no stale page==='alignment'", !/page==='alignment'/.test(html));
P('tab switch re-inits canvases', /setObsTab\(tab\)/.test(html) && /_initObsPage\(\)/.test(html));
P('only the visible tab is initialised', /if \(this\.obsTab === 'align'\)/.test(html));
P(
  'compass redraw uses stored numerics',
  /_renderCompassFromState\(\)/.test(html) && /_tgtAzNum/.test(html),
);
P(
  'align polling follows the tab',
  /page\s*===\s*'obstruction'\)[\s\S]*?if \(this\.obsTab === 'align'\) this\._loadAlignment\(\)/.test(
    html,
  ),
);

console.log('--- page modules keep no delay of their own ---');
for (const f of ['dashboard', 'obstruction', 'diagnostics', 'satellites', 'alignment']) {
  const s = read('web/assets/js/pages/' + f + '.js');
  const fn = 'init' + f[0].toUpperCase() + f.slice(1) + 'Page';
  const m = new RegExp('function ' + fn + '\\(\\)[\\s\\S]*?\\n\\}').exec(s);
  P('  ' + f + '.js ' + fn + ' has no setTimeout', !m || !m[0].includes('setTimeout'));
}

console.log('--- title / table / format ---');
P('title uses pageTitle()', /x-text="pageTitle\(\)/.test(html));
P("old t('nav_'+page) title bug gone", !/t\('nav_'\+page\)/.test(html));
P(
  'pageTitle resolves the key from NAV',
  /NAV\.find\(\(?x\)? => x\.page === this\.page\)/.test(html),
);
P(
  'satellite sort state declared',
  /satSortKey: 'el'/.test(html) && /satSortDir: 'desc'/.test(html),
);
P(
  'satPaged sorts before slicing',
  /satPaged\(\)\s*\{[^}]*return this\.satSorted\(\)\.slice/.test(html),
);
P('sortable headers wired', (html.match(/setSatSort\('/g) || []).length === 3);
P('fmtTime includes month/day', /getMonth\(\)\s*\+\s*1/.test(html));

console.log('--- css / mime ---');
P('.mt-4 defined', /\.mt-4\{/.test(css));
P('.mx-8 defined', /\.mx-8\{/.test(css));
P('th.sortable defined', /th\.sortable\{cursor:pointer/.test(css));
P('.ttf in the server MIME table', /'\.ttf': 'font\/ttf'/.test(stat));

console.log('--- responsive dashboard UX ---');
const dashboard = /<section x-show="page==='dashboard'"[\s\S]*?<\/section>/.exec(html)?.[0] || '';
P('dashboard has a prioritized overview block', dashboard.includes('dashboard-overview'));
P('dashboard removes the duplicate six-cell status row', !dashboard.includes('class="grid-6'));
P(
  'mobile navigation toggle exists',
  /class="[^"]*\bmobile-nav-toggle\b/.test(html) && /navOpen/.test(html),
);
P(
  'mobile controls are grouped',
  /class="[^"]*\bheader-controls\b/.test(html) &&
    /class="[^"]*\bmobile-controls-toggle\b/.test(html),
);
P('sidebar backdrop exists', /class="sidebar-backdrop"/.test(html));
P('chart loading/empty/error states exist', (html.match(/data-chart-state/g) || []).length >= 2);
P(
  'tables have a horizontal scroll wrapper',
  (html.match(/class="table-scroll"/g) || []).length >= 3,
);
P('sky text utility is defined', /\.text-sky\{/.test(css));
P('icon buttons have accessible labels', /aria-label="[^"]+"/.test(html));

console.log('--- every utility class used in markup is defined ---');
for (const u of new Set(html.match(/\bm[tbxy]-\d+|\bgap-\d+/g) || [])) {
  P('  .' + u, new RegExp('\\.' + u + '\\{').test(css));
}

console.log(failed ? '\n' + failed + ' check(s) FAILED' : '\nall checks passed');
process.exit(failed ? 1 : 0);
