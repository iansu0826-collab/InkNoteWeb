// 啟動主程式、處理無法啟動的情況，並管理離線版本的更新。
// 主程式啟動後要設定 document.documentElement.dataset.ready；失敗時發出 inknote-failed（detail 是錯誤）。
// 新版本下載完整時發出 inknote-update。主程式回到清單、而且都存好之後呼叫 inkNoteUpdate.apply()。
// 使用者按下更新時呼叫 inkNoteUpdate.applyNow()，會先請其他分頁存好；主程式要設定 inkNoteUpdate.leave。
(() => {
  const SLOW_MILLIS = 20_000;
  const UPDATE_EVERY = 10 * 60 * 1000; // 與 GitHub Pages 的快取時間相同
  const FETCH_MILLIS = 10_000;
  const RETRY_WAITS = [500, 1500]; // 第一次之後再試兩次
  const MAX_RELOADS = 2;
  const QUIET_MILLIS = 600;
  const RELOADS_KEY = 'inknote-boot-reloads';
  const MAIN = './src/app/main.js';
  // 啟動時一起載入的檔案。用到才載入的 import() 不算。
  const STATIC_IMPORTS = /^\s*(?:(?:import|export)\b[^;'"=()]*?\bfrom|import)\s*['"]([^'"]+)['"]/gm;
  const root = document.documentElement;
  const workers = navigator.serviceWorker;
  const isReady = () => root.dataset.ready !== undefined;
  let hasFailed = false;
  let isRecovering = false;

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

  const base = new URL('.', document.baseURI).href; // 網址可能帶有 ?mouse 或 index.html
  const pathOf = (url) => (url.startsWith(base) ? url.slice(base.length) : url);

  /** 下載一個檔案，失敗時重試。重試時不用瀏覽器暫存的內容，它可能就是壞的那一份。 */
  async function fetchText(url) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await fetch(url, { cache: attempt ? 'reload' : 'default', signal: AbortSignal.timeout(FETCH_MILLIS) });
        if (response.ok) return await response.text();
        throw new Error(String(response.status));
      } catch (error) {
        if (attempt >= RETRY_WAITS.length) throw new Error(/^\d+$/.test(error.message) ? error.message : '連不到');
        await new Promise((resolve) => setTimeout(resolve, RETRY_WAITS[attempt]));
      }
    }
  }

  /** 逐層下載啟動需要的檔案。回傳拿不到的檔案，例如「src/app/main.js（404）」。 */
  async function findMissing(urls) {
    const seen = new Set(urls);
    for (let level = [...urls]; level.length;) {
      const missing = [];
      const next = [];
      await Promise.all(level.map(async (url) => {
        try {
          const text = await fetchText(url);
          if (!new URL(url).pathname.endsWith('.js')) return;
          for (const [, target] of text.matchAll(STATIC_IMPORTS)) {
            const found = new URL(target, url).href;
            if (!seen.has(found)) next.push(found);
            seen.add(found);
          }
        } catch (error) {
          missing.push(`${pathOf(url)}（${error.message}）`);
        }
      }));
      if (missing.length) return missing;
      level = next;
    }
    return [];
  }

  /** 瀏覽器記錄中載入失敗的檔案。擴充功能可能只擋程式、不擋 fetch，這時只有這裡看得到。 */
  const blockedFiles = () => performance.getEntriesByType('resource')
    .filter((entry) => entry.name.startsWith(base) && /\.(js|css)$/.test(new URL(entry.name).pathname)
      && (entry.responseStatus === 0 || entry.responseStatus >= 400))
    .map((entry) => pathOf(entry.name));

  // 記在這個分頁，重新載入後才知道已經試過幾次。不能使用時當成已經試完，避免一直重新載入。
  function countReload() {
    try {
      const count = Number(sessionStorage.getItem(RELOADS_KEY)) || 0;
      if (count >= MAX_RELOADS) return false;
      sessionStorage.setItem(RELOADS_KEY, String(count + 1));
      return true;
    } catch {
      return false;
    }
  }
  function forgetReloads() {
    try {
      sessionStorage.removeItem(RELOADS_KEY);
    } catch { /* 不能使用時本來就沒有紀錄 */ }
  }

  /**
   * 有檔案沒載入時補下載，拿齊後重新載入：同一頁再 import 一次，Safari 可能沿用上次的失敗。
   * 回傳 null 代表正在重新載入，否則是沒載入的檔案，不知道是哪個時是空的陣列。
   */
  async function recover(urls) {
    const blocked = blockedFiles();
    isRecovering = true;
    document.getElementById('boot-title').textContent = '有檔案沒有載入，正在重試…';
    try {
      const missing = await findMissing(urls);
      if (missing.length) return missing;
      if (!countReload()) return blocked;
      location.reload();
      return null;
    } finally {
      isRecovering = false;
    }
  }

  // 使用中的版本若在別處被換掉，這一頁要等到 apply() 才重新載入，不打斷書寫。
  let isOutdated = false;
  let onSwitched = () => {};
  let isLeaving = false; // 已經為了別的分頁的更新存好，換了版本就重新載入
  const hadController = !!workers?.controller;

  function ask(worker, asksOthers) {
    return new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = (event) => resolve(event.data.ok);
      worker.postMessage({ type: 'activate', asksOthers }, [port2]);
    });
  }

  /** 換到已下載完整的新版本並重新載入。沒有新版本或還有其他分頁時回傳 false。 */
  async function apply({ asksOthers = false } = {}) {
    if (!workers) return false;
    if (!isOutdated) {
      const waiting = (await workers.getRegistration())?.waiting;
      if (!waiting || !workers.controller) return false;
      const switched = new Promise((resolve) => { onSwitched = () => resolve(true); });
      if (!(await within(ask(waiting, asksOthers), asksOthers ? 9000 : 3000, false))) return false;
      if (!(await within(switched, 5000, false))) return false;
    }
    location.reload();
    return true;
  }

  /** 使用者按下更新。回傳 false 代表還有其他畫面沒有存好或沒有回應。 */
  async function applyNow() {
    const registration = await workers.getRegistration();
    // 強制重新整理的頁面沒有控制者；新版本已經在別處啟用時也只需要重新載入。
    if (!workers.controller || (!registration?.waiting && !isOutdated)) {
      location.reload();
      return true;
    }
    return apply({ asksOthers: true });
  }

  /** 立刻檢查。回傳 'ready'（可以更新）、'latest' 或 'failed'（離線，或下載沒有完成）。 */
  async function check() {
    try {
      const registration = await workers.getRegistration();
      if (!registration) return 'failed';
      await registration.update();
      const next = registration.installing;
      if (next) {
        await new Promise((resolve) => {
          const settle = () => { if (next.state !== 'installing') resolve(); };
          next.addEventListener('statechange', settle);
          settle();
        });
        if (next.state === 'redundant') return 'failed';
      }
      if (!registration.waiting && !isOutdated) return 'latest';
      announce();
      return 'ready';
    } catch {
      return 'failed';
    }
  }

  window.inkNoteUpdate = { available: false, apply, applyNow, check: workers ? check : null, leave: async () => true };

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

  /** 舊版本還在提供這一頁的檔案時要求切換，Edge 會一直卡住，之後再要求也沒有用。所以等載入完，再多等一下。 */
  async function settle() {
    if (document.readyState !== 'complete') await within(new Promise((resolve) => addEventListener('load', resolve, { once: true })), 3000);
    await new Promise((resolve) => setTimeout(resolve, QUIET_MILLIS));
  }
  const hasWaiting = () => within(workers.getRegistration().then((it) => !!it?.waiting, () => false), 1000, false);

  async function start() {
    document.getElementById('boot-retry').addEventListener('click', async () => {
      forgetReloads();
      if (!(await apply().catch(() => false))) location.reload();
    });
    if (workers) {
      workers.addEventListener('controllerchange', () => {
        if (hadController) isOutdated = true;
        if (isLeaving) location.reload();
        onSwitched();
      });
      workers.addEventListener('message', (event) => {
        if (event.data?.type === 'update-ready') announce();
        if (event.data?.type !== 'leave') return;
        const [port] = event.ports;
        Promise.resolve(window.inkNoteUpdate.leave()).catch(() => false).then((ok) => {
          isLeaving = ok;
          port.postMessage({ ok });
        });
      });
      // 還沒載入主程式，這時換版本最安全。
      if (await hasWaiting()) {
        await settle();
        if (await within(apply().catch(() => false), 9000, false)) return;
        // 有其他分頁而沒有換成時，由畫面詢問使用者。
        if (await hasWaiting()) announce();
      }
    }
    // 重試中有自己的期限，結束時會說明是哪個檔案，所以重新計時。
    const watchSlow = () => setTimeout(() => {
      if (isRecovering) watchSlow();
      else showFailure('InkNote 開啟得比平常久', '主程式還沒有回應。');
    }, SLOW_MILLIS);
    watchSlow();
    // 主程式壞掉時也要能收到修好的版本，所以不等它。
    if (workers) watchUpdates().catch((error) => console.warn('無法準備離線使用', error));
    // 連不到時沒有 sheet；伺服器回傳 404 時 Edge 給的是空的 sheet。
    const styles = [...document.querySelectorAll('link[rel="stylesheet"]')].filter((link) => !link.sheet?.cssRules.length).map((link) => link.href);
    // 樣式補不回來時仍然啟動，畫面不整齊也比打不開好。
    if (styles.length && !(await recover(styles))) return;
    try {
      await import('./src/app/main.js');
    } catch (error) {
      const missing = await recover([new URL(MAIN, base).href]);
      if (!missing) return;
      if (missing.length) showFailure('InkNote 無法啟動', `沒有載入：${missing.slice(0, 3).join('、')}${missing.length > 3 ? ` 等 ${missing.length} 個檔案` : ''}`);
      else fail(error);
      return;
    }
    if (!styles.length) forgetReloads();
  }

  start();
})();
