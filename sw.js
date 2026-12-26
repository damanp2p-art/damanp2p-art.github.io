/* DAMAN P2P • Service Worker v1.7.1
   Network-first for HTML, JS, and CSS so updates are picked up immediately. */

const CACHE = "daman-p2p-v1.7.1";
const CORE_ASSETS = [
  "/", "/index.html", "/style.css", "/theme-init.js", "/pay-logos.js",
  "/manifest.json", "/terms.html", "/privacy.html", "/aml.html",
  "/refunds.html", "/acceptable-use.html", "/legal.css", "/legal.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) =>
      Promise.all(CORE_ASSETS.map((url) => c.add(url).catch(() => {})))
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k.startsWith("daman-p2p-") && k !== CACHE).map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET") return;
  if (url.pathname.startsWith("/api/")) return;
  if (url.origin !== self.location.origin) return;

  const accept = req.headers.get("accept") || "";
  const isHtml = accept.includes("text/html");
  const isJsOrCss = url.pathname.endsWith(".js") || url.pathname.endsWith(".css");

  if (isHtml || isJsOrCss) {
    event.respondWith(
      fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => caches.match(req, { ignoreSearch: true }).then((c) => c || (isHtml ? caches.match("/index.html") : undefined)))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.ok && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      });
    })
  );
});
