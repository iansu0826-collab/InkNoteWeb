import { StoreError } from './errors.js';
import { byPosition, checkId, pageRow, paperField, pdfField, objectRow, strokeRow } from './rows.js';

/** 檢查並複製一次變更的內容。之後呼叫的人再更動原本的物件也沒有影響。 */
export function prepareChanges(changes, now) {
  return changes.map((change) => {
    switch (change.type) {
      case 'edit': {
        const { pageId, removed = [], added = [], removedObjects = [], addedObjects = [] } = change.edit;
        return {
          type: 'edit',
          pageId: checkId(pageId),
          removed: removed.map((stroke) => checkId(stroke.id)),
          added: added.map((stroke) => strokeRow(stroke, pageId)),
          removedObjects: removedObjects.map((it) => checkId(it.id)),
          addedObjects: addedObjects.map((it) => objectRow(it, pageId)),
        };
      }
      case 'insertPage': {
        const page = pageRow({ ...change.page, createdAt: change.page.createdAt ?? now }, null, 0);
        const added = (change.strokes ?? []).map((stroke) => strokeRow(stroke, page.id));
        return { type: 'insertPage', pageId: page.id, page, afterId: change.afterId ?? null, added, addedObjects: (change.objects ?? []).map((it) => objectRow(it, page.id)) };
      }
      case 'movePage':
        return { type: 'movePage', pageId: checkId(change.pageId), afterId: change.afterId ?? null };
      case 'pageStyle':
        return { type: 'pageStyle', pageId: checkId(change.pageId), style: String(change.style) };
      case 'pagePaper':
        return { type: 'pagePaper', pageId: checkId(change.pageId), field: { ...paperField(change.paper), ...pdfField(change.pdf) } };
      case 'deletePage':
        return { type: 'deletePage', pageId: checkId(change.pageId) };
      default:
        throw new StoreError('invalid', `不認得的變更：${change.type}`);
    }
  });
}

/** null 是最前面，找不到前一頁時放在最後。 */
function place(pages, page, afterId) {
  const previous = pages.findIndex((it) => it.id === afterId);
  pages.splice(afterId === null ? 0 : previous < 0 ? pages.length : previous + 1, 0, page);
}

/**
 * 決定要寫入什麼，不接觸資料庫。
 *
 * 重複套用的結果相同：連線中斷時分不出有沒有寫入，會再寫一次。
 *
 * @param saved 這一本目前的頁面。
 * @param strokeIds 要刪除的頁面目前有哪些筆跡，以頁面編號為鍵。objectIds 是圖片。
 * @param blankId 頁面全部刪除時補上的空白頁編號，沒有可用的編號時為 null。
 * @returns {{writes, pages, touched}} writes 必須依序執行。
 */
export function planChanges(changes, notebookId, saved, strokeIds, { now, blankId, objectIds = new Map() }) {
  const before = new Map(saved.map((page) => [page.id, page]));
  const pages = [...saved].sort(byPosition);
  const knownOf = (all) => new Map([...all].map(([pageId, ids]) => [pageId, new Set(ids)]));
  const known = { strokes: knownOf(strokeIds), objects: knownOf(objectIds) };
  const removedPages = new Set();
  const writes = [];
  let touched = false;
  let last = { style: 'blank' };

  const put = (store, pageId, rows) =>
    rows.forEach((value) => {
      writes.push({ store, value });
      known[store].get(pageId)?.add(value.id);
    });
  const putAll = (pageId, change) => {
    put('strokes', pageId, change.added);
    put('objects', pageId, change.addedObjects);
  };

  for (const change of changes) {
    const { pageId } = change;
    const index = pages.findIndex((page) => page.id === pageId);
    if (change.type === 'insertPage') {
      if (index >= 0) pages.splice(index, 1);
      place(pages, { ...change.page, notebookId }, change.afterId);
      removedPages.delete(pageId);
      putAll(pageId, change);
    } else if (index < 0) {
      // 頁面已經不在的筆跡永遠無法寫入，留著會擋住之後的所有存檔。
      if (change.added?.length || change.addedObjects?.length) console.error(`頁面 ${pageId} 已經不在，略過 ${change.added.length} 筆與 ${change.addedObjects.length} 張圖片`);
      continue;
    } else if (change.type === 'edit') {
      change.removed.forEach((id) => writes.push({ store: 'strokes', key: [pageId, id] }));
      change.removedObjects.forEach((id) => writes.push({ store: 'objects', key: [pageId, id] }));
      putAll(pageId, change);
    } else if (change.type === 'deletePage') {
      last = pages[index];
      pages.splice(index, 1);
      removedPages.add(pageId);
      for (const store of ['strokes', 'objects']) {
        known[store].get(pageId)?.forEach((id) => writes.push({ store, key: [pageId, id] }));
        known[store].get(pageId)?.clear();
      }
    } else if (change.type === 'movePage') {
      if (change.afterId === pageId) continue;
      const [page] = pages.splice(index, 1);
      place(pages, page, change.afterId);
    } else if (change.type === 'pagePaper') {
      const { paper: _, ...rest } = pages[index];
      pages[index] = { ...rest, ...change.field };
    } else {
      pages[index] = { ...pages[index], style: change.style };
    }
    touched = true;
  }

  // 兩個分頁各自刪除不同的頁面時，合起來可能一頁都不剩。
  if (touched && pages.length === 0 && blankId !== null) {
    pages.push(pageRow({ id: blankId, createdAt: now, style: last.style, paper: last.paper }, notebookId, 0));
  }
  const result = pages.map((page, position) => (page.position === position ? page : { ...page, position }));
  removedPages.forEach((key) => writes.push({ store: 'pages', key }));
  result.filter((page) => before.get(page.id) !== page).forEach((value) => writes.push({ store: 'pages', value }));
  return { writes, pages: result, touched };
}
