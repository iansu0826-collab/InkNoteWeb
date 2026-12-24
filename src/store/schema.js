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
];

export function migrate(db, tx, oldVersion, migrations = MIGRATIONS) {
  for (let version = oldVersion; version < migrations.length; version++) migrations[version](db, tx);
}
