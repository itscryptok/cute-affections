/* cuteyea service worker (Dec 20 2026) — installable PWA, always fresh.
   Core shell (HTML/JS/CSS/config/manifest) is NETWORK-FIRST so an
   installed PWA matches the website on every reopen; cache is only
   the offline fallback. Images are stale-while-revalidate. API
   traffic is network-only, never cached. New workers skipWaiting
   immediately, purge old caches, claim clients; the page reloads
   once on controllerchange — no reinstall, no manual Update tap. */
var VERSION = 'cuteyea-shell-v124';
var SHELL = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'splash.js',
  'config.js',
  'manifest.webmanifest',
  'logo.png',
  'logo-wide.png',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'apple-touch-icon.png'
];
var CORE = /(^|\/)(index\.html|app\.js|splash\.js|style\.css|config\.js|manifest\.webmanifest|sw\.js)$/;

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(VERSION)
      .then(function (cache) {
        return Promise.all(SHELL.map(function (url) {
          return fetch(new Request(url, { cache: 'reload' }))
            .then(function (res) { if (res && res.status === 200) return cache.put(url, res); })
            .catch(function () { /* precache is best-effort */ });
        }));
      })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        return key === VERSION ? null : caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('message', function (event) {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function isApiRequest(url) {
  return url.pathname.indexOf('/api/') !== -1 ||
    url.hostname.indexOf('cute-affections-api') !== -1;
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }

  // API / cross-origin: network only, never cached.
  if (url.origin !== self.location.origin || isApiRequest(url)) return;

  // Navigations + core shell: network-first (fresh = website),
  // cached shell only when offline.
  if (req.mode === 'navigate' || CORE.test(url.pathname)) {
    event.respondWith(
      fetch(req).then(function (res) {
        if (res && res.status === 200) {
          var copy = res.clone();
          caches.open(VERSION).then(function (cache) {
            cache.put(req.mode === 'navigate' ? 'index.html' : req, copy);
          });
        }
        return res;
      }).catch(function () {
        return caches.match(req, { ignoreSearch: true }).then(function (cached) {
          return cached || caches.match('index.html') || caches.match('./');
        });
      })
    );
    return;
  }

  // Images/other static assets: stale-while-revalidate.
  event.respondWith(
    caches.match(req).then(function (cached) {
      var network = fetch(req).then(function (res) {
        if (res && res.status === 200) {
          var copy = res.clone();
          caches.open(VERSION).then(function (cache) { cache.put(req, copy); });
        }
        return res;
      }).catch(function () { return cached; });
      return cached || network;
    })
  );
});
