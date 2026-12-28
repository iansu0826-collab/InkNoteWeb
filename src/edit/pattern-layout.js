// 虛線與點線的每一段落在哪裡（LinePattern.kt、PatternLayout.kt）。
//
// 筆刷引擎從每一筆的起點開始計算間隔，切開後若直接重畫，後半段的短線會全部移動。所以從下一段短線的開頭才開始畫，位置就和
// 沒有切開時相同；切在短線中間時，剩下的部分另外用實線補上。筆刷不平滑，輸入點之間又是直線，所以這裡算出的距離與引擎相同。
import { lerpAt } from './slice.js';

/** 距離的誤差，頁面單位。0.002 毫米，看不出來。 */
const DISTANCE_ERROR = 0.02;

export class PatternLayout {
  #period;
  #run;
  /** 每一點距離起點多遠。 */
  #distances;

  /** pattern 是 [短線長, 空白, 圓點間隔]，筆寬的倍數；brushSize 是筆寬，頁面單位。 */
  constructor({ x, y }, [dash, gap], brushSize) {
    this.#period = (dash + gap) * brushSize;
    this.#run = (dash - 1) * brushSize;
    this.#distances = new Float32Array(x.length);
    for (let i = 1; i < x.length; i++) this.#distances[i] = this.#distances[i - 1] + Math.hypot(x[i] - x[i - 1], y[i] - y[i - 1]);
  }

  /** 畫出 kept 需要的片段 { start, end, isSolid }。整段都是空白時是空的。 */
  piecesOf({ start, end }) {
    const from = lerpAt(this.#distances, start), to = lerpAt(this.#distances, end);
    const count = Math.floor((from + DISTANCE_ERROR) / this.#period), into = from - count * this.#period;
    if (into <= DISTANCE_ERROR) return [{ start, end, isSolid: false }];
    const pieces = [], within = (index) => Math.min(Math.max(index, start), end);
    const dashEnd = Math.min(count * this.#period + this.#run, to);
    if (dashEnd - from > DISTANCE_ERROR) pieces.push({ start, end: within(this.#indexAt(dashEnd)), isSolid: true });
    const next = (count + 1) * this.#period;
    if (next <= to) pieces.push({ start: within(this.#indexAt(next)), end, isSolid: false });
    return pieces;
  }

  /** 有沒有碰到短線或圓點。 */
  touchesInk({ start, end }) {
    const from = lerpAt(this.#distances, start), to = lerpAt(this.#distances, end);
    const into = from - Math.floor(from / this.#period) * this.#period;
    return into <= this.#run + DISTANCE_ERROR || from + (this.#period - into) <= to + DISTANCE_ERROR;
  }

  /** 沿著筆跡走 distance 的位置。停住不動的點距離相同，取最後一個。 */
  #indexAt(distance) {
    const distances = this.#distances, last = distances.length - 1;
    let low = 0, high = last;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (distances[middle] <= distance) low = middle; else high = middle - 1;
    }
    if (low === last) return low;
    const length = distances[low + 1] - distances[low];
    return low + (length > 0 ? Math.min(Math.max((distance - distances[low]) / length, 0), 1) : 0);
  }
}
