const CACHE = 'mymss-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => clients.claim())));

// Rede primeiro; o cache só entra quando está sem internet.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api')) return;
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok && r.status === 200) {
          const copy = r.clone();
          e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy)));
        }
        return r;
      })
      .catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || (e.request.mode === 'navigate' ? caches.match('/') : Response.error())),
  );
});

self.addEventListener('push', (e) => {
  const d = e.data?.json() ?? {};
  e.waitUntil((async () => {
    await fetch('/api/delivered', { method: 'POST', headers: { 'x-mss': '1' } }).catch(() => {});
    await self.registration.showNotification(d.title || 'MyMSS', {
      body: d.body, tag: `chat-${d.chatId}`, renotify: true, icon: '/icon-192.png', badge: '/icon-192.png', data: { chatId: d.chatId },
      requireInteraction: d.type === 'call', vibrate: d.type === 'call' ? [400, 200, 400, 200, 400, 200, 400] : [150],
    });
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const chatId = e.notification.data?.chatId;
    const [win] = await clients.matchAll({ type: 'window' });
    if (!win) return clients.openWindow('/#chat=' + chatId);
    await win.focus();
    win.postMessage({ open: chatId });
  })());
});
