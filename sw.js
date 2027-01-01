const shellRoot = './releases/v20270101-tab-r37/';
importScripts(`${shellRoot}release.js`, `${shellRoot}vault.js`);

const release = self.Battle3DRelease;
const prefix = `battle3d:${self.registration.scope}:`;
const cacheName = `${prefix}${release.id}`;
const files = Object.values(release.game);
const shell = ['index.html', 'style.css', 'release.js', 'game.js', 'vault.js'].map(file => shellRoot + file)
  .concat('./manifest.webmanifest', './icon-192.png', './icon-512.png');
const startPath = new URL('./', self.registration.scope).pathname;
const indexPath = new URL('./index.html', self.registration.scope).pathname;
let preparation;

/** 開いている画面へ、更新のダウンロードの進み具合を知らせる。 */
async function announce(info) {
  const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const page of pages) page.postMessage({ type: 'update', id: release.id, ...info });
}

function prepare(key, report, onBytes) {
  if (!preparation) preparation = Battle3DVault.cacheGame(self.registration.scope, release, key, report, onBytes).finally(() => { preparation = null; });
  return preparation;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(shell.map(path => new Request(new URL(path, self.registration.scope), { cache: 'reload' })));
    const key = await Battle3DVault.readKey();
    if (key) {
      try {
        announce({ percent: 0 });
        if (!await Battle3DVault.acceptsKey(key, release)) {
          // パスワードが変わった版。ここで止めると更新できなくなるので、入れるだけ入れて、開いた時に入力してもらう。
          await announce({ percent: 0, needsPassword: true });
          return;
        }
        const sizes = release.sizes || {};
        const total = files.reduce((sum, file) => sum + (sizes[file] || 1), 0);
        const got = {};
        let shown = 0;
        const show = () => {
          const percent = Math.min(99, Math.floor(files.reduce((sum, file) => sum + (got[file] || 0), 0) / total * 100));
          if (percent > shown) { shown = percent; announce({ percent }); }
        };
        await prepare(key, (done, count, stage, file) => {
          if (stage === 'cached') { got[file] = sizes[file] || 1; show(); }
        }, (file, size) => {
          if (sizes[file]) { got[file] = Math.min(size, sizes[file]); show(); }
        });
      } catch (error) {
        await announce({ failed: true, stage: error?.stage || 'unknown', detail: String(error?.detail || error?.message || '').slice(0, 80) });
        throw error;
      }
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
      await cache.match(url.href) || await caches.match(url.href) || new Response('Game file unavailable', { status: 404 })));
    return;
  }
  if (shell.some(path => new URL(path, self.registration.scope).pathname === url.pathname)) {
    event.respondWith(caches.open(cacheName).then(async cache => await cache.match(url.href) || fetch(event.request)));
  }
});
