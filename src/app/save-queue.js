// 存檔佇列。變更依發生順序寫入，同一時間只有一個交易；寫入成功之前一定留在記憶體。

import { StoreError } from '../store/errors.js';

const RETRY_MILLIS = [500, 1000, 2000, 5000, 10_000, 30_000];

export class SaveQueue {
  #pending = []; // 每一項是一個操作的 change[]，必須在同一個交易中寫入
  #running = null;
  #timer = null;
  #failures = 0;
  #write;
  #onSaved;
  #onState;
  #delays;
  #canRecover;
  #isDefinite;
  /** 上一次可能已經寫入，只是沒有收到結果。 */
  #isUncertain = false;
  /** 停止後不再寫入，也不能恢復。 */
  #isStopped = false;

  /** 最近一次失敗的原因，成功後為 null。 */
  error = null;

  /**
   * write(changes) 全部成功才可以 resolve。onSaved 收到它的結果。
   * onState 在狀態可能改變時呼叫。canRecover(error) 為 false 時不自動重試，但內容仍然保留。
   * isDefinite(error) 為 true 代表確定什麼都沒有寫入；連線中斷之類的無法確定。
   */
  constructor({ write, onSaved = () => {}, onState = () => {}, delays = RETRY_MILLIS, canRecover = () => true, isDefinite = () => false }) {
    this.#write = write;
    this.#onSaved = onSaved;
    this.#onState = onState;
    this.#delays = delays;
    this.#canRecover = canRecover;
    this.#isDefinite = isDefinite;
  }

  get isEmpty() { return this.#pending.length === 0; }

  /** 重試途中仍是 'error'，警告才不會一直閃爍。 */
  get state() { return this.isEmpty ? 'saved' : this.error ? 'error' : 'saving'; }

  /** 還沒確定寫入的變更，依發生順序排列，包含正在寫入的。 */
  get changes() { return this.#pending.flat(); }

  push(changes) {
    if (this.#isStopped || changes.length === 0) return;
    this.#pending.push(changes);
    this.#start();
    this.#onState();
  }

  /** 不等計時器，立刻再試。 */
  retry() {
    this.#failures = 0;
    this.#start();
  }

  /** 等到全部存完。失敗時丟出原因，內容仍留在佇列並繼續自動重試。 */
  async flush() {
    // 呼叫前就在進行的那一次失敗時，再試一次才算失敗。
    let isFresh = this.#running === null;
    while (!this.isEmpty) {
      if (this.#isStopped) throw new StoreError('closed', '已經放棄還沒存好的內容');
      this.#start();
      await this.#running;
      if (this.error && isFresh) throw this.error;
      isFresh = true;
    }
  }

  /**
   * 永久停止，還沒寫入的不再寫。進行中的那一次無法收回，回傳的 Promise 等它結束才完成。
   * 在那之前重新打開同一本筆記的話，新的內容可能被它蓋掉。
   */
  async stop() {
    this.#isStopped = true;
    clearTimeout(this.#timer);
    await this.#running;
  }

  #start() {
    clearTimeout(this.#timer);
    if (!this.#isStopped && !this.isEmpty) this.#running ??= this.#run();
  }

  async #run() {
    // 先讓出一次，#running 才會在結束之前設好。
    await null;
    let isOneByOne = false;
    try {
      while (!this.isEmpty && !this.#isStopped) {
        const count = isOneByOne ? 1 : this.#pending.length;
        let result;
        try {
          result = await this.#write(this.#pending.slice(0, count).flat());
        } catch (error) {
          this.#isUncertain ||= !this.#isDefinite(error);
          // 可能已經寫入時要整批重寫，結果才會正確。只重寫前面幾個的話，會把舊的操作套用在新的內容上。
          if (count === 1 || this.#isUncertain) throw error;
          // 可能只有其中一個操作寫不進去，前面的仍要先存好。
          isOneByOne = true;
          continue;
        }
        this.#pending.splice(0, count);
        this.#failures = 0;
        this.#isUncertain = false;
        this.error = null;
        this.#onSaved(result);
        this.#onState();
      }
    } catch (error) {
      this.error = error ?? new Error('存檔失敗');
      if (!this.#isStopped && this.#canRecover(this.error)) {
        const delay = this.#delays[Math.min(this.#failures++, this.#delays.length - 1)];
        this.#timer = setTimeout(() => this.#start(), delay);
      }
      this.#onState();
    } finally {
      this.#running = null;
    }
  }
}

const isInt32 = (value) => Number.isInteger(value) && value >= -(2 ** 31) && value < 2 ** 31;
const isBytes = (value) => value instanceof Uint8Array && value.length > 0;

/**
 * 檢查要存的筆跡，不正確時丟出錯誤。進了佇列才發現的話，它和之後的所有內容都存不進去。
 * 範圍與 .inknote 相同，存得進去的也一定匯得出去。
 */
export function checkChanges(changes) {
  for (const stroke of changes.flatMap((c) => c.edit?.added ?? c.strokes ?? [])) {
    const { id, inputs, erasures, createdAt, radians, penVersion, widthMicrometers, color, pressurePercent } = stroke;
    const isValid = Number.isSafeInteger(id) && id > 0 && isBytes(inputs) && (erasures == null || isBytes(erasures))
      && Number.isSafeInteger(createdAt) && Number.isFinite(radians)
      && [penVersion, widthMicrometers, color].every(isInt32) && (pressurePercent == null || isInt32(pressurePercent));
    if (!isValid) throw new StoreError('invalid', '這個操作的內容不正確，已經取消');
  }
}
