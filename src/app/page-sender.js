// 把頁面送到別本筆記（PageSender.kt）。圖片與 PDF 都在同一個 store，所以共用原本的檔案。
import { StoreError } from '../store/errors.js';
import { LibrarySnapshot } from '../ui/library/model.js';

/** notebookId 以外可以寫的筆記，最近修改的在前：{ notebookId, name, path }[]。path 是所在的資料夾，在最上層時是空的。 */
export function targetsFor(library, notebookId) {
  const snapshot = new LibrarySnapshot(library);
  return snapshot.active
    .filter((it) => it.id !== notebookId && !it.readOnly)
    .sort((a, b) => b.modifiedAt - a.modifiedAt)
    .map((it) => ({ notebookId: it.id, name: it.name, path: snapshot.pathTo(it.folderId).map((folder) => folder.name).join(' › ') }));
}

/**
 * 把 contents（{ page, strokes, objects }[]，編號都是新的）加到別本的最後面。全部寫好才完成，失敗時丟出錯誤，而且什麼都沒有改變；
 * 錯誤的 mayBeWritten 是 true 時，分不出有沒有寫入。
 *
 * @param lockNotebook (id) → 鎖，見 notebook-lock.js。正在別的畫面打開時為 null。
 * @param notebookId null 代表在 folderId 新增一本，名稱是 name。
 */
export async function writeCopies(store, lockNotebook, { notebookId, name, folderId }, contents) {
  const created = notebookId === null ? await store.createNotebook({ name, folderId }) : null;
  const id = created?.id ?? notebookId, lock = await lockNotebook(id);
  if (!lock) throw new StoreError('busy', '這本筆記正在另一個畫面打開');
  try {
    // 拿到鎖之後才讀，擁有者與最後一頁才是最新的。
    const [notebook, pages] = await Promise.all([store.notebook(id), store.pages(id)]);
    if (!notebook || notebook.deletedAt !== null) throw new StoreError('missing', '找不到這本筆記');
    let afterId = pages.at(-1)?.id ?? null;
    const changes = contents.map(({ page, strokes, objects }) => {
      const change = { type: 'insertPage', page, afterId, strokes, objects };
      afterId = page.id;
      return change;
    });
    // 新增筆記時一定附帶的空白頁。
    if (created) changes.push(...pages.map((page) => ({ type: 'deletePage', pageId: page.id })));
    await store.apply(id, changes, notebook.owner);
  } catch (error) {
    if (!created) throw Object.assign(new Error('沒有寫進別本', { cause: error }), { mayBeWritten: error.isUncertain === true });
    // 原本的頁面都還在，所以不留下沒有完成的筆記。
    await store.trashNotebook(id);
    await store.deleteForever(id);
    throw new Error('新的筆記沒有完成，已經移除', { cause: error });
  } finally {
    lock.release();
  }
}
