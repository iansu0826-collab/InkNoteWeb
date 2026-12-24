import { concat, openZip, writeZip } from './zip.js';

// 另存檔案 .inknote，完整的格式說明在三星版的 ArchiveFormat.kt。已經發布，不可修改，只能新增版本。
//
// ZIP 裡依序是 inknote.json、pages/1.strokes…、pdfs/1.pdf…、images/1.image…，沒有其他項目。
// 每頁依繪製順序是每一筆的長度與資料，最後是前面所有位元組的 SHA-256。整數都是 big endian。
//
// 能讀第 1 到 5 版。PDF、圖片與文字框只檢查是否完整，內容不讀出，所以有這些的筆記只能看，也不能從這裡寫出。

const APP_NAME = 'InkNote';
const VERSION_PLAIN = 1;
const VERSION_OBJECTS = 2;
const VERSION_PDF_OBJECTS = 3;
const VERSION_TURNED = 4;
const VERSION_TEXT = 5;
const MANIFEST_ENTRY = 'inknote.json';

const HAS_PRESSURE = 1;
const HAS_ERASURES = 2;
/** 第 4 版才有。 */
const HAS_TURN = 4;

const STROKE_FIXED_BYTES = 1 + 4 + 8 + 4 + 4;
const HASH_BYTES = 32;
const MAX_STROKE_BYTES = 16 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_CHARS = 500_000;

const UNSUPPORTED = ['pdf', 'image', 'text', 'other'];
const FLOATS = [
  'centerX', 'centerY', 'width', 'height', 'radians', 'cropLeft', 'cropTop', 'cropRight', 'cropBottom',
];

const pageEntry = (index) => `pages/${index + 1}.strokes`;
const pdfEntry = (index) => `pdfs/${index + 1}.pdf`;
const imageEntry = (index) => `images/${index + 1}.image`;

export class ArchiveError extends Error {
  /** @param {'newer'|'damaged'} code */
  constructor(code, cause) {
    super(code === 'newer' ? '檔案來自較新的版本' : '檔案不完整或已損毀', { cause });
    this.name = 'ArchiveError';
    this.code = code;
  }
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

const digest = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const toHex = (bytes) => Array.from(bytes, (it) => it.toString(16).padStart(2, '0')).join('');
const decodeText = (bytes) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);

// 欄位的型別，讀寫共用。

const isInt = (value) => Number.isInteger(value) && value === (value | 0);

function int(value) {
  check(isInt(value), `不是整數：${value}`);
  return value;
}

/** 三星版是 64 位元整數。超過能精確表示的範圍時寧可失敗，不可改變數值。 */
function long(value) {
  check(Number.isSafeInteger(value), `不是整數：${value}`);
  return value;
}

function string(value) {
  check(typeof value === 'string', '不是文字');
  return value;
}

function list(value) {
  check(Array.isArray(value), '不是清單');
  return value;
}

const has = (object, name) => Object.hasOwn(object, name);
const within = (index, items) => isInt(index) && index >= 0 && index < items.length;

// 說明檔

function floatOf(bits) {
  const view = new DataView(new ArrayBuffer(4));
  view.setInt32(0, int(bits));
  return view.getFloat32(0);
}

function checkObject(item, version, images, pdfs) {
  string(item.kind);
  // 只檢查是不是整數，三星版的前後順序可能超出能精確表示的範圍。
  check(Number.isInteger(item.zOrder) && Number.isInteger(item.createdAt), '物件的說明不正確');
  const values = Object.fromEntries(FLOATS.map((name) => [name, floatOf(item[name])]));
  check(
    Object.values(values).every(Number.isFinite) && values.width > 0 && values.height > 0,
    '物件的位置或大小不正確',
  );
  check(!has(item, 'image') || within(item.image, images), '物件指定的圖片不存在');
  if (version >= VERSION_PDF_OBJECTS && has(item, 'pdf')) {
    check(within(item.pdf, pdfs) && int(item.pdfPage) >= 0, '物件指定的 PDF 不存在');
  }
  if (version >= VERSION_TEXT && has(item, 'text')) {
    check(string(item.text).length <= MAX_TEXT_CHARS, '文字框的內容太長');
  }
}

function checkFile(file) {
  // 只用來和實際的大小比對，所以不必能精確表示。
  check(Number.isInteger(file.bytes) && file.bytes >= 0, '檔案的大小不正確');
  string(file.sha256);
  check(Number.isInteger(file.createdAt), '檔案的時間不正確');
}

function parseManifest(bytes) {
  const json = JSON.parse(decodeText(bytes));
  check(json.app === APP_NAME, '不是 InkNote 的檔案');
  const version = int(json.formatVersion);
  if (version > VERSION_TEXT) throw new ArchiveError('newer');
  check(version >= VERSION_PLAIN, `不存在的格式版本 ${version}`);
  const hasObjects = version >= VERSION_OBJECTS;

  const images = hasObjects ? list(json.images) : [];
  for (const image of images) {
    checkFile(image);
    string(image.mimeType);
    check(int(image.width) > 0 && int(image.height) > 0, '圖片的大小不正確');
  }
  const pdfs = list(json.pdfs);
  for (const pdf of pdfs) {
    checkFile(pdf);
    string(pdf.name);
    int(pdf.pageCount);
  }
  const pages = list(json.pages).map((page) => {
    check(int(page.strokes) >= 0, '筆數不正確');
    check(!has(page, 'pdf') || within(page.pdf, pdfs), '頁面指定的 PDF 不存在');
    if (has(page, 'pdfPage')) int(page.pdfPage);
    const objects = hasObjects ? list(page.objects) : [];
    for (const item of objects) checkObject(item, version, images, pdfs);
    const found = new Set(objects.map((it) => (UNSUPPORTED.includes(it.kind) ? it.kind : 'other')));
    if (has(page, 'pdf') || has(page, 'pdfPage')) found.add('pdf');
    return {
      style: string(page.style),
      createdAt: long(page.createdAt),
      strokeCount: page.strokes,
      unsupported: UNSUPPORTED.filter((it) => found.has(it)),
    };
  });
  const all = new Set(pages.flatMap((it) => it.unsupported));
  if (pdfs.length) all.add('pdf');
  if (images.length) all.add('image');
  check(string(json.uid).trim() !== '', '沒有識別碼');
  return {
    formatVersion: version,
    uid: json.uid,
    name: string(json.name),
    revision: long(json.revision),
    createdAt: long(json.createdAt),
    modifiedAt: long(json.modifiedAt),
    pages,
    pdfs,
    images,
    unsupported: UNSUPPORTED.filter((it) => all.has(it)),
  };
}

// 筆跡

function encodeStroke(stroke) {
  const penName = new TextEncoder().encode(string(stroke.penName));
  const { inputs, erasures, pressurePercent } = stroke;
  const radians = Math.fround(stroke.radians ?? 0);
  check(Number.isFinite(radians), '筆跡的角度不正確');
  const hasPressure = pressurePercent != null;
  const isTurned = radians !== 0;
  const blocks = erasures == null ? [penName, inputs] : [penName, inputs, erasures];
  check(blocks.every((it) => it instanceof Uint8Array), '筆跡資料的型別不正確');
  const size =
    STROKE_FIXED_BYTES +
    (hasPressure ? 4 : 0) +
    (isTurned ? 4 : 0) +
    blocks.reduce((sum, it) => sum + 4 + it.length, 0);
  // 寫得出來卻讀不回來的備份比沒有備份更糟。
  check(size <= MAX_STROKE_BYTES, `筆跡太大：${size}`);

  // 前面加上長度。
  const bytes = new Uint8Array(4 + size);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, size);
  view.setUint8(
    4,
    (hasPressure ? HAS_PRESSURE : 0) | (erasures == null ? 0 : HAS_ERASURES) | (isTurned ? HAS_TURN : 0),
  );
  view.setInt32(5, int(stroke.penVersion));
  view.setBigInt64(9, BigInt(long(stroke.createdAt)));
  view.setInt32(17, int(stroke.widthMicrometers));
  view.setInt32(21, int(stroke.color));
  let at = 25;
  if (hasPressure) {
    view.setInt32(at, int(pressurePercent));
    at += 4;
  }
  if (isTurned) {
    view.setFloat32(at, radians);
    at += 4;
  }
  for (const block of blocks) {
    view.setInt32(at, block.length);
    bytes.set(block, at + 4);
    at += 4 + block.length;
  }
  return bytes;
}

/** 超出範圍的讀取由 DataView 丟出錯誤。 */
function decodeStroke(bytes, canBeTurned) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const flags = view.getUint8(0);
  const known = HAS_PRESSURE | HAS_ERASURES | (canBeTurned ? HAS_TURN : 0);
  check((flags & ~known) === 0, `不支援的筆跡欄位：${flags}`);
  let at = STROKE_FIXED_BYTES;
  let pressurePercent = null;
  if (flags & HAS_PRESSURE) {
    pressurePercent = view.getInt32(at);
    at += 4;
  }
  let radians = 0;
  if (flags & HAS_TURN) {
    radians = view.getFloat32(at);
    check(Number.isFinite(radians), '筆跡的角度不正確');
    at += 4;
  }
  const block = () => {
    const size = view.getInt32(at);
    at += 4;
    check(size >= 0 && size <= bytes.length - at, '筆跡資料長度不符');
    at += size;
    // 複製一份，才不會讓整頁的資料留在記憶體。
    return bytes.slice(at - size, at);
  };
  const stroke = {
    id: 0,
    penName: decodeText(block()),
    penVersion: view.getInt32(1),
    inputs: block(),
    createdAt: long(Number(view.getBigInt64(5))),
    erasures: flags & HAS_ERASURES ? block() : null,
    radians,
    widthMicrometers: view.getInt32(13),
    color: view.getInt32(17),
    pressurePercent,
  };
  check(at === bytes.length, '筆跡資料長度不符');
  return stroke;
}

async function decodePage(bytes, strokeCount, canBeTurned) {
  const end = bytes.length - HASH_BYTES;
  check(end >= 0, '頁面不完整');
  const hash = await digest(bytes.subarray(0, end));
  check(hash.every((it, i) => it === bytes[end + i]), '筆跡資料損毀');
  const view = new DataView(bytes.buffer, bytes.byteOffset, end);
  const strokes = [];
  let at = 0;
  for (let i = 0; i < strokeCount; i++) {
    const size = view.getInt32(at);
    at += 4;
    check(size >= STROKE_FIXED_BYTES && size <= MAX_STROKE_BYTES && size <= end - at, '筆跡資料長度不符');
    strokes.push(decodeStroke(bytes.subarray(at, at + size), canBeTurned));
    at += size;
  }
  check(at === end, '頁面有多餘的內容');
  return strokes;
}

// 整個檔案

/**
 * 讀完並檢查整個檔案，全部正確才回傳。內容不正確時丟出 ArchiveError。
 * 讀不到檔案本身時（例如雲端檔案尚未下載），原樣丟出瀏覽器的 DOMException，不當成損毀。
 */
export async function readArchive(source) {
  try {
    return await read(source instanceof Blob ? source : new Blob([source]));
  } catch (e) {
    if (e instanceof ArchiveError || e.name === 'NotReadableError' || e.name === 'NotFoundError') throw e;
    throw new ArchiveError('damaged', e);
  }
}

/** 全部筆跡解開後的上限。寫滿的一頁約 3 MB，小檔案也能解開成幾 GB，會用光 iPad 的記憶體。 */
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;

async function read(blob) {
  const zip = await openZip(blob);
  check(zip.names[0] === MANIFEST_ENTRY, `缺少 ${MANIFEST_ENTRY}`);
  // 先看版本。較新的檔案，其他部分可能完全不同。
  const { pdfs, images, ...manifest } = parseManifest(await zip.read(0, MAX_MANIFEST_BYTES));
  const names = [
    MANIFEST_ENTRY,
    ...manifest.pages.map((_, i) => pageEntry(i)),
    ...pdfs.map((_, i) => pdfEntry(i)),
    ...images.map((_, i) => imageEntry(i)),
  ];
  check(names.length === zip.names.length && names.every((it, i) => it === zip.names[i]), '項目不符');

  let entry = 1;
  let budget = MAX_TOTAL_BYTES;
  const pages = [];
  for (const { strokeCount, ...page } of manifest.pages) {
    const bytes = await zip.read(entry++, budget);
    budget -= bytes.length;
    pages.push({ ...page, strokes: await decodePage(bytes, strokeCount, manifest.formatVersion >= VERSION_TURNED) });
  }
  for (const file of [...pdfs, ...images]) {
    const bytes = await zip.read(entry, file.bytes);
    check(bytes.length === file.bytes && toHex(await digest(bytes)) === file.sha256, `${names[entry]} 損毀`);
    entry++;
  }
  return { ...manifest, pages };
}

/** 沒有旋轉過的筆跡時寫成第 1 版，三星版的舊版 App 也能還原。formatVersion 不使用。 */
export async function writeArchive(parsed) {
  check(
    !parsed.unsupported?.length && parsed.pages.every((it) => !it.unsupported?.length),
    '含有不支援的內容，只能匯出原檔',
  );
  const isTurned = parsed.pages.some((page) => page.strokes.some((it) => Math.fround(it.radians ?? 0) !== 0));
  check(string(parsed.uid).trim() !== '', '沒有識別碼');
  const manifest = new TextEncoder().encode(
    JSON.stringify({
      app: APP_NAME,
      formatVersion: isTurned ? VERSION_TURNED : VERSION_PLAIN,
      uid: parsed.uid,
      name: string(parsed.name),
      revision: long(parsed.revision),
      createdAt: long(parsed.createdAt),
      modifiedAt: long(parsed.modifiedAt),
      pages: parsed.pages.map((page) => ({
        style: string(page.style),
        createdAt: long(page.createdAt),
        strokes: page.strokes.length,
        ...(isTurned && { objects: [] }),
      })),
      pdfs: [],
      ...(isTurned && { images: [] }),
    }),
  );
  check(manifest.length <= MAX_MANIFEST_BYTES, '頁面太多');

  async function* entries() {
    yield { name: MANIFEST_ENTRY, bytes: manifest };
    for (const [index, page] of parsed.pages.entries()) {
      const body = concat(page.strokes.map(encodeStroke));
      yield { name: pageEntry(index), bytes: concat([body, await digest(body)]) };
    }
  }
  return writeZip(entries(), 'application/octet-stream');
}
