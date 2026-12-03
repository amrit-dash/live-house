// Offline cache so the installed app opens without a network connection.
// Network first for pages/scripts/styles (edits show up straight away), cache as fallback.
const CACHE = 'live-house-v36';
const FILES = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'favicon.ico', 'icons/apple-touch-icon.png', 'icons/maskable-512.png', 'icons/favicon-32.png',
  'js/main.js', 'js/core/store.js', 'js/core/audio.js', 'js/core/render.js',
  'js/ui/components.js', 'js/ui/home.js', 'js/ui/ledbar.js', 'js/ui/schedule.js',
  'js/drivers/registry.js', 'js/drivers/godrej-aer/ble.js', 'js/drivers/godrej-aer/cbor.js', 'js/drivers/godrej-aer/driver.js', 'js/drivers/godrej-aer/protocol.js', 'js/ui/airfreshener.js',
  'js/drivers/zengge/protocol.js', 'js/drivers/zengge/ble.js', 'js/drivers/zengge/driver.js',
  'js/drivers/zengge/catalog.js', 'js/drivers/zengge/models.js', 'js/drivers/zengge/preview.js', 'js/drivers/zengge/scenes.js', 'js/drivers/zengge/live.js', 'js/drivers/zengge/sceneparams.js', 'js/drivers/zengge/timers.js', 'js/drivers/zengge/screensync.js', 'js/ui/screensync.js', 'js/drivers/zengge/daytimers.js',
  // Camera-fitted effect / music / mode models (loaded once by catalog.js).
  'data/effects.json', 'data/music.json', 'data/music.bin', 'data/modes.json',
];

// Add files one by one so a single missing file can't break install.
self.addEventListener('install', e => e.waitUntil(
  caches.open(CACHE)
    .then(c => Promise.allSettled(FILES.map(f => c.add(new Request(f, { cache: 'reload' })))))
    .then(() => self.skipWaiting())
));

self.addEventListener('activate', e => e.waitUntil(
  caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())
));

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  const isImage = /\.(png|svg|ico|webp)$/.test(new URL(req.url).pathname);
  if (isImage) {
    // Icons rarely change: cache first.
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return r; })));
    return;
  }
  e.respondWith(
    fetch(req).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return r;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(hit => hit || (req.mode === 'navigate' ? caches.match('index.html') : undefined)))
  );
});
