'use strict';
// Offline support: the app shell is cached on install, decks are cached the first time they are opened,
// and every cached file is refreshed in the background whenever the network answers.
const scope = new URL(self.registration.scope);
const PREFIX = `lacuna:${scope.pathname}:`;
const CACHE = `${PREFIX}v3`;
const SHELL = ['./', 'style.css', 'app.js', 'icon.svg', 'icon-192.png', 'manifest.json', 'data/langs.json',
  ...['bricolage-grotesque-latin', 'bricolage-grotesque-latin-ext'].map((f) => `fonts/${f}-wght-normal.woff2`),
  ...['latin', 'latin-ext'].flatMap((s) => [400, 700].map((w) => `fonts/atkinson-hyperlegible-${s}-${w}-normal.woff2`))];

self.addEventListener('install', (e) => e.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })));
  // Decks are unchanged in this update. Retain previously downloaded decks, not the old shell.
  for (const name of (await caches.keys()).filter((k) => k === 'lacuna-v2' || (k.startsWith(PREFIX) && k !== CACHE))) {
    const old = await caches.open(name);
    for (const request of await old.keys()) {
      const url = new URL(request.url);
      if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname) ||
          !/^data\/[a-z]{3}\.json$/.test(url.pathname.slice(scope.pathname.length))) continue;
      const response = await old.match(request);
      if (response?.ok && !await cache.match(request)) await cache.put(request, response);
    }
  }
  await self.skipWaiting();
})()));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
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
