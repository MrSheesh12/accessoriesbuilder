const SHELL = 'ro-board-shell-v2';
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
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== SHELL).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (event.request.method !== 'GET') return;
  if (url.pathname === '/healthz' || url.pathname.startsWith('/api/')) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(networkOrShell(event.request));
    return;
  }
  if (FILES.includes(url.pathname)) {
    event.respondWith(shellThenNetwork(event.request));
  }
});

async function networkOrShell(request) {
  try {
    const response = await fetch(request);
    const cache = await caches.open(SHELL);
    if (response.ok) cache.put('/', response.clone());
    return response;
  } catch {
    const cache = await caches.open(SHELL);
    const cached = await cache.match('/');
    if (cached) return cached;
    return new Response('<!doctype html><title>RO Board</title><p>Waking up the board…</p>', {
      headers: { 'content-type': 'text/html; charset=utf-8' },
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
