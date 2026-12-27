// CACHE_NAME and SHELL are injected by Vite. A new version waits for existing
// editors to close so lazy chunks always match the document that loaded them.
const prefix = "thatswrite-shell-";
const cacheName = prefix + CACHE_NAME;
const shell = new Set(SHELL);
const pluginCaches = new Set(Object.values(PLUGIN_ROUTES));

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.addAll(SHELL.map((path) => new Request(path, { cache: "reload" })))),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (
          (name.startsWith(prefix) && name !== cacheName) ||
          (name.startsWith("thatswrite-plugin-") && !pluginCaches.has(name))
        )
          await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  const entry = request.mode === "navigate" && ["/", "/index.html"].includes(url.pathname);
  // Never create cache entries from launch URLs, user files or image requests.
  const path = entry ? "/" : url.pathname + url.search;
  const plugin = PLUGIN_ROUTES[path];
  if (plugin) {
    // Only explicit installs go to the network. A missing or removed package
    // must never redownload itself after a reload or an offline cache eviction.
    if (request.cache !== "no-store") {
      event.respondWith(
        caches.match(path, { cacheName: plugin }).then((hit) => hit ?? Response.error()),
      );
    }
    return;
  }
  if (!shell.has(path)) return;
  event.respondWith(
    caches.open(cacheName).then(async (cache) => (await cache.match(path)) ?? fetch(request)),
  );
});
