// Only for notifications: this worker never touches pages or video.
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json(); } catch { /* an empty message */ }
  e.waitUntil(self.registration.showNotification(d.title || 'Afterglow', { body: d.body || '', tag: d.tag, icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url || '/' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close(); const url = new URL(e.notification.data?.url || '/', self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => { const c = list.find(x => x.url.startsWith(self.location.origin)); if (c) return c.focus().then(w => w.navigate ? w.navigate(url.href) : w); return self.clients.openWindow(url.href); }));
});
