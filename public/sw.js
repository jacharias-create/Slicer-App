// Offline cache with self-healing updates.
// Bump VERSION on every deploy that changes app code: old caches are deleted
// on activate, and clients reload once (see main.jsx controllerchange).
const VERSION = 'slicer-v6-20261230-stress-capture'
const CACHE = VERSION
self.addEventListener('install', (e) => { self.skipWaiting() })
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  )
})
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return
  const url = new URL(e.request.url)
  if (url.origin !== location.origin) return
  // Navigations / HTML: network-first so a redeploy never serves a stale
  // shell pointing at old hashed assets (mixed old/new = broken kernel load).
  if (e.request.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html')) {
    e.respondWith(
      fetch(e.request).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)) }
        return res
      }).catch(() => caches.match(e.request))
    )
    return
  }
  // Hashed assets + WASM: cache-first (immutable names), fill cache from network.
  e.respondWith(
    caches.match(e.request).then((hit) => {
      const net = fetch(e.request).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)) }
        return res
      }).catch(() => hit)
      return hit || net
    })
  )
})
