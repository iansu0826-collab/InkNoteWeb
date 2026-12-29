// 讀取匯入的 PDF。全部經過 PDF.js（src/vendor/pdfjs），第一次用到時才載入，不可在別處直接使用它。
//
// 解析在背景執行緒，畫圖在主執行緒但會分段讓出。一次只做一件事，所以最近用過的檔案可以留著不關閉。
// 大小的單位是 pt（1/72 吋），是旋轉之後看到的寬高。source 是 { fileId, pdfPage }，pdfPage 由 0 開始。

const FOLDER = new URL('../vendor/pdfjs/', import.meta.url);
const urlOf = (path) => new URL(path, FOLDER).href;
/** 同時打開幾份。每一份在背景執行緒都佔記憶體。 */
const MAX_OPEN = 2;
/** 1 pt 最多畫成幾個像素，避免很小的頁面用掉整個額度。 */
const MAX_SCALE = 8;
const PAUSE_MILLIS = 50;

export class PdfReadError extends Error {
  /** @param {'password'|'damaged'} code */
  constructor(code, cause) {
    super(code === 'password' ? 'PDF 有密碼或受到保護' : 'PDF 已經損壞或無法顯示', { cause });
    this.name = 'PdfReadError';
    this.code = code;
  }
}

let library = null;
function loadLibrary() {
  library ??= import('../vendor/pdfjs/pdf.js').then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = urlOf('worker.js');
    return pdfjs;
  }).catch((error) => { library = null; throw error; });
  return library;
}

/** bytes 會被拿走，之後不能再使用。 */
async function open(bytes) {
  const pdfjs = await loadLibrary();
  const task = pdfjs.getDocument({
    data: bytes, cMapUrl: urlOf('cmaps/'), standardFontDataUrl: urlOf('fonts/'), wasmUrl: urlOf('wasm/'), iccUrl: urlOf('icc/'), verbosity: 0,
  });
  try {
    return await task.promise;
  } catch (error) {
    task.destroy().catch(() => {});
    throw new PdfReadError(error.name === 'PasswordException' ? 'password' : 'damaged', error);
  }
}

const close = (doc) => doc.loadingTask.destroy().catch((error) => console.warn('PDF 沒有關閉', error));

const opened = new Map(); // fileId → PDFDocumentProxy，越後面越近才用過
let last = Promise.resolve();
function inTurn(action) {
  const task = last.then(action);
  last = task.catch(() => {});
  return task;
}

async function documentOf(fileId, readFile) {
  let doc = opened.get(fileId);
  if (!doc) {
    const file = await readFile(fileId);
    if (!file) throw new PdfReadError('damaged');
    doc = await open(file.bytes);
  }
  opened.delete(fileId);
  opened.set(fileId, doc);
  for (const [id, old] of opened) {
    if (opened.size <= MAX_OPEN) break;
    opened.delete(id);
    await close(old);
  }
  return doc;
}

async function pageOf({ fileId, pdfPage }, readFile) {
  const doc = await documentOf(fileId, readFile);
  try {
    return await doc.getPage(pdfPage + 1);
  } catch (error) {
    throw new PdfReadError('damaged', error);
  }
}

function sizeOf(page) {
  const { width, height } = page.getViewport({ scale: 1 });
  if (!(width > 0 && height > 0)) throw new PdfReadError('damaged');
  return { width, height };
}

/** 匯入前檢查，回傳每一頁的大小，讀不出來的是 null。無法開啟時丟出 PdfReadError。bytes 不會改變。 */
export function inspectPdf(bytes, { onProgress, signal } = {}) {
  return inTurn(async () => {
    signal?.throwIfAborted();
    const doc = await open(bytes.slice());
    try {
      const sizes = [];
      for (let i = 1; i <= doc.numPages; i++) {
        signal?.throwIfAborted();
        onProgress?.(sizes.length, doc.numPages);
        sizes.push(await doc.getPage(i).then(sizeOf).catch((error) => { console.error(`PDF 第 ${i} 頁讀不出大小`, error); return null; }));
      }
      if (sizes.length === 0) throw new PdfReadError('damaged');
      return sizes;
    } finally {
      await close(doc);
    }
  });
}

/**
 * 逐頁讀取文字，產生 { page, text }，page 由 0 開始，讀不出來的 text 是 null。換行是「\n」。bytes 會被拿走。
 *
 * 自己另外打開一份，不排隊，所以不會擋住正在顯示的 PDF，也不必等它。中止時立刻丟出原因並關閉。
 */
export async function* pageTexts(bytes, pages, { signal } = {}) {
  signal?.throwIfAborted();
  const doc = await open(bytes);
  let stop;
  // 關閉檔案後，途中的讀取不一定會有回應，所以不可只等它。
  const stopped = new Promise((_, reject) => { stop = () => reject(signal.reason); });
  stopped.catch(() => {});
  signal?.addEventListener('abort', stop);
  try {
    signal?.throwIfAborted();
    for (const page of pages) {
      const reading = textOf(doc, page).catch((error) => { if (!signal?.aborted) console.warn(`PDF 第 ${page + 1} 頁讀不出文字`, error); return null; });
      yield { page, text: await Promise.race([reading, stopped]) };
    }
  } finally {
    signal?.removeEventListener('abort', stop);
    await close(doc);
  }
}

async function textOf(doc, index) {
  const page = await doc.getPage(index + 1);
  try {
    return (await page.getTextContent()).items.map(({ str, hasEOL }) => (hasEOL ? `${str}\n` : str)).join('');
  } finally {
    page.cleanup();
  }
}

/** 一頁的大小。readFile(fileId) 回傳 store 的檔案。 */
export const pdfPageSize = (source, readFile) => inTurn(async () => sizeOf(await pageOf(source, readFile)));

/**
 * 畫出一頁，白底。回傳 canvas，另外有 points（整頁的大小）、area（畫的範圍，佔整頁的比例）與 close()，用完要呼叫，記憶體才會收回。
 *
 * @param area 只畫這個範圍，省略時是整頁。
 * @param scale 1 pt 等於幾個像素。超過 maxPixels 時縮小，省略時就用滿 maxPixels。
 * @param isPaused 回傳 true 時先停下來，書寫時才不會停頓。
 */
export function renderPdf(source, readFile, { maxPixels, scale = MAX_SCALE, area = { left: 0, top: 0, right: 1, bottom: 1 }, isPaused = () => false }) {
  return inTurn(async () => {
    await resumed(isPaused);
    const page = await pageOf(source, readFile), points = sizeOf(page);
    const wide = (area.right - area.left) * points.width, high = (area.bottom - area.top) * points.height;
    const fitted = Math.min(scale, Math.sqrt(maxPixels / (wide * high)));
    // 向內取整數，才不會超出上限。
    const width = Math.max(1, Math.floor(wide * fitted)), height = Math.max(1, Math.floor(high * fitted));
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    canvas.close = () => { canvas.width = canvas.height = 0; };
    try {
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('記憶體不足');
      const task = page.render({
        canvas: null, canvasContext: context, viewport: page.getViewport({ scale: 1 }),
        transform: [width / wide, 0, 0, height / high, (-area.left * points.width * width) / wide, (-area.top * points.height * height) / high],
      });
      task.onContinue = (proceed) => { resumed(isPaused).then(proceed); };
      await task.promise;
      return Object.assign(canvas, { points, area });
    } catch (error) {
      canvas.close();
      throw new PdfReadError('damaged', error);
    } finally {
      page.cleanup();
    }
  });
}

async function resumed(isPaused) {
  while (isPaused()) await new Promise((resolve) => setTimeout(resolve, PAUSE_MILLIS));
}

/** 離開筆記時釋放。之後用到會再打開。 */
export const closePdfs = () => inTurn(async () => {
  const all = [...opened.values()];
  opened.clear();
  for (const doc of all) await close(doc);
});
