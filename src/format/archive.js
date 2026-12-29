import { A4, isPaper, samePaper } from '../core/paper.js';
import { decodeText as decodeTextBox } from '../edit/text.js';
import { concat, openZip, writeZip } from './zip.js';

// 另存檔案 .inknote，完整的格式說明在三星版的 ArchiveFormat.kt。已經發布，不可修改，只能新增版本。
//
// ZIP 裡依序是 inknote.json、pages/1.strokes…、pdfs/1.pdf…、images/1.image…，沒有其他項目。
// 每頁依繪製順序是每一筆的長度與資料，最後是前面所有位元組的 SHA-256。整數都是 big endian。
//
// 能讀第 1 到 10 版與第 12 版。能不能編輯看內容，不看版本：有 UNSUPPORTED 的任何一項就只能看，也不能從這裡寫出，否則那些內容會消失。
// 支援新的內容後，先前只能看的筆記再從原檔重新讀取（ui/library/model.js 的 canReread）。

const APP_NAME = 'InkNote';
const VERSION_PLAIN = 1;
const VERSION_OBJECTS = 2;
const VERSION_PDF_OBJECTS = 3;
const VERSION_TURNED = 4;
const VERSION_TEXT = 5;
// 第 6、7、9 版只是多了筆刷，欄位與第 5 版相同。
const VERSION_HIGHLIGHTER = 6;
const VERSION_PATTERNS = 7;
const VERSION_SAMSUNG_STYLES = 8;
const VERSION_OPACITY = 9;
const VERSION_PAPERS = 10;
/** 保留給 iPad 的筆刷，還沒有使用。 */
const VERSION_IPAD_PENS = 11;
const VERSION_LOCKS = 12;
const MANIFEST_ENTRY = 'inknote.json';

const HAS_PRESSURE = 1;
const HAS_ERASURES = 2;
/** 第 4 版才有。 */
const HAS_TURN = 4;
/** 第 12 版才有，沒有額外的資料。 */
const IS_LOCKED = 8;

const STROKE_FIXED_BYTES = 1 + 4 + 8 + 4 + 4;
const HASH_BYTES = 32;
const MAX_STROKE_BYTES = 16 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_CHARS = 500_000;

/**
 * 還不能編輯的內容，存在資料庫裡，名稱不可修改。
 * 前三種本身可以編輯，但整本還有其他不支援的內容時不讀出來，所以也要標示。
 */
export const UNSUPPORTED = ['pdf', 'image', 'text', 'other'];
/** 舊版的三星 App 不認得這些筆刷，所以要提高版本。 */
const PATTERNED_PENS = ['gel-pen-dashed', 'gel-pen-dotted', 'gel-pen-shape-dashed', 'gel-pen-shape-dotted'];
const SAMSUNG_STYLES = ['samsung-ruled', 'samsung-grid'];
const sorted = (found) => UNSUPPORTED.filter((it) => found.has(it));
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

function isReadableText(text) {
  try { decodeTextBox(text); return true; } catch { return false; }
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
  // 沒有檔案的圖片與其他種類還不能編輯，為 null。
  const isPdf = item.kind === 'pdf' && version >= VERSION_PDF_OBJECTS && has(item, 'pdf') && !has(item, 'image') && !has(item, 'text');
  const isText = item.kind === 'text' && version >= VERSION_TEXT && !has(item, 'image') && !has(item, 'pdf') && isReadableText(item.text);
  const isImage = item.kind === 'image' && has(item, 'image') && !has(item, 'pdf') && !has(item, 'text');
  const isPlain = (isText || isImage || isPdf)
    && Number.isSafeInteger(item.createdAt) && values.cropRight > values.cropLeft && values.cropBottom > values.cropTop;
  return isPlain ? {
    ...(isText ? { kind: 'text', text: item.text } : isPdf ? { kind: 'pdf', pdf: item.pdf, pdfPage: item.pdfPage } : { kind: 'image', image: item.image }), x: values.centerX, y: values.centerY, width: values.width, height: values.height, radians: values.radians,
    crop: { left: values.cropLeft, top: values.cropTop, right: values.cropRight, bottom: values.cropBottom }, order: 0, createdAt: item.createdAt,
    ...(version >= VERSION_LOCKS && item.locked === true && { isLocked: true }),
  } : null;
}

function checkFile(file) {
  // 只用來和實際的大小比對，所以不必能精確表示。
  check(Number.isInteger(file.bytes) && file.bytes >= 0, '檔案的大小不正確');
  string(file.sha256);
  check(Number.isInteger(file.createdAt), '檔案的時間不正確');
}

/** 紙張大小與底圖位置 { paper, place }，直向的 A4 與沒有指定的是 null。都必須成組出現。 */
function parsePaper(page) {
  const hasAny = (...names) => names.some((name) => has(page, name));
  let place = null;
  if (hasAny('pdfScale', 'pdfLeft', 'pdfTop')) {
    const [scale, left, top] = [page.pdfScale, page.pdfLeft, page.pdfTop].map(floatOf);
    check([scale, left, top].every(Number.isFinite) && scale > 0, '底圖的位置不正確');
    place = { scale, left, top };
  }
  if (!hasAny('paperWidth', 'paperHeight')) return { place };
  const paper = { width: page.paperWidth, height: page.paperHeight };
  check(isPaper(paper), '紙張的大小不正確');
  return { place, paper: samePaper(paper, A4) ? null : paper };
}

function parseManifest(bytes) {
  const json = JSON.parse(decodeText(bytes));
  check(json.app === APP_NAME, '不是 InkNote 的檔案');
  const version = int(json.formatVersion);
  if (version > VERSION_LOCKS || version === VERSION_IPAD_PENS) throw new ArchiveError('newer');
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
    const items = objects.map((item) => checkObject(item, version, images, pdfs));
    const found = new Set(objects.filter((_, i) => !items[i]).map((it) => (UNSUPPORTED.includes(it.kind) ? it.kind : 'other')));
    const { paper = null, place = null } = version >= VERSION_PAPERS ? parsePaper(page) : {};
    const hasPdf = has(page, 'pdf') && has(page, 'pdfPage') && page.pdfPage >= 0;
    // 三星版也不會寫出這種檔案。照樣能寫出來的話，少掉的部分使用者不會知道。
    if (!hasPdf && (has(page, 'pdf') || has(page, 'pdfPage') || place)) found.add('other');
    return {
      style: string(page.style),
      createdAt: long(page.createdAt),
      strokeCount: page.strokes,
      ...(paper && { paper }),
      ...(hasPdf && { pdf: { pdf: page.pdf, pdfPage: page.pdfPage, ...(place && { place }) } }),
      ...(items.some(Boolean) && { objects: items.filter(Boolean).map((it, order) => ({ ...it, order })) }),
      unsupported: sorted(found),
    };
  });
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
    (hasPressure ? HAS_PRESSURE : 0) | (erasures == null ? 0 : HAS_ERASURES) | (isTurned ? HAS_TURN : 0) | (stroke.isLocked ? IS_LOCKED : 0),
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
function decodeStroke(bytes, version) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const flags = view.getUint8(0);
  const known = HAS_PRESSURE | HAS_ERASURES | (version >= VERSION_TURNED ? HAS_TURN : 0) | (version >= VERSION_LOCKS ? IS_LOCKED : 0);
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
    ...(flags & IS_LOCKED && { isLocked: true }),
  };
  check(at === bytes.length, '筆跡資料長度不符');
  return stroke;
}

async function decodePage(bytes, strokeCount, version) {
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
    strokes.push(decodeStroke(bytes.subarray(at, at + size), version));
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
    const strokes = await decodePage(bytes, strokeCount, manifest.formatVersion);
    pages.push({ ...page, strokes });
  }
  const all = new Set(pages.flatMap((it) => it.unsupported));
  if (all.size) {
    if (images.length) all.add('image');
    if (pdfs.length) all.add('pdf');
    for (const page of pages) {
      for (const kind of [...(page.objects ?? []).map((it) => it.kind), ...(page.pdf ? ['pdf'] : [])]) { all.add(kind); page.unsupported = sorted(new Set([...page.unsupported, kind])); }
      delete page.objects;
      delete page.pdf;
    }
  }
  const contents = { images: [], pdfs: [] };
  for (const file of [...pdfs, ...images]) {
    const bytes = await zip.read(entry, file.bytes);
    check(bytes.length === file.bytes && toHex(await digest(bytes)) === file.sha256, `${names[entry]} 損毀`);
    entry++;
    // 整本可以編輯時才需要檔案的內容。
    if (all.size) continue;
    if (images.includes(file)) contents.images.push({ mimeType: file.mimeType, width: file.width, height: file.height, createdAt: long(file.createdAt), bytes });
    else contents.pdfs.push({ name: file.name, pageCount: file.pageCount, createdAt: long(file.createdAt), bytes });
  }
  return { ...manifest, pages, unsupported: sorted(all), ...(contents.pdfs.length > 0 && { pdfs: contents.pdfs }), ...(contents.images.length > 0 && { images: contents.images }) };
}

function pdfJson({ pdf, pdfPage, place }, pdfs) {
  check(within(pdf, pdfs) && int(pdfPage) >= 0 && (!place || place.scale > 0), '底圖不正確');
  return { pdf, pdfPage, ...(place && { pdfScale: bitsOf(place.scale), pdfLeft: bitsOf(place.left), pdfTop: bitsOf(place.top) }) };
}

const bitsOf = (value) => {
  const view = new DataView(new ArrayBuffer(4));
  view.setFloat32(0, value);
  check(Number.isFinite(view.getFloat32(0)), '圖片的位置不正確');
  return view.getInt32(0);
};

function objectJson(it, zOrder, images, pdfs) {
  const isText = it.kind === 'text', isPdf = it.kind === 'pdf';
  check(isText ? isReadableText(it.text) && it.text.length <= MAX_TEXT_CHARS
    : isPdf ? within(it.pdf, pdfs) && int(it.pdfPage) >= 0 : it.kind === 'image' && within(it.image, images), '不支援的物件');
  check(it.width > 0 && it.height > 0, '物件的大小不正確');
  const values = [it.x, it.y, it.width, it.height, it.radians, it.crop.left, it.crop.top, it.crop.right, it.crop.bottom];
  return { kind: it.kind, ...(isText ? { text: it.text } : isPdf ? { pdf: it.pdf, pdfPage: it.pdfPage } : { image: it.image }), zOrder, ...Object.fromEntries(FLOATS.map((name, i) => [name, bitsOf(values[i])])), createdAt: long(it.createdAt), ...(it.isLocked && { locked: true }) };
}

/** 寫成剛好需要的最低版本，三星版的舊版 App 也能還原。規則與三星版相同。formatVersion 不使用。 */
export async function writeArchive(parsed) {
  check(
    !parsed.unsupported?.length && parsed.pages.every((it) => !it.unsupported?.length),
    '含有不支援的內容，只能匯出原檔',
  );
  const isTurned = parsed.pages.some((page) => page.strokes.some((it) => Math.fround(it.radians ?? 0) !== 0));
  const hasPen = (name) => parsed.pages.some((page) => page.strokes.some((it) => it.penName === name));
  const hasSamsungStyle = parsed.pages.some((page) => SAMSUNG_STYLES.includes(page.style));
  const papers = parsed.pages.map((page) => (page.paper && !samePaper(page.paper, A4) ? page.paper : null));
  check(papers.every((it) => it === null || isPaper(it)), '紙張的大小不正確');
  const hasKind = (kind) => parsed.pages.some((page) => page.objects?.some((it) => it.kind === kind));
  const isLocked = parsed.pages.some((page) => [...page.strokes, ...(page.objects ?? [])].some((it) => it.isLocked));
  const version = isLocked ? VERSION_LOCKS
    : papers.some(Boolean) || parsed.pages.some((page) => page.pdf?.place) ? VERSION_PAPERS
    : hasPen('highlighter-opacity') ? VERSION_OPACITY
    : hasSamsungStyle ? VERSION_SAMSUNG_STYLES
    : PATTERNED_PENS.some(hasPen) ? VERSION_PATTERNS
    : hasPen('highlighter') ? VERSION_HIGHLIGHTER
    : hasKind('text') ? VERSION_TEXT
    : isTurned ? VERSION_TURNED
    : hasKind('pdf') ? VERSION_PDF_OBJECTS
    : parsed.pages.some((page) => page.objects?.length) ? VERSION_OBJECTS : VERSION_PLAIN;
  const images = parsed.images ?? [], pdfs = parsed.pdfs ?? [];
  const hasObjects = version >= VERSION_OBJECTS;
  check(string(parsed.uid).trim() !== '', '沒有識別碼');
  const listed = await Promise.all(images.map(async ({ mimeType, width, height, createdAt, bytes }) => {
    check(int(width) > 0 && int(height) > 0 && bytes instanceof Uint8Array, '圖片的大小不正確');
    return { mimeType: string(mimeType), width, height, createdAt: long(createdAt), bytes: bytes.length, sha256: toHex(await digest(bytes)) };
  }));
  const listedPdfs = await Promise.all(pdfs.map(async ({ name, pageCount, createdAt, bytes }) => {
    check(bytes instanceof Uint8Array, 'PDF 的內容不正確');
    return { name: string(name), pageCount: int(pageCount), createdAt: long(createdAt), bytes: bytes.length, sha256: toHex(await digest(bytes)) };
  }));
  const manifest = new TextEncoder().encode(
    JSON.stringify({
      app: APP_NAME,
      formatVersion: version,
      uid: parsed.uid,
      name: string(parsed.name),
      revision: long(parsed.revision),
      createdAt: long(parsed.createdAt),
      modifiedAt: long(parsed.modifiedAt),
      pages: parsed.pages.map((page, i) => ({
        style: string(page.style),
        createdAt: long(page.createdAt),
        strokes: page.strokes.length,
        ...(page.pdf && pdfJson(page.pdf, pdfs)),
        ...(hasObjects && { objects: (page.objects ?? []).map((it, order) => objectJson(it, order, images, pdfs)) }),
        ...(papers[i] && { paperWidth: papers[i].width, paperHeight: papers[i].height }),
      })),
      pdfs: listedPdfs,
      ...(hasObjects && { images: listed }),
    }),
  );
  check(manifest.length <= MAX_MANIFEST_BYTES, '頁面太多');

  async function* entries() {
    yield { name: MANIFEST_ENTRY, bytes: manifest };
    for (const [index, page] of parsed.pages.entries()) {
      const body = concat(page.strokes.map(encodeStroke));
      yield { name: pageEntry(index), bytes: concat([body, await digest(body)]) };
    }
    for (const [index, { bytes }] of pdfs.entries()) yield { name: pdfEntry(index), bytes };
    for (const [index, { bytes }] of images.entries()) yield { name: imageEntry(index), bytes };
  }
  return writeZip(entries(), 'application/octet-stream');
}

/**
 * 頁面上看得到的內容的雜湊，用來判斷兩本是不是一樣（ArchiveFormat.kt 的 contentKey）。不包含名稱、識別碼、時間與鎖定。
 * 只能用在沒有 unsupported 的內容，否則不同的也可能算成相同。
 */
export async function contentKey({ pages, pdfs = [], images = [] }) {
  const hashes = (files) => Promise.all(files.map(async ({ bytes }) => toHex(await digest(bytes))));
  const [pdfHashes, imageHashes] = [await hashes(pdfs), await hashes(images)];
  const keys = [];
  for (const { style, paper, pdf, strokes, objects = [] } of pages) {
    const { width, height } = paper ?? A4;
    const encoded = concat(strokes.map((it) => encodeStroke({ ...it, isLocked: false })));
    keys.push([
      style, width, height, pdf ? { ...pdfJson(pdf, pdfs), pdf: pdfHashes[pdf.pdf] } : null, toHex(await digest(encoded)),
      objects.map((it) => ({
        ...objectJson({ ...it, createdAt: 0, isLocked: false }, 0, images, pdfs),
        ...(it.kind === 'image' && { image: imageHashes[it.image] }), ...(it.kind === 'pdf' && { pdf: pdfHashes[it.pdf] }),
      })),
    ]);
  }
  return toHex(await digest(new TextEncoder().encode(JSON.stringify(keys))));
}
