// 停頓偵測（HoldDetector.kt）。

/** 停住多久才算停頓。 */
export const HOLD_MILLIS = 450;

/** 停住時手會抖，離停住的位置不超過這個距離都算沒動。太小的話，手一抖就重新計時，永遠等不到停頓。 */
const HOLD_RADIUS_MM = 1;

/** 至少要畫過這麼長，剛下筆就停住不算。 */
const MIN_TRAVEL_MM = 2;

/** 辨識電路符號時用較短的長度，因為最後一筆可能很短，例如接地最下面的橫線或負號。 */
export const MIN_SYMBOL_TRAVEL_MM = 1;

/** 比這更短的移動當成抖動，不計入畫過的長度。 */
const TRAVEL_STEP_MM = 0.3;

/**
 * 判斷筆畫了一段之後是否停住。每一筆使用一個新的實例，距離都是實際毫米，與縮放無關；時間必須來自同一個時鐘，單位毫秒。
 *
 * 筆停著時可能完全不回報，所以只靠 moveTo 不夠：呼叫端要在 holdsAt 的時間呼叫 checkAt。
 * 每次 moveTo 之後 holdsAt 都可能往後延，計時器到時再問一次即可，不必每個點都重設。
 *
 * 每一筆最多停頓一次。checkAt 回傳 true 之後，這個實例忽略所有的點；同一筆之後的點要不要保留由呼叫端決定。
 */
export class HoldDetector {
  #minTravelMm;
  #anchorX;
  #anchorY;
  #anchorMillis;
  #travelX;
  #travelY;
  #travelled = 0;
  #isDone = false;

  constructor(startX, startY, startMillis, minTravelMm = MIN_TRAVEL_MM) {
    this.#anchorX = this.#travelX = startX;
    this.#anchorY = this.#travelY = startY;
    this.#anchorMillis = startMillis;
    this.#minTravelMm = minTravelMm;
  }

  /** 若沒有再移動，什麼時候算停住。還沒畫夠長，或已經停頓過時為 null。 */
  get holdsAt() {
    if (this.#isDone || this.#travelled < this.#minTravelMm) return null;
    return this.#anchorMillis + HOLD_MILLIS;
  }

  /** 加入一個點。一個事件包含多個取樣點時，依時間順序逐一加入。 */
  moveTo(x, y, millis) {
    if (this.#isDone) return;
    const step = Math.hypot(x - this.#travelX, y - this.#travelY);
    if (step >= TRAVEL_STEP_MM) {
      this.#travelled += step;
      this.#travelX = x;
      this.#travelY = y;
    }
    if (Math.hypot(x - this.#anchorX, y - this.#anchorY) > HOLD_RADIUS_MM) {
      this.#anchorX = x;
      this.#anchorY = y;
      this.#anchorMillis = millis;
    }
  }

  /** 在 millis 這個時間是否算停住。只會回傳一次 true。 */
  checkAt(millis) {
    const holdsAt = this.holdsAt;
    if (holdsAt === null || millis < holdsAt) return false;
    this.#isDone = true;
    return true;
  }
}
