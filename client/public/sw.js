// PawGuard service worker: shows push alerts. Every push must show a notification (iOS requires it).
self.addEventListener('push', (e) => {
  let d = { title: 'PawGuard', body: 'You have a new alert.' }
  try { if (e.data) d = e.data.json() } catch {}
  e.waitUntil(self.registration.showNotification(d.title, { body: d.body, icon: '/icon-192.png', badge: '/icon-192.png' }))
})
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  e.waitUntil(clients.matchAll({ type: 'window' }).then((l) => (l.length ? l[0].focus() : clients.openWindow('/'))))
})
