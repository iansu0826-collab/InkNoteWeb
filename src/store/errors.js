const MESSAGES = {
  quota: '儲存空間不足，變更還沒有存檔',
  closed: '資料庫的連線已中斷，請重新開啟 App',
  outdated: 'App 已在其他分頁更新，請重新開啟',
  blocked: '請先關閉其他開著 InkNote 的分頁',
  unavailable: '這個瀏覽器無法儲存筆記',
  taken: '這本筆記已改在另一個畫面打開',
  readonly: '這本筆記只能檢視',
  missing: '找不到這個項目，可能已在其他分頁刪除',
  invalid: '內容不正確，沒有存檔',
  failed: '無法讀寫資料庫',
};

/** code 是 MESSAGES 的鍵，message 可以直接顯示給使用者。 */
export class StoreError extends Error {
  /** 可能已經寫入，只是沒有收到結果。false 代表確定什麼都沒有寫入。 */
  isUncertain = false;

  constructor(code, message = MESSAGES[code], options) {
    super(message, options);
    this.name = 'StoreError';
    this.code = code;
  }
}

/** 連線或交易不明原因中止，換一條連線再試可能成功。Safari 在背景結束資料庫行程時就是這樣。 */
export const isConnectionLoss = (error) =>
  ['UnknownError', 'InvalidStateError', 'TransactionInactiveError', 'AbortError', 'ConnectionLost'].includes(error?.name);

export function toStoreError(error, isUncertain = false) {
  const result = classified(error);
  if (!isUncertain) return result;
  // 同一個錯誤可能也交給了別人，所以另外建立。
  return Object.assign(new StoreError(result.code, result.message, { cause: result.cause }), { isUncertain });
}

function classified(error) {
  if (error instanceof StoreError) return error;
  const name = error?.name;
  let code = 'failed';
  if (name === 'QuotaExceededError') code = 'quota';
  else if (name === 'VersionError') code = 'outdated';
  else if (name === 'SecurityError') code = 'unavailable';
  else if (name === 'DataCloneError' || name === 'DataError') code = 'invalid';
  else if (isConnectionLoss(error)) code = 'closed';
  return new StoreError(code, undefined, { cause: error });
}
