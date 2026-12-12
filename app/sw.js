/* 離線用：把 App 本身存在手機裡；資料與狀態由 app.js 存在 localStorage。 */
const CACHE = 'lb-v19';
const LIBS = ['https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js'];   // 掃描用，離線也要能用
const SHELL = ['./', 'index.html', 'admin.html', 'styles.css', 'app.js', 'model.js', 'fake-backend.js', 'seatmap.js', 'seat-xlsx.js', 'hall-detect.js', 'manifest.webmanifest', 'icon.svg'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL).then(() => Promise.all(LIBS.map(u => fetch(u, { mode: 'no-cors' }).then(r => c.put(u, r)).catch(() => {}))))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (LIBS.includes(e.request.url)) { e.respondWith(caches.match(e.request.url).then(r => r || fetch(e.request))); return; }
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.searchParams.has('a')) return;   // API 不快取
  // 先用網路（拿到最新版），失敗再用手機裡的
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
