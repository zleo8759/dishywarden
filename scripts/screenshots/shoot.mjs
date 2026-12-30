// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Runs inside the screenshot container (see run.mjs):
//   node shoot.mjs <base url> <out dir> <lang> [lang ...]
// writes <out dir>/<lang>/{dashboard,satellites,obstruction,remote-login,sign-in}.png
// SL_SHOT_ONLY=remote-login,sign-in takes just those.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '/opt/shot/node_modules/playwright/index.mjs';

const [base, out, ...langs] = process.argv.slice(2);
const THEME = process.env.SL_SHOT_THEME || 'dark';
const ONLY = (process.env.SL_SHOT_ONLY || '').split(',').filter(Boolean);
const wanted = (name) => !ONLY.length || ONLY.includes(name);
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
  {
    name: 'remote-login',
    height: 840, // down to the end of the sign-ins
    open: `SL.navigate('settings'); SL.setTab = 'general'; SL.qrOpen = true;
      setTimeout(() => {
        const el = document.getElementById('remote-access');
        el.style.scrollMarginTop = '64px'; // clear of the header
        el.scrollIntoView();
      }, 3000);`,
  },
];

// Remote login needs the cloud server, which the demo never contacts: the
// browser gets these answers instead. Address, token and clients are made up
// (the QR code holds them too, so it signs in nowhere).
const DAY = 86_400_000;
const NOW = Date.now();
const RELAY_HOST = 'demo-example.relay.cloud.dishywarden.com';
const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0';
const session = (id, ip, userAgent, created, seen) => ({
  id,
  current: false,
  createdAt: NOW - created,
  lastSeenAt: NOW - seen,
  expiresAt: NOW - seen + 7 * DAY,
  ip,
  userAgent,
  remember: true,
});
const REMOTE_LOGIN = {
  '/api/agent/access': {
    remote: true,
    token: 'sl1.DEMO-not-a-real-token-0000000000000000000000000000-DEMO00',
    lan: false,
    lanUrls: [],
    lanFixed: false,
    rotateDays: 7,
    nextRotateAt: NOW + 5 * DAY,
  },
  '/api/relay': {
    enabled: true,
    url: `https://${RELAY_HOST}/`,
    hostname: RELAY_HOST,
    alias: 'demo-example',
    register: null,
    tunnel: { state: 'online', lastError: null },
    cert: { ok: true, problem: null, notAfter: NOW + 75 * DAY, spkiSha256: null },
    acme: { enabled: true, busy: false, ca: 'letsencrypt', renewAt: NOW + 45 * DAY },
    usage: null,
    ct: null,
  },
  '/api/auth/sessions': [
    session('demo1', '203.0.113.24', `Mozilla/5.0 (Linux; Android 16) ${CHROME}`, 2 * DAY, 60_000),
    session('demo2', '198.51.100.7', `Mozilla/5.0 (Windows NT 10.0) ${CHROME}`, 5 * DAY, 7_200_000),
  ],
  '/api/auth/log': [],
  '/api/remote/keys': [],
};
const answer = (data) => ({ json: { data } });

/** The sign-in page as a phone outside the network sees it. */
async function shootSignIn(lang, init) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 585 },
    deviceScaleFactor: 2,
    isMobile: true,
  });
  await context.addInitScript(init);
  await context.route('**/api/auth/state', (route) =>
    route.fulfill(
      answer({
        zone: 'remote',
        loginRequired: true,
        authenticated: false,
        enabled: true,
        key: null,
        secure: true,
        serverTime: Date.now(),
      }),
    ),
  );
  const page = await context.newPage();
  page.on('pageerror', (e) => console.error(`[${lang}] page error: ${e.message}`));
  await page.goto(`${base}/login.html`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#login:not([hidden])');
  await page.screenshot({ path: path.join(out, lang, 'sign-in.png'), caret: 'hide' });
  console.log(`   ${lang}/sign-in.png`);
  await context.close();
}

const browser = await chromium.launch();
try {
  for (const lang of langs) {
    const context = await browser.newContext({
      viewport: { width: WIDTH, height: 900 },
      deviceScaleFactor: 1,
    });
    const init = `localStorage.setItem('sl-lang', ${JSON.stringify(lang)});
       localStorage.setItem('sl-lang-set', '1');
       localStorage.setItem('sl-theme', ${JSON.stringify(THEME)});
       localStorage.setItem('sl-lat', '${OBSERVER.lat}');
       localStorage.setItem('sl-lon', '${OBSERVER.lon}');`;
    await context.addInitScript(init);
    for (const [url, data] of Object.entries(REMOTE_LOGIN)) {
      await context.route(
        (u) => u.pathname === url,
        (route) => route.fulfill(answer(data)),
      );
    }
    const page = await context.newPage();
    page.on('pageerror', (e) => console.error(`[${lang}] page error: ${e.message}`));
    await page.goto(base, { waitUntil: 'networkidle' });
    await page.waitForFunction('window.SL && typeof SL.navigate === "function"');
    fs.mkdirSync(path.join(out, lang), { recursive: true });
    for (const p of PAGES.filter((x) => wanted(x.name))) {
      await page.setViewportSize({ width: WIDTH, height: p.height });
      await page.evaluate(p.open);
      await page.waitForTimeout(6000); // charts load and animate in
      await page.screenshot({ path: path.join(out, lang, `${p.name}.png`) });
      console.log(`   ${lang}/${p.name}.png`);
    }
    await context.close();
    if (wanted('sign-in')) await shootSignIn(lang, init);
  }
} finally {
  await browser.close();
}
