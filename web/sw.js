'use strict';
// Offline support: the app shell is cached on install, decks are cached the first time they are opened,
// and every cached file is refreshed in the background whenever the network answers.
const CACHE = 'lacuna-v2';
const SHELL = ['./', 'style.css', 'app.js', 'icon.svg', 'icon-192.png', 'manifest.json', 'data/langs.json',
  ...['bricolage-grotesque-latin', 'bricolage-grotesque-latin-ext'].map((f) => `fonts/${f}-wght-normal.woff2`),
  ...['latin', 'latin-ext'].flatMap((s) => [400, 700].map((w) => `fonts/atkinson-hyperlegible-${s}-${w}-normal.woff2`))];

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    const cached = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request).then((res) => {
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    });
    if (!cached) return fresh;
    e.waitUntil(fresh.catch(() => {}));
    return cached;
  }));
});
