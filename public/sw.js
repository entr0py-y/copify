// Copify service worker.
// - API calls and anything not a same-origin GET go straight to the network.
// - Pages: network first, falling back to the cached copy when offline, so a
//   new deploy is picked up on the next visit.
// - Built assets under /_next/static/ have hashed names and never change, so
//   they are served from cache first.

const CACHE_NAME = 'copify-v4';
const SHARE_CACHE = 'copify-share'; // files shared in from other apps, read by the page
const PRECACHE = ['/', '/manifest.json', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME && key !== SHARE_CACHE).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

function putInCache(request, response) {
  if (response.ok && response.type === 'basic') {
    const copy = response.clone();
    caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
  }
  return response;
}

// Share target (manifest.json): another app shared text or files to Copify.
// Keep them in a cache for the page to pick up, then open the page.
async function handleShare(request) {
  const form = await request.formData();
  await caches.delete(SHARE_CACHE);
  const cache = await caches.open(SHARE_CACHE);
  const text = ['title', 'text', 'url']
    .map((k) => form.get(k))
    .filter((v) => typeof v === 'string' && v.trim())
    .join('\n');
  const files = form.getAll('files').filter((f) => typeof f !== 'string');
  await Promise.all(
    files.map((file, i) =>
      cache.put(
        `/shared/${i}`,
        new Response(file, {
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-Name': encodeURIComponent(file.name || `shared-${i + 1}`),
          },
        })
      )
    )
  );
  await cache.put('/shared/meta', new Response(JSON.stringify({ text, count: files.length })));
  return Response.redirect('/?share=1', 303);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method === 'POST' && url.origin === self.location.origin && url.pathname === '/share-target') {
    event.respondWith(handleShare(request).catch(() => Response.redirect('/', 303)));
    return;
  }

  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(JSON.stringify({ error: 'NETWORK', message: 'You appear to be offline.' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          })
      )
    );
    return;
  }

  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request).then((res) => putInCache(request, res)))
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then((res) => putInCache(request, res))
      .catch(() =>
        caches
          .match(request)
          .then((cached) => cached || (request.mode === 'navigate' ? caches.match('/') : undefined))
          .then((cached) => cached || Response.error())
      )
  );
});
