// 把一頁畫成 PNG 或 JPG，白底，300 dpi。
import { paperOf } from '../core/paper.js';
import { loadImages } from './images.js';
import { paintPage } from './paint.js';

/** iPad 的 Safari 一張畫布最多約 1,677 萬像素，超過時會是空白的。A3 以上的紙張會低於 300 dpi。 */
const MAX_PIXELS = 16_000_000;

/** 300 dpi 的 A4。 */
const MAX_SOURCE_PIXELS = 9_000_000;

/** 一個頁面單位等於幾個像素。 */
export const imageScale = ({ width, height }) => Math.min(300 / 254, Math.sqrt(MAX_PIXELS / (width * height)));

/** type 是 'image/png' 或 'image/jpeg'。回傳 { blob, omitted }，omitted 是畫不出來的筆數。 */
export async function pageImage({ page, strokes, objects, fileOf, engine, type }) {
  const paper = paperOf(page), scale = imageScale(paper);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(paper.width * scale);
  canvas.height = Math.round(paper.height * scale);
  const images = await loadImages([page.pdf, ...objects], fileOf, MAX_SOURCE_PIXELS);
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('記憶體不足');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    const omitted = paintPage(ctx, page, strokes, engine, scale, objects, images.imageOf).length;
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.92));
    if (!blob) throw new Error('圖片沒有產生');
    return { blob, omitted };
  } finally {
    images.close();
    canvas.width = canvas.height = 0;
  }
}
