/* =========================================================
   call you — STAR GROUP | Service Worker (sw.js)
   Auto-Update Cache untuk index.html, style.css & app.js
   ========================================================= */

const CACHE_NAME = "callyou-stargroup-v3.1";

const PRECACHE_ASSETS = [
  "./",
  "./index.html",
  "./style.css?v=20261130",
  "./app.js?v=20261130",
  "./manifest.json",
  "./Gemini_Generated_Image_dbfrdndbfrdndbfr.jpeg"
];

// 1. Install & langsung aktifkan versi baru tanpa menunggu tab ditutup
self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(PRECACHE_ASSETS).catch(() => {});
    })
  );
});

// 2. Activate & hapus seluruh cache versi lama
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

// 3. Fetch Strategy:
// - Lewati request Firebase, Auth, & API harga pasar live
// - Network-First (no-cache) untuk file utama (.html, .css, .js, manifest.json)
// - Cache-First untuk aset statis (logo, ikon, gambar)
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  // Jangan intercept koneksi Firebase, Auth, CDN, atau API data pasar real-time
  if (
    url.hostname.includes("firebaseio.com") ||
    url.hostname.includes("firebaseapp.com") ||
    url.hostname.includes("googleapis.com") ||
    url.hostname.includes("gstatic.com") ||
    url.hostname.includes("unpkg.com") ||
    url.hostname.includes("finance.yahoo.com") ||
    url.hostname.includes("tradingview.com") ||
    url.hostname.includes("indexalpha.id")
  ) {
    return;
  }

  const isAppShell =
    req.mode === "navigate" ||
    url.pathname.endsWith(".html") ||
    url.pathname.endsWith(".css") ||
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith("manifest.json");

  if (isAppShell) {
    // Network-First: paksa cek versi terbaru dari server, fallback ke cache jika offline
    event.respondWith(
      fetch(req, { cache: "no-cache" })
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const copy = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return networkRes;
        })
        .catch(() =>
          caches
            .match(req, { ignoreSearch: true })
            .then((cached) => cached || caches.match("./index.html"))
        )
    );
    return;
  }

  // Cache-First untuk logo & gambar statis
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200 && url.origin === self.location.origin) {
            const copy = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return networkRes;
        })
        .catch(() => new Response("", { status: 404, statusText: "Offline" }));
    })
  );
});
