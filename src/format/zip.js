// 只支援 .inknote 用到的 ZIP：項目緊接著排列，結尾沒有註解，不超過 4 GB。
// 三星版用 Java 的 ZipInputStream 從頭依序讀取，只另外檢查結尾的項目數、目錄大小與位置。

const LOCAL_SIGNATURE = 0x04034b50;
const DESCRIPTOR_SIGNATURE = 0x08074b50;
const DIRECTORY_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const LOCAL_BYTES = 30;
const DESCRIPTOR_BYTES = 16;
const DIRECTORY_BYTES = 46;
const END_BYTES = 22;

const ENCRYPTED = 1;
const HAS_DESCRIPTOR = 8;
const UTF8 = 0x800;
const STORED = 0;
const DEFLATED = 8;
const VERSION = 20;
/** 1980 年 1 月 1 日，ZIP 最早的日期。內容相同時，檔案才會完全相同。 */
const FIXED_DATE = 0x21;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

/** @param previous 分段計算時，前面的結果。 */
export function crc32(bytes, previous = 0) {
  let crc = ~previous;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

export function concat(chunks) {
  const bytes = new Uint8Array(chunks.reduce((sum, it) => sum + it.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

/** 宣告的長度不可信任，讀到多少才使用多少記憶體。超過 limit 時丟出錯誤。 */
async function collect(stream, limit) {
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return concat(chunks);
    size += value.length;
    if (size > limit) {
      reader.cancel().catch(() => {});
      throw new Error('項目的大小不符');
    }
    chunks.push(value);
  }
}

/** @returns {Promise<{names: string[], read(index: number, limit?: number): Promise<Uint8Array>}>} */
export async function openZip(blob) {
  const view = async (start, end) => new DataView(await blob.slice(start, end).arrayBuffer());

  check(blob.size >= END_BYTES, '檔案不完整');
  const end = await view(blob.size - END_BYTES, blob.size);
  check(end.getUint32(0, true) === END_SIGNATURE, '檔案的結尾不完整');
  const count = end.getUint16(10, true);
  const directoryBytes = end.getUint32(12, true);
  const directoryStart = end.getUint32(16, true);
  check(directoryStart + directoryBytes + END_BYTES === blob.size, '檔案的長度不符');

  const directory = await view(directoryStart, directoryStart + directoryBytes);
  const entries = [];
  let at = 0;
  while (at < directoryBytes) {
    check(directory.getUint32(at, true) === DIRECTORY_SIGNATURE, '目錄不正確');
    const nameBytes = directory.getUint16(at + 28, true);
    entries.push({
      flags: directory.getUint16(at + 8, true),
      method: directory.getUint16(at + 10, true),
      crc: directory.getUint32(at + 16, true),
      packed: directory.getUint32(at + 20, true),
      size: directory.getUint32(at + 24, true),
      start: directory.getUint32(at + 42, true),
      name: new TextDecoder().decode(new Uint8Array(directory.buffer, at + DIRECTORY_BYTES, nameBytes)),
    });
    at += DIRECTORY_BYTES + nameBytes + directory.getUint16(at + 30, true) + directory.getUint16(at + 32, true);
  }
  check(at === directoryBytes && entries.length === count, '項目的數量不符');

  return {
    names: entries.map((it) => it.name),
    /** 同時確認項目本身與目錄一致，而且緊接著下一個項目。 */
    async read(index, limit = Infinity) {
      const { name, flags, method, crc, packed, size, start } = entries[index];
      const next = entries[index + 1]?.start ?? directoryStart;
      check(size <= limit, `${name} 的大小不符`);
      check(index > 0 || start === 0, '檔案的開頭不正確');
      const local = await view(start, start + LOCAL_BYTES);
      check(local.getUint32(0, true) === LOCAL_SIGNATURE, `${name} 的開頭不正確`);
      check(local.getUint16(6, true) === flags && local.getUint16(8, true) === method, `${name} 與目錄不符`);
      check(!(flags & ENCRYPTED), '不支援加密');
      const hasDescriptor = (flags & HAS_DESCRIPTOR) !== 0;
      check(method === DEFLATED || (method === STORED && !hasDescriptor && packed === size), '不支援的壓縮方式');
      const nameStart = start + LOCAL_BYTES;
      const nameEnd = nameStart + local.getUint16(26, true);
      const dataStart = nameEnd + local.getUint16(28, true);
      const dataEnd = dataStart + packed;
      check(dataEnd + (hasDescriptor ? DESCRIPTOR_BYTES : 0) === next, `${name} 的長度不符`);
      check((await blob.slice(nameStart, nameEnd).text()) === name, `${name} 與目錄不符`);
      let sums = local;
      let sumsAt = 14;
      if (hasDescriptor) {
        sums = await view(dataEnd, next);
        sumsAt = 4;
        check(sums.getUint32(0, true) === DESCRIPTOR_SIGNATURE, `${name} 的結尾不正確`);
      }
      check(
        sums.getUint32(sumsAt, true) === crc &&
          sums.getUint32(sumsAt + 4, true) === packed &&
          sums.getUint32(sumsAt + 8, true) === size,
        `${name} 與目錄不符`,
      );

      let stream = blob.slice(dataStart, dataEnd).stream();
      if (method === DEFLATED) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
      const bytes = await collect(stream, size);
      check(bytes.length === size && crc32(bytes) === crc, `${name} 損毀`);
      return bytes;
    },
  };
}

/** 項目的開頭與目錄裡的那一筆，名稱要另外接在後面。 */
function headersOf({ nameBytes, method, crc, packed, size, start }) {
  // 兩種開頭共有的 26 個位元組：版本、旗標、壓縮方式、時間、日期、CRC、兩種大小、名稱長度、附加資料長度。
  const shared = new DataView(new ArrayBuffer(26));
  shared.setUint16(0, VERSION, true);
  shared.setUint16(2, UTF8, true);
  shared.setUint16(4, method, true);
  shared.setUint16(8, FIXED_DATE, true);
  shared.setUint32(10, crc, true);
  shared.setUint32(14, packed, true);
  shared.setUint32(18, size, true);
  shared.setUint16(22, nameBytes.length, true);
  const sharedBytes = new Uint8Array(shared.buffer);

  const local = new Uint8Array(LOCAL_BYTES);
  new DataView(local.buffer).setUint32(0, LOCAL_SIGNATURE, true);
  local.set(sharedBytes, 4);

  const listed = new Uint8Array(DIRECTORY_BYTES);
  const view = new DataView(listed.buffer);
  view.setUint32(0, DIRECTORY_SIGNATURE, true);
  view.setUint16(4, VERSION, true);
  listed.set(sharedBytes, 6);
  view.setUint32(42, start, true);
  return { local, listed };
}

/** 檔案的結尾：目錄與最後的 22 個位元組。directory 每個項目有開頭與名稱兩段。 */
function endOf(directory, position) {
  const count = directory.length / 2;
  const directoryBytes = directory.reduce((sum, it) => sum + it.length, 0);
  check(count < 0xffff && position + directoryBytes < 0xffffffff, '檔案太大');
  const end = new DataView(new ArrayBuffer(END_BYTES));
  end.setUint32(0, END_SIGNATURE, true);
  end.setUint16(8, count, true);
  end.setUint16(10, count, true);
  end.setUint32(12, directoryBytes, true);
  end.setUint32(16, position, true);
  return [...directory, new Uint8Array(end.buffer)];
}

/**
 * 大小直接寫在項目開頭，不使用 data descriptor。
 *
 * @param {AsyncIterable<{name: string, bytes: Uint8Array}>} entries
 */
export async function writeZip(entries, type) {
  const parts = [];
  const directory = [];
  let position = 0;
  const add = (list, bytes) => {
    list.push(bytes);
    return bytes.length;
  };
  for await (const { name, bytes } of entries) {
    const nameBytes = new TextEncoder().encode(name);
    const packed = await collect(
      new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw')),
      Infinity,
    );
    const { local, listed } = headersOf({ nameBytes, method: DEFLATED, crc: crc32(bytes), packed: packed.length, size: bytes.length, start: position });
    directory.push(listed, nameBytes);

    position += add(parts, local) + add(parts, nameBytes) + add(parts, packed);
    check(position < 0xffffffff && bytes.length < 0xffffffff, '檔案太大');
  }
  return new Blob([...parts, ...endOf(directory, position)], { type });
}

// ---- 很大的檔案（全部筆記的備份）：項目不壓縮，一次只有一小段在記憶體裡 ----

const WINDOW = 1024 * 1024;

export class ZipTooLargeError extends Error { name = 'ZipTooLargeError'; }

/** 逐一寫出不壓縮的項目。write(Blob|Uint8Array) 把內容接在檔案後面。 */
export class StoredZip {
  #write;
  #directory = [];
  #position = 0;

  constructor(write) { this.#write = write; }

  async add(name, content) {
    let crc = 0;
    for (let at = 0; at < content.size; at += WINDOW) crc = crc32(new Uint8Array(await content.slice(at, at + WINDOW).arrayBuffer()), crc);
    const nameBytes = new TextEncoder().encode(name);
    const { local, listed } = headersOf({ nameBytes, method: STORED, crc, packed: content.size, size: content.size, start: this.#position });
    // 留 16 MB 給目錄。
    const next = this.#position + local.length + nameBytes.length + content.size;
    if (next > 0xfeffffff) throw new ZipTooLargeError('檔案超過 4 GB');
    for (const part of [local, nameBytes, content]) await this.#write(part);
    this.#directory.push(listed, nameBytes);
    this.#position = next;
  }

  async finish() {
    for (const part of endOf(this.#directory, this.#position)) await this.#write(part);
  }
}

/**
 * 從頭依序讀取沒有壓縮的項目，不看目錄，所以後半損毀的檔案仍讀得到前面。content 是 Blob，CRC 不符時是 null；
 * 結構不正確或檔案不完整時丟出錯誤，在這之前的項目都已經交出。
 *
 * shortcut: 只認得沒有壓縮的內容（包含三星版寫的 deflate 未壓縮區塊），備份改成壓縮時要改。
 */
export async function* walkZip(blob) {
  let bytes = new Uint8Array(0), start = 0, position = 0;
  const take = async (count) => {
    if (position + count > start + bytes.length) {
      bytes = new Uint8Array(await blob.slice(position, position + Math.max(count, WINDOW)).arrayBuffer());
      start = position;
      check(count <= bytes.length, '檔案不完整');
    }
    position += count;
    return bytes.subarray(position - start - count, position - start);
  };
  const viewOf = async (count) => { const part = await take(count); return new DataView(part.buffer, part.byteOffset, count); };

  for (;;) {
    const signature = (await viewOf(4)).getUint32(0, true);
    if (signature === DIRECTORY_SIGNATURE || signature === END_SIGNATURE) return;
    check(signature === LOCAL_SIGNATURE, '項目的開頭不正確');
    const local = await viewOf(LOCAL_BYTES - 4);
    const flags = local.getUint16(2, true), method = local.getUint16(4, true), hasDescriptor = (flags & HAS_DESCRIPTOR) !== 0;
    let wanted = local.getUint32(10, true);
    const size = local.getUint32(18, true), nameBytes = local.getUint16(22, true), extraBytes = local.getUint16(24, true);
    check(!(flags & ENCRYPTED) && (method === DEFLATED || (method === STORED && !hasDescriptor)), '不支援的項目');
    const name = new TextDecoder().decode(await take(nameBytes));
    await take(extraBytes);

    let crc = 0, content;
    if (method === STORED) {
      const from = position;
      check(from + size <= blob.size, '檔案不完整');
      for (let left = size; left > 0; left -= WINDOW) crc = crc32(await take(Math.min(left, WINDOW)), crc);
      content = blob.slice(from, position);
    } else {
      const parts = [];
      let pending = [], pendingBytes = 0, isLast = false;
      while (!isLast) {
        const block = await viewOf(5), length = block.getUint16(1, true);
        isLast = (block.getUint8(0) & 1) === 1;
        check((block.getUint8(0) & 6) === 0 && block.getUint16(3, true) === (~length & 0xffff), '不支援的壓縮方式');
        const part = (await take(length)).slice();
        crc = crc32(part, crc);
        pending.push(part);
        pendingBytes += length;
        // 分段放進 Blob，瀏覽器才能移出記憶體。
        if (pendingBytes >= WINDOW || isLast) {
          parts.push(new Blob(pending));
          pending = [];
          pendingBytes = 0;
        }
      }
      content = new Blob(parts);
      if (hasDescriptor) {
        const sums = await viewOf(DESCRIPTOR_BYTES);
        check(sums.getUint32(0, true) === DESCRIPTOR_SIGNATURE, `${name} 的結尾不正確`);
        wanted = sums.getUint32(4, true);
      }
    }
    yield { name, content: crc === wanted ? content : null };
  }
}
