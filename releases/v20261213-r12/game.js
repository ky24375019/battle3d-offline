(() => {
  const release = self.Battle3DRelease;
  const vault = self.Battle3DVault;
  const canvas = document.querySelector('#game');
  const loading = document.querySelector('#loading');
  const status = document.querySelector('#status');
  const unlock = document.querySelector('#unlock');
  const password = document.querySelector('#password');
  const progress = document.querySelector('#progress');
  const retry = document.querySelector('#retry');
  const update = document.querySelector('#update');
  const serviceWorker = navigator.serviceWorker;

  retry.onclick = () => location.reload();
  start().catch(showFailure);

  function showFailure() {
    progress.hidden = true;
    status.textContent = '準備できませんでした。通信できる状態で再試行してください。';
    retry.hidden = false;
  }

  async function start() {
    if (!serviceWorker || !self.crypto?.subtle) throw new Error('Secure browser context required');
    let controlled = Boolean(serviceWorker.controller);
    let resolveController;
    const firstController = new Promise(resolve => { resolveController = resolve; });
    serviceWorker.addEventListener('controllerchange', () => {
      if (controlled) location.reload();
      else {
        controlled = Boolean(serviceWorker.controller);
        if (controlled) resolveController();
      }
    });

    const registration = await serviceWorker.register('./sw.js', { updateViaCache: 'none' });
    function showUpdate() {
      if (!registration.waiting || !controlled) return;
      update.hidden = false;
      update.onclick = () => {
        update.disabled = true;
        registration.waiting?.postMessage('activate');
      };
    }
    function watchInstall(worker) {
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed') showUpdate();
        if (worker.state === 'redundant' && !controlled) showFailure();
      });
    }
    watchInstall(registration.installing);
    registration.addEventListener('updatefound', () => watchInstall(registration.installing));
    showUpdate();
    if (!controlled) await firstController;
    if (navigator.onLine) registration.update().catch(() => {});

    if (!await vault.readKey()) {
      status.textContent = '初回ダウンロード後は、通信なしで遊べます。';
      unlock.hidden = false;
      await new Promise((resolve, reject) => {
        unlock.onsubmit = async event => {
          event.preventDefault();
          const button = unlock.querySelector('button');
          button.disabled = true;
          try {
            const key = await vault.unlock(password.value.trim(), release);
            if (!key) {
              status.textContent = 'パスワードが違います。';
              password.select();
              return;
            }
            await vault.saveKey(key);
            password.value = '';
            unlock.hidden = true;
            resolve();
          } catch (error) {
            reject(error);
          } finally {
            button.disabled = false;
          }
        };
      });
    }

    status.textContent = 'ゲームデータを確認中…';
    await prepareGame();
    status.textContent = '戦場を読み込み中…';
    progress.value = 0;
    progress.hidden = false;
    await launchUnity();
    loading.hidden = true;
  }

  function prepareGame() {
    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = ({ data }) => {
        if (data.ready || data.failed) {
          channel.port1.close();
          if (data.ready) resolve();
          else reject(new Error('Game files unavailable'));
        } else {
          progress.hidden = false;
          progress.value = data.done / data.total;
          status.textContent = `オフライン用データを保存中（${data.done}/${data.total}）…`;
        }
      };
      serviceWorker.controller.postMessage('prepare', [channel.port2]);
    });
  }

  async function launchUnity() {
    const root = `./game/${release.id}/`;
    const loader = document.createElement('script');
    loader.src = root + release.game.loader;
    await new Promise((resolve, reject) => {
      loader.onload = resolve;
      loader.onerror = reject;
      document.body.append(loader);
    });
    const touch = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    const pixels = Math.max(1, canvas.clientWidth * canvas.clientHeight);
    // The mobile URP pipeline already scales the 3D scene to 72%. Keep the
    // canvas sharp for UI text while bounding the pixel cost on large screens.
    const pixelBudget = touch ? 1440 * 720 : 1920 * 1080;
    const devicePixelRatio = Math.min(self.devicePixelRatio || 1, touch ? 1.75 : 1.5, Math.sqrt(pixelBudget / pixels));
    await self.createUnityInstance(canvas, {
      dataUrl: root + release.game.data,
      frameworkUrl: root + release.game.framework,
      codeUrl: root + release.game.wasm,
      companyName: 'BaemonGAMES',
      productName: 'Battle3D Offline',
      productVersion: release.id,
      cacheControl: () => 'no-store',
      devicePixelRatio
    }, value => { progress.value = value; });
  }
})();
