// Bump this on every deploy so old cached chunks are purged on activate.
const CACHE_NAME = 'falcon-erp-v6';

// Core routes to pre-cache on install
const PRECACHE_URLS = ['/manifest.json'];

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      // Precache routes gracefully
      for (const url of PRECACHE_URLS) {
        try {
          await cache.add(url);
        } catch (e) {
          // Ignore individual fetch errors during pre-cache
        }
      }
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  // Only intercept GET requests
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // Exclude Supabase Cloud API calls (handled by cloud_read_gate & Dexie fallback)
  if (url.origin.includes('supabase.co')) return;

  // Strategy 1: Static chunks/assets -> Network First with offline cache fallback.
  // Cache-first here served outdated JS after a deploy and broke page hydration.
  if (url.pathname.startsWith('/_next/static/') || url.pathname.match(/\.(js|css|woff2|ttf|png|jpg|svg|ico)$/)) {
    event.respondWith(
      fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseClone));
          }
          return networkResponse;
        })
        .catch(async () => {
          const cached = await caches.match(event.request);
          return cached || new Response('', { status: 504, statusText: 'Offline' });
        })
    );
    return;
  }

  // Strategy 2: Never cache authenticated HTML or API responses. Cached tenant
  // documents must not be replayed after another account signs in on this device.
  if (event.request.mode === 'navigate' || event.request.headers.get('accept')?.includes('text/html')) {
    event.respondWith(
      fetch(event.request).catch(() => new Response(
        `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Falcon ERP - أوفلاين</title><style>body{background:#100B0C;color:#F7F0E7;font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;text-align:center;padding:24px;box-sizing:border-box}.card{max-width:420px;border:1px solid #C49A52;color:#F7F0E7;border-radius:18px;padding:28px;background:#1A1213}p{color:#C8B7A7;line-height:1.8}</style></head><body><div class="card"><h2>لا يوجد اتصال بالإنترنت</h2><p>افتح الشاشة التي كانت تعمل بالفعل أو أعد الاتصال بالإنترنت. حفاظًا على خصوصية الحسابات، لا يتم عرض صفحات مخزنة من جلسة سابقة.</p></div></body></html>`,
        { headers: { 'Content-Type': 'text/html; charset=utf-8' }, status: 503 }
      ))
    );
    return;
  }

  // API responses are always network-only and never persisted in Cache Storage.
  if (url.pathname.startsWith('/api/')) return;

  // Dynamic data, RSC payloads and authenticated resources are never cached.
  // Static assets are handled by the network-first branch above.
  if (url.pathname.startsWith('/api/') || event.request.headers.has('RSC') ||
      event.request.headers.get('accept')?.includes('text/x-component') ||
      event.request.headers.get('accept')?.includes('application/json')) {
    return;
  }

  // Other same-origin resources are network-only unless they match the static-asset rule.
});
