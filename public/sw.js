// Mostra os avisos de mensagem, mesmo com o MyMSS fechado no navegador.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(clients.claim()));
self.addEventListener('push', (e) => {
  const d = e.data?.json() ?? {};
  e.waitUntil(self.registration.showNotification(d.title || 'MyMSS', { body: d.body, tag: d.tag, renotify: !!d.tag, icon: '/icon-192.png', badge: '/icon-192.png', data: { chatId: d.chatId } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const { chatId } = e.notification.data ?? {};
    const [win] = await clients.matchAll({ type: 'window' });
    if (!win) return clients.openWindow(chatId ? '/#chat=' + chatId : '/');
    await win.focus();
    if (chatId) win.postMessage({ open: chatId });
  })());
});
