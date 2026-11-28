const SHELL = 'ro-board-shell-v1';
const DATA = 'ro-board-data-v1';
const FILES = [
  '/',
  '/styles.css',
  '/app.js',
  '/view.js',
  '/manifest.webmanifest',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname === '/sw.js') return;
  if (url.pathname === '/api/board') {
    event.respondWith(networkThenData(event.request));
    return;
  }
  if (FILES.includes(url.pathname)) {
    event.respondWith(shellThenNetwork(event.request));
  }
});

async function networkThenData(request) {
  const cache = await caches.open(DATA);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put('/api/board', response.clone());
    return response;
  } catch {
    const cached = await cache.match('/api/board');
    if (cached) return cached;
    return new Response(JSON.stringify({ error: 'unavailable' }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    });
  }
}

async function shellThenNetwork(request) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(request);
  const network = fetch(request).then((response) => {
    if (response.ok) cache.put(request, response.clone());
    return response;
  }).catch(() => cached);
  return cached || network;
}
