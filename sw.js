// App shell and data: network first (so updates arrive), cache as the offline fallback.
// Files shared to the installed app arrive as a POST to share-target; the file is kept in the
// SHARE cache until the page picks it up. It never leaves the device.
const SHELL = 'bird-list-bridge-shell-v0.1.10';
const SHARE = 'bird-list-bridge-share';
const FILES = [
  './',
  'index.html',
  'terms.html',
  'styles.css',
  'js/convert.js',
  'js/config.js',
  'js/app.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/icon-180.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('bird-list-bridge-shell-') && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method === 'POST' && url.origin === location.origin && url.pathname.endsWith('/share-target')) {
    e.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== 'GET') return;

  if (url.origin === location.origin) {
    // no-cache: always revalidate with the server, so app files from different versions
    // never mix (GitHub Pages lets browsers reuse files for 10 minutes otherwise).
    e.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(SHELL).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('index.html'))),
    );
    return;
  }
});

async function receiveShare(req) {
  const form = await req.formData();
  const files = form.getAll('file').filter((f) => f instanceof File);
  const f = files[0];
  const text = ['title', 'text', 'url'].map((k) => form.get(k)).filter(Boolean).join(' ');
  const headers = {
    'x-name': encodeURIComponent(f ? f.name : ''), 'x-type': encodeURIComponent(f ? f.type : ''),
    'x-files': String(files.length), 'x-text': encodeURIComponent(text.slice(0, 300)),
  };
  const c = await caches.open(SHARE);
  await c.put('shared-file', new Response(f ? await f.arrayBuffer() : '', { headers }));
  return Response.redirect('./?shared=1', 303);
}
