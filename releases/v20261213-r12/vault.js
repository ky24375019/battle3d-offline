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

  self.Battle3DVault = { readKey, saveKey, unlock, acceptsKey, decrypt };
})();
