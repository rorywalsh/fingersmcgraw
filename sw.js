/**
 * Fingers McGraw service worker.
 *
 * - Precaches the app shell so the app opens offline / from the home screen.
 * - Runtime-caches the larger AI assets (ONNX Runtime WASM + model) and
 *   previously viewed thesession.org responses on first use, so once used the
 *   AI fingering engine and recent tunes also work offline.
 * - Navigations are network-first with a cached index.html fallback.
 */

const VERSION = 'fingers-mcgraw-v23';
const SHELL_CACHE = `${VERSION}-shell`;
const RUNTIME_CACHE = `${VERSION}-runtime`;

const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/styles.css',
  './js/app.js',
  './js/abc.js',
  './js/fingering.js',
  './js/lumikey.js',
  './js/playback.js',
  './js/chords.js',
  './js/playlist.js',
  './js/tunebook.js',
  './vendor/abcjs-basic-min.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      // Reload shell assets from the network so a new service worker never
      // precaches stale HTTP-cached copies of app.js / styles.css.
      .then((cache) =>
        cache.addAll(
          APP_SHELL.map(
            (url) => new Request(new URL(url, self.location.href).href, { cache: 'reload' }),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== SHELL_CACHE && key !== RUNTIME_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;

  // Tune/search JSON from thesession.org: network-first, fall back to the last
  // cached response when offline.
  if (!sameOrigin && url.hostname === 'thesession.org') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(RUNTIME_CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() =>
          caches.match(request).then((cached) => cached || Response.error()),
        ),
    );
    return;
  }

  if (!sameOrigin) return;

  // App navigations: network-first so updates arrive, cached shell offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put('./index.html', copy));
          }
          return response;
        })
        .catch(() =>
          caches.match('./index.html').then((cached) => cached || Response.error()),
        ),
    );
    return;
  }

  // Same-origin static assets: cache-first, then network and runtime-cache.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(RUNTIME_CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request).then((fallback) => fallback || Response.error()));
    }),
  );
});
