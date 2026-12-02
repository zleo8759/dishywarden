// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Service worker with one job: when the backend is not running, a page load
 * shows web/offline.html ("the service is not running, here is how to start
 * it") instead of the browser's connection error.
 *
 * It caches nothing but that one page and touches nothing but page
 * navigations: every asset and API request goes to the network as if this
 * file did not exist, so it can never serve a stale app.
 */
const CACHE = 'dw-offline-v2';
const OFFLINE = 'offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.add(new Request(OFFLINE, { cache: 'reload' })))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(
    fetch(event.request).catch(() =>
      caches.match(OFFLINE).then((page) => page || Response.error()),
    ),
  );
});
