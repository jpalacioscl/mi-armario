const CACHE_PREFIX = 'mi-armario-shell-';
const CACHE_NAME = `${CACHE_PREFIX}v3`;

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './logo.png',
  './icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon.png',
  './js/app.js',
  './js/utils/sanitize.js',
  './js/utils/media.js',
  './js/storage/repository.js',
  './js/storage/indexeddb-repository.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Solo interceptar peticiones GET HTTP(S) del mismo origen (excluye Open-Meteo y Gemini API)
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Estrategia Stale-While-Revalidate para navegaciones (HTML principal)
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cachedPage = await cache.match('./index.html') || await cache.match('./');

      const networkPromise = fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            cache.put('./index.html', response.clone());
            cache.put('./', response.clone());
          }
          return response;
        })
        .catch(() => null);

      if (cachedPage) {
        event.waitUntil(networkPromise);
        return cachedPage;
      }

      const networkResponse = await networkPromise;
      return networkResponse || new Response('Sin conexión y sin copia en caché.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    })());
    return;
  }

  // Estrategia Stale-While-Revalidate para activos estáticos locales (HTML, JS, JSON, PNG)
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);

    const networkPromise = fetch(request)
      .then((response) => {
        if (response && response.ok && response.type === 'basic') {
          cache.put(request, response.clone());
        }
        return response;
      })
      .catch(() => null);

    if (cached) {
      event.waitUntil(networkPromise);
      return cached;
    }

    const networkResponse = await networkPromise;
    return networkResponse || new Response('', { status: 504, statusText: 'Offline' });
  })());
});
