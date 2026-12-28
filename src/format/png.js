// 逐列寫出 PNG，每個顏色 8 位元（PngRowEncoder.kt）。整張圖不必同時放在記憶體裡。
import { crc32 } from './zip.js';

const FILTERS = [1, 2, 4]; // Sub、Up、Paeth

function chunk(type, content) {
  const bytes = new Uint8Array(12 + content.length), view = new DataView(bytes.buffer);
  view.setUint32(0, content.length);
  for (let i = 0; i < 4; i++) bytes[4 + i] = type.charCodeAt(i);
  bytes.set(content, 8);
  view.setUint32(8 + content.length, crc32(bytes.subarray(4, 8 + content.length)));
  return bytes;
}

function numbers(...values) {
  const view = new DataView(new ArrayBuffer(values.length * 4));
  values.forEach((value, i) => view.setUint32(i * 4, value));
  return [...new Uint8Array(view.buffer)];
}

export class PngRowEncoder {
  #width; #height; #pixelBytes;
  #parts; #writer; #reading;
  #rows = 0;
  // 每一列最前面是篩選方式，這一格固定是 0，也就是不篩選。
  #current; #previous; #filtered; #best;

  /** hasAlpha 是 false 時忽略像素的透明度。 */
  constructor(width, height, { hasAlpha = false, dpi }) {
    if (![width, height, dpi].every((it) => Number.isInteger(it) && it > 0)) throw new RangeError('圖片的大小不正確');
    this.#width = width;
    this.#height = height;
    this.#pixelBytes = hasAlpha ? 4 : 3;
    [this.#current, this.#previous, this.#filtered, this.#best] = [0, 0, 0, 0].map(() => new Uint8Array(1 + width * this.#pixelBytes));
    const perMeter = Math.round(dpi / 0.0254);
    this.#parts = [
      Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), chunk('IHDR', [...numbers(width, height), 8, hasAlpha ? 6 : 2, 0, 0, 0]),
      chunk('sRGB', [0]), chunk('pHYs', [...numbers(perMeter, perMeter), 1]),
    ];
    const { readable, writable } = new CompressionStream('deflate');
    this.#writer = writable.getWriter();
    this.#reading = (async () => {
      const reader = readable.getReader();
      for (let it; !(it = await reader.read()).done;) this.#parts.push(chunk('IDAT', it.value));
    })();
    // 真正的錯誤由 write 或 finish 丟出。
    this.#reading.catch(() => {});
  }

  /** rgba 是 getImageData 的內容。 */
  async write(rgba, rowCount) {
    if (rowCount > this.#height - this.#rows || rgba.length < rowCount * this.#width * 4) throw new RangeError('圖片的列數不符');
    const size = this.#current.length, output = new Uint8Array(size * rowCount);
    for (let row = 0; row < rowCount; row++) {
      output.set(this.#isFlat(rgba, row * this.#width * 4) ? this.#current : this.#bestFilter(), row * size);
      [this.#previous, this.#current] = [this.#current, this.#previous];
    }
    this.#rows += rowCount;
    if (rowCount) await this.#writer.write(output);
  }

  async finish() {
    if (this.#rows !== this.#height) throw new RangeError('圖片的列數不符');
    await this.#writer.close();
    await this.#reading;
    return new Blob([...this.#parts, chunk('IEND', [])], { type: 'image/png' });
  }

  /** 放棄時呼叫，才不會留著沒有結束的串流。 */
  cancel() { this.#writer.abort().catch(() => {}); }

  /** 讀進 #current，並回傳是否大多與左邊同色。手寫頁面大多如此，不篩選反而最小，也最快。 */
  #isFlat(rgba, start) {
    const to = this.#current, bytes = this.#pixelBytes, end = start + this.#width * 4;
    let same = 0;
    for (let i = start, k = 1; i < end; i += 4, k += bytes) {
      to[k] = rgba[i]; to[k + 1] = rgba[i + 1]; to[k + 2] = rgba[i + 2];
      if (bytes === 4) to[k + 3] = rgba[i + 3];
      if (i > start && rgba[i] === rgba[i - 4] && rgba[i + 1] === rgba[i - 3] && rgba[i + 2] === rgba[i - 2] && rgba[i + 3] === rgba[i - 1]) same++;
    }
    return same >= this.#width * 0.75;
  }

  /** 差值的總和越小通常越好壓縮。 */
  #bestFilter() {
    let least = Infinity;
    for (const type of FILTERS) {
      const cost = this.#filter(type);
      if (cost < least) { least = cost; [this.#best, this.#filtered] = [this.#filtered, this.#best]; }
    }
    return this.#best;
  }

  #filter(type) {
    const row = this.#current, above = this.#previous, out = this.#filtered, step = this.#pixelBytes;
    let cost = 0;
    out[0] = type;
    for (let i = 1; i < row.length; i++) {
      const left = i > step ? row[i - step] : 0, up = above[i];
      let predicted = left;
      if (type === 2) predicted = up;
      else if (type === 4) {
        const corner = i > step ? above[i - step] : 0;
        const toLeft = Math.abs(up - corner), toUp = Math.abs(left - corner), toCorner = Math.abs(left + up - 2 * corner);
        predicted = toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
      }
      const value = (row[i] - predicted) & 255;
      out[i] = value;
      cost += value < 128 ? value : 256 - value;
    }
    return cost;
  }
}
