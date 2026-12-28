const CACHE = 'motu-v2';
const K = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/';
const SHELL = ['/', '/static/styles.css', '/static/app.js', '/static/manifest.json', '/static/icons/icon-192.png',
  K + 'katex.min.css', K + 'katex.min.js', K + 'contrib/mhchem.min.js', K + 'contrib/auto-render.min.js',
  'https://cdn.jsdelivr.net/npm/marked@12.0.2/marked.min.js', 'https://cdn.jsdelivr.net/npm/dompurify@3.1.6/dist/purify.min.js'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.pathname.startsWith('/api/') || u.pathname === '/health') return;
  const save = res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(r, copy)); }
    return res;
  };
  e.respondWith(u.origin === location.origin
    ? fetch(r).then(save).catch(() => caches.match(r))
    : caches.match(r).then(hit => hit || fetch(r).then(save)));
});
