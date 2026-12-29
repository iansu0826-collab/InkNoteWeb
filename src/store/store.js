import { prepareChanges, planChanges } from './apply.js';
import { Connection, result } from './connection.js';
import { archivedFiles, archivedObject, archivedPdf, fileIdsIn, inDrawingOrder } from '../edit/objects.js';
import { StoreError } from './errors.js';
import { byPosition, cleanName, fileRow, objectRow, pageRow, paperField, strokeOf, strokeRow } from './rows.js';

export { StoreError } from './errors.js';

/** 每次開啟領走的編號數量。沒用完的不會再使用，編號的上限足夠開啟五億次。 */
const ID_BLOCK = 2 ** 24;
const CHANNEL = 'inknote-library';
const CONTENT = ['notebooks', 'pages', 'strokes', 'objects'];
/** 沒有物件使用的檔案，至少放這麼久才清除：別的畫面可能剛放進檔案，還沒寫入物件，或還能復原。 */
const KEPT_FILE_MILLIS = 24 * 60 * 60 * 1000;

/** 記住最近幾次 apply，重試時才認得出已經寫入過。要多於重試期間其他分頁可能寫入的次數。 */
const MAX_RECENT = 32;
/** 讓出資料庫之前，最多等呼叫的人把還沒送出的內容交出來多久。 */
const HANDOVER_MILLIS = 3000;

/**
 * 筆記的唯一存取入口。所有錯誤都是 StoreError。
 *
 * @param stallMillis 資料庫這麼久沒有任何回應就重新連線再試一次。
 * @param database 測試用，見 Connection。
 */
export async function openStore({ indexedDB = globalThis.indexedDB, now = Date.now, stallMillis, database } = {}) {
  const store = new Store(indexedDB, now, { stallMillis, ...database });
  try {
    await store.start();
  } catch (error) {
    await store.close();
    throw error;
  }
  return store;
}

class Store {
  #connection;
  #now;
  #channel = null;
  #listeners = new Set();
  /** 之前的寫入都結束時完成，不會失敗。 */
  #writes = Promise.resolve();
  /** 進行中的 setLastPage 都結束時完成，不會失敗。 */
  #marks = Promise.resolve();
  #handovers = new Set();
  #isYielding = false;
  /** 不能再使用的原因，null 代表正常。 */
  #stopped = null;
  #nextId = 0;
  #endId = 0;

  constructor(indexedDB, now, database) {
    this.#now = now;
    this.#connection = new Connection(indexedDB, () => this.#giveWay(), database);
  }

  async start() {
    await this.#connection.run(['meta'], 'readonly', (table) => result(table('meta').get('nextId')));
    try {
      await this.#claimIds(1);
    } catch (error) {
      // 空間不足時仍要能看、匯出與刪除筆記。釋出空間後會再領一次。
      console.error('無法領取編號', error);
    }
    if (typeof BroadcastChannel === 'function') {
      this.#channel = new BroadcastChannel(CHANNEL);
      this.#channel.onmessage = ({ data }) => this.#emit({ ...data, remote: true });
      this.#channel.unref?.();
    }
  }

  // ---- 清單 ----

  library() {
    return this.#read(['notebooks', 'folders', 'pages'], async (table) => {
      const [notebooks, folders, pages] = await Promise.all(
        ['notebooks', 'folders', 'pages'].map((name) => result(table(name).getAll())),
      );
      const counts = new Map();
      pages.forEach((page) => counts.set(page.notebookId, (counts.get(page.notebookId) ?? 0) + 1));
      return { notebooks: notebooks.map((it) => ({ ...it, pageCount: counts.get(it.id) ?? 0 })), folders };
    });
  }

  /** paper 是第一頁的紙張，省略時是 A4。 */
  async createNotebook({ name, folderId = null, paper = null }) {
    const cleaned = cleanName(name);
    const uid = crypto.randomUUID();
    const time = this.#now();
    return this.#create(2, ['notebooks', 'folders', 'pages'], async (table, id) => {
      const [existing, folder] = await Promise.all([
        result(table('notebooks').get(id)),
        folderId === null ? null : result(table('folders').get(folderId)),
      ]);
      if (existing) return existing;
      const notebook = newNotebook({
        id,
        uid,
        name: cleaned,
        // 剛在別的分頁刪除的話放在最上層。
        folderId: folder?.id ?? null,
        createdAt: time,
        modifiedAt: time,
      });
      table('notebooks').put(notebook);
      table('pages').put(pageRow({ id: id + 1, createdAt: time, style: 'blank', paper }, id, 0));
      return notebook;
    });
  }

  /** 名稱也寫在匯出的檔案裡，所以算是改變內容。 */
  async renameNotebook(id, name) {
    const cleaned = cleanName(name);
    const time = this.#now();
    return this.#updateNotebook(id, (notebook) => ({
      ...notebook,
      name: cleaned,
      modifiedAt: time,
      revision: notebook.revision + 1,
    }));
  }

  /** 換成新的擁有者。之後只有重新讀取筆記的畫面能寫入，舊的畫面就算在背景凍結很久才醒來也寫不進去。 */
  takeOver(id) {
    const owner = crypto.randomUUID();
    return this.#updateNotebook(id, (notebook) => ({ ...notebook, owner }));
  }

  moveNotebook(id, folderId) {
    return this.#updateNotebook(id, (notebook, folders) => {
      if (folderId !== null && !folders.has(folderId)) throw new StoreError('missing', '找不到資料夾');
      return { ...notebook, folderId };
    });
  }

  /** 一次移動筆記與資料夾。已經不在的略過，資料夾不可移進自己底下。folderId 是 null 時移到最上層。 */
  moveItems({ notebookIds = [], folderIds = [], folderId }) {
    return this.#write(['notebooks', 'folders'], null, async (table) => {
      const [notebooks, all] = await Promise.all([
        Promise.all(notebookIds.map((id) => result(table('notebooks').get(id)))),
        result(table('folders').getAll()),
      ]);
      const folders = new Map(all.map((it) => [it.id, it]));
      checkTarget(folders, new Set(folderIds), folderId);
      notebooks.filter(Boolean).forEach((it) => table('notebooks').put({ ...it, folderId }));
      folderIds.filter((id) => folders.has(id)).forEach((id) => table('folders').put({ ...folders.get(id), parentId: folderId }));
    });
  }

  /** 只是整理用的標記，不算改變內容，也不寫進單本的檔案。 */
  setFavorite(ids, isFavorite) {
    return this.#write(['notebooks'], null, async (table) => {
      const found = await Promise.all(ids.map((id) => result(table('notebooks').get(id))));
      found.filter(Boolean).forEach((notebook) => table('notebooks').put({ ...notebook, isFavorite }));
    });
  }

  /** 記下打開的時間，「最近打開」依它排列。 */
  markOpened(id) {
    const lastOpenedAt = this.#now();
    return this.#updateNotebook(id, (notebook) => ({ ...notebook, lastOpenedAt }));
  }

  /** 書籤，與最愛一樣不算改變內容。已經不在的頁面略過。 */
  setBookmarked(notebookId, pageIds, isBookmarked) {
    return this.#write(['pages'], notebookId, async (table) => {
      const pages = await Promise.all(pageIds.map((id) => result(table('pages').get(id))));
      pages.filter((page) => page?.notebookId === notebookId).forEach(({ isBookmarked: _, ...page }) => table('pages').put({ ...page, ...(isBookmarked && { isBookmarked }) }));
    });
  }

  /** 移到最近刪除，內容都還在。 */
  async trashNotebook(id) {
    const deletedAt = this.#now();
    return this.#updateNotebook(id, (notebook) => ({ ...notebook, deletedAt }));
  }

  /**
   * 一次刪除筆記與資料夾：筆記移到最近刪除，資料夾不保留。
   *
   * withContents 時連同子資料夾與裡面的筆記，否則裡面的移到上一層。筆記（包含原本就在最近刪除的）都改成屬於還在的上一層，
   * 之後放回時才有地方。回傳這次移到最近刪除的筆記編號，不含原本就在那裡的。
   */
  removeItems({ notebookIds = [], folderIds = [], withContents = false }) {
    const deletedAt = this.#now();
    // 重試時資料夾可能已經刪除，所以要記得上一次選到哪些。
    const chosen = new Set(notebookIds);
    return this.#write(['notebooks', 'folders'], null, async (table) => {
      const [notebooks, all] = await Promise.all(['notebooks', 'folders'].map((name) => result(table(name).getAll())));
      const folders = new Map(all.map((it) => [it.id, it]));
      const removed = new Set(folderIds.filter((id) => folders.has(id)));
      // 走訪途中加入的也會走到，所以包含所有層。
      if (withContents) for (const id of removed) all.filter((it) => it.parentId === id).forEach((it) => removed.add(it.id));
      const remaining = (folderId) => {
        const seen = new Set();
        while (removed.has(folderId) && !seen.has(folderId)) {
          seen.add(folderId);
          folderId = folders.get(folderId).parentId;
        }
        return removed.has(folderId) ? null : folderId;
      };
      const trashed = [];
      for (const it of notebooks) {
        const isInside = removed.has(it.folderId);
        if (isInside && withContents && it.deletedAt === null) chosen.add(it.id);
        const isTrashed = chosen.has(it.id) && it.deletedAt === null;
        if (isTrashed || (chosen.has(it.id) && it.deletedAt === deletedAt)) trashed.push(it.id);
        if (isInside || isTrashed) table('notebooks').put({ ...it, folderId: remaining(it.folderId), ...(isTrashed && { deletedAt }) });
      }
      all.filter((it) => removed.has(it.parentId) && !removed.has(it.id)).forEach((it) => table('folders').put({ ...it, parentId: remaining(it.parentId) }));
      removed.forEach((id) => table('folders').delete(id));
      return trashed;
    });
  }

  /** 原本的資料夾已經不在時，放回最上層。 */
  restoreNotebook(id) {
    return this.#updateNotebook(id, restored);
  }

  /** 已經不在的略過。 */
  restoreNotebooks(ids) {
    return this.#write(['notebooks', 'folders'], null, async (table) => {
      const [found, folderIds] = await Promise.all([
        Promise.all(ids.map((id) => result(table('notebooks').get(id)))),
        result(table('folders').getAllKeys()),
      ]);
      const folders = new Set(folderIds);
      found.filter(Boolean).forEach((it) => table('notebooks').put(restored(it, folders)));
    });
  }

  /** 無法復原。已經不在時不算錯誤。 */
  deleteForever(id) {
    return this.#write([...CONTENT, 'originals'], id, async (table) => {
      const [notebook, pageIds] = await Promise.all([
        result(table('notebooks').get(id)),
        result(table('pages').index('notebookId').getAllKeys(id)),
      ]);
      if (!notebook) return;
      if (notebook.deletedAt === null) throw new StoreError('invalid', '只能永久刪除最近刪除中的筆記');
      await deleteContents(table, pageIds);
      table('originals').delete(id);
      table('notebooks').delete(id);
    });
  }

  async createFolder({ name, parentId = null, color = null, createdAt = this.#now() }) {
    const cleaned = cleanName(name);
    return this.#create(1, ['folders'], async (table, id) => {
      const parent = parentId === null ? null : await result(table('folders').get(parentId));
      const folder = { id, name: cleaned, parentId: parent?.id ?? null, color, createdAt };
      table('folders').put(folder);
      return folder;
    });
  }

  async renameFolder(id, name) {
    const cleaned = cleanName(name);
    return this.#updateFolder(id, (folder) => ({ ...folder, name: cleaned }));
  }

  /** null 是預設的顏色。 */
  setFolderColor(id, color) {
    return this.#updateFolder(id, (folder) => ({ ...folder, color: color ?? null }));
  }

  /** 移進自己底下的話，整組都會從清單中消失。 */
  moveFolder(id, parentId) {
    return this.#updateFolder(id, (folder, folders) => {
      checkTarget(folders, new Set([id]), parentId);
      return { ...folder, parentId };
    });
  }

  /** 裡面的筆記（包含最近刪除的）與子資料夾移到上一層。 */
  async deleteFolder(id) {
    await this.removeItems({ folderIds: [id] });
  }

  // ---- 一本筆記 ----

  /** 找不到時為 null。 */
  notebook(id) {
    return this.#read(['notebooks'], async (table) => (await result(table('notebooks').get(id))) ?? null);
  }

  pages(notebookId) {
    return this.#read(['pages'], async (table) =>
      (await result(table('pages').index('notebookId').getAll(notebookId))).sort(byPosition),
    );
  }

  strokes(pageId) {
    return this.#read(['strokes'], async (table) =>
      (await result(table('strokes').index('pageId').getAll(pageId))).map(strokeOf),
    );
  }

  /** 頁面上的圖片，依編號。 */
  objects(pageId) {
    return this.#read(['objects'], async (table) =>
      (await result(table('objects').index('pageId').getAll(pageId))).map(strokeOf),
    );
  }

  /** 頁面範本，依建立順序。 */
  templates() {
    return this.#read(['templates'], async (table) => result(table('templates').getAll()));
  }

  async addTemplate({ name, bytes }) {
    const row = { name: cleanName(name), createdAt: this.#now(), bytes: new Uint8Array(bytes) };
    return this.#create(1, ['templates'], async (table, id) => { table('templates').put({ id, ...row }); return id; });
  }

  /** 名稱可以相同。 */
  async renameTemplate(id, name) {
    const cleaned = cleanName(name);
    return this.#queue(() => this.#connection.run(['templates'], 'readwrite', async (table) => {
      const template = await result(table('templates').get(id));
      if (!template) throw new StoreError('missing');
      table('templates').put({ ...template, name: cleaned });
    }));
  }

  deleteTemplate(id) {
    return this.#queue(() => this.#connection.run(['templates'], 'readwrite', async (table) => { table('templates').delete(id); }));
  }

  /**
   * 有文字框或 PDF 的每一頁，搜尋用，依頁面順序，包含最近刪除的筆記：{ notebookId, pageId, number, texts, pdfs }[]。
   * number 是第幾頁，由 1 開始；texts 是存檔的字串；pdfs 是底圖與放在頁面上的 { fileId, pdfPage }。
   */
  texts() {
    return this.#read(['objects', 'pages'], async (table) => {
      const [objects, pages] = await Promise.all([result(table('objects').getAll()), result(table('pages').getAll())]);
      const placed = Map.groupBy(objects, ({ pageId }) => pageId), counts = new Map();
      return pages.sort(byPosition).map(({ id, notebookId, pdf }) => {
        const number = (counts.get(notebookId) ?? 0) + 1, on = placed.get(id) ?? [];
        counts.set(notebookId, number);
        return {
          notebookId, pageId: id, number, texts: on.filter((it) => it.kind === 'text').map((it) => it.text),
          pdfs: [...(pdf ? [pdf] : []), ...on.filter((it) => it.kind === 'pdf')].map(({ fileId, pdfPage }) => ({ fileId, pdfPage })),
        };
      }).filter(({ texts, pdfs }) => texts.length > 0 || pdfs.length > 0);
    });
  }

  /** 先放進檔案，物件才能引用。回傳編號。file 是 { kind:'image', mimeType, width, height, bytes } 或 { kind:'pdf', mimeType, name, pageCount, bytes }。 */
  async addFile(file) {
    const row = fileRow(file, 1, this.#now());
    return this.#create(1, ['files'], async (table, id) => {
      table('files').put({ ...row, id });
      return id;
    });
  }

  /** 找不到時為 null。 */
  file(id) {
    return this.#read(['files'], async (table) => (await result(table('files').get(id))) ?? null);
  }

  /** 沒有使用也再保留至少半天，回傳檔案是否還在。剪貼簿使用。 */
  keepFile(id) {
    const time = this.#now();
    return this.#queue(() => this.#connection.run(['files'], 'readwrite', async (table) => {
      const file = await result(table('files').get(id));
      // 剛放進來的不必重寫一次，PDF 可能很大。
      if (file?.storedAt < time - KEPT_FILE_MILLIS / 2) table('files').put({ ...file, storedAt: time });
      return file !== undefined;
    }));
  }

  /** 清除沒有任何物件或頁面使用的檔案。 */
  collectFiles() {
    const before = this.#now() - KEPT_FILE_MILLIS;
    return this.#queue(() => this.#connection.run(['files', 'objects', 'pages'], 'readwrite', async (table) => {
      const [old, objects, pages] = await Promise.all([
        result(table('files').index('storedAt').getAllKeys(IDBKeyRange.upperBound(before))),
        result(table('objects').getAll()),
        result(table('pages').getAll()),
      ]);
      const used = new Set([...objects, ...pages.map((it) => it.pdf)].map((it) => it?.fileId));
      old.filter((id) => !used.has(id)).forEach((id) => table('files').delete(id));
    }));
  }

  reserveIds(count) {
    this.#requireOpen();
    if (!Number.isSafeInteger(count) || count < 0) throw new StoreError('invalid', `不正確的數量：${count}`);
    if (this.#nextId + count > this.#endId) {
      // 開啟時空間不足才會這樣。再領一次，下次就能使用。
      this.#queue(() => this.#claimIds(count)).catch(() => {});
      throw new StoreError('quota');
    }
    const first = this.#nextId;
    this.#nextId += count;
    return first;
  }

  /** 全部成功或完全不變。依呼叫順序寫入。owner 是打開時讀到的 notebook.owner，已經換人時不寫入。 */
  async apply(notebookId, changes, owner) {
    const time = this.#now();
    const prepared = prepareChanges(changes, time);
    const maxId = prepared.reduce(
      (max, { pageId, added = [], addedObjects = [] }) => [...added, ...addedObjects].reduce((most, row) => Math.max(most, row.id), Math.max(max, pageId)),
      0,
    );
    const token = crypto.randomUUID();
    return this.#write([...CONTENT, 'meta'], notebookId, async (table) => {
      const [notebook, pages, nextId, recent] = await Promise.all([
        result(table('notebooks').get(notebookId)),
        result(table('pages').index('notebookId').getAll(notebookId)),
        result(table('meta').get('nextId')),
        result(table('meta').get('recentWrites')),
      ]);
      if (!notebook) throw new StoreError('missing', '這本筆記已經刪除');
      const tokens = recent?.value ?? [];
      // 上一次其實已經寫入。再套用一次的話，「移到某頁後面，再刪除那一頁」之類的順序會不同。
      if (tokens.includes(token)) return notebook;
      if (notebook.owner !== owner) throw new StoreError('taken');
      if (notebook.readOnly) throw new StoreError('readonly');
      const known = new Set(pages.map((page) => page.id));
      const foreign = [...new Set(prepared.map((it) => it.pageId))].filter((id) => !known.has(id));
      const deleted = [...new Set(prepared.filter((it) => it.type === 'deletePage').map((it) => it.pageId))];
      const keysOf = (store) => Promise.all(deleted.map((id) => result(table(store).index('pageId').getAllKeys(id))));
      const [others, keys, objectKeys] = await Promise.all([
        Promise.all(foreign.map((id) => result(table('pages').get(id)))), keysOf('strokes'), keysOf('objects'),
      ]);
      if (others.some(Boolean)) throw new StoreError('invalid', '頁面屬於另一本筆記');

      const idsOf = (all) => new Map(deleted.map((id, index) => [id, all[index].map((key) => key[1])]));
      const blankId = this.#nextId < this.#endId ? this.#nextId : null;
      const plan = planChanges(prepared, notebookId, pages, idsOf(keys), { now: time, blankId, objectIds: idsOf(objectKeys) });
      if (!plan.touched) return notebook;
      if (plan.pages.some((page) => page.id === blankId)) this.#nextId++;
      for (const { store, key, value } of plan.writes) {
        if (value) table(store).put(value);
        else table(store).delete(key);
      }
      // 不是由 reserveIds 取得的編號，之後也不可再發出去。
      if (maxId >= nextId.value) table('meta').put({ key: 'nextId', value: maxId + 1 });
      const updated = {
        ...notebook,
        modifiedAt: time,
        revision: notebook.revision + 1,
        lastPageId: plan.pages.some((page) => page.id === notebook.lastPageId) ? notebook.lastPageId : null,
      };
      table('notebooks').put(updated);
      table('meta').put({ key: 'recentWrites', value: [...tokens, token].slice(-MAX_RECENT) });
      return updated;
    });
  }

  /** 不算改變內容。頁面已經不在時不記錄。不排進寫入的順序也不重試，卡住時才不會擋住書寫。 */
  async setLastPage(notebookId, pageId) {
    this.#requireOpen();
    const body = async (table) => {
      const [notebook, page] = await Promise.all([
        result(table('notebooks').get(notebookId)),
        result(table('pages').get(pageId)),
      ]);
      if (!notebook || page?.notebookId !== notebookId || notebook.lastPageId === pageId) return;
      table('notebooks').put({ ...notebook, lastPageId: pageId });
    };
    const task = this.#writes.then(() =>
      this.#connection.run(['notebooks', 'pages'], 'readwrite', body, { attempts: 1 }),
    );
    this.#marks = Promise.allSettled([this.#marks, task]);
    return task;
  }

  // ---- 匯入與匯出 ----

  /** @param options.name 不省略時一定用這個名稱，否則 App 裡有相同的識別碼時加上「（還原）」。頁面可以有 isBookmarked。 */
  async importArchive(parsed, folderId, originalBlob, { name, isFavorite = false } = {}) {
    const unsupported = unsupportedIn(parsed);
    const readOnly = unsupported.length > 0;
    if (readOnly && !originalBlob) throw new StoreError('invalid', '沒有原檔，無法匯入只能檢視的筆記');
    // 讀成位元組再存。Safari 存 Blob 時可能只記住來源檔案，之後就讀不到。
    const original = readOnly ? { bytes: await originalBlob.arrayBuffer(), type: originalBlob.type } : null;
    const newUid = crypto.randomUUID();
    const contents = contentsOf(parsed);
    const files = filesOf(parsed), time = this.#now();
    const count = 1 + idsNeeded(contents, files);
    return this.#create(count, [...CONTENT, 'folders', 'originals', 'files'], async (table, id) => {
      const [notebooks, folder] = await Promise.all([
        result(table('notebooks').getAll()),
        folderId == null ? null : result(table('folders').get(folderId)),
      ]);
      const existing = notebooks.find((it) => it.id === id);
      if (existing) return existing;
      const isKnown = notebooks.some((it) => it.uid === parsed.uid);
      const notebook = newNotebook({
        id,
        uid: isKnown ? newUid : parsed.uid,
        name: name ?? (isKnown ? `${parsed.name}（還原）` : parsed.name),
        isFavorite,
        folderId: folder?.id ?? null,
        // 損毀的檔案可能寫得極大，再加 1 就不是準確的整數，之後無法匯出。
        revision: parsed.revision >= 0 && parsed.revision < 2 ** 50 ? parsed.revision : 1,
        createdAt: parsed.createdAt,
        modifiedAt: parsed.modifiedAt,
        readOnly,
        ...(readOnly && { unsupported }),
      });
      putContents(table, id, contents, files, id + 1, time);
      if (original) table('originals').put({ notebookId: id, ...original });
      table('notebooks').put(notebook);
      return notebook;
    });
  }

  /**
   * 以目前的程式重新讀取只能看的筆記的原檔。App 更新後支援了更多內容時，就能改成可以編輯。
   * 只能看的筆記沒有自己的修改，所以換掉頁面與筆跡不會遺失內容。原檔繼續保留。
   *
   * @param read readArchive。
   */
  async rereadOriginal(id, read) {
    const { original } = await this.exportSource(id);
    if (!original) throw new StoreError('invalid', '這本筆記不是只能看');
    const parsed = await read(original);
    const unsupported = unsupportedIn(parsed);
    const contents = contentsOf(parsed), files = filesOf(parsed), time = this.#now();
    return this.#create(idsNeeded(contents, files), [...CONTENT, 'originals', 'files'], async (table, firstId) => {
      const [notebook, isDone, pageIds] = await Promise.all([
        result(table('notebooks').get(id)),
        result(table('pages').get(firstId)),
        result(table('pages').index('notebookId').getAllKeys(id)),
      ]);
      if (!notebook) throw new StoreError('missing', '這本筆記已經刪除');
      // 上一次其實已經寫入，或別的分頁先完成了。
      if (isDone || !notebook.readOnly) return notebook;
      await deleteContents(table, pageIds);
      putContents(table, id, contents, files, firstId, time);
      const { unsupported: _, ...rest } = notebook;
      const updated = { ...rest, readOnly: unsupported.length > 0, lastPageId: null, ...(unsupported.length > 0 && { unsupported }) };
      table('notebooks').put(updated);
      return updated;
    }, id);
  }

  exportSource(id) {
    return this.#read([...CONTENT, 'originals', 'files'], async (table) => {
      const [notebook, original, pages] = await Promise.all([
        result(table('notebooks').get(id)),
        result(table('originals').get(id)),
        result(table('pages').index('notebookId').getAll(id)),
      ]);
      if (!notebook) throw new StoreError('missing');
      if (notebook.readOnly) {
        if (!original) throw new StoreError('missing', '找不到這本筆記的原檔');
        return { original: new Blob([original.bytes], { type: original.type }) };
      }
      pages.sort(byPosition);
      const index = table('strokes').index('pageId');
      const [strokes, objects] = await Promise.all([
        Promise.all(pages.map((page) => result(index.getAll(page.id)))),
        Promise.all(pages.map((page) => result(table('objects').index('pageId').getAll(page.id)))),
      ]);
      const { imageIds, pdfIds } = fileIdsIn(pages, objects);
      const read = (ids) => Promise.all(ids.map((fileId) => result(table('files').get(fileId))));
      const [images, pdfs] = await Promise.all([read(imageIds), read(pdfIds)]);
      if ([...images, ...pdfs].some((it) => !it)) throw new StoreError('missing', '找不到筆記裡的圖片或 PDF');
      const { uid, name, revision, createdAt, modifiedAt } = notebook;
      return {
        parsed: {
          formatVersion: strokes.flat().some((stroke) => stroke.radians !== 0) ? 4 : 1,
          uid,
          name,
          revision,
          createdAt,
          modifiedAt,
          pages: pages.map((page, at) => ({
            style: page.style,
            createdAt: page.createdAt,
            ...paperField(page.paper),
            ...archivedPdf(page, pdfIds),
            strokes: strokes[at].map((row) => ({ ...strokeOf(row), id: 0 })),
            ...(objects[at].length > 0 && { objects: inDrawingOrder(objects[at]).map(({ pageId: _, ...it }) => archivedObject(it, imageIds, pdfIds)) }),
            unsupported: [],
          })),
          ...archivedFiles(images, pdfs),
          unsupported: [],
        },
      };
    });
  }

  /** @param revision 匯出的檔案內容是哪一個 revision。比上次匯出的舊時不記錄。 */
  async markExported(id, revision) {
    const exportedAt = this.#now();
    return this.#updateNotebook(id, (notebook) =>
      revision < (notebook.exportedRevision ?? 0) ? notebook : { ...notebook, exportedAt, exportedRevision: revision },
    );
  }

  // ---- 通知與關閉 ----

  /**
   * listener 收到 { type, notebookId, remote }。type 是 'library'（清單有變）或 'outdated'（較新的 App 要升級資料庫，
   * 這個分頁不能再存檔）。notebookId 是改變的那一本，不只一本時為 null；remote 代表由其他分頁改變。
   */
  onChange(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * 較新的 App 要升級資料庫時，先呼叫 handler 並等它回傳的 Promise 結束，期間仍可寫入。之後才不能再存檔，並以 onChange 通知。
   * handler 要把還沒送出的內容都交給 apply。
   */
  beforeOutdated(handler) {
    this.#handovers.add(handler);
    return () => this.#handovers.delete(handler);
  }

  /** 寫完已經排入的變更才關閉。 */
  async close() {
    this.#stopped ??= 'closed';
    await Promise.all([this.#writes, this.#marks]);
    this.#connection.close();
    this.#channel?.close();
    this.#channel = null;
  }

  async #giveWay() {
    if (this.#stopped || this.#isYielding) return;
    this.#isYielding = true;
    let timer;
    const limit = new Promise((resolve) => (timer = setTimeout(resolve, HANDOVER_MILLIS)));
    await Promise.race([this.#handOver(), limit]);
    clearTimeout(timer);
    if (this.#stopped) return;
    this.#stopped = 'outdated';
    await this.close();
    this.#emit({ type: 'outdated', notebookId: null, remote: true });
  }

  /** 等到沒有還沒送出，也沒有還沒寫完的內容。 */
  async #handOver() {
    const results = await Promise.allSettled([...this.#handovers].map(async (handler) => handler()));
    results.forEach((it) => it.status === 'rejected' && console.error(it.reason));
    // 寫入途中可能又交來新的。
    for (let last = null; last !== this.#writes && !this.#stopped; ) {
      last = this.#writes;
      await last;
    }
  }

  #emit(event) {
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error(error);
      }
    }
  }

  // ---- 讀寫 ----

  #requireOpen() {
    if (this.#stopped) throw new StoreError(this.#stopped);
  }

  /** 會看到呼叫之前排入的所有寫入。 */
  async #read(names, body) {
    this.#requireOpen();
    const task = this.#writes.then(() => this.#connection.run(names, 'readonly', body));
    return task;
  }

  /** 一次只執行一個寫入，重新連線時順序才不會改變。 */
  async #queue(action) {
    this.#requireOpen();
    const task = this.#writes.then(action);
    this.#writes = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  #write(names, notebookId, body) {
    return this.#queue(() => this.#commit(names, notebookId, body));
  }

  async #commit(names, notebookId, body) {
    const value = await this.#connection.run(names, 'readwrite', body);
    const event = { type: 'library', notebookId };
    this.#channel?.postMessage(event);
    this.#emit({ ...event, remote: false });
    return value;
  }

  /** 編號在交易之前決定，重試時才認得出已經寫入過。 */
  #create(count, names, body, notebookId) {
    return this.#queue(async () => {
      if (this.#nextId + count > this.#endId) await this.#claimIds(count);
      const id = this.#nextId;
      this.#nextId += count;
      return this.#commit(names, notebookId ?? (names.includes('notebooks') ? id : null), (table) => body(table, id));
    });
  }

  /** 領走一段編號。先存檔才使用，所以當機、重開或同時開兩個分頁都不會重複。 */
  async #claimIds(count) {
    const size = Math.max(ID_BLOCK, count);
    const first = await this.#connection.run(['meta'], 'readwrite', async (table) => {
      const { value } = await result(table('meta').get('nextId'));
      table('meta').put({ key: 'nextId', value: value + size });
      return value;
    });
    this.#nextId = first;
    this.#endId = first + size;
  }

  #updateNotebook(id, change) {
    return this.#write(['notebooks', 'folders'], id, async (table) => {
      const [notebook, folderIds] = await Promise.all([
        result(table('notebooks').get(id)),
        result(table('folders').getAllKeys()),
      ]);
      if (!notebook) throw new StoreError('missing');
      const updated = change(notebook, new Set(folderIds));
      table('notebooks').put(updated);
      return updated;
    });
  }

  #updateFolder(id, change) {
    return this.#write(['folders'], null, async (table) => {
      const folders = new Map((await result(table('folders').getAll())).map((it) => [it.id, it]));
      if (!folders.has(id)) throw new StoreError('missing', '找不到資料夾');
      const updated = change(folders.get(id), folders);
      table('folders').put(updated);
      return updated;
    });
  }
}

/** moving 這些資料夾可以移到 target 裡。folders 是編號 → 資料夾，target 是 null 時代表最上層。 */
function checkTarget(folders, moving, target) {
  if (target !== null && !folders.has(target)) throw new StoreError('missing', '找不到資料夾');
  const seen = new Set();
  for (let next = target; next !== null && !seen.has(next); next = folders.get(next)?.parentId ?? null) {
    if (moving.has(next)) throw new StoreError('invalid', '不能把資料夾移到自己裡面');
    seen.add(next);
  }
}

const restored = (notebook, folders) => ({
  ...notebook,
  folderId: folders.has(notebook.folderId) ? notebook.folderId : null,
  deletedAt: null,
});

/** 整本裡還不支援的內容，不重複。 */
const unsupportedIn = (parsed) => [...new Set([...parsed.unsupported, ...parsed.pages.flatMap((page) => page.unsupported ?? [])])];

/** 至少有一頁。 */
const contentsOf = ({ pages, createdAt }) => (pages.length > 0 ? pages : [{ style: 'blank', createdAt, strokes: [] }]);

/** 先是 PDF，再來是圖片。putContents 依這個順序找。 */
const filesOf = ({ pdfs = [], images = [] }) => [
  ...pdfs.map((it) => ({ ...it, kind: 'pdf', mimeType: 'application/pdf' })), ...images.map((it) => ({ ...it, kind: 'image' })),
];

const idsNeeded = (contents, files) => contents.reduce((sum, page) => sum + 1 + page.strokes.length + (page.objects?.length ?? 0), files.length);

async function deleteContents(table, pageIds) {
  for (const name of ['strokes', 'objects']) {
    const keys = await Promise.all(pageIds.map((pageId) => result(table(name).index('pageId').getAllKeys(pageId))));
    keys.flat().forEach((key) => table(name).delete(key));
  }
  pageIds.forEach((pageId) => table('pages').delete(pageId));
}

/** 先是所有頁面的編號，接著是檔案、筆跡與圖片。 */
function putContents(table, notebookId, contents, files, firstId, time) {
  const firstFile = firstId + contents.length, firstImage = firstFile + files.filter((it) => it.kind === 'pdf').length;
  let nextId = firstFile + files.length;
  files.forEach((file, i) => table('files').put(fileRow(file, firstFile + i, time)));
  contents.forEach((page, position) => {
    const pageId = firstId + position;
    table('pages').put(pageRow(page, notebookId, position, pageId, firstFile + page.pdf?.pdf));
    page.strokes.forEach((stroke) => table('strokes').put(strokeRow(stroke, pageId, nextId++)));
    // 依檔案裡的順序，前後順序才不會變。
    page.objects?.forEach((it, order) => table('objects').put(objectRow({ ...it, order }, pageId, nextId++, it.kind === 'pdf' ? firstFile + it.pdf : firstImage + it.image)));
  });
}

const newNotebook = (fields) => ({
  revision: 0,
  deletedAt: null,
  readOnly: false,
  isFavorite: false,
  lastOpenedAt: null,
  exportedAt: null,
  exportedRevision: null,
  lastPageId: null,
  ...fields,
});
