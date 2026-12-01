// Minimal service worker: caches the app shell so the PWA opens offline (data and /api are never cached).
const CACHE = "pccontrol-v2";

// Notifications: the server sends an empty push ("tickle"); the text is fetched here (same approach as MI-GYM).
async function subId(endpoint) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
self.addEventListener("push", (e) => {
  e.waitUntil((async () => {
    let msg = { title: "PC CONTROL", body: "Tienes un aviso nuevo." };
    try {
      const sub = await self.registration.pushManager.getSubscription();
      if (sub) { const j = await (await fetch("/api/push/next?id=" + (await subId(sub.endpoint)), { cache: "no-store" })).json(); if (j && j.title) msg = j; }
    } catch { /* show the generic text */ }
    await self.registration.showNotification(msg.title, { body: msg.body, icon: "/icon-192.png?v=2", badge: "/icon-192.png?v=2" });
  })());
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true })
    .then((all) => (all.length ? all[0].focus() : self.clients.openWindow("/"))));
});
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/"]))); self.skipWaiting(); });
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  // Network first, cache as fallback: always fresh when online.
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match("/"))));
});
