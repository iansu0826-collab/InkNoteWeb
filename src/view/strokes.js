// 一頁筆跡的增減與一次擦除的紀錄。陣列依編號排序，內容改變時一律換成新的陣列。
import { partialErase, wholeErase } from '../edit/eraser.js';

const byId = (a, b) => a.id - b.id;

/**
 * 移除 removedIds，再加入 added（編號相同時取代）。已經是同一個物件的不算改變，所以重複套用沒有影響。
 * 回傳 { strokes, changed, isAppended }：changed 是不見的與新出現的筆跡；isAppended 代表只在最後面增加，不必重畫其他筆跡。
 */
export function withEdit(strokes, removedIds, added) {
  const fresh = new Map(added.map((s) => [s.id, s]));
  const changed = [];
  const kept = strokes.filter((s) => {
    const next = fresh.get(s.id);
    if (next === s) { fresh.delete(s.id); return true; }
    if (!next && !removedIds.has(s.id)) return true;
    changed.push(s);
    return false;
  });
  if (!fresh.size && !changed.length) return { strokes, changed, isAppended: true };
  const last = kept.at(-1)?.id ?? -Infinity;
  const appended = [...fresh.values()].sort(byId);
  const isAppended = !changed.length && appended.every((s) => s.id > last);
  const all = [...kept, ...appended];
  if (!isAppended) all.sort(byId);
  return { strokes: all, changed: [...changed, ...appended], isAppended };
}

/** 同一筆只有鎖定不同，看起來完全一樣。 */
export const looksSame = (a, b) => Object.keys({ ...a, ...b }).every((key) => key === 'isLocked' || a[key] === b[key]);

/** 從下筆到提筆的擦除。途中畫面直接換成擦除後的樣子，結束時才整理成一個步驟。 */
export class EraseSession {
  #pages = new Map(); // pageId → { before: Map<id, Stroke>, after: Map<id, Stroke|null> }

  /** 座標是這一頁的頁面單位，mode 是 'whole' 或 'partial'。沒有碰到時為 null，否則與 withEdit 的結果相同。 */
  erase(pageId, strokes, from, to, radius, mode) {
    const results = mode === 'partial'
      ? partialErase(strokes, from, to, radius)
      : new Map(wholeErase(strokes, from, to, radius).map((id) => [id, null]));
    if (!results.size) return null;
    let page = this.#pages.get(pageId);
    if (!page) this.#pages.set(pageId, page = { before: new Map(), after: new Map() });
    for (const s of strokes) if (results.has(s.id) && !page.before.has(s.id)) page.before.set(s.id, s);
    for (const [id, rest] of results) page.after.set(id, rest);
    return withEdit(strokes, new Set(results.keys()), [...results.values()].filter(Boolean));
  }

  /** 整次擦除的 PageEdit[]，跨頁也是同一個步驟。 */
  finish() {
    const edits = [...this.#pages].map(([pageId, { before, after }]) => ({
      pageId, removed: [...before.values()].sort(byId), added: [...after.values()].filter(Boolean).sort(byId),
    }));
    this.#pages.clear();
    return edits;
  }
}
