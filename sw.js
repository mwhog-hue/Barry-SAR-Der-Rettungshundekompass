/* BARRY: beim Öffnen online prüfen, zuletzt geladene Fassung offline bereithalten.
   Cache-Name und Regeln hängen vom Ordner ab, nicht von der BARRY-Version. */
const scope = new URL(self.registration.scope);
const cacheName = `barry-offline:${scope.href}`;
const legacyCacheName = 'barry-demo-shell-v1';
const indexURL = new URL('index.html', scope).href;
const shellAssets = [
  'manifest.webmanifest', 'rhs-apple-touch-icon.png',
  'rhs-favicon-32.png', 'favicon.ico'
];
const assetDestinations = new Set([
  'style', 'script', 'image', 'font', 'manifest', 'worker'
]);

function inScope(url) {
  return url.origin === scope.origin && url.pathname.startsWith(scope.pathname);
}

function isAppPage(url) {
  if (!inScope(url)) return false;
  const path = url.pathname.slice(scope.pathname.length);
  return path === '' || /^[^/]+\.html?$/i.test(path);
}

function canStore(response, navigation) {
  return response.status === 200 && inScope(new URL(response.url))
    && !/\bno-store\b/i.test(response.headers.get('Cache-Control') || '')
    && (!navigation || /^(text\/html|application\/xhtml\+xml)\b/i.test(
      response.headers.get('Content-Type') || ''
    ));
}

async function prepareOffline() {
  const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const pages = tabs.map(tab => new URL(tab.url)).filter(isAppPage);
  const requests = new Map((pages.length ? pages : [new URL(indexURL)]).map(
    url => [url.href, true]
  ));
  for (const asset of shellAssets) requests.set(new URL(asset, scope).href, false);

  const cache = await caches.open(cacheName);
  await Promise.allSettled([...requests].map(async ([url, navigation]) => {
    const response = await fetch(url, { cache: 'no-cache' });
    if (canStore(response, navigation)) await cache.put(url, response);
  }));
}

self.addEventListener('install', event => {
  event.waitUntil(prepareOffline().catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  // Andere Installationen oder Apps auf derselben Domain behalten ihre Caches.
  event.waitUntil(self.clients.claim());
});

async function offlineResponse(request, navigation) {
  const url = new URL(request.url);
  const keys = [request];
  // Nur / und /index.html sind alternative Einstiege in denselben Ordner.
  // Eigenständige Staffelfassungen und andere Dateinamen haben getrennte Einträge.
  if (!url.search && (url.href === scope.href || url.href === indexURL)) {
    keys.push(url.href === scope.href ? indexURL : scope.href);
  }

  for (const name of [cacheName, legacyCacheName]) {
    if (!await caches.has(name)) continue;
    const cache = await caches.open(name);
    for (const key of keys) {
      const hit = await cache.match(key);
      if (hit && canStore(hit, navigation)) return hit;
    }
  }

  if (!navigation) return Response.error();
  return new Response('BARRY ist offline. Diese Ausgabe wurde auf diesem Gerät noch nicht geladen. Öffne dieselbe Adresse einmal mit Internetverbindung.', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('Range')) return;

  const url = new URL(request.url);
  const navigation = request.mode === 'navigate';
  if (!inScope(url) || (navigation ? !isAppPage(url) : !assetDestinations.has(request.destination))) return;

  const network = fetch(request, { cache: 'no-cache' });
  event.waitUntil(network.then(async response => {
    if (!canStore(response, navigation)) return;
    const copy = response.clone();
    const cache = await caches.open(cacheName);
    await cache.put(request, copy);
  }).catch(() => {}));

  event.respondWith(network.then(response => {
    if (response.status < 500) return response;
    return offlineResponse(request, navigation).then(
      fallback => fallback.ok ? fallback : response,
      () => response
    );
  }, () => offlineResponse(request, navigation).catch(() => Response.error())));
});
