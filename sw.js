// Service worker: guarda o app no aparelho para funcionar sem internet.
// Ao publicar uma nova versão, aumente o número em CACHE.
const CACHE = 'palco-v1.4.0';
const ASSETS = [
  './', './index.html', './manifest.webmanifest',
  './css/app.css',
  './js/app.js', './js/config.js', './js/ui.js', './js/db.js', './js/engine.js', './js/engine-core.js', './js/worklet.js',
  './js/songs.js', './js/player.js', './js/stage.js', './js/textview.js', './js/chords.js', './js/lyrics.js',
  './js/importer.js', './js/demo.js', './js/backup.js', './js/pdfcifra.js', './js/github.js', './js/separar.js', './js/sepworker.js', './js/sepcore.js', './js/localfs.js', './js/folders.js', './js/reaper.js',
  './vendor/soundtouch.js', './vendor/fflate.js', './vendor/pdf.min.mjs', './vendor/pdf.worker.min.mjs', './vendor/lame.min.js',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(hit => {
      if (hit) return hit;
      return fetch(req).then(res => {
        if (res && res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      }).catch(() => req.mode === 'navigate' ? caches.match('./index.html') : Response.error());
    })
  );
});
