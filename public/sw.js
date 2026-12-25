/* Service Worker for FTR XAUUSD WTI Signals (installable PWA).
 * Strategy: network-first for everything, so live prices, signals and HTML are never stale.
 * The cache is only used as an offline fallback for the app shell and static assets.
 * API responses (/api/...) are never cached.
 */
const CACHE = 'ftr-signals-v1';
const SHELL = ['/', '/manifest.json', '/pwa-192x192.png', '/pwa-512x512.png', '/apple-touch-icon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('ftr-signals-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // TradingView widgets, Google Fonts: leave alone

  const isApi = url.pathname.startsWith('/api/');

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (!isApi && res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy)).catch(() => undefined);
        }
        return res;
      })
      .catch(async () => {
        if (isApi) {
          return new Response(JSON.stringify({ error: 'Tiada sambungan internet.' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          });
        }
        const cached = await caches.match(req);
        if (cached) return cached;
        if (req.mode === 'navigate') {
          const shell = await caches.match('/');
          if (shell) return shell;
        }
        return Response.error();
      }),
  );
});
