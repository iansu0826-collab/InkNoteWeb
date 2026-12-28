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

export function crc32(bytes) {
  let crc = -1;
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
    // 兩種開頭共有的 26 個位元組：版本、旗標、壓縮方式、時間、日期、CRC、兩種大小、名稱長度、附加資料長度。
    const shared = new DataView(new ArrayBuffer(26));
    shared.setUint16(0, VERSION, true);
    shared.setUint16(2, UTF8, true);
    shared.setUint16(4, DEFLATED, true);
    shared.setUint16(8, FIXED_DATE, true);
    shared.setUint32(10, crc32(bytes), true);
    shared.setUint32(14, packed.length, true);
    shared.setUint32(18, bytes.length, true);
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
    view.setUint32(42, position, true);
    directory.push(listed, nameBytes);

    position += add(parts, local) + add(parts, nameBytes) + add(parts, packed);
    check(position < 0xffffffff && bytes.length < 0xffffffff, '檔案太大');
  }
  const count = directory.length / 2;
  const directoryBytes = directory.reduce((sum, it) => sum + it.length, 0);
  check(count < 0xffff && position + directoryBytes < 0xffffffff, '檔案太大');
  const end = new DataView(new ArrayBuffer(END_BYTES));
  end.setUint32(0, END_SIGNATURE, true);
  end.setUint16(8, count, true);
  end.setUint16(10, count, true);
  end.setUint32(12, directoryBytes, true);
  end.setUint32(16, position, true);
  return new Blob([...parts, ...directory, end], { type });
}
