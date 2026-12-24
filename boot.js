// 啟動主程式、處理無法啟動的情況，並管理離線版本的更新。
// 主程式啟動後要設定 document.documentElement.dataset.ready；失敗時發出 inknote-failed（detail 是錯誤）。
// 新版本下載完整時發出 inknote-update。主程式回到清單、而且都存好之後呼叫 inkNoteUpdate.apply()。
(() => {
  const SLOW_MILLIS = 20_000;
  const UPDATE_EVERY = 60 * 60 * 1000;
  const root = document.documentElement;
  const workers = navigator.serviceWorker;
  const isReady = () => root.dataset.ready !== undefined;
  let hasFailed = false;

  function showFailure(title, detail) {
    if (isReady() || hasFailed) return;
    hasFailed = true;
    document.getElementById('boot-title').textContent = title;
    document.getElementById('boot-detail').textContent = detail;
    document.getElementById('boot-failed').hidden = false;
  }
  const fail = (error) => showFailure('InkNote 無法啟動', String(error?.message ?? error ?? '不明的錯誤'));

  addEventListener('error', (event) => fail(event.error ?? event.message));
  addEventListener('unhandledrejection', (event) => fail(event.reason));
  addEventListener('inknote-failed', (event) => fail(event.detail));

  /** 期限內沒有結果時回傳 fallback。 */
  const within = (promise, millis, fallback) =>
    Promise.race([promise, new Promise((resolve) => setTimeout(resolve, millis, fallback))]);

  // 使用中的版本若在別處被換掉，這一頁要等到 apply() 才重新載入，不打斷書寫。
  let isOutdated = false;
  let onSwitched = () => {};
  const hadController = !!workers?.controller;

  function ask(worker) {
    return new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = (event) => resolve(event.data.ok);
      worker.postMessage({ type: 'activate' }, [port2]);
    });
  }

  /** 換到已下載完整的新版本並重新載入。沒有新版本或還有其他分頁時回傳 false。 */
  async function apply() {
    if (!workers) return false;
    if (!isOutdated) {
      const waiting = (await workers.getRegistration())?.waiting;
      if (!waiting || !workers.controller) return false;
      const switched = new Promise((resolve) => { onSwitched = () => resolve(true); });
      if (!(await within(ask(waiting), 3000, false))) return false;
      if (!(await within(switched, 5000, false))) return false;
    }
    location.reload();
    return true;
  }

  window.inkNoteUpdate = { available: false, apply };

  function announce() {
    window.inkNoteUpdate.available = true;
    dispatchEvent(new Event('inknote-update'));
  }

  async function watchUpdates() {
    const registration = await workers.register('./sw.js', { scope: './', updateViaCache: 'none' });
    let checkedAt = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || Date.now() - checkedAt < UPDATE_EVERY) return;
      checkedAt = Date.now();
      registration.update().catch(() => {}); // 離線時照常使用
    });
  }

  async function start() {
    document.getElementById('boot-retry').addEventListener('click', async () => {
      if (!(await apply().catch(() => false))) location.reload();
    });
    if (workers) {
      workers.addEventListener('controllerchange', () => {
        if (hadController) isOutdated = true;
        onSwitched();
      });
      workers.addEventListener('message', (event) => {
        if (event.data?.type === 'update-ready') announce();
      });
      // 還沒載入主程式，這時換版本最安全。
      if (await within(apply().catch(() => false), 9000, false)) return;
    }
    setTimeout(() => showFailure('InkNote 開啟得比平常久', '主程式還沒有回應。'), SLOW_MILLIS);
    // 主程式壞掉時也要能收到修好的版本，所以不等它。
    if (workers) watchUpdates().catch((error) => console.warn('無法準備離線使用', error));
    try {
      await import('./src/app/main.js');
    } catch (error) {
      fail(error);
    }
  }

  start();
})();
