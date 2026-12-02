// Offline support: the page and its data are cached so the directory opens without a network.
// Map tiles and the map library come from other sites and are not cached here.
const CACHE = "mg-v71";
// Bump together with CACHE and the ?v= on upgrade.css / *.js in index.html.
const ASSET_VER = "71";
const SHELL = ["assets/fonts/passport-editorial-latin.woff2?v=" + ASSET_VER,"assets/fonts/passport-editorial-cjk.woff2?v=" + ASSET_VER,"back-to-top.js?v=" + ASSET_VER,"assets/fonts/passport-calligraphy.ttf?v=" + ASSET_VER,"./", "index.html", "upgrade.css?v=" + ASSET_VER, "city-names.js?v=" + ASSET_VER, "my-navigation.js?v=" + ASSET_VER, "i18n.js?v=" + ASSET_VER, "search-aliases.js?v=" + ASSET_VER, "guide-core.js?v=" + ASSET_VER, "upgrade.js?v=" + ASSET_VER, "passport-share.js?v=" + ASSET_VER, "restaurant-intro.js?v=" + ASSET_VER, "meal-photos.js?v=" + ASSET_VER, "trip-route.js?v=" + ASSET_VER, "cloud-sync.js?v=" + ASSET_VER, "guide-updates.js?v=" + ASSET_VER, "assets/passport-share-art.webp", "prices.json?v=" + ASSET_VER, "address-localization.js?v=" + ASSET_VER, "manifest.webmanifest", "icon.svg", "icon-192.png", "icon-512.png", "icon-maskable.png", "apple-touch-icon.png"];
self.addEventListener("install", e => {
  // cache:"reload" skips the browser HTTP cache, which can still hold the previous release for ~10 minutes
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("mg-") && k !== CACHE).map(async k => { const old=await caches.open(k); const current=await caches.open(CACHE); for(const req of await old.keys()){if(new URL(req.url).pathname.endsWith("/data.json") && !(await current.match(req)))await current.put(req,await old.match(req));} await caches.delete(k); }))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // Versioned assets (?v=...) are immutable per release: serve cache-first for instant repeat loads.
  if (url.searchParams.has("v") && req.mode !== "navigate") {
    e.respondWith(caches.open(CACHE).then(async c => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) {
        if (url.pathname.endsWith("/data.json") || url.pathname.endsWith("/updates.json")) {
          const old = await c.keys();
          await Promise.all(old.filter(k => new URL(k.url).pathname === url.pathname).map(k => c.delete(k)));
        }
        c.put(req, res.clone());
      }
      return res;
    }));
    return;
  }
  // HTML navigations stay network-first so new releases (?v= / DATA_VER) are picked up right away.
  if (req.mode === "navigate" || url.pathname.endsWith("/") || url.pathname.endsWith("/index.html")) {
    e.respondWith(fetch(req.url, { cache: "no-cache", credentials: "same-origin" }).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then(r => r || caches.match("index.html") || Response.error())));
    return;
  }
  // Unversioned static icons/manifest: stale-while-revalidate.
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(req);
    const net = fetch(req).then(res => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => hit || Response.error());
    return hit || net;
  }));
});
