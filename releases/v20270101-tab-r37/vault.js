(() => {
  const encoder = new TextEncoder();

  function openStore() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('Battle3DOffline', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('access');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function readKey() {
    const db = await openStore();
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction('access').objectStore('access').get('game');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  }

  async function saveKey(key) {
    const db = await openStore();
    try {
      await new Promise((resolve, reject) => {
        const transaction = db.transaction('access', 'readwrite');
        transaction.objectStore('access').put(key, 'game');
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  }

  function decodeBase64(value) {
    return Uint8Array.from(atob(value), character => character.charCodeAt(0));
  }

  async function unlock(password, release) {
    const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({
      name: 'PBKDF2', hash: 'SHA-256', salt: decodeBase64(release.salt), iterations: release.iterations
    }, material, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    return await acceptsKey(key, release) ? key : null;
  }

  async function acceptsKey(key, release) {
    try {
      const value = await decrypt(key, decodeBase64(release.check), `${release.id}/check`);
      return new TextDecoder().decode(value) === 'Battle3D';
    } catch (error) {
      if (error.name !== 'OperationError') throw error;
      return false;
    }
  }

  function decrypt(key, sealed, name) {
    return crypto.subtle.decrypt({
      name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: encoder.encode(name)
    }, key, sealed.subarray(12));
  }

  const cacheName = (scope, release) => `battle3d:${scope}:${release.id}`;
  const gameUrl = (scope, release, file) => new URL(`./game/${release.id}/${file}`, scope).href;

  async function isReady(scope, release) {
    const cache = await caches.open(cacheName(scope, release));
    return Boolean(await cache.match(gameUrl(scope, release, 'ready')));
  }

  /** 受け取った分を数えながら読む。途中で切れたら少し待ってやり直す。 */
  async function download(scope, release, file, onBytes) {
    const source = new URL(`./packages/${release.id}/${file}.enc`, scope);
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(source, { cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        if (!onBytes || !response.body) return new Uint8Array(await response.arrayBuffer());
        const reader = response.body.getReader();
        const parts = [];
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value);
          size += value.length;
          onBytes(size);
        }
        const whole = new Uint8Array(size);
        let at = 0;
        for (const part of parts) { whole.set(part, at); at += part.length; }
        return whole;
      } catch (error) {
        if (attempt >= 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1)));
      }
    }
  }

  /** ゲームのファイルを受け取り、鍵で開いて端末に保存する。済んだ分は飛ばす。 */
  async function cacheGame(scope, release, key, report, onBytes) {
    const files = Object.values(release.game);
    const cache = await caches.open(cacheName(scope, release));
    let completed = 0;
    for (const [index, file] of files.entries()) {
      const destination = gameUrl(scope, release, file);
      if (await cache.match(destination)) {
        completed++;
        report?.(completed, files.length, 'cached', file);
        continue;
      }
      report?.(completed, files.length, 'download', file);
      let sealed;
      try {
        sealed = await download(scope, release, file, onBytes && (size => onBytes(file, size)));
      } catch (e) {
        throw Object.assign(new Error(`download:${file}`), { stage: 'download', file, done: completed, total: files.length, detail: String(e?.message || e) });
      }

      report?.(completed, files.length, 'decrypt', file);
      let bytes;
      try {
        bytes = await decrypt(key, sealed, `${release.id}/${file}`);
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
    await cache.put(gameUrl(scope, release, 'ready'), new Response('ready'));
  }

  self.Battle3DVault = { readKey, saveKey, unlock, acceptsKey, decrypt, isReady, cacheGame };
})();
