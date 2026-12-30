// Runs on the phone, also while the app is closed there: shows notifications and opens the right chat.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const windows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });

self.addEventListener('push', (e) => e.waitUntil((async () => {
  let n = {};
  try { n = e.data.json(); } catch { /* still show something, or the phone turns notifications off */ }
  // No sound while the person is already looking at the app.
  const quiet = !n.loud && (await windows()).some((w) => w.visibilityState === 'visible');
  await self.registration.showNotification(n.title || 'NinjaCtrl Harness', { body: n.body || 'Something happened in a chat.', icon: '/logo.png', tag: n.chat || 'harness', renotify: !quiet, data: { chat: n.chat }, ...(quiet && { silent: true }) });
})()));

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const { chat } = e.notification.data ?? {};
  e.waitUntil((async () => {
    const open = (await windows())[0];
    if (!open) return self.clients.openWindow(chat ? `/?chat=${encodeURIComponent(chat)}` : '/');
    await open.focus();
    if (chat) open.postMessage({ open: chat });
  })());
});
