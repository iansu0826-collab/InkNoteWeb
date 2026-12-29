// 放在頁面上的圖片（PageObject.kt、ObjectGeometry.kt、ObjectCrop.kt、ObjectPainter.kt 的計算）。不碰 DOM。
//
// PageObject { id, kind:'image'|'text'|'pdf', fileId, text?, pdfPage?, order, x, y, width, height, radians, crop:{left,top,right,bottom}, createdAt, isLocked? }
//   不可變。畫在筆跡下面、底紋上面。x、y 是中心，寬高是旋轉之前、裁切之後看得到的部分，都是頁面單位；
//   radians 在畫面上是順時針；crop 是看得到的部分佔整張圖片的範圍，0 到 1。order 大的在上面，相同時編號大的在上面。
//   PDF 的一頁當成物件時，fileId 是 PDF 的編號，pdfPage 由 0 開始。
//   文字框的 fileId 是 null，text 是存檔的字串（edit/text.js），crop 一定是整張。
import { A4 } from '../core/paper.js';
import { scaledText, textScaleLimits } from './text.js';

/** 鎖定或解除鎖定的筆跡或物件，只影響操作。沒有鎖定時不留下欄位。 */
export function withLock({ isLocked: _, ...it }, isLocked) {
  return isLocked ? { ...it, isLocked } : it;
}

export const FULL_CROP = Object.freeze({ left: 0, top: 0, right: 1, bottom: 1 });
/** 最長的一邊至少 5 毫米，再小就很難抓住。裁切後每一邊也至少這麼長。 */
const MIN_SIZE = 50;
const MAX_SIZE = A4.height * 2;
/** 插入時的解析度。 */
const IMAGE_DPI = 150;
/** 複製出來的往右下錯開的距離。 */
const DUPLICATE_OFFSET = 50;
/** 300 dpi 的 A4，存檔的圖片不超過這個大小。 */
const MAX_LONG_PIXELS = 3508, MAX_SHORT_PIXELS = 2480;

const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

/** 以原點為中心旋轉，在畫面上是順時針。 */
export function turned(x, y, radians) {
  const c = Math.cos(radians), s = Math.sin(radians);
  return { x: x * c - y * s, y: x * s + y * c };
}

export const inDrawingOrder = (objects) => objects.toSorted((a, b) => a.order - b.order || a.id - b.id);
export const topOrder = (objects) => objects.reduce((top, it) => Math.max(top, it.order), -1) + 1;
export const bottomOrder = (objects) => objects.reduce((low, it) => Math.min(low, it.order), 1) - 1;

/** 包住旋轉後四個角的範圍。 */
export function objectBounds({ x, y, width, height, radians }) {
  const c = Math.abs(Math.cos(radians)), s = Math.abs(Math.sin(radians));
  const halfWidth = (width * c + height * s) / 2, halfHeight = (width * s + height * c) / 2;
  return { left: x - halfWidth, top: y - halfHeight, right: x + halfWidth, bottom: y + halfHeight };
}

export function hitsObject(item, point) {
  const local = turned(point.x - item.x, point.y - item.y, -item.radians);
  return Math.abs(local.x) <= item.width / 2 && Math.abs(local.y) <= item.height / 2;
}

/** 最上面的一張，沒有時為 null。 */
export const objectAt = (objects, point) => inDrawingOrder(objects).findLast((it) => hitsObject(it, point)) ?? null;

/** 等比例縮小到能放進 300 dpi 的 A4，直放或橫放都可以。不會放大。 */
export function storedPixels(width, height) {
  const scale = Math.min(1, MAX_LONG_PIXELS / Math.max(width, height), MAX_SHORT_PIXELS / Math.min(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** 插入時的大小，頁面單位。width 與 height 是像素，perInch 是每吋幾個。 */
export function insertedSize(width, height, paper = A4, perInch = IMAGE_DPI) {
  const natural = { width: (width * 254) / perInch, height: (height * 254) / perInch };
  const largest = Math.min((paper.width * 0.6) / natural.width, (paper.height * 0.5) / natural.height);
  const scale = Math.min(Math.max(1, MIN_SIZE / Math.max(natural.width, natural.height)), largest);
  return { width: natural.width * scale, height: natural.height * scale };
}

/** 圖片的中心留在紙張內，才一定看得到一部分，可以再拖回來。 */
export const centerOnPaper = (item, paper) => ({ ...item, x: clamp(item.x, 0, paper.width), y: clamp(item.y, 0, paper.height) });

/** 複製一份時的位置。中心已經在右下角時改往左上，否則會剛好疊在一起。 */
export function duplicated(item, paper) {
  const next = centerOnPaper({ ...item, x: item.x + DUPLICATE_OFFSET, y: item.y + DUPLICATE_OFFSET }, paper);
  return next.x === item.x && next.y === item.y ? centerOnPaper({ ...item, x: item.x - DUPLICATE_OFFSET, y: item.y - DUPLICATE_OFFSET }, paper) : next;
}

/** 可以縮放的倍率。一定包含 1，已經超出範圍的圖片才不會自己改變。 */
export function objectScaleLimits({ width, height, text }) {
  if (text !== undefined) return textScaleLimits(text);
  const longest = Math.max(width, height);
  return { min: Math.min(MIN_SIZE / longest, 1), max: Math.max(MAX_SIZE / longest, 1) };
}

/** 以中心縮放，文字框的字跟著縮放。 */
export const resized = (item, scale) => (scale === 1 ? item : {
  ...item, width: item.width * scale, height: item.height * scale, ...(item.text !== undefined && { text: scaledText(item.text, scale) }),
});

/** 先縮放再平移，換紙張時使用。 */
export const objectMoved = (item, { scale, dx, dy }) =>
  ({ ...resized(item, scale), x: item.x * scale + dx, y: item.y * scale + dy });

// ---- 存成 .inknote 時的檔案順序 ----

/** 用到的檔案編號，不重複。PDF 先是頁面底圖用的，再來是物件用的。objects 與 pages 一一對應。 */
export function fileIdsIn(pages, objects) {
  const all = objects.flat(), ids = (items) => [...new Set(items.map((it) => it.fileId))];
  return { imageIds: ids(all.filter((it) => it.kind === 'image')), pdfIds: ids([...pages.map((it) => it.pdf).filter(Boolean), ...all.filter((it) => it.kind === 'pdf')]) };
}

/** 編號改成檔案在清單裡的順序。 */
export const archivedObject = ({ id: _, fileId, ...it }, imageIds, pdfIds) =>
  ({ ...it, ...(it.kind === 'image' && { image: imageIds.indexOf(fileId) }), ...(it.kind === 'pdf' && { pdf: pdfIds.indexOf(fileId) }) });

export function archivedPdf({ pdf }, pdfIds) {
  if (!pdf) return {};
  const { fileId, ...rest } = pdf;
  return { pdf: { ...rest, pdf: pdfIds.indexOf(fileId) } };
}

export const archivedFiles = (images, pdfs) => ({
  ...(pdfs.length > 0 && { pdfs: pdfs.map(({ name, pageCount, createdAt, bytes }) => ({ name, pageCount, createdAt, bytes })) }),
  ...(images.length > 0 && { images: images.map(({ mimeType, width, height, createdAt, bytes }) => ({ mimeType, width, height, createdAt, bytes })) }),
});

// ---- 裁切 ----

/** 整張圖片以相同比例顯示時的大小，包含裁切掉的部分。 */
export const wholeSize = ({ width, height, crop }) => ({ width: width / (crop.right - crop.left), height: height / (crop.bottom - crop.top) });

/** 改成只顯示 crop。原圖的每一點都留在原處，大小也不變。 */
export function croppedTo(item, crop) {
  const whole = wholeSize(item), old = item.crop;
  const shift = turned(((crop.left + crop.right - old.left - old.right) / 2) * whole.width, ((crop.top + crop.bottom - old.top - old.bottom) / 2) * whole.height, item.radians);
  return { ...item, x: item.x + shift.x, y: item.y + shift.y, width: (crop.right - crop.left) * whole.width, height: (crop.bottom - crop.top) * whole.height, crop };
}

/** 保留的範圍最小的寬高，佔整張圖片的比例。原本就更小的可以維持原狀。 */
export function smallestCrop(item) {
  const whole = wholeSize(item), { left, top, right, bottom } = item.crop;
  return { width: Math.min(MIN_SIZE / whole.width, right - left), height: Math.min(MIN_SIZE / whole.height, bottom - top) };
}

/** 拖動裁切框。handle 是 { x, y }：-1 是左或上，1 是右或下，都是 0 時移動整個範圍。dx、dy 是佔整張圖片的比例。 */
export function draggedCrop({ left, top, right, bottom }, handle, dx, dy, smallest) {
  if (handle.x === 0 && handle.y === 0) {
    const x = clamp(dx, Math.min(-left, 0), Math.max(1 - right, 0)), y = clamp(dy, Math.min(-top, 0), Math.max(1 - bottom, 0));
    return { left: left + x, top: top + y, right: right + x, bottom: bottom + y };
  }
  return {
    left: handle.x < 0 ? clamp(left + dx, 0, Math.max(right - smallest.width, 0)) : left,
    top: handle.y < 0 ? clamp(top + dy, 0, Math.max(bottom - smallest.height, 0)) : top,
    right: handle.x > 0 ? clamp(right + dx, Math.min(left + smallest.width, 1), 1) : right,
    bottom: handle.y > 0 ? clamp(bottom + dy, Math.min(top + smallest.height, 1), 1) : bottom,
  };
}

/** 幾乎都在紙張外面時，拉回到剛好看得到一小塊，才能再選取。 */
export function withinReach(item, paper) {
  const area = objectBounds(item);
  const shift = (start, end, length) => { const visible = Math.min(MIN_SIZE, end - start); return Math.max(visible - end, 0) + Math.min(length - visible - start, 0); };
  const dx = shift(area.left, area.right, paper.width), dy = shift(area.top, area.bottom, paper.height);
  return dx === 0 && dy === 0 ? item : { ...item, x: item.x + dx, y: item.y + dy };
}

/** crop 對應圖片的哪些像素 { left, top, width, height }，至少一個。 */
export function croppedPixels(crop, width, height) {
  const left = clamp(Math.round(crop.left * width), 0, width - 1), top = clamp(Math.round(crop.top * height), 0, height - 1);
  return { left, top, width: clamp(Math.round(crop.right * width), left + 1, width) - left, height: clamp(Math.round(crop.bottom * height), top + 1, height) - top };
}
