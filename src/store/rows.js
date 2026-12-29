import { A4, isPaper, samePaper } from '../core/paper.js';
import { decodeText } from '../edit/text.js';
import { StoreError } from './errors.js';

const invalid = (reason) => new StoreError('invalid', `內容不正確，沒有存檔：${reason}`);

export function checkId(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw invalid(`編號 ${value}`);
  return value;
}

/** 另外複製一份。直接存一小段的話，會連同整個來源緩衝區一起存進資料庫。 */
function bytes(value) {
  if (!(value instanceof Uint8Array)) throw invalid('筆跡資料');
  return value.slice();
}

function number(value, name) {
  if (!Number.isFinite(value)) throw invalid(name);
  return value;
}

/** 只留下要存的欄位。 */
export const strokeRow = (stroke, pageId, id = stroke.id) => ({
  pageId: checkId(pageId),
  id: checkId(id),
  penName: String(stroke.penName),
  penVersion: number(stroke.penVersion, '筆刷版本'),
  inputs: bytes(stroke.inputs),
  createdAt: number(stroke.createdAt, '時間'),
  erasures: stroke.erasures == null ? null : bytes(stroke.erasures),
  radians: number(stroke.radians ?? 0, '角度'),
  widthMicrometers: number(stroke.widthMicrometers, '粗細'),
  color: number(stroke.color, '顏色'),
  pressurePercent: stroke.pressurePercent == null ? null : number(stroke.pressurePercent, '壓感'),
  ...(stroke.isLocked && { isLocked: true }),
});

function checkPdfPage(value) {
  if (!Number.isInteger(value) || value < 0) throw invalid('PDF 的頁碼');
  return value;
}

const CROP = ['left', 'top', 'right', 'bottom'];

export function objectRow(object, pageId, id = object.id, fileId = object.fileId) {
  const crop = Object.fromEntries(CROP.map((side) => [side, number(object.crop?.[side], '裁切範圍')]));
  if (!(object.width > 0 && object.height > 0 && crop.right > crop.left && crop.bottom > crop.top)) throw invalid('圖片的大小');
  const isText = object.kind === 'text', isPdf = object.kind === 'pdf';
  if (isText) try { decodeText(object.text); } catch { throw invalid('文字的內容'); }
  return {
    pageId: checkId(pageId), id: checkId(id), kind: String(object.kind), fileId: isText ? null : checkId(fileId), ...(isText && { text: object.text }), ...(isPdf && { pdfPage: checkPdfPage(object.pdfPage) }), order: number(object.order, '前後順序'),
    x: number(object.x, '位置'), y: number(object.y, '位置'), width: number(object.width, '大小'), height: number(object.height, '大小'),
    radians: number(object.radians ?? 0, '角度'), crop, createdAt: number(object.createdAt, '時間'),
    ...(object.isLocked && { isLocked: true }),
  };
}

export const fileRow = (file, id, storedAt) => ({
  id: checkId(id), kind: String(file.kind), mimeType: String(file.mimeType), width: number(file.width ?? 0, '大小'), height: number(file.height ?? 0, '大小'),
  ...(file.kind === 'pdf' && { name: String(file.name), pageCount: number(file.pageCount, '頁數') }),
  createdAt: number(file.createdAt ?? storedAt, '時間'), storedAt, bytes: bytes(file.bytes),
});

export function strokeOf({ pageId, ...stroke }) {
  return stroke;
}

/** A4 不記錄。 */
export function paperField(paper) {
  if (paper == null) return {};
  if (!isPaper(paper)) throw invalid('紙張大小');
  return samePaper(paper, A4) ? {} : { paper: { width: paper.width, height: paper.height } };
}

/** 底圖，見 core/paper.js。fileId 省略時用 pdf 裡的。 */
export function pdfField(pdf, fileId = pdf?.fileId) {
  if (pdf == null) return {};
  const { place } = pdf;
  if (place && !(place.scale > 0)) throw invalid('底圖的位置');
  return { pdf: {
    fileId: checkId(fileId), pdfPage: checkPdfPage(pdf.pdfPage),
    ...(place && { place: { scale: number(place.scale, '底圖的位置'), left: number(place.left, '底圖的位置'), top: number(place.top, '底圖的位置') } }),
  } };
}

export const pageRow = (page, notebookId, position, id = page.id, fileId = undefined) => ({
  id: checkId(id),
  notebookId,
  position,
  createdAt: number(page.createdAt, '時間'),
  style: String(page.style ?? 'blank'),
  ...paperField(page.paper),
  ...pdfField(page.pdf, fileId),
  ...(page.isBookmarked && { isBookmarked: true }),
});

export const byPosition = (a, b) => a.position - b.position || a.id - b.id;

export function cleanName(name) {
  const cleaned = String(name ?? '').trim();
  if (!cleaned) throw new StoreError('invalid', '名稱不可空白');
  return cleaned;
}
