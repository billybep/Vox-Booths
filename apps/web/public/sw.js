/* VoxBooths service worker: web push only ("live now" and doorbell alerts; apps/api/src/routes/live.ts).
   No caching and no fetch handler, so it never changes how pages load. The payload is JSON { title, body, url, tag }
   encrypted by the API (RFC 8291); the browser decrypts it before this runs. Only same-site paths are opened. */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let data = {}
  try { data = event.data ? event.data.json() : {} } catch { data = {} }
  const title = typeof data.title === 'string' && data.title ? data.title.slice(0, 120) : 'VoxBooths'
  const url = typeof data.url === 'string' && /^\/(?!\/)/.test(data.url) ? data.url : '/'
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof data.body === 'string' ? data.body.slice(0, 240) : '',
    tag: typeof data.tag === 'string' ? data.tag.slice(0, 80) : undefined,
    icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = new URL(event.notification.data && event.notification.data.url || '/', self.location.origin).href
  event.waitUntil((async () => {
    const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const tab of tabs) if (tab.url === target && 'focus' in tab) return tab.focus()
    return self.clients.openWindow(target)
  })())
})
