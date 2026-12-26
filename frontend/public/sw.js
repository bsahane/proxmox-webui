// Service Worker for Skynet Linux Training & Exam Lab.
// Caches core static font/icon assets and /api/labs/notes* GET responses (network-first with cache fallback)
// so previously opened or synced course notes & question papers remain readable when a connection drops.

const STATIC_CACHE = 'skynet-static-v1';
const NOTES_CACHE = 'skynet-notes-v1';
const ACTIVE_CACHES = new Set([STATIC_CACHE, NOTES_CACHE]);

const PRECACHE_STATIC = [
  '/favicon.svg',
  '/manifest.webmanifest',
  '/fonts/red-hat-text-latin.woff2',
  '/fonts/red-hat-display-latin.woff2',
  '/fonts/red-hat-mono-latin.woff2',
];

function isNeverCachedPath(pathname) {
  return (
    pathname === '/api/auth' ||
    pathname.startsWith('/api/auth/') ||
    pathname === '/api/console' ||
    pathname.startsWith('/api/console/') ||
    pathname === '/api/admin' ||
    pathname.startsWith('/api/admin/') ||
    pathname === '/api2' ||
    pathname.startsWith('/api2/') ||
    pathname === '/novnc' ||
    pathname.startsWith('/novnc/')
  );
}

function isNotesRequest(pathname) {
  return pathname === '/api/labs/notes' || pathname.startsWith('/api/labs/notes/');
}

function isCoreStaticAsset(pathname) {
  return (
    pathname === '/favicon.svg' ||
    pathname === '/manifest.webmanifest' ||
    pathname.startsWith('/fonts/')
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => Promise.allSettled(PRECACHE_STATIC.map((asset) => cache.add(asset))))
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
            .filter((key) => key.startsWith('skynet-') && !ACTIVE_CACHES.has(key))
            .map((staleKey) => caches.delete(staleKey)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function networkFirstWithCache(request, cacheName, fallbackPath) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(request, response.clone());
      return response;
    }
    // Never mask explicit authentication or authorization rejections with cached notes.
    if (response.status === 401 || response.status === 403) {
      return response;
    }
    if (response.status >= 500) {
      const cached = (await cache.match(request)) || (fallbackPath ? await cache.match(fallbackPath) : undefined);
      if (cached) return cached;
    }
    return response;
  } catch (err) {
    const cached = (await cache.match(request)) || (fallbackPath ? await cache.match(fallbackPath) : undefined);
    if (cached) return cached;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isNeverCachedPath(url.pathname)) return;

  const accept = request.headers.get('accept') || '';
  if (accept.includes('text/event-stream')) return;

  if (isNotesRequest(url.pathname)) {
    event.respondWith(networkFirstWithCache(request, NOTES_CACHE, url.pathname));
    return;
  }

  if (isCoreStaticAsset(url.pathname)) {
    event.respondWith(networkFirstWithCache(request, STATIC_CACHE, url.pathname));
  }
});
