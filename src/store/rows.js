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
});

export function strokeOf({ pageId, ...stroke }) {
  return stroke;
}

export const pageRow = (page, notebookId, position, id = page.id) => ({
  id: checkId(id),
  notebookId,
  position,
  createdAt: number(page.createdAt, '時間'),
  style: String(page.style ?? 'blank'),
});

export const byPosition = (a, b) => a.position - b.position || a.id - b.id;

export function cleanName(name) {
  const cleaned = String(name ?? '').trim();
  if (!cleaned) throw new StoreError('invalid', '名稱不可空白');
  return cleaned;
}
