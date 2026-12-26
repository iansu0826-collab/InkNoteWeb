// 同一本筆記同時只讓一個畫面打開，否則兩邊的頁面與復原順序會互相打亂。
// iPad 會把舊畫面留在背景而不放開，所以新的畫面可以請它放開，或在使用者同意後強制接手。
// 鎖只用來協調；舊畫面不能再寫入，是由 store 在同一個交易裡核對 notebook.owner 保證的。

const ASK_MILLIS = 4000;

export class NotebookLocks {
  #locks;
  #channel;
  #askMillis;
  /** 這個畫面打開的筆記：id → onAsked。 */
  #held = new Map();

  constructor({ locks = navigator.locks, channel = new BroadcastChannel('inknote-locks'), askMillis = ASK_MILLIS } = {}) {
    this.#locks = locks;
    this.#channel = channel;
    this.#askMillis = askMillis;
    channel.onmessage = ({ data }) => this.#held.get(data?.release)?.();
  }

  /** 沒有其他畫面打開時取得，否則回傳 null。onAsked：別的畫面想打開，存好後請 release。onTaken：已被強制接手。 */
  claim(id, handlers) { return this.#request(id, { ifAvailable: true }, handlers); }

  /** 請打開中的畫面存檔並放開。沒有在期限內放開時回傳 null。 */
  ask(id, handlers) {
    const waiting = this.#request(id, { signal: AbortSignal.timeout(this.#askMillis) }, handlers);
    this.#channel.postMessage({ release: id });
    return waiting.catch((error) => {
      if (error.name === 'TimeoutError' || error.name === 'AbortError') return null;
      throw error;
    });
  }

  /** 不等對方，直接接手。只在使用者明確同意、而且呼叫過 store.takeOver 之後使用。 */
  take(id, handlers) { return this.#request(id, { steal: true }, handlers); }

  #request(id, options, { onAsked, onTaken }) {
    const name = `inknote:${id}`;
    return new Promise((resolve, reject) => {
      let lock = null;
      this.#locks.request(name, options, (granted) => {
        if (!granted) return resolve(null);
        const released = Promise.withResolvers();
        lock = {
          isTaken: false,
          release: () => {
            if (this.#held.get(id) === onAsked) this.#held.delete(id);
            released.resolve();
          },
        };
        this.#held.set(id, onAsked);
        resolve(lock);
        return released.promise;
      }).catch((error) => {
        if (!lock) return reject(error);
        lock.isTaken = true;
        lock.release();
        onTaken();
      });
    });
  }
}
