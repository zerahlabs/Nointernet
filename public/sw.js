/* Quiet Internet service worker.
 * - /api/feed: network-first with cache fallback (fresh when online, readable offline).
 * - Static shell: cache-first, versioned cache name; old caches removed on activate.
 * - Cross-origin requests (thumbnails, YouTube embeds) are never cached or intercepted.
 */
const VERSION = "qi-v4";
const SHELL_CACHE = `${VERSION}-shell`;
const FEED_CACHE = `${VERSION}-feed`;
const SHELL = [
  "/",
  "/index.html",
  "/styles.css",
  "/app.js",
  "/manifest.webmanifest",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith("qi-") && k !== SHELL_CACHE && k !== FEED_CACHE)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

async function networkFirstFeed(request) {
  const cache = await caches.open(FEED_CACHE);
  try {
    const response = await fetch(request, { cache: "no-cache" });
    if (response.ok) cache.put("/api/feed", response.clone());
    return response;
  } catch {
    const cached = await cache.match("/api/feed");
    if (cached) return cached;
    return new Response(JSON.stringify({ items: [], metadata: { message: "Offline and no saved feed yet." } }), {
      headers: { "content-type": "application/json" },
    });
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.ok && response.type === "basic") cache.put(request, response.clone());
    return response;
  } catch {
    const shell = await cache.match("/index.html");
    if (shell && request.mode === "navigate") return shell;
    return Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname === "/api/feed") {
    event.respondWith(networkFirstFeed(request));
    return;
  }
  if (url.pathname.startsWith("/api/")) return;
  event.respondWith(cacheFirst(request));
});
