import { StoreError, isConnectionLoss, toStoreError } from './errors.js';
import { DB_NAME, MIGRATIONS, migrate } from './schema.js';

/** 把請求包成 Promise。只有請求的 Promise 可以在交易中等待。 */
export const result = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const connectionLost = (message) => new DOMException(message, 'ConnectionLost');

/** 一個期限分成幾次檢查。 */
const CHECKS = 10;
/** 每個寫入多給的時間。提交大量內容時，在完成之前不會有任何事件。 */
const MILLIS_PER_WRITE = 2;

/**
 * 資料庫連線。中斷時下次使用會重新連線；絕不刪除資料庫。
 *
 * @param onVersionChange 較新的 App 要升級資料庫。收到後要盡快寫完並呼叫 close。
 * @param stallMillis 這麼久沒有任何事件就當成連線中斷。
 */
export class Connection {
  #indexedDB;
  #onVersionChange;
  #name;
  #migrations;
  #blockedMillis;
  #db = null;
  #opening = null;
  #closed = false;
  #hasOpened = false;
  #stallMillis;
  /** 收到的事件數。任何交易的事件都算，因為交易可能只是在等前一個結束。 */
  #events = 0;

  constructor(indexedDB, onVersionChange, options = {}) {
    const { name = DB_NAME, migrations = MIGRATIONS, blockedMillis = 10_000, stallMillis = 10_000 } = options;
    if (!indexedDB) throw new StoreError('unavailable');
    this.#indexedDB = indexedDB;
    this.#onVersionChange = onVersionChange;
    this.#name = name;
    this.#migrations = migrations;
    this.#blockedMillis = blockedMillis;
    this.#stallMillis = stallMillis;
  }

  async open() {
    if (this.#db) return this.#db;
    if (this.#closed) throw new StoreError('closed');
    this.#opening ??= this.#connect().finally(() => (this.#opening = null));
    return this.#opening;
  }

  /**
   * 太久沒有任何事件時呼叫 onStall。回傳停止的函式。
   *
   * 以檢查的次數計算，不看經過的時間。某一次檢查來得太晚，代表 App 在背景被凍結或正在忙，積壓的事件還沒處理，所以重新計算。
   */
  #watch(onStall, allowance = () => 0) {
    const interval = this.#stallMillis / CHECKS;
    let seen = this.#events;
    let quiet = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const isLate = now - last > interval * 3 + 50;
      last = now;
      if (isLate || seen !== this.#events) {
        seen = this.#events;
        quiet = 0;
      } else if (++quiet * interval >= this.#stallMillis + allowance()) {
        clearInterval(timer);
        onStall();
      }
    }, interval);
    return () => clearInterval(timer);
  }

  #connect() {
    return new Promise((resolve, reject) => {
      const request = this.#indexedDB.open(this.#name, this.#migrations.length);
      let timer = null;
      let givenUp = false;
      let failure = null;
      const giveUp = (error) => {
        givenUp = true;
        fail(error);
      };
      const stop = this.#watch(() => giveUp(connectionLost('開啟資料庫沒有回應')), () =>
        // 等待其他分頁關閉時由 blockedMillis 決定；升級途中不會有事件，所以多給一些時間。
        timer !== null ? Infinity : request.transaction ? this.#stallMillis * 5 : 0,
      );
      const fail = (error) => {
        clearTimeout(timer);
        stop();
        reject(error);
      };
      request.onblocked = () => {
        if (givenUp) return;
        // 其他分頁收到通知後會先寫完再關閉，所以給它一點時間。
        timer ??= setTimeout(() => giveUp(new StoreError('blocked')), this.#blockedMillis);
      };
      request.onupgradeneeded = (event) => {
        this.#events++;
        clearTimeout(timer);
        timer = null;
        try {
          // 使用途中資料庫被清除了。不可默默換成空的，否則畫面上的內容會存不進去，編號也會重複。
          if (event.oldVersion === 0 && this.#hasOpened) throw new StoreError('missing', '這台裝置上的筆記資料已被清除');
          migrate(request.result, request.transaction, event.oldVersion, this.#migrations);
        } catch (error) {
          failure = error;
          request.transaction.abort();
        }
      };
      request.onerror = () => fail(failure ?? request.error);
      request.onsuccess = () => {
        this.#events++;
        clearTimeout(timer);
        stop();
        const db = request.result;
        if (givenUp || this.#closed) {
          db.close();
          reject(new StoreError('closed'));
          return;
        }
        db.addEventListener('close', () => this.#forget(db));
        db.onversionchange = () => this.#onVersionChange();
        this.#hasOpened = true;
        this.#db = db;
        resolve(db);
      };
    });
  }

  #forget(db) {
    if (this.#db === db) this.#db = null;
  }

  /**
   * 執行一個交易，確定寫入儲存裝置後才算成功，失敗時完全沒有寫入。
   *
   * body 必須先讀完需要的資料，再一次發出所有寫入，中間與之後都不可等待。這樣即使交易提早結束，也不會只寫入一半。
   * 連線中斷時分不出有沒有寫入，會自動再試一次，所以 body 重複執行的結果必須相同。舊的交易若還會完成，一定排在新的前面，
   * 因為同一份資料的寫入由資料庫依序執行。
   *
   * 失敗時，只要有任何一次可能已經寫入，錯誤的 isUncertain 就是 true。
   */
  async run(names, mode, body, { attempts = 2 } = {}) {
    let isUncertain = false;
    for (let attempt = 1; ; attempt++) {
      let db = null;
      const state = { isIssued: false };
      try {
        db = await this.open();
        return await this.#transact(db, names, mode, body, state);
      } catch (error) {
        const isLost = isConnectionLoss(error);
        isUncertain ||= isLost && state.isIssued;
        if (isLost && db) {
          this.#forget(db);
          db.close();
        }
        if (!isLost || attempt >= attempts) throw toStoreError(error, isUncertain);
      }
    }
  }

  /** state.isIssued 代表所有寫入都已經發出，之後的失敗可能其實已經寫入。 */
  async #transact(db, names, mode, body, state) {
    const tx = db.transaction(names, mode, { durability: 'strict' });
    let writes = 0;
    let isOver = false;
    const progress = () => this.#events++;
    /** 記下每個請求的進展。 */
    const tracked = (source) => {
      const call = (method) => (...args) => {
        const request = source[method](...args);
        request.addEventListener?.('success', progress);
        return request;
      };
      const write = (method) => (...args) => (writes++, call(method)(...args));
      return {
        get: call('get'),
        getAll: call('getAll'),
        getAllKeys: call('getAllKeys'),
        put: write('put'),
        delete: write('delete'),
        index: (name) => tracked(source.index(name)),
      };
    };
    const table = (name) => {
      // 已經放棄的交易之後才有回應時，不可再繼續。
      if (isOver) throw connectionLost('交易已經放棄');
      return tracked(tx.objectStore(name));
    };
    let lose;
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = () => (progress(), resolve());
      tx.onabort = () => (progress(), reject(tx.error ?? new DOMException('交易中止', 'AbortError')));
      // 連線中斷時交易的事件不一定會來。
      lose = () => reject(connectionLost('連線中斷'));
      db.addEventListener('close', lose);
    });
    const stop = this.#watch(lose, () => writes * MILLIS_PER_WRITE);
    const work = async () => {
      const value = await body(table);
      if (mode === 'readwrite' && !isOver) {
        state.isIssued = writes > 0;
        try {
          // 不必等所有請求回應才提交。仍有任何一個失敗時，整個交易都不算。
          tx.commit?.();
        } catch {
          // 已經結束，由 done 決定結果。
        }
      }
      return value;
    };
    try {
      const [value] = await Promise.all([work(), done]);
      return value;
    } catch (error) {
      isOver = true;
      try {
        tx.abort();
      } catch {
        // 已經結束或正在提交。
      }
      await done.catch(() => {});
      // 交易本身的錯誤（例如空間不足）才是真正的原因。
      throw tx.error ?? error;
    } finally {
      isOver = true;
      stop();
      db.removeEventListener('close', lose);
    }
  }

  /** 進行中的交易仍會完成。 */
  close() {
    this.#closed = true;
    this.#db?.close();
    this.#db = null;
  }
}
