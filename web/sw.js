'use strict';
// Keep the app shell and catalog on one version; a new worker installs them together.
const scope = new URL(self.registration.scope);
const PREFIX = `lacuna:${scope.pathname}:`;
const CACHE = `${PREFIX}v5`;
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'icon.svg', 'icon-192.png', 'icon-512.png', 'manifest.json', 'data/langs.json', 'data/spa-eng.json',
  ...['bricolage-grotesque-latin', 'bricolage-grotesque-latin-ext'].map((f) => `fonts/${f}-wght-normal.woff2`),
  ...['latin', 'latin-ext'].flatMap((s) => [400, 700].map((w) => `fonts/atkinson-hyperlegible-${s}-${w}-normal.woff2`))];

self.addEventListener('install', (e) => e.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })));
  // Re-download previously cached decks on upgrade; old decks do not match the new catalog.
  const decks = new Set();
  for (const name of (await caches.keys()).filter((k) => k === 'lacuna-v2' || k === `${PREFIX}v3` || k === `${PREFIX}v4`)) {
    const old = await caches.open(name);
    for (const request of await old.keys()) {
      const url = new URL(request.url);
      if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) continue;
      const match = /^data\/([a-z]{3})(?:-([a-z]{3}))?\.json$/.exec(url.pathname.slice(scope.pathname.length));
      if (match) decks.add(new URL(`data/${match[1]}-${match[2] ?? 'eng'}.json`, scope).href);
    }
  }
  const pending = [...decks];
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, async () => {
    while (pending.length) {
      const url = pending.pop();
      if (!await cache.match(url)) await cache.add(new Request(url, { cache: 'reload' })).catch(() => {});
    }
  }));
  await self.skipWaiting();
})()));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    const cached = await cache.match(e.request, { ignoreSearch: true });
    if (cached) return cached;
    const response = await fetch(e.request);
    if (response.ok && /^data\/[a-z]{3}-[a-z]{3}\.json$/.test(url.pathname.slice(scope.pathname.length))) {
      await cache.put(e.request, response.clone()).catch(() => {});
    }
    return response;
  }));
});
