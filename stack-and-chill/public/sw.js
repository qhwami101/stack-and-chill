/* Service worker: installable app shell + web push. Plain JS (served as /sw.js). Never caches the API, media, sockets, or admin code. */
const VERSION = "v1";
const SHELL = `shell-${VERSION}`;
const NEVER = (p) => p.startsWith("/api/") || p.startsWith("/media/") || p === "/ws" || p.startsWith("/chunks/admin-") || p.startsWith("/admin");

self.addEventListener("install", (e) => { e.waitUntil(caches.open(SHELL).then((c) => c.addAll(["/", "/app.css", "/app.js", "/favicon.svg", "/icons/icon-192.png"])).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });

self.addEventListener("fetch", (e) => {
  const req = e.request; if (req.method !== "GET") return;
  const url = new URL(req.url); if (url.origin !== location.origin || NEVER(url.pathname)) return;
  const hashed = url.pathname.startsWith("/chunks/");
  if (hashed) { // content-hashed files never change: cache first
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(SHELL).then((c) => c.put(req, copy)); } return r; })));
    return;
  }
  // everything else (pages, app.js, app.css, icons): network first so deploys show up at once; cache is the offline fallback
  e.respondWith(fetch(req).then((r) => { if (r.ok && (req.mode === "navigate" || /\.(js|css|svg|png)$/.test(url.pathname))) { const copy = r.clone(); caches.open(SHELL).then((c) => c.put(req.mode === "navigate" ? "/" : req, copy)); } return r; })
    .catch(() => caches.match(req.mode === "navigate" ? "/" : req).then((hit) => hit || Response.error())));
});

/* Push carries no payload. Ask our own server (with the user's cookie) what happened, then show it. */
self.addEventListener("push", (e) => {
  e.waitUntil((async () => {
    let items = [];
    try { const r = await fetch("/api/push/pending", { credentials: "same-origin", cache: "no-store" }); if (r.ok) items = await r.json(); } catch { /* offline: fall through to generic */ }
    if (!Array.isArray(items) || items.length === 0) items = [{ title: "New activity", body: "Open the app to see what's new.", url: "/", tag: "generic" }];
    await Promise.all(items.slice(0, 5).map((n) => self.registration.showNotification(String(n.title || "New activity"), { body: String(n.body || ""), tag: String(n.tag || "n"), icon: "/icons/icon-192.png", badge: "/icons/icon-192.png", data: { url: typeof n.url === "string" && n.url.startsWith("/") ? n.url : "/" } })));
  })());
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => { for (const c of cs) { if ("focus" in c) { c.navigate(url).catch(() => undefined); return c.focus(); } } return self.clients.openWindow(url); }));
});
