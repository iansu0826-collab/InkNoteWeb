// 剪貼簿（InkClipboard.kt、ClipboardFiles.kt）。整個 App 共用一份，只在記憶體。

const MISSING = '圖片或 PDF 沒有貼上。原本的檔案可能已經清除，或那份 PDF 已經關閉，請回到原處再複製一次。';

export class Clipboard {
  /** { strokes, paper }（paper 是原本的紙張），或 { object, files }（files 是 store → 檔案在那裡的編號，文字框是空的）。沒有時為 null。 */
  content = null;
  /** 上一次貼上的位置，見 edit/selection.js 的 nextPaste。 */
  last = null;

  putStrokes(strokes, paper) { this.#put({ strokes, paper }); }

  /** 編號只在 store 裡有意義，打開的 PDF 與筆記的不同。 */
  putObject(object, store) {
    const { fileId } = object;
    this.#put({ object, files: new Map(fileId === null ? [] : [[store, fileId]]) });
    // 剪下或刪除原本的之後，別的分頁的清理會把它當成沒有使用。
    if (fileId !== null) store.keepFile(fileId).catch((error) => console.warn('沒有延長檔案的保留時間', error));
  }

  #put(content) { this.content = content; this.last = null; }
}

/** 物件的檔案在 store 裡的編號，來自別的 store 時先複製過來。文字框是 null。檔案已經不在時丟出錯誤。 */
export async function fileIn({ object, files }, store) {
  if (object.fileId === null) return null;
  const known = files.get(store);
  if (known !== undefined && await store.keepFile(known)) return known;
  for (const [source, id] of files) {
    if (source === store) continue;
    // 來源可能已經關閉。
    const file = await source.file(id).catch(() => null);
    if (!file) continue;
    const added = await store.addFile(file);
    files.set(store, added);
    return added;
  }
  throw Object.assign(new Error(MISSING), { isNotice: true });
}
