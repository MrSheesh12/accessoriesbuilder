const SHELL = `ro-board-shell-${self.RO_BOARD_BUILD || 'dev'}`;
const NETWORK_TIMEOUT_MS = 3000;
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
  if (event.request.mode === 'navigate' || FILES.includes(url.pathname)) {
    event.respondWith(networkFirst(event.request));
  }
});

async function networkFirst(request) {
  const cache = await caches.open(SHELL);
  try {
    const response = await fetchWithTimeout(request);
    if (response && response.ok) cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request) || await cache.match('/');
    if (cached) return cached;
    return new Response('<!doctype html><title>RO Board</title><p>Waking up the board…</p>', {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }
}

function fetchWithTimeout(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);
  return fetch(request, { signal: controller.signal }).finally(() => clearTimeout(timer));
}
