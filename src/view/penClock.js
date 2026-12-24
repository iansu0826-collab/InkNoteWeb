// 修正輸入點的時間。同時有手掌與筆時，WebKit 可能用手掌的時間當整個事件的時間，那個時間會過舊、停住或倒退。
// 時間可信時完全不改；畫面卡住後才送到、但依序前進的點也算可信。

/** 下筆的時間與收到的時間相差超過這麼多，就要再確認。 */
const STALE_MILLIS = 50;
/** 只知道先後時，相鄰兩點的間隔。Apple Pencil 每秒約 220 到 240 點。 */
const POINT_MILLIS = 4;
/** 平均分配時，相鄰兩點最多與最少隔多久。筆停住後才移動時，不可把停住的時間也攤進去。 */
const MAX_STEP = 17;
const MIN_STEP = 1;

/**
 * 每一筆使用一個新的實例。輸出的時間只保證間隔正確，與實際時間相差固定的 shift，因為下筆的時間一開始就交出去了，
 * 之後才知道它是不是過舊。now 都是收到事件時的 performance.now()。
 */
export class PenClock {
  /** 修正過幾次。 */
  fixes = 0;
  #first; #delay;
  /** 實際時間減去輸出的時間。 */
  #shift = 0;
  /** 輸出的時間減去事件的時間。 */
  #offset = 0;
  #raw; #last; #at;
  #isConfirmed = false;

  constructor({ x, y, t }, now) {
    this.#first = this.#raw = this.#last = t;
    this.#delay = now - t;
    this.#at = { x, y };
  }

  /** 下筆的實際時間。 */
  get startedAt() { return this.#first + this.#shift; }
  /** 從下筆到最後一點，毫秒。 */
  get elapsed() { return this.#last - this.#first; }

  toOutput(now) { return now - this.#shift; }
  toActual(time) { return time + this.#shift; }

  /** 直接改寫一個事件裡每一點的 t，並保證移動過的點時間遞增。 */
  stamp(samples, predicted, now) {
    if (!samples.length) return;
    const isAdvancing = this.#isAdvancing(samples), from = this.#raw, last = samples.at(-1), raw = last.t;
    if (!this.#isConfirmed) {
      const next = samples.find((s) => s.t > from);
      if (!isAdvancing) this.#confirm(null);
      else if (next) this.#confirm(next.t - from);
    }
    let isTrusted = isAdvancing && this.#fits(raw, now);
    if (isTrusted) {
      // 前面改用收到的時間之後，恢復正常的第一點會早一點點。往後移一次，之後的間隔就都是它們自己的。
      const first = samples.find((s) => s.x !== this.#at.x || s.y !== this.#at.y) ?? samples[0];
      if (first.t > from && first.t + this.#offset <= this.#last) {
        this.#offset = this.#last + POINT_MILLIS - first.t;
        this.fixes++;
      }
      for (const s of samples) s.t = this.#last = Math.max(this.#last, s.t + this.#offset);
    } else {
      const end = this.toOutput(now), n = samples.length;
      const step = Math.min(MAX_STEP, Math.max(MIN_STEP, (end - this.#last) / n));
      const start = Math.max(this.#last, end - step * n);
      samples.forEach((s, i) => { s.t = start + step * (i + 1); });
      this.#last = last.t;
      this.fixes += n;
      // 之後恢復正常時，事件的時間就是實際的時間。
      this.#offset = -this.#shift;
    }
    predicted.forEach((s, i) => { s.t = isTrusted ? s.t + this.#offset : this.#last + POINT_MILLIS * (i + 1); });
    this.#raw = raw;
    this.#at = { x: last.x, y: last.y };
  }

  #isAdvancing(samples) {
    let { x, y } = this.#at, t = this.#raw;
    for (const s of samples) {
      if (s.t < t || (s.t === t && (s.x !== x || s.y !== y))) return false;
      ({ x, y, t } = s);
    }
    return true;
  }

  /** 收到第一次移動時，才能分辨下筆的時間是過舊，還是畫面卡住才晚到。gap 是與下筆的間隔，null 代表沒有前進。 */
  #confirm(gap) {
    this.#isConfirmed = true;
    if (Math.abs(this.#delay) <= STALE_MILLIS) return;
    const isLate = this.#delay > 0 && gap !== null && gap <= STALE_MILLIS;
    if (isLate) return;
    this.#shift = this.#delay;
    if (this.#delay > 0) this.#offset = -this.#shift;
    this.fixes++;
  }

  /** 不可比現在還晚。 */
  #fits(raw, now) { return raw + this.#offset <= this.toOutput(now) + STALE_MILLIS; }
}
