// 逐列寫出 JPEG（JpegRowEncoder.kt，baseline、YCbCr）。忽略像素的透明度，要先畫在不透明的紙上。
// 顏色不減少取樣（4:4:4），否則細的彩色筆跡會糊掉。
const f = Math.fround;

// T.81 附錄 K 的量化表，依 ZIGZAG 的順序。
const LUMA_QUANTIZATION = [
  16, 11, 12, 14, 12, 10, 16, 14, 13, 14, 18, 17, 16, 19, 24, 40, 26, 24, 22, 22, 24, 49, 35, 37, 29, 40, 58, 51, 61, 60, 57, 51,
  56, 55, 64, 72, 92, 78, 64, 68, 87, 69, 55, 56, 80, 109, 81, 87, 95, 98, 103, 104, 103, 62, 77, 113, 121, 112, 100, 120, 92, 101, 103, 99,
];
const CHROMA_QUANTIZATION = [17, 18, 18, 24, 21, 24, 47, 26, 26, 47, 99, 66, 56, 66, ...Array(50).fill(99)];

// 附錄 K 的霍夫曼表，與檔案裡的寫法相同：先是 1 到 16 位元的碼各有幾個，接著是各個碼代表的值。
const LUMA_DC = '00010501010101010100000000000000000102030405060708090a0b';
const LUMA_AC = '0002010303020403050504040000017d01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a'
  + '434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aa'
  + 'b2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa';
const CHROMA_DC = '00030101010101010101010000000000000102030405060708090a0b';
const CHROMA_AC = '00020102040403040705040400010277000102031104052131061241510761711322328108144291a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a'
  + '434445464748494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aa'
  + 'b2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa';

/** 頻率由低到高的順序，內容是 8×8 格中的位置。 */
const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

const C4 = f(0.70710678), C6 = f(0.38268343), C2_MINUS_C6 = f(0.5411961), C2_PLUS_C6 = f(1.306563);

const hexBytes = (hex) => Uint8Array.from({ length: hex.length / 2 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
const hex = (value, digits) => value.toString(16).padStart(digits, '0');

/** 與 libjpeg 相同的換算，同樣的數字得到同樣的品質。 */
function quantization(base, quality) {
  const scale = quality < 50 ? Math.trunc(5000 / quality) : 200 - quality * 2;
  return base.map((it) => Math.min(Math.max(Math.trunc((it * scale + 50) / 100), 1), 255));
}

/** 以代表的值為索引，內容是「碼 << 5 | 長度」。 */
function huffmanCodes(table) {
  const bytes = hexBytes(table), codes = new Int32Array(256);
  let code = 0, next = 16;
  for (let length = 1; length <= 16; length++) {
    for (let i = 0; i < bytes[length - 1]; i++) codes[bytes[next++]] = (code++ << 5) | length;
    code <<= 1;
  }
  return codes;
}

/** 寫出標記與霍夫曼碼。 */
class Bits {
  parts = [];
  #buffer = new Uint8Array(1 << 16);
  #size = 0;
  #pending = 0;
  #count = 0;

  marker(code) { this.#byte(0xff); this.#byte(code); }

  segment(code, content) {
    const bytes = hexBytes(content);
    this.marker(code);
    this.#byte((bytes.length + 2) >> 8);
    this.#byte((bytes.length + 2) & 255);
    bytes.forEach((it) => this.#byte(it));
  }

  /** 寫出一個碼，後面接 value 的 size 個位元。負數依規定存 value - 1 的低位元。 */
  put(code, value = 0, size = 0) {
    this.#bits(code >> 5, code & 31);
    if (size) this.#bits((value < 0 ? value - 1 : value) & ((1 << size) - 1), size);
  }

  /** 最後不足一個位元組的部分補 1。 */
  finishScan() { this.#bits(0x7f, 7); }

  flush() { this.parts.push(this.#buffer.slice(0, this.#size)); this.#size = 0; }

  #bits(value, size) {
    this.#pending = (this.#pending << size) | value;
    this.#count += size;
    while (this.#count >= 8) {
      this.#count -= 8;
      const next = (this.#pending >> this.#count) & 255;
      this.#byte(next);
      // 影像資料裡的 FF 後面要補 00，才不會被當成標記。
      if (next === 255) this.#byte(0);
    }
    this.#pending &= (1 << this.#count) - 1;
  }

  #byte(value) {
    if (this.#size === this.#buffer.length) this.flush();
    this.#buffer[this.#size++] = value;
  }
}

const bitSize = (value) => 32 - Math.clz32(Math.abs(value));

/** Y、Cb、Cr 其中之一。samples 是目前的 8×8 格，壓縮時會被改寫。 */
class Component {
  samples = new Float32Array(64);
  #bits; #dc; #ac; #factors;
  #last = 0;

  constructor(bits, table, dc, ac) {
    this.#bits = bits;
    this.#dc = huffmanCodes(dc);
    this.#ac = huffmanCodes(ac);
    // 快速轉換的結果帶有每一列與每一欄固定的倍率，和量化一起除掉。
    const scale = (n) => (n === 0 ? 1 : Math.SQRT2 * Math.cos((n * Math.PI) / 16));
    this.#factors = Float32Array.from(ZIGZAG, (at, i) => 1 / (table[i] * scale(at >> 3) * scale(at & 7) * 8));
  }

  encodeUniform() {
    this.#encodeDc(this.#quantize(this.samples[0] * 64, 0));
    this.#bits.put(this.#ac[0]);
  }

  encode() {
    const { samples } = this;
    // 黑色與灰色的筆跡沒有顏色，Cb 與 Cr 常常整格相同。
    let i = 1;
    while (i < 64 && samples[i] === samples[0]) i++;
    if (i === 64) { this.encodeUniform(); return; }
    for (let row = 0; row < 64; row += 8) transform(samples, row, 1);
    for (let column = 0; column < 8; column++) transform(samples, column, 8);
    this.#encodeDc(this.#quantize(samples[0], 0));
    let zeros = 0;
    for (let index = 1; index < 64; index++) {
      const value = this.#quantize(samples[ZIGZAG[index]], index);
      if (value === 0) { zeros++; continue; }
      for (; zeros >= 16; zeros -= 16) this.#bits.put(this.#ac[0xf0]);
      const size = bitSize(value);
      this.#bits.put(this.#ac[(zeros << 4) | size], value, size);
      zeros = 0;
    }
    if (zeros > 0) this.#bits.put(this.#ac[0]);
  }

  #encodeDc(dc) {
    const difference = dc - this.#last, size = bitSize(difference);
    this.#last = dc;
    this.#bits.put(this.#dc[size], difference, size);
  }

  /** 四捨五入。先加再減，負數才不會往 0 靠。 */
  #quantize(value, index) { return Math.trunc(value * this.#factors[index] + 16384.5) - 16384; }
}

/** 8 個值的離散餘弦轉換（Arai、Agui、Nakajima），只要 5 次乘法。 */
function transform(s, i0, step) {
  const i1 = i0 + step, i2 = i1 + step, i3 = i2 + step, i4 = i3 + step, i5 = i4 + step, i6 = i5 + step, i7 = i6 + step;
  const sum07 = s[i0] + s[i7], sum16 = s[i1] + s[i6], sum25 = s[i2] + s[i5], sum34 = s[i3] + s[i4];
  const difference07 = s[i0] - s[i7], difference16 = s[i1] - s[i6], difference25 = s[i2] - s[i5], difference34 = s[i3] - s[i4];
  const even0 = sum07 + sum34, even3 = sum07 - sum34, even1 = sum16 + sum25, even2 = (sum16 - sum25 + even3) * C4;
  s[i0] = even0 + even1;
  s[i4] = even0 - even1;
  s[i2] = even3 + even2;
  s[i6] = even3 - even2;
  const odd0 = difference34 + difference25, odd1 = (difference25 + difference16) * C4, odd2 = difference16 + difference07;
  const rotation = (odd0 - odd2) * C6, low = C2_MINUS_C6 * odd0 + rotation, high = C2_PLUS_C6 * odd2 + rotation;
  const near = difference07 + odd1, far = difference07 - odd1;
  s[i5] = far + low;
  s[i3] = far - low;
  s[i1] = near + high;
  s[i7] = near - high;
}

export class JpegRowEncoder {
  #width; #height;
  /** 湊滿 8 列才能壓縮。右邊補到 8 的倍數。 */
  #stride; #band;
  #bandRows = 0;
  #rows = 0;
  #bits = new Bits();
  #luma; #blue; #red;

  constructor(width, height, { quality = 92, dpi }) {
    if (![width, height, dpi].every((it) => Number.isInteger(it) && it > 0 && it <= 0xffff) || !(quality >= 1 && quality <= 100)) throw new RangeError('圖片的大小不正確');
    this.#width = width;
    this.#height = height;
    this.#stride = Math.ceil(width / 8) * 8;
    this.#band = new Uint32Array(this.#stride * 8);
    const bits = this.#bits, [luma, chroma] = [LUMA_QUANTIZATION, CHROMA_QUANTIZATION].map((it) => quantization(it, quality));
    this.#luma = new Component(bits, luma, LUMA_DC, LUMA_AC);
    [this.#blue, this.#red] = [0, 0].map(() => new Component(bits, chroma, CHROMA_DC, CHROMA_AC));
    const table = (values) => values.map((it) => hex(it, 2)).join('');
    bits.marker(0xd8);
    bits.segment(0xe0, `4a46494600010101${hex(dpi, 4)}${hex(dpi, 4)}0000`);
    bits.segment(0xdb, `00${table(luma)}`);
    bits.segment(0xdb, `01${table(chroma)}`);
    bits.segment(0xc0, `08${hex(height, 4)}${hex(width, 4)}03011100021101031101`);
    bits.segment(0xc4, `00${LUMA_DC}`);
    bits.segment(0xc4, `10${LUMA_AC}`);
    bits.segment(0xc4, `01${CHROMA_DC}`);
    bits.segment(0xc4, `11${CHROMA_AC}`);
    bits.segment(0xda, '03010002110311003f00');
  }

  /** rgba 是 getImageData 的內容。 */
  write(rgba, rowCount) {
    if (rowCount > this.#height - this.#rows || rgba.length < rowCount * this.#width * 4) throw new RangeError('圖片的列數不符');
    const pixels = new Uint32Array(rgba.buffer, rgba.byteOffset, rowCount * this.#width);
    for (let row = 0; row < rowCount; row++) {
      const start = this.#bandRows * this.#stride, end = start + this.#width;
      this.#band.set(pixels.subarray(row * this.#width, (row + 1) * this.#width), start);
      this.#band.fill(this.#band[end - 1], end, start + this.#stride);
      if (++this.#bandRows === 8) this.#encodeBand();
    }
    this.#rows += rowCount;
  }

  finish() {
    if (this.#rows !== this.#height) throw new RangeError('圖片的列數不符');
    if (this.#bandRows > 0) {
      for (let row = this.#bandRows; row < 8; row++) this.#band.copyWithin(row * this.#stride, (row - 1) * this.#stride, row * this.#stride);
      this.#encodeBand();
    }
    this.#bits.finishScan();
    this.#bits.marker(0xd9);
    this.#bits.flush();
    return new Blob(this.#bits.parts, { type: 'image/jpeg' });
  }

  cancel() {}

  #encodeBand() {
    const all = [this.#luma, this.#blue, this.#red];
    for (let left = 0; left < this.#stride; left += 8) {
      if (this.#isUniform(left)) {
        // 頁面大多是空白，不必逐點換算。
        this.#convert(this.#band[left], 0);
        for (const it of all) it.encodeUniform();
      } else {
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) this.#convert(this.#band[y * this.#stride + left + x], y * 8 + x);
        for (const it of all) it.encode();
      }
    }
    this.#bandRows = 0;
  }

  #isUniform(left) {
    const band = this.#band, first = band[left];
    for (let y = 0; y < 8; y++) for (let i = y * this.#stride + left, end = i + 8; i < end; i++) if (band[i] !== first) return false;
    return true;
  }

  /** 換成 YCbCr 再減去 128。係數放大 65536 倍，加起來分別是 65536、0、0，灰色才不會帶有顏色。 */
  #convert(pixel, index) {
    const r = pixel & 255, g = (pixel >> 8) & 255, b = (pixel >> 16) & 255;
    this.#luma.samples[index] = ((19595 * r + 38470 * g + 7471 * b + 32768) >> 16) - 128;
    this.#blue.samples[index] = (-11059 * r - 21709 * g + 32768 * b + 32767) >> 16;
    this.#red.samples[index] = (32768 * r - 27439 * g - 5329 * b + 32767) >> 16;
  }
}
