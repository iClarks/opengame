const cacheName = 'opengame-bundles-v1';

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

function ranged(response, request) {
  const header = request.headers.get('range');
  if (!header || response.status !== 200) return Promise.resolve(response);
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match) return Promise.resolve(response);
  return response.arrayBuffer().then(buffer => {
    const bytes = new Uint8Array(buffer);
    let start = match[1] ? Number(match[1]) : 0;
    let end = match[2] ? Number(match[2]) : bytes.length - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start > end || start >= bytes.length) {
      return new Response(null, { status: 416, headers: { 'content-range': `bytes */${bytes.length}` } });
    }
    end = Math.min(end, bytes.length - 1);
    const slice = bytes.subarray(start, end + 1);
    const headers = new Headers(response.headers);
    headers.set('content-range', `bytes ${start}-${end}/${bytes.length}`);
    headers.set('content-length', String(slice.byteLength));
    headers.set('accept-ranges', 'bytes');
    return new Response(slice, { status: 206, headers });
  });
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (!url.pathname.startsWith('/bundle/')) return;
  event.respondWith(caches.open(cacheName).then(async cache => {
    const hit = await cache.match(event.request, { ignoreSearch: true });
    if (!hit) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    return ranged(hit, event.request);
  }));
});
