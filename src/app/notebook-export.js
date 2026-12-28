// 產生 PDF 與圖片。編輯中的筆記由 controller 使用，清單上的由 main.js 使用。用到時才載入，不必拖慢開啟筆記。
//
// source 是 { name, pages, strokesOf(pageId), objectsOf(pageId), fileOf(fileId), engine }。

/** 選項見 pdf/export.js：pageIds 省略時是整本，paper 與 dpi 可以省略。取消時丟出 signal.reason。 */
export async function notebookPdf({ pages, ...source }, onProgress, signal, { pageIds = null, ...options } = {}) {
  const { exportPdf } = await import('../pdf/export.js');
  return exportPdf({ ...source, ...options, pages: pageIds ? pages.filter((page) => pageIds.includes(page.id)) : pages, onProgress, signal });
}

/** 一頁的圖片，選項與結果見 engine/pageImage.js。 */
export async function notebookImage({ pages, strokesOf, objectsOf, fileOf, engine }, pageId, options) {
  const { pageImage } = await import('../engine/pageImage.js');
  const page = pages.find((it) => it.id === pageId);
  if (!page) throw new Error('這一頁已經不在');
  return pageImage({ page, strokes: await strokesOf(pageId), objects: await objectsOf(pageId), fileOf, engine, ...options });
}
