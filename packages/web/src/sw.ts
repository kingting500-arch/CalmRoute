/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { NetworkFirst } from 'workbox-strategies';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};
clientsClaim();
self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') void self.skipWaiting();
});
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);
registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), {
  denylist: [/^\/api(?:\/|$)/, /^\/u\.js(?:\?|$)/],
}));

// Only public, locale-keyed summaries are safe in a URL-only cache. Private
// network-first reads live in Dexie, scoped to the validated guest, never SSE.
registerRoute(({ sameOrigin, url }) => sameOrigin && url.pathname === '/api/demos'
  && ['zh-CN', 'zh-TW', 'en'].includes(url.searchParams.get('locale') ?? ''),
  new NetworkFirst({ cacheName: 'calmroute-demos-v1', networkTimeoutSeconds: 3 }));

// A disconnected PWA still loads its shell. Never cache or replay analytics.
registerRoute(({ sameOrigin, url }) => sameOrigin && url.pathname === '/u.js',
  ({ request }) => fetch(request).catch(() => new Response('', {
    headers: { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' },
  })));
