const shellRoot = './releases/v20261217-phase2-duel-heirloom-r1/';
importScripts(`${shellRoot}release.js`, `${shellRoot}vault.js`);

const release = self.Battle3DRelease;
const prefix = `battle3d:${self.registration.scope}:`;
const cacheName = `${prefix}${release.id}`;
const files = Object.values(release.game);
const shell = ['index.html', 'style.css', 'release.js', 'game.js', 'vault.js'].map(file => shellRoot + file)
  .concat('./manifest.webmanifest', './icon-192.png', './icon-512.png');
const readyMarker = new URL(`./game/${release.id}/ready`, self.registration.scope).href;
const startPath = new URL('./', self.registration.scope).pathname;
const indexPath = new URL('./index.html', self.registration.scope).pathname;
let preparation;

function gameUrl(file) {
  return new URL(`./game/${release.id}/${file}`, self.registration.scope).href;
}

async function cacheGame(key, report) {
  const cache = await caches.open(cacheName);
  let completed = 0;
  for (const [index, file] of files.entries()) {
    const destination = gameUrl(file);
    if (await cache.match(destination)) {
      completed++;
      report?.(completed, files.length, 'cached', file);
      continue;
    }
    report?.(completed, files.length, 'download', file);
    let sealed;
    try {
      const source = new URL(`./packages/${release.id}/${file}.enc`, self.registration.scope);
      const response = await fetch(source, { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      sealed = new Uint8Array(await response.arrayBuffer());
    } catch (e) {
      throw Object.assign(new Error(`download:${file}`), { stage: 'download', file, done: completed, total: files.length, detail: String(e?.message || e) });
    }

    report?.(completed, files.length, 'decrypt', file);
    let bytes;
    try {
      bytes = await Battle3DVault.decrypt(key, sealed, `${release.id}/${file}`);
    } catch (e) {
      throw Object.assign(new Error(`decrypt:${file}`), { stage: 'decrypt', file, done: completed, total: files.length, detail: 'DecryptError' });
    }

    report?.(completed, files.length, 'cache', file);
    try {
      const type = file.endsWith('.js') ? 'application/javascript' : 'application/octet-stream';
      await cache.put(destination, new Response(bytes, { headers: { 'Content-Type': type } }));
    } catch (e) {
      throw Object.assign(new Error(`cache:${file}`), { stage: 'cache', file, done: completed, total: files.length, detail: String(e?.name || e?.message || 'QuotaOrCacheError') });
    }
    completed++;
    report?.(completed, files.length, 'cached', file);
  }
  await cache.put(readyMarker, new Response('ready'));
}

function prepare(key, report) {
  if (!preparation) preparation = cacheGame(key, report).finally(() => { preparation = null; });
  return preparation;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(shell.map(path => new Request(new URL(path, self.registration.scope), { cache: 'reload' })));
    const key = await Battle3DVault.readKey();
    if (key) {
      if (!await Battle3DVault.acceptsKey(key, release)) throw new Error('Game key changed');
      await prepare(key);
    }
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(prefix) && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'activate') {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (event.data !== 'prepare' || !event.ports[0]) return;
  const port = event.ports[0];
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(cacheName);
      if (!await cache.match(readyMarker)) {
        const key = await Battle3DVault.readKey();
        if (!key || !await Battle3DVault.acceptsKey(key, release)) {
          throw Object.assign(new Error('Missing game key'), { stage: 'decrypt', file: 'release-key', done: 0, total: files.length, detail: 'KeyUnavailable' });
        }
        await prepare(key, (done, total, stage, file) => port.postMessage({ done, total, stage, file }));
      }
      port.postMessage({ ready: true });
    } catch (error) {
      port.postMessage({
        failed: true,
        stage: error?.stage || 'unknown',
        file: error?.file || '',
        done: error?.done ?? 0,
        total: error?.total ?? files.length,
        detail: String(error?.detail || error?.name || 'Error').slice(0, 80),
      });
    } finally {
      port.close();
    }
  })());
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (event.request.mode === 'navigate' && (url.pathname === startPath || url.pathname === indexPath)) {
    event.respondWith(caches.open(cacheName).then(cache => cache.match(new URL(`${shellRoot}index.html`, self.registration.scope))));
    return;
  }
  if (url.pathname.startsWith(`${startPath}game/`)) {
    event.respondWith(caches.open(cacheName).then(async cache =>
      await cache.match(url.href) || new Response('Game file unavailable', { status: 404 })));
    return;
  }
  if (shell.some(path => new URL(path, self.registration.scope).pathname === url.pathname)) {
    event.respondWith(caches.open(cacheName).then(async cache => await cache.match(url.href) || fetch(event.request)));
  }
});
