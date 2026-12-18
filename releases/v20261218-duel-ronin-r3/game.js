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

  const STAGE_LABELS = { download: '通信', decrypt: '復号', cache: '保存', webgl: 'WebGL起動', unknown: '準備' };
  let preparedOnce = false;
  let swReady = false;

  retry.onclick = () => {
    retry.hidden = true;
    if (swReady) resumeFromFailedStage().catch(showFailure);
    else location.reload();
  };
  start().catch(showFailure);

  function saveBootDiag(info) {
    try {
      localStorage.setItem('battle3d_boot_diag', JSON.stringify({
        releaseId: release?.id || '',
        stage: info?.stage || 'unknown',
        file: info?.file || '',
        done: info?.done ?? 0,
        total: info?.total ?? 4,
        detail: String(info?.detail || '').slice(0, 80),
        timestamp: new Date().toISOString(),
      }));
    } catch {}
  }

  function showFailure(error) {
    progress.hidden = true;
    const stage = error?.stage || (preparedOnce ? 'webgl' : 'unknown');
    const file = error?.file || '';
    const label = STAGE_LABELS[stage] || '準備';
    const fileTag = file ? ` / ${file}` : '';
    const doneTag = typeof error?.done === 'number' ? ` (${error.done}/${error.total || 4}保存済)` : '';
    saveBootDiag({ stage, file, done: error?.done, total: error?.total, detail: error?.detail || error?.message });
    status.textContent = `${label}段階で停止しました${fileTag}${doneTag}。成功済みデータを維持して再開できます。`;
    retry.textContent = swReady ? '失敗箇所から再開' : '再試行';
    retry.hidden = false;
  }

  async function resumeFromFailedStage() {
    if (!preparedOnce) {
      status.textContent = '保存済みデータを確認して再開中…';
      await prepareGame();
      preparedOnce = true;
    }
    status.textContent = '戦場を読み込み中（WebGL起動）…';
    progress.value = 0;
    progress.hidden = false;
    await launchUnity();
    loading.hidden = true;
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

    swReady = true;
    await resumeFromFailedStage();
  }

  function prepareGame() {
    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = ({ data }) => {
        if (data.ready || data.failed) {
          channel.port1.close();
          if (data.ready) resolve();
          else reject(Object.assign(new Error('Game files unavailable'), {
            stage: data.stage || 'unknown',
            file: data.file || '',
            done: data.done,
            total: data.total,
            detail: data.detail || '',
          }));
        } else {
          progress.hidden = false;
          progress.value = data.done / Math.max(1, data.total);
          const stLabel = STAGE_LABELS[data.stage] || '保存';
          const fName = data.file ? ` [${data.file}]` : '';
          status.textContent = `オフライン用データを${stLabel}中（${data.done}/${data.total}）${fName}…`;
        }
      };
      serviceWorker.controller.postMessage('prepare', [channel.port2]);
    });
  }

  async function launchUnity() {
    const root = `./game/${release.id}/`;
    if (!self.createUnityInstance) {
      const loader = document.createElement('script');
      loader.src = root + release.game.loader;
      await new Promise((resolve, reject) => {
        loader.onload = resolve;
        loader.onerror = () => reject(Object.assign(new Error('Loader failed'), { stage: 'webgl', file: release.game.loader }));
        document.body.append(loader);
      });
    }
    const touch = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    const pixels = Math.max(1, canvas.clientWidth * canvas.clientHeight);
    // The mobile URP pipeline already scales the 3D scene to 72%. Keep the
    // canvas sharp for UI text while bounding the pixel cost on large screens.
    const pixelBudget = touch ? 1440 * 720 : 1920 * 1080;
    const devicePixelRatio = Math.min(self.devicePixelRatio || 1, touch ? 1.75 : 1.5, Math.sqrt(pixelBudget / pixels));
    try {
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
    } catch (e) {
      throw Object.assign(new Error('WebGL launch failed'), { stage: 'webgl', file: release.game.wasm, detail: String(e?.message || e) });
    }
  }
})();
