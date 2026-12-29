// 資料庫結構。已發布的步驟不可修改，只能在 MIGRATIONS 後面新增，並附上由舊版升級的測試。
export const DB_NAME = 'inknote';

/**
 * 第 n 項把第 n 版升級到第 n+1 版。升級在同一個交易中完成，失敗時維持舊版。
 * 函式必須同步發出所有請求，或只在請求的事件中繼續，不可等待其他 Promise。
 */
export const MIGRATIONS = [
  (db, tx) => {
    // { key, value }。nextId 是還沒有任何分頁領走的第一個編號。
    db.createObjectStore('meta', { keyPath: 'key' });
    db.createObjectStore('folders', { keyPath: 'id' });
    db.createObjectStore('notebooks', { keyPath: 'id' });
    db.createObjectStore('pages', { keyPath: 'id' }).createIndex('notebookId', 'notebookId');
    // 鍵包含頁面，同一頁讀出來就是繪製順序。
    db.createObjectStore('strokes', { keyPath: ['pageId', 'id'] }).createIndex('pageId', 'pageId');
    // 只能看的筆記的原檔：{ notebookId, bytes:ArrayBuffer, type }。
    db.createObjectStore('originals', { keyPath: 'notebookId' });
    tx.objectStore('meta').put({ key: 'nextId', value: 1 });
  },
  // 第 2 版：頁面可以有 paper { width, height }，沒有時是直向的 A4。只提高版本，讓還開著的舊畫面不能再存檔或匯出，
  // 否則紙張大小會消失。
  () => {},
  // 第 3 版：頁面上的圖片，與它們使用的檔案。
  (db) => {
    db.createObjectStore('objects', { keyPath: ['pageId', 'id'] }).createIndex('pageId', 'pageId');
    // { id, kind:'image', mimeType, width, height, createdAt, storedAt, bytes:Uint8Array }。storedAt 是放進這個資料庫的時間，
    // 用來清除沒有物件使用的檔案；createdAt 跟著筆記檔走。
    db.createObjectStore('files', { keyPath: 'id' }).createIndex('storedAt', 'storedAt');
  },
  // 第 4 版：頁面範本 { id, name, createdAt, bytes:Uint8Array }，bytes 是只有一頁的 .inknote。
  (db) => { db.createObjectStore('templates', { keyPath: 'id' }); },
  // 第 5 版：頁面可以有 pdf { fileId, pdfPage, place? }（見 core/paper.js），物件可以是 kind:'pdf' 並有 pdfPage，
  // files 可以是 { kind:'pdf', name, pageCount, … }。只提高版本，讓還開著的舊畫面不能再存檔，否則底圖會消失。
  () => {},
  // 第 6 版：筆記可以有 isFavorite 與 lastOpenedAt（毫秒），頁面可以有 isBookmarked，沒有時是 false 與 null。
  // 只提高版本，讓還開著的舊畫面不能再存檔，否則復原刪除的頁面時書籤會消失。
  () => {},
  // 第 7 版：筆跡與物件可以有 isLocked，沒有時是 false。只提高版本，讓還開著的舊畫面不能再存檔，否則鎖定會消失。
  () => {},
];

export function migrate(db, tx, oldVersion, migrations = MIGRATIONS) {
  for (let version = oldVersion; version < migrations.length; version++) migrations[version](db, tx);
}
