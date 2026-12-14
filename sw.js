// অফলাইন সার্ভিস ওয়ার্কার
// - /api কখনো ক্যাশ হয় না (হিসাব সবসময় সার্ভার থেকে আসে, অফলাইনে অ্যাপ নিজের লোকাল কপি দেখায়)
// - নিজের পাতা ও ফাইল: আগে নেট, নেট না থাকলে ক্যাশ (নতুন ভার্সন সাথে সাথে পৌঁছায়)
// - বাইরের CDN ফাইল (Tailwind, আইকন, ফন্ট): আগে ক্যাশ
const CACHE_NAME = 'mohammadia-ledger-v11';
const CORE = ['./', './index.html', './ledger-core.js', './manifest.json'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function cachePut(req, res) {
  if (res && (res.ok || res.type === 'opaque')) {
    const copy = res.clone();
    caches.open(CACHE_NAME).then(c => c.put(req, copy));
  }
  return res;
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  if (sameOrigin && url.pathname.startsWith('/api/')) return; // সরাসরি নেটওয়ার্কে

  if (sameOrigin) {
    event.respondWith(
      fetch(req).then(res => cachePut(req, res)).catch(() =>
        caches.match(req).then(hit => hit || (req.mode === 'navigate' ? caches.match('./index.html') : Response.error()))
      )
    );
    return;
  }

  event.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => cachePut(req, res))));
});
