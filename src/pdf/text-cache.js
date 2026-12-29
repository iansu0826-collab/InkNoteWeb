// 匯入的 PDF 的文字，每一頁只需要讀取一次（PdfTextCache.kt）。
//
// 放在另一個資料庫，與筆記完全分開：隨時可以整個刪除，會重新讀取，也不會進入備份與筆記檔。編號不會重複使用，內容也不會改變，所以不必檢查是否過時。
// 讀寫失敗時只是沒有快取。

import { RULES_VERSION, plainText } from './plain-text.js';

export const TEXTS_DB = 'inknote-texts';
const STORE = 'texts';

const settled = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export class PdfTexts {
  #indexedDB;
  #read;

  /** read(fileId, pages:number[], signal) 逐頁產生 { page, text }，讀不出來的 text 是 null。 */
  constructor({ indexedDB, read }) {
    this.#indexedDB = indexedDB;
    this.#read = read;
  }

  /** 每次用完就關閉，才不會擋住刪除，iPad 在背景中斷連線時也不受影響。 */
  async #run(mode, action) {
    let db = null;
    try {
      const opening = this.#indexedDB.open(TEXTS_DB, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
      db = await settled(opening);
      const tx = db.transaction(STORE, mode);
      const done = new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
      const [value] = await Promise.all([action(tx.objectStore(STORE)), done]);
      return value;
    } catch (error) {
      console.warn('PDF 文字的快取沒有讀寫', error);
      return undefined;
    } finally {
      db?.close();
    }
  }

  /** pages 每一頁整理過的文字：頁數（由 0 開始）→ 文字。沒有文字或讀不出來的不在裡面。中止時丟出原因。 */
  async load(fileId, pages, signal) {
    const key = [RULES_VERSION, fileId];
    const saved = await this.#run('readonly', (store) => settled(store.get(key)));
    signal?.throwIfAborted();
    const known = saved instanceof Map ? saved : new Map(), before = known.size;
    const missing = [...pages].filter((page) => !known.has(page)).sort((a, b) => a - b);
    try {
      if (missing.length > 0) {
        for await (const { page, text } of this.#read(fileId, missing, signal)) {
          // 讀不出來可能只是暫時的，下次再試。
          if (text !== null) known.set(page, plainText(text));
        }
      }
    } finally {
      // 途中離開搜尋時，已經讀好的也留著。
      if (known.size !== before) await this.#run('readwrite', (store) => settled(store.put(known, key)));
    }
    return new Map([...known].filter(([page, text]) => pages.has(page) && text.trim() !== ''));
  }

  /** 刪除 fileIds（Set）以外的，那些 PDF 已經沒有頁面使用；以前的規則讀的也刪除。 */
  keepOnly(fileIds) {
    return this.#run('readwrite', async (store) => {
      for (const key of await settled(store.getAllKeys())) {
        if (key[0] !== RULES_VERSION || !fileIds.has(key[1])) store.delete(key);
      }
    });
  }
}
