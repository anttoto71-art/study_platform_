/// <reference lib="webworker" />
import {cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute} from 'workbox-precaching';
import {NavigationRoute, registerRoute} from 'workbox-routing';
import {CacheFirst} from 'workbox-strategies';
import {ExpirationPlugin} from 'workbox-expiration';
import {CacheableResponsePlugin} from 'workbox-cacheable-response';

declare let self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{url: string; revision: string | null}>;
};

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});

self.addEventListener('install', () => {
  void self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// Serve SPA index.html for navigation requests, excluding API routes
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('index.html'), {
    denylist: [/^\/api\//],
  }),
);

// Cache Google Fonts stylesheets and font files
registerRoute(
  /^https:\/\/fonts\.googleapis\.com\/.*/i,
  new CacheFirst({
    cacheName: 'google-fonts-cache',
    plugins: [
      new ExpirationPlugin({maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365}),
      new CacheableResponsePlugin({statuses: [0, 200]}),
    ],
  }),
);

registerRoute(
  /^https:\/\/fonts\.gstatic\.com\/.*/i,
  new CacheFirst({
    cacheName: 'gstatic-fonts-cache',
    plugins: [
      new ExpirationPlugin({maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365}),
      new CacheableResponsePlugin({statuses: [0, 200]}),
    ],
  }),
);

function sanitizeNotificationUrl(raw?: string): string {
  if (!raw || typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed, self.location.origin);
    if (parsed.origin === self.location.origin) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch {
    // Fallback to root
  }
  return '/';
}

// Background Web Push handler — wakes the SW even when the app/browser is closed
self.addEventListener('push', (event) => {
  let title = 'منصة المذاكرة';
  let body = 'لديك إشعار جديد في منصة المذاكرة.';
  let url = '/';
  let tag = 'study-platform-push';

  if (event.data) {
    try {
      const payload = event.data.json() as {
        title?: unknown;
        body?: unknown;
        url?: unknown;
        tag?: unknown;
      };
      if (typeof payload.title === 'string' && payload.title.trim()) {
        title = payload.title.trim().slice(0, 120);
      }
      if (typeof payload.body === 'string' && payload.body.trim()) {
        body = payload.body.trim().slice(0, 280);
      }
      if (typeof payload.url === 'string') {
        url = sanitizeNotificationUrl(payload.url);
      }
      if (typeof payload.tag === 'string' && payload.tag.trim()) {
        tag = payload.tag.trim().slice(0, 80);
      }
    } catch {
      const text = event.data.text();
      if (text && text.trim()) {
        body = text.trim().slice(0, 280);
      }
    }
  }

  const options: NotificationOptions = {
    body,
    tag,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    lang: 'ar',
    dir: 'rtl',
    data: {url},
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification.data || {}) as {url?: string};
  const targetPath = sanitizeNotificationUrl(data.url);
  const fullUrl = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    (async () => {
      const allClients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
      for (const client of allClients) {
        if ('focus' in client && client.url.startsWith(self.location.origin)) {
          await client.focus();
          if ('navigate' in client) {
            await client.navigate(fullUrl).catch(() => {});
          }
          return;
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(fullUrl);
      }
    })(),
  );
});
