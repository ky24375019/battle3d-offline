// 横画面に固定する。iPhone は向きの固定を受け付けないので、縦のままなら画面ごと90度回し、指の位置も同じだけ読み替える。
self.Battle3DTurn = (() => {
  const canvas = document.querySelector('#game');
  const page = document.documentElement;
  const upright = matchMedia('(orientation: portrait)');
  const touch = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const realRect = canvas.getBoundingClientRect.bind(canvas);
  let wanted = false;
  let turned = false;

  function apply() {
    turned = wanted && touch && upright.matches;
    page.classList.toggle('turned', turned);
  }
  canvas.getBoundingClientRect = () => turned ? new DOMRect(0, 0, canvas.clientWidth, canvas.clientHeight) : realRect();
  for (const type of [self.Touch, self.MouseEvent]) {
    if (!type) continue;
    for (const name of ['client', 'page']) {
      const x = Object.getOwnPropertyDescriptor(type.prototype, `${name}X`);
      const y = Object.getOwnPropertyDescriptor(type.prototype, `${name}Y`);
      if (!x?.get || !y?.get || !x.configurable || !y.configurable) continue;
      Object.defineProperty(type.prototype, `${name}X`, { ...x, get() { return turned ? y.get.call(this) - realRect().top : x.get.call(this); } });
      Object.defineProperty(type.prototype, `${name}Y`, { ...y, get() { return turned ? realRect().right - x.get.call(this) : y.get.call(this); } });
    }
  }
  upright.addEventListener('change', apply);
  return {
    // パスワード入力の間は縦のまま。ゲームを開く時から横にする。
    start() {
      wanted = true;
      apply();
      try { screen.orientation?.lock?.('landscape').catch(() => {}); } catch {}
    }
  };
})();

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
  const note = document.querySelector('#note');
  const version = release.id.match(/r\d+$/)?.[0] || release.id;
  document.querySelector('#version').textContent = `版 ${version}`;
  const serviceWorker = navigator.serviceWorker;

  const STAGE_LABELS = { download: '通信', decrypt: '復号', cache: '保存', webgl: 'WebGL起動', unknown: '準備' };
  let preparedOnce = false;
  let swReady = false;
  let scope = '';
  let heldKey = null;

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

  /** パスワードの入力欄を出し、この版を開ける鍵が得られるまで待つ。 */
  async function askPassword(reason) {
    progress.hidden = true;
    retry.hidden = true;
    status.textContent = reason;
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
          heldKey = key;
          try { await vault.saveKey(key); } catch {} // 保存できなくても、今回はこの鍵で開ける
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

  async function resumeFromFailedStage() {
    if (!preparedOnce) {
      status.textContent = '保存済みデータを確認して再開中…';
      for (;;) {
        try {
          await prepareGame();
          break;
        } catch (error) {
          // 保存してある鍵がこの版に合わない。やり直しても直らないので、入れ直してもらう。
          if (error?.file !== 'release-key') throw error;
          await askPassword('この版を開くパスワードを入れてください。');
        }
      }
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
    scope = registration.scope;
    let noteTimer = 0;
    let needsPassword = false;
    function tell(text, { percent = 0, seconds = 0, failed = false } = {}) {
      clearTimeout(noteTimer);
      note.textContent = text;
      note.style.setProperty('--done', `${percent}%`);
      note.classList.toggle('failed', failed);
      note.hidden = !text;
      if (seconds) noteTimer = setTimeout(() => { note.hidden = true; }, seconds * 1000);
    }
    function showUpdate() {
      if (!registration.waiting || !controlled) return;
      tell('');
      if (needsPassword) update.textContent = '更新を適用（新しいパスワードが必要です）';
      update.hidden = false;
      update.onclick = () => {
        update.disabled = true;
        registration.waiting?.postMessage('activate');
      };
    }
    function watchInstall(worker) {
      if (!worker) return;
      if (controlled) tell('更新をダウンロード中…');
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed') showUpdate();
        if (worker.state !== 'redundant') return;
        if (!controlled) showFailure();
        else if (!registration.waiting && !note.classList.contains('failed')) tell('更新に失敗しました。押すと再開します', { failed: true });
      });
    }
    const FAILURES = { download: '通信が切れました', cache: '保存できませんでした（空き容量を確認）', decrypt: 'データを開けませんでした', key: 'パスワードが変わっています' };
    serviceWorker.addEventListener('message', ({ data }) => {
      if (data?.type !== 'update' || data.id === release.id || !controlled) return;
      if (data.needsPassword) { needsPassword = true; showUpdate(); return; }
      if (registration.waiting) return;
      if (data.failed) tell(`更新に失敗：${FAILURES[data.stage] || '原因不明'}。押すと再開します`, { failed: true });
      else tell(`更新をダウンロード中… ${data.percent}%`, { percent: data.percent });
    });
    let checkedAt = 0;
    async function checkForUpdate(say) {
      if (!navigator.onLine || registration.installing || registration.waiting) return;
      checkedAt = Date.now();
      try {
        await registration.update();
        if (say && !registration.installing && !registration.waiting) tell(`最新版です（${version}）`, { seconds: 5 });
      } catch {}
    }
    note.onclick = () => { if (note.classList.contains('failed')) { tell('更新を再開しています…'); checkForUpdate(false); } };
    // 開きっぱなしでも、画面に戻ってきた時に新しい版を探す
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && controlled && Date.now() - checkedAt > 5 * 60 * 1000) checkForUpdate(false);
    });
    watchInstall(registration.installing);
    registration.addEventListener('updatefound', () => watchInstall(registration.installing));
    showUpdate();
    if (!controlled) await firstController;
    checkForUpdate(true);

    if (!await vault.isReady(scope, release) && !await vault.readKey()) {
      await askPassword('初回ダウンロード後は、通信なしで遊べます。');
    }

    swReady = true;
    await resumeFromFailedStage();
  }

  /**
   * ゲームのデータはこのページで受け取って開く。iPhone の Safari をタブで開いた時は、
   * ページが保存した鍵をサービスワーカーから読めない（中身が null になる）ので、任せてはいけない。
   */
  async function prepareGame() {
    if (await vault.isReady(scope, release)) return;
    const key = heldKey || await vault.readKey();
    if (!key || !await vault.acceptsKey(key, release)) {
      throw Object.assign(new Error('Missing game key'), { stage: 'decrypt', file: 'release-key', done: 0, total: 4, detail: 'KeyUnavailable' });
    }
    const sizes = release.sizes || {};
    const all = Object.values(release.game).reduce((sum, file) => sum + (sizes[file] || 1), 0);
    let before = 0;
    progress.hidden = false;
    await vault.cacheGame(scope, release, key, (done, total, stage, file) => {
      if (stage === 'cached') { before += sizes[file] || 1; progress.value = before / all; }
      status.textContent = `オフライン用データを${STAGE_LABELS[stage] || '保存'}中（${done}/${total}）…`;
    }, (file, size) => { progress.value = (before + size) / all; });
  }

  async function launchUnity() {
    self.Battle3DTurn.start();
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
