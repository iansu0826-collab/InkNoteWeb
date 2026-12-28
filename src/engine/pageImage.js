// 把一頁或圈選的筆跡畫成 PNG、JPG 或 AVIF（PageImage.kt）。
//
// iPad 的 Safari 一張畫布最多約 1,677 萬像素，超過時會是空白的，所以分段畫、分段壓縮，最高 1200 dpi。
import { paperOf, paperRect, pdfAreaOf } from '../core/paper.js';
import { mm } from '../core/units.js';
import { objectBounds } from '../edit/objects.js';
import { JpegRowEncoder } from '../format/jpeg.js';
import { PngRowEncoder } from '../format/png.js';
import { loadImages } from './images.js';
import { outlineBounds, paintPage } from './paint.js';

export const MAX_CANVAS_PIXELS = 16_000_000;
/** 一次畫幾列，以及一張畫布最寬幾個像素。A4 的 1200 dpi 一段約 20 MB。 */
const BAND_ROWS = 512, MAX_BAND_PIXELS = 8_000_000, MAX_TILE = 8192;
/** 300 dpi 的 A4。圖片很多時每張跟著縮小。 */
const MAX_SOURCE_PIXELS = 9_000_000, MAX_ALL_SOURCE_PIXELS = 48_000_000;
/** 圈選的筆跡四周留多少空白。 */
const SELECTION_MARGIN = mm(3);
const JPEG_QUALITY = 92;

const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const pause = () => new Promise((resolve) => setTimeout(resolve));

/** 以 dpi 顯示時要輸出的是哪些像素。area 是圈選的範圍，null 時是整頁。 */
export function imageRegion(area, dpi, paper) {
  const scale = dpi / 254, width = Math.round(paper.width * scale), height = Math.round(paper.height * scale);
  if (!area) return { left: 0, top: 0, right: width, bottom: height };
  // 浮點數的誤差不可多出一列。
  const low = (value) => Math.max(0, Math.floor((value - SELECTION_MARGIN) * scale + 0.01)), high = (value) => Math.ceil((value + SELECTION_MARGIN) * scale - 0.01);
  return { left: low(area.left), top: low(area.top), right: Math.min(high(area.right), width), bottom: Math.min(high(area.bottom), height) };
}

/** 瀏覽器不支援時會改成 PNG，所以要實際試一張。 */
export function canWriteAvif() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob?.type === 'image/avif'), 'image/avif'));
}

/**
 * type 是 'image/png'、'image/jpeg' 或 'image/avif'。background 是 'page'（和看到的相同）、'plain'（白底，不畫底紋）或
 * 'clear'（透明，只有 PNG）；匯入的 PDF 不透明，一律保留。selection 是 { ids, area }，只輸出那一塊；background 不是 'page' 時
 * 只有選取的筆跡。onProgress 收到 0 到 1。
 *
 * 回傳 { blob, omittedStrokes, omittedImages }，後兩者是沒有畫出來的數量。
 */
export async function pageImage({ page, strokes, objects, fileOf, engine, type, dpi = 300, background = 'page', selection = null, onProgress, signal }) {
  const paper = paperOf(page), scale = dpi / 254, region = imageRegion(selection?.area, dpi, paper);
  const width = region.right - region.left, height = region.bottom - region.top;
  const isPlain = background !== 'page', isClear = background === 'clear', isOnlySelected = isPlain && selection !== null;
  const { pdf, ...rest } = page, shown = { ...rest, ...(isPlain && { style: 'blank' }), ...(pdf && !isOnlySelected && { pdf }) };
  if (isOnlySelected) { const ids = new Set(selection.ids); strokes = strokes.filter((s) => ids.has(s.id)); objects = []; }

  const measured = strokes.map((stroke) => ({ stroke, bounds: outlineBounds(engine.outlines(stroke) ?? []) }));
  const pictures = objects.filter((it) => it.fileId);
  const images = await loadImages(pictures, fileOf, Math.min(MAX_SOURCE_PIXELS, MAX_ALL_SOURCE_PIXELS / Math.max(1, pictures.length)));
  const base = shown.pdf ? new PdfBase(shown, fileOf, scale) : null;
  const imageOf = (source) => (source === shown.pdf ? base.image : images.imageOf(source));

  /** 把整頁的 (left, top) 起、畫布大小的一塊畫在 ctx 上。 */
  function paint(ctx, left, top) {
    const { width: wide, height: high } = ctx.canvas, seen = { left: left / scale, top: top / scale, right: (left + wide) / scale, bottom: (top + high) / scale };
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (isClear) ctx.clearRect(0, 0, wide, high);
    else { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, wide, high); }
    ctx.setTransform(scale, 0, 0, scale, -left, -top);
    paintPage(ctx, shown, measured.filter((it) => it.bounds && overlaps(it.bounds, seen)).map((it) => it.stroke), engine, scale,
      objects.filter((it) => overlaps(objectBounds(it), seen)), imageOf);
  }
  const contextOf = (wide, high) => {
    const canvas = document.createElement('canvas');
    canvas.width = wide; canvas.height = high;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('記憶體不足');
    return ctx;
  };
  const release = (ctx) => { ctx.canvas.width = ctx.canvas.height = 0; };

  try {
    let blob;
    if (type === 'image/avif') {
      await base?.prepare(region.top, region.bottom);
      const ctx = contextOf(width, height);
      paint(ctx, region.left, region.top);
      blob = await new Promise((resolve) => ctx.canvas.toBlob(resolve, type, JPEG_QUALITY / 100));
      release(ctx);
      if (blob?.type !== type) throw new Error('圖片沒有產生');
    } else {
      const encoder = type === 'image/png' ? new PngRowEncoder(width, height, { hasAlpha: isClear, dpi }) : new JpegRowEncoder(width, height, { quality: JPEG_QUALITY, dpi });
      const rows = Math.min(BAND_ROWS, Math.max(8, Math.floor(MAX_BAND_PIXELS / width)), height), ctx = contextOf(Math.min(width, MAX_TILE), rows);
      const band = width > MAX_TILE ? new Uint8ClampedArray(width * rows * 4) : null;
      try {
        for (let top = 0; top < height; top += rows) {
          signal?.throwIfAborted();
          onProgress?.(top / height);
          const count = Math.min(rows, height - top);
          await base?.prepare(region.top + top, region.top + top + rows);
          for (let left = 0; left < width; left += MAX_TILE) {
            const wide = Math.min(MAX_TILE, width - left);
            paint(ctx, region.left + left, region.top + top);
            const { data } = ctx.getImageData(0, 0, wide, count);
            if (!band) await encoder.write(data, count);
            else for (let row = 0; row < count; row++) band.set(data.subarray(row * wide * 4, (row + 1) * wide * 4), (row * width + left) * 4);
          }
          if (band) await encoder.write(band, count);
          // 讓畫面更新，也才收得到取消。
          await pause();
        }
        signal?.throwIfAborted();
        blob = await encoder.finish();
      } catch (error) {
        encoder.cancel();
        throw error;
      } finally {
        release(ctx);
      }
    }
    return {
      blob, omittedStrokes: strokes.filter((s) => engine.outlines(s) === null).length,
      omittedImages: pictures.filter((it) => images.imageOf(it) === undefined).length + (base?.hasFailed ? 1 : 0),
    };
  } finally {
    images.close();
    base?.release();
  }
}

/** 底圖 PDF 依輸出的解析度畫，一次只畫一張畫布放得下的一段。 */
class PdfBase {
  /** 見 images.js 的 paintBackground：null 是這一段沒有底圖，undefined 是讀不出來。 */
  image = null;
  hasFailed = false;
  #page; #fileOf; #scale; #whole = null; #points;
  #top = 0; #bottom = 0;

  constructor(page, fileOf, scale) { this.#page = page; this.#fileOf = fileOf; this.#scale = scale; }

  /** 準備好第 top 到 bottom 列像素。 */
  async prepare(top, bottom) {
    if (this.hasFailed || (top >= this.#top && bottom <= this.#bottom)) return;
    this.release();
    try {
      const { pdfPageSize, renderPdf } = await import('../pdf/read.js'), paper = paperRect(paperOf(this.#page)), scale = this.#scale;
      this.#points ??= await pdfPageSize(this.#page.pdf, this.#fileOf);
      const whole = this.#whole ??= pdfAreaOf(this.#page, this.#points), wide = whole.right - whole.left, high = whole.bottom - whole.top;
      const rows = bottom - top, count = Math.max(1, Math.floor(MAX_CANVAS_PIXELS / (paper.right * scale) / rows));
      this.#top = top;
      this.#bottom = top + rows * count;
      const seen = { left: Math.max(whole.left, 0), top: Math.max(whole.top, top / scale), right: Math.min(whole.right, paper.right), bottom: Math.min(whole.bottom, paper.bottom, this.#bottom / scale) };
      if (seen.left >= seen.right || seen.top >= seen.bottom) return;
      const area = { left: (seen.left - whole.left) / wide, top: (seen.top - whole.top) / high, right: (seen.right - whole.left) / wide, bottom: (seen.bottom - whole.top) / high };
      this.image = await renderPdf(this.#page.pdf, this.#fileOf, { area, scale: (scale * wide) / this.#points.width, maxPixels: MAX_CANVAS_PIXELS });
    } catch (error) {
      console.error('匯入的 PDF 讀不出來', error);
      this.hasFailed = true;
      this.image = undefined;
    }
  }

  release() { this.image?.close(); this.image = null; }
}
