/// <reference lib="webworker" />
import {cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute} from 'workbox-precaching';
import {NavigationRoute, registerRoute} from 'workbox-routing';
import {CacheFirst, NetworkFirst, StaleWhileRevalidate} from 'workbox-strategies';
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

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cacheNames = await caches.keys();
        await Promise.all(
          cacheNames
            .filter((name) => name === 'pages-cache' || name === 'assets-runtime-cache')
            .map((name) => caches.delete(name)),
        );
      } catch {
        // Ignore cache cleanup errors in restricted WebViews
      }
      await self.clients.claim();
    })(),
  );
});

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

const fallbackIndex = createHandlerBoundToURL('index.html');
const navStrategy = new NetworkFirst({
  cacheName: 'pages-cache',
  networkTimeoutSeconds: 5,
  plugins: [
    new ExpirationPlugin({maxEntries: 12, maxAgeSeconds: 60 * 60 * 24 * 7}),
    new CacheableResponsePlugin({statuses: [200]}),
  ],
});

// Prefer fresh HTML from network so deploys never trap users on deleted asset hashes; fall back offline
registerRoute(
  new NavigationRoute(
    async (options) => {
      try {
        const response = await navStrategy.handle(options);
        if (response && response.ok) return response;
      } catch {
        // Offline — fall through to precached shell
      }
      try {
        return await fallbackIndex(options);
      } catch {
        return fetch(options.request);
      }
    },
    {
      denylist: [/^\/api\//, /^\/assets\//, /^\/__\//],
    },
  ),
);

// Runtime cache for lazy JS/CSS chunks; reject HTML fallback responses so cache can never be poisoned
registerRoute(
  ({url, request}) =>
    url.origin === self.location.origin &&
    url.pathname.startsWith('/assets/') &&
    (request.destination === 'script' || request.destination === 'style'),
  new StaleWhileRevalidate({
    cacheName: 'assets-runtime-cache',
    plugins: [
      {
        cacheWillUpdate: async ({response}) => {
          if (!response || !response.ok) return null;
          const contentType = (response.headers.get('content-type') || '').toLowerCase();
          if (contentType.includes('text/html')) return null;
          return response;
        },
      },
      new ExpirationPlugin({maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 14}),
      new CacheableResponsePlugin({statuses: [200]}),
    ],
  }),
);

// Runtime cache for images with tight entry cap to protect low-memory/storage older tablets
registerRoute(
  ({url, request}) =>
    url.origin === self.location.origin &&
    request.destination === 'image' &&
    !url.pathname.startsWith('/api/'),
  new CacheFirst({
    cacheName: 'images-runtime-cache',
    plugins: [
      new ExpirationPlugin({maxEntries: 36, maxAgeSeconds: 60 * 60 * 24 * 14}),
      new CacheableResponsePlugin({statuses: [200]}),
    ],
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

// Background Web Push handler — wakes the SW even when the app/browser/screen is locked or closed
self.addEventListener('push', (event) => {
  const defaultIconUrl = new URL('/pwa-192x192.png', self.location.origin).href;
  const defaultImageUrl = new URL('/pwa-512x512.png', self.location.origin).href;
  let title = 'منصة المذاكرة';
  let body = 'لديك إشعار جديد في منصة المذاكرة.';
  let url = '/';
  let iconUrl = defaultIconUrl;
  let badgeUrl = defaultIconUrl;
  let imageUrl = defaultImageUrl;
  let tag = `study-push-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  let kind = '';
  let callId = '';
  let requireInteraction = false;

  const toSafeAssetUrl = (raw: unknown, fallback: string): string => {
    if (typeof raw !== 'string' || !raw.trim()) return fallback;
    try {
      const resolved = new URL(raw.trim(), self.location.origin);
      if (resolved.origin === self.location.origin) return resolved.href;
    } catch {
      // Fall back to default platform asset
    }
    return fallback;
  };

  if (event.data) {
    try {
      const payload = event.data.json() as {
        kind?: unknown;
        callId?: unknown;
        requireInteraction?: unknown;
        title?: unknown;
        body?: unknown;
        url?: unknown;
        tag?: unknown;
        icon?: unknown;
        badge?: unknown;
        image?: unknown;
      };
      if (typeof payload.kind === 'string') {
        kind = payload.kind.trim();
      }
      if (typeof payload.callId === 'string' && /^[a-zA-Z0-9_-]{4,128}$/.test(payload.callId.trim())) {
        callId = payload.callId.trim();
      }
      if (typeof payload.requireInteraction === 'boolean') {
        requireInteraction = payload.requireInteraction;
      }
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
      iconUrl = toSafeAssetUrl(payload.icon, defaultIconUrl);
      badgeUrl = toSafeAssetUrl(payload.badge, defaultIconUrl);
      imageUrl = toSafeAssetUrl(payload.image, defaultImageUrl);
    } catch {
      try {
        const text = event.data.text();
        if (text && text.trim()) {
          body = text.trim().slice(0, 280);
        }
      } catch {
        // Keep defaults
      }
    }
  }

  // Dismiss an existing incoming call notification when answered/cancelled/ended on another device
  if (kind === 'voice_call_close') {
    const closeTag = tag || (callId ? `voice-call-${callId}` : '');
    event.waitUntil(
      (async () => {
        if (!closeTag) return;
        const list = await self.registration.getNotifications({tag: closeTag}).catch(() => []);
        list.forEach((n) => n.close());
      })(),
    );
    return;
  }

  const isVoiceCall = kind === 'voice_call' && Boolean(callId);
  const options = {
    body,
    tag,
    renotify: true,
    requireInteraction: isVoiceCall ? true : requireInteraction,
    vibrate: isVoiceCall ? [450, 200, 450, 200, 450, 200, 450] : [200, 100, 200],
    icon: iconUrl,
    badge: badgeUrl,
    image: isVoiceCall ? undefined : imageUrl,
    lang: 'ar',
    dir: 'rtl' as const,
    timestamp: Date.now(),
    data: {url, kind: isVoiceCall ? 'voice_call' : '', callId},
    ...(isVoiceCall
      ? {
          actions: [
            {action: 'answer', title: 'رد على المكالمة'},
            {action: 'decline', title: 'رفض'},
          ],
        }
      : {}),
  } as NotificationOptions;

  event.waitUntil(
    self.registration.showNotification(title, options).catch(() =>
      self.registration.showNotification(title, {
        body,
        tag,
        requireInteraction: isVoiceCall ? true : requireInteraction,
        icon: iconUrl,
        badge: badgeUrl,
        data: {url, kind: isVoiceCall ? 'voice_call' : '', callId},
      }),
    ),
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  const swEvent = event as ExtendableEvent & {
    oldSubscription?: PushSubscription;
  };
  swEvent.waitUntil(
    (async () => {
      try {
        const existingKey = swEvent.oldSubscription?.options?.applicationServerKey;
        if (!existingKey) return;
        const fresh = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: existingKey,
        });
        const allClients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
        for (const client of allClients) {
          client.postMessage({type: 'PUSH_SUBSCRIPTION_CHANGED', subscription: fresh.toJSON()});
        }
      } catch {
        // Client will re-sync on next open
      }
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification.data || {}) as {
    url?: string;
    kind?: string;
    callId?: string;
  };
  const action = event.action || '';
  const isVoiceCall = data.kind === 'voice_call' && Boolean(data.callId);

  event.waitUntil(
    (async () => {
      const allClients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
      const existingClient = allClients.find(
        (c) => 'focus' in c && c.url.startsWith(self.location.origin),
      );

      // Handle Decline button without forcibly stealing focus when a tab is already open
      if (isVoiceCall && action === 'decline' && data.callId) {
        if (existingClient) {
          existingClient.postMessage({
            type: 'VOICE_CALL_ACTION',
            action: 'decline',
            callId: data.callId,
          });
          return;
        }
        if (self.clients.openWindow) {
          const declineUrl = new URL(
            `/?callAction=decline&callId=${encodeURIComponent(data.callId)}`,
            self.location.origin,
          ).href;
          await self.clients.openWindow(declineUrl);
        }
        return;
      }

      // Handle Answer button immediately via postMessage or by opening with ?callAction=answer
      if (isVoiceCall && action === 'answer' && data.callId) {
        if (existingClient) {
          await existingClient.focus();
          existingClient.postMessage({
            type: 'VOICE_CALL_ACTION',
            action: 'answer',
            callId: data.callId,
          });
          return;
        }
        if (self.clients.openWindow) {
          const answerUrl = new URL(
            `/?callAction=answer&callId=${encodeURIComponent(data.callId)}`,
            self.location.origin,
          ).href;
          await self.clients.openWindow(answerUrl);
        }
        return;
      }

      const targetPath = sanitizeNotificationUrl(data.url);
      const fullUrl = new URL(targetPath, self.location.origin).href;
      if (existingClient) {
        await existingClient.focus();
        if ('navigate' in existingClient && !isVoiceCall) {
          await existingClient.navigate(fullUrl).catch(() => {});
        }
        return;
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(fullUrl);
      }
    })(),
  );
});
