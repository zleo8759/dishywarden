// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Runs inside the screenshot container (see run.mjs):
//   node shoot.mjs <base url> <out dir> <lang> [lang ...]
// writes <out dir>/<lang>/{dashboard,satellites,obstruction}.png
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '/opt/shot/node_modules/playwright/index.mjs';

const [base, out, ...langs] = process.argv.slice(2);
const THEME = process.env.SL_SHOT_THEME || 'dark';
const OBSERVER = { lat: 47.61, lon: -122.33 };

// The page's own Alpine component is window.SL; code passed to evaluate()
// runs in the page, so it is given as text.
// Each page is shot at a window height that frames it (the sidebar fills the
// window, so a full-page shot would leave a gap under it). Satellites and
// obstruction share a size: the READMEs show them side by side.
const WIDTH = 1440;
const PAGES = [
  { name: 'dashboard', height: 1150, open: "SL.navigate('dashboard')" },
  { name: 'satellites', height: 1150, open: "SL.navigate('satellites')" },
  { name: 'obstruction', height: 1150, open: "SL.navigate('obstruction'); SL.setObsTab('obs')" },
];

const browser = await chromium.launch();
try {
  for (const lang of langs) {
    const context = await browser.newContext({
      viewport: { width: WIDTH, height: 900 },
      deviceScaleFactor: 1,
    });
    await context.addInitScript(
      `localStorage.setItem('sl-lang', ${JSON.stringify(lang)});
       localStorage.setItem('sl-lang-set', '1');
       localStorage.setItem('sl-theme', ${JSON.stringify(THEME)});
       localStorage.setItem('sl-lat', '${OBSERVER.lat}');
       localStorage.setItem('sl-lon', '${OBSERVER.lon}');`,
    );
    const page = await context.newPage();
    page.on('pageerror', (e) => console.error(`[${lang}] page error: ${e.message}`));
    await page.goto(base, { waitUntil: 'networkidle' });
    await page.waitForFunction('window.SL && typeof SL.navigate === "function"');
    fs.mkdirSync(path.join(out, lang), { recursive: true });
    for (const p of PAGES) {
      await page.setViewportSize({ width: WIDTH, height: p.height });
      await page.evaluate(p.open);
      await page.waitForTimeout(6000); // charts load and animate in
      await page.screenshot({ path: path.join(out, lang, `${p.name}.png`) });
      console.log(`   ${lang}/${p.name}.png`);
    }
    await context.close();
  }
} finally {
  await browser.close();
}
