// 圖片與匯入的 PDF 的解碼與畫法。畫面、縮圖與頁面預覽共用。匯出 PDF 時圖片直接放原檔，見 pdf/images.js。
import { paintText } from './text.js';
import { croppedPixels } from '../edit/objects.js';
import { paperOf, pdfAreaOf } from '../core/paper.js';
import { UNITS_PER_MM } from '../core/units.js';

/** 一張圖最多解碼成多少像素，約 16 MB。全部合計約 128 MB，圖片很多時每張跟著縮小，iPad 的記憶體有限。 */
const MAX_PIXELS = 4_000_000;
const MAX_TOTAL_PIXELS = 32_000_000;

/** 讀不出來時丟出錯誤。 */
export async function decodeImage({ bytes, mimeType, width, height }, maxPixels = MAX_PIXELS) {
  const blob = new Blob([bytes], { type: mimeType }), scale = Math.sqrt(maxPixels / (width * height));
  return createImageBitmap(blob, scale < 1
    ? { resizeWidth: Math.max(1, Math.round(width * scale)), resizeHeight: Math.max(1, Math.round(height * scale)), resizeQuality: 'high' } : {});
}

// source 是用到檔案的東西：圖片 { fileId }，或 PDF 的一頁 { fileId, pdfPage }（物件或頁面的底圖）。
const keyOf = ({ fileId, pdfPage }) => (pdfPage === undefined ? `${fileId}` : `${fileId}/${pdfPage}`);

let pdfReader = null; // 沒有 PDF 的筆記不載入
const readerOf = () => (pdfReader ??= import('../pdf/read.js').catch((error) => { pdfReader = null; throw error; }));

/** 用完要 close。PDF 的另外有 points，見 pdf/read.js。 */
export async function decodeSource(source, readFile, maxPixels = MAX_PIXELS, options = {}) {
  if (source.pdfPage === undefined) return decodeImage(await readFile(source.fileId), maxPixels);
  return (await readerOf()).renderPdf(source, readFile, { maxPixels, ...options });
}

/** 離開筆記時呼叫。 */
export const releasePdfs = () => pdfReader?.then((reader) => reader.closePdfs()).catch(console.error);

/** 縮圖用：一次解碼好全部，回傳 { imageOf, close }，用完要 close。讀不出來的顯示說明。沒有檔案的（文字框、沒有底圖）略過。 */
export async function loadImages(sources, readFile, maxPixels = MAX_PIXELS) {
  const images = new Map();
  for (const source of sources) {
    if (!source?.fileId || images.has(keyOf(source))) continue;
    try {
      images.set(keyOf(source), await decodeSource(source, readFile, maxPixels));
    } catch (error) {
      console.error('圖片或 PDF 讀不出來', error);
      images.set(keyOf(source), undefined);
    }
  }
  return { imageOf: (source) => images.get(keyOf(source)), close: () => images.forEach((image) => image?.close()) };
}

/** 畫面附近的圖片與 PDF。用到時才解碼，好了呼叫 onReady(isSame)，isSame(source) 是不是剛好的這一張。 */
export class ImageCache {
  #images = new Map(); // keyOf → 圖、null（還在讀）或 undefined（讀不出來）
  #wanted = new Set();
  #read;
  #onReady;
  #isPaused;

  constructor(read, onReady, isPaused) { this.#read = read; this.#onReady = onReady; this.#isPaused = isPaused; }

  /** 還沒好時為 null，讀不出來時為 undefined。 */
  get = (source) => {
    const key = keyOf(source);
    if (!this.#images.has(key)) this.#load(source, key);
    return this.#images.get(key);
  };

  async #load(source, key) {
    this.#images.set(key, null);
    this.#wanted.add(key);
    let image;
    try {
      image = await decodeSource(source, this.#read, Math.min(MAX_PIXELS, MAX_TOTAL_PIXELS / this.#wanted.size), source.pdfPage === undefined ? {} : { isPaused: this.#isPaused });
    } catch (error) {
      console.error('圖片或 PDF 讀不出來', error);
    }
    // 等待途中已經捲走。
    if (!this.#wanted.has(key) || this.#images.get(key) !== null) { image?.close(); return; }
    this.#images.set(key, image);
    this.#onReady((other) => Boolean(other?.fileId) && keyOf(other) === key);
  }

  /** 只留下 sources，其他的釋放。 */
  retain(sources) {
    this.#wanted = new Set(sources.filter((it) => it?.fileId).map(keyOf));
    for (const [key, image] of this.#images) {
      if (this.#wanted.has(key)) continue;
      image?.close();
      this.#images.delete(key);
    }
  }
}

/** image 可能只是那一頁的一部分，part 是佔整頁的比例（見 pdf/read.js 的 renderPdf）。 */
const partOf = ({ left, top, right, bottom }, part = { left: 0, top: 0, right: 1, bottom: 1 }) => ({
  left: left + (right - left) * part.left, top: top + (bottom - top) * part.top, right: left + (right - left) * part.right, bottom: top + (bottom - top) * part.bottom,
});

/** 畫出頁面的底圖 PDF，ctx 已設成頁面單位。detail 是另外畫清楚的一部分 { image, area }，area 是頁面單位。 */
export function paintBackground(ctx, page, imageOf, detail = null) {
  const image = page.pdf ? imageOf(page.pdf) : null;
  if (image === null) return;
  ctx.save();
  ctx.imageSmoothingQuality = 'high';
  if (image) {
    for (const { image: shown, area } of [{ image, area: partOf(pdfAreaOf(page, image.points), image.area) }, ...(detail ? [detail] : [])]) {
      ctx.drawImage(shown, area.left, area.top, area.right - area.left, area.bottom - area.top);
    }
  } else {
    const { width, height } = paperOf(page);
    ctx.translate(width / 2, height / 2);
    paintNotice(ctx, { width: width * 0.5, height: height * 0.1 }, 'PDF 無法顯示');
  }
  ctx.restore();
}

/** 畫出圖片與文字框，ctx 已設成頁面單位。objects 由下往上。imageOf 的結果與 ImageCache.get 相同，還沒好的先不畫。 */
export function paintObjects(ctx, objects, imageOf) {
  for (const it of objects) {
    const isText = it.text !== undefined, image = isText ? null : imageOf(it);
    if (image === null && !isText) continue;
    ctx.save();
    ctx.translate(it.x, it.y);
    ctx.rotate(it.radians);
    if (isText) {
      ctx.translate(-it.width / 2, -it.height / 2);
      paintText(ctx, it);
    } else if (image) {
      const { left, top, width, height } = croppedPixels(it.crop, image.width, image.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image, left, top, width, height, -it.width / 2, -it.height / 2, it.width, it.height);
    } else paintNotice(ctx, it, it.kind === 'pdf' ? 'PDF 無法顯示' : '圖片無法顯示');
    ctx.restore();
  }
}

function paintNotice(ctx, { width, height }, text) {
  ctx.fillStyle = '#eee';
  ctx.fillRect(-width / 2, -height / 2, width, height);
  ctx.strokeStyle = '#bdbdbd';
  ctx.lineWidth = 0.3 * UNITS_PER_MM;
  ctx.strokeRect(-width / 2, -height / 2, width, height);
  ctx.fillStyle = '#616161';
  // 圖片很小時文字跟著縮小，不超出外框。
  ctx.font = `${Math.min(5 * UNITS_PER_MM, width / (text.length + 1), height / 2)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 0, 0);
}
