// 一次備份或還原全部筆記（LibraryBackup.kt）。格式在 format/backup.js，畫面在 ui/library/backup.js。
import { ArchiveError, contentKey, readArchive, writeArchive } from '../format/archive.js';
import { foldersWithNotebooks, indexBytes, INDEX_ENTRY, isUnreadable, notebookEntry, openBackup, templateEntry } from '../format/backup.js';
import { StoredZip, walkZip } from '../format/zip.js';
import { LibrarySnapshot } from '../ui/library/model.js';

const DIRECTORY = 'library-backup';
const LOCK_PREFIX = 'inknote-backup:';

/** 每一本的都一樣，繼續下去也不會成功：空間不足、連線被較新的 App 收回。 */
const isFatal = (error) => ['quota', 'outdated'].includes(error?.code) || error?.name === 'QuotaExceededError';

const restoredName = (name) => `${name}（還原）`;
const templateLabel = (name) => `範本「${name}」`;

/** 內容的雜湊。只能看的筆記有讀不出來的內容，所以要整個檔案都相同。 */
async function keyOf(parsed, blob) {
  if (parsed.unsupported.length === 0) return contentKey(parsed);
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
  return `原檔 ${bytes.toHex?.() ?? bytes.join()}`;
}

/** @param options.openFile 測試時換成假的，見 openTemporary。 */
export function createLibraryBackup({ store, now = Date.now, openFile = openTemporary }) {
  const nameOf = (parsed, saved) => (parsed.unsupported.length > 0 ? saved.name : parsed.name);

  async function archiveOf(id) {
    const { original, parsed } = await store.exportSource(id);
    // 只能看的筆記放原檔。
    return original ? { content: original } : { content: await writeArchive(parsed), revision: parsed.revision };
  }

  /**
   * 把所有筆記、資料夾與範本寫成一個檔案，重新讀出來核對之後才算成功。不含最近刪除。
   *
   * @param onProgress ({ done, total, isChecking }) 正在處理第 done + 1 項，範本也算在內。
   * @returns {Promise<{ blob: Blob, discard: () => Promise<void>, notebookCount: number, templateCount: number,
   *   skipped: string[], saved: {id: number, revision: number}[] }>} skipped 讀不出來、沒有放進備份的；
   *   用完一定要呼叫 discard；使用者真的存好之後把 saved 交給 markSaved。
   */
  async function backUp(onProgress = () => {}, signal) {
    const snapshot = new LibrarySnapshot(await store.library());
    const folders = [];
    // 上層一定排在下層前面。
    const addBelow = (parent) => snapshot.foldersIn(parent).filter((it) => !folders.includes(it)).forEach((it) => { folders.push(it); addBelow(it.id); });
    addBelow(null);
    const indexOf = (id) => { const at = folders.findIndex((it) => it.id === id); return at < 0 ? null : at; };
    const notebooks = snapshot.active.sort((a, b) => a.id - b.id), templates = await store.templates();
    const listed = [];
    for (const { id, name, folderId, isFavorite } of notebooks) {
      const pages = await store.pages(id);
      listed.push({ name, folder: indexOf(folderId), isFavorite: isFavorite === true, bookmarks: pages.flatMap((page, i) => (page.isBookmarked ? [i] : [])) });
    }
    const index = {
      createdAt: now(), notebooks: listed, templates: templates.map((it) => it.name),
      folders: folders.map(({ name, createdAt, color, parentId }) => ({ name, createdAt, color, parent: indexOf(parentId) })),
    };
    const total = notebooks.length + templates.length, skipped = [], saved = [], written = [];
    let templateCount = 0, done = 0;

    signal?.throwIfAborted();
    const file = await openFile();
    try {
      const zip = new StoredZip((part) => file.write(part));
      const add = (name, content) => { written.push(name); return zip.add(name, content); };
      /** 讀不出來的略過，才不會因為一本而完全無法備份其他的。 */
      const tryAdd = async (entry, label, produce) => {
        onProgress({ done: done++, total, isChecking: false });
        signal?.throwIfAborted();
        let made;
        try {
          made = await produce();
          // 放進去之前先確定讀得回來。
          await readArchive(made.content);
        } catch (error) {
          if (isFatal(error)) throw error;
          console.error('無法備份其中一本', error);
          skipped.push(label);
          return null;
        }
        await add(entry, made.content);
        return made;
      };
      await add(INDEX_ENTRY, new Blob([indexBytes(index)]));
      for (const [i, { id, name, revision }] of notebooks.entries()) {
        const made = await tryAdd(notebookEntry(i), name, () => archiveOf(id));
        if (made) saved.push({ id, revision: made.revision ?? revision });
      }
      for (const [i, { name, bytes }] of templates.entries()) {
        if (await tryAdd(templateEntry(i), templateLabel(name), async () => ({ content: new Blob([bytes]) }))) templateCount++;
      }
      // 全部都讀不出來時，不可留下一個看似成功的空備份。
      if (total > 0 && saved.length + templateCount === 0) throw new Error('全部的筆記都讀不出來');
      await zip.finish();
      const blob = await file.close();
      await verify(blob, written, (checked) => onProgress({ done: checked, total: written.length, isChecking: true }), signal);
      return { blob, discard: () => file.discard(), notebookCount: saved.length, templateCount, skipped, saved };
    } catch (error) {
      await file.discard();
      throw error;
    }
  }

  /** 使用者存好備份之後呼叫。之後又改過的筆記仍會提醒匯出，因為記錄的是備份當時的 revision。 */
  async function markSaved(saved) {
    for (const { id, revision } of saved) await store.markExported(id, revision).catch((error) => console.warn('無法記錄匯出時間', error));
  }

  /**
   * 還原全部筆記的備份。一律新增，絕不改變既有的筆記。取消或中途失敗時，已經還原的會留下。
   *
   * 筆記放回原本名稱的資料夾。已經有內容相同的同一本時略過；內容不同時一起保留，還原的那一本名稱加上「（還原）」。
   *
   * @returns {Promise<{ notebookCount: number, templateCount: number, sameNotebooks: number, sameTemplates: number,
   *   failed: {name: string, error: Error}[] }>} 完全沒有還原時丟出第一個錯誤。
   */
  async function restore(source, onProgress = () => {}, signal) {
    const { index, entries } = await openBackup(source);
    const snapshot = new LibrarySnapshot(await store.library());
    // 還原之前就有的內容，不含最近刪除的。每一項只能對應備份裡的一項，備份裡有兩本相同的筆記時，才不會少還原一本。
    const existing = { folders: [...snapshot.folders], notebooks: snapshot.active, templates: await store.templates() };
    const take = (items, item) => items.splice(items.indexOf(item), 1);
    const folderIds = [], created = new Map(), failures = new Map();
    const names = new Map([
      ...index.notebooks.map((it, i) => [notebookEntry(i), it.name]), ...index.templates.map((it, i) => [templateEntry(i), templateLabel(it)]),
    ]);
    const order = [...names.keys()], remaining = new Set(order);
    const result = { notebookCount: 0, templateCount: 0, sameNotebooks: 0, sameTemplates: 0 };

    /** 內容與 key 相同的一項。現有的讀不出來時當作不同，備份的那一本才會還原。 */
    async function sameAs(candidates, key, keyFor) {
      for (const it of candidates) {
        try {
          if (await keyFor(it) === key) return it;
        } catch (error) {
          if (isFatal(error)) throw error;
          console.error('現有的內容讀不出來，無法比對', error);
        }
      }
      return null;
    }
    const keyOfNotebook = async ({ id }) => {
      const { original, parsed } = await store.exportSource(id);
      return original ? keyOf(await readArchive(original), original) : contentKey(parsed);
    };
    const keyOfTemplate = async ({ bytes }) => { const blob = new Blob([bytes]); return keyOf(await readArchive(blob), blob); };

    async function restoreNotebook(saved, content) {
      const parsed = await readArchive(content), name = nameOf(parsed, saved), folderId = saved.folder === null ? null : folderIds[saved.folder];
      const inside = snapshot.notebooksIn(folderId), isSameId = (it) => it.uid === parsed.uid;
      // 可能是同一本的：識別碼相同（可能改過名稱或移動過），或在同一個資料夾而且名稱相同。
      const candidates = existing.notebooks
        .filter((it) => isSameId(it) || ([name, restoredName(name)].includes(it.name) && inside.includes(it)))
        .sort((a, b) => isSameId(b) - isSameId(a));
      const same = candidates.length > 0 && await sameAs(candidates, await keyOf(parsed, content), keyOfNotebook);
      if (same) {
        take(existing.notebooks, same);
        result.sameNotebooks++;
        return;
      }
      signal?.throwIfAborted();
      const pages = parsed.pages.map((page, i) => (saved.bookmarks.includes(i) ? { ...page, isBookmarked: true } : page));
      await store.importArchive({ ...parsed, pages }, folderId, content, { name: candidates.length > 0 ? restoredName(name) : name, isFavorite: saved.isFavorite });
      result.notebookCount++;
    }

    async function restoreTemplate(name, content) {
      const parsed = await readArchive(content);
      if (parsed.pages.length !== 1) throw new ArchiveError('damaged');
      const candidates = existing.templates.filter((it) => [name, restoredName(name)].includes(it.name));
      const same = candidates.length > 0 && await sameAs(candidates, await keyOf(parsed, content), keyOfTemplate);
      if (same) {
        take(existing.templates, same);
        result.sameTemplates++;
        return;
      }
      signal?.throwIfAborted();
      const isKnown = (await store.templates()).some((it) => it.name === name);
      await store.addTemplate({ name: isKnown ? restoredName(name) : name, bytes: await content.arrayBuffer() });
      result.templateCount++;
    }

    try {
      for (const [i, { name: saved, createdAt, color, parent }] of index.folders.entries()) {
        signal?.throwIfAborted();
        const name = saved.trim() || '未命名', parentId = parent === null ? null : folderIds[parent];
        const found = snapshot.foldersIn(parentId).find((it) => it.name === name && existing.folders.includes(it));
        if (found) take(existing.folders, found);
        else created.set(i, (await store.createFolder({ name, parentId, color, createdAt })).id);
        folderIds.push(found?.id ?? created.get(i));
      }
      let stopped = null;
      while (remaining.size > 0) {
        signal?.throwIfAborted();
        let entry;
        try {
          const { value, done } = await entries.next();
          if (done) break;
          entry = value;
        } catch (error) {
          console.error('備份檔的後半讀不出來', error);
          stopped = isUnreadable(error) ? error : new ArchiveError('damaged', error);
          break;
        }
        if (!remaining.has(entry.name)) continue;
        onProgress({ done: order.length - remaining.size, total: order.length });
        try {
          if (!entry.content) throw new ArchiveError('damaged');
          const at = order.indexOf(entry.name), template = at - index.notebooks.length;
          if (template < 0) await restoreNotebook(index.notebooks[at], entry.content);
          else await restoreTemplate(index.templates[template], entry.content);
        } catch (error) {
          signal?.throwIfAborted();
          console.error('無法還原其中一本', error);
          failures.set(entry.name, error);
          if (isFatal(error)) {
            stopped = error;
            break;
          }
        }
        remaining.delete(entry.name);
      }
      // 沒有出現在檔案裡的，是備份時就讀不出來，或檔案不完整。
      for (const name of remaining) if (!failures.has(name)) failures.set(name, stopped ?? new ArchiveError('damaged'));
      const failed = order.filter((it) => failures.has(it)).map((it) => ({ name: names.get(it), error: failures.get(it) }));
      if (failed.length > 0 && Object.values(result).every((count) => count === 0)) throw failed[0].error;
      return { ...result, failed };
    } finally {
      // 備份時就是空的資料夾照樣還原，除非完全沒有還原任何筆記。其他的不可因為略過或失敗而留下空的。
      const filled = foldersWithNotebooks(index), nothing = result.notebookCount === 0 && index.notebooks.length > 0;
      for (const [i, id] of [...created].reverse()) {
        if (filled.has(i) || nothing) await deleteIfEmpty(id).catch((error) => console.error('空的資料夾沒有刪除', error));
      }
    }
  }

  async function deleteIfEmpty(id) {
    const { folders, notebooks } = await store.library();
    if (!folders.some((it) => it.parentId === id) && !notebooks.some((it) => it.folderId === id)) await store.deleteFolder(id);
  }

  return { backUp, markSaved, restore };
}

/** 從寫好的檔案重新讀出每一項，與寫入時的相同才算成功。written 是依序寫入的名稱。 */
async function verify(blob, written, onProgress, signal) {
  let at = 0;
  onProgress(0);
  for await (const { name, content } of walkZip(blob)) {
    signal?.throwIfAborted();
    // CRC 由寫入前的內容算出，walkZip 依讀出來的內容核對。這裡再確認項目沒有少。
    if (!content || name !== written[at]) throw new Error(`備份檔核對不符：${name}`);
    onProgress(++at);
  }
  if (at !== written.length) throw new Error('備份檔不完整');
}

/**
 * 暫存的檔案 { write(Blob|Uint8Array), close(): Promise<Blob>, discard() }。
 *
 * 放在 OPFS：Safari 的 Blob 內容留在記憶體，全部筆記可能有好幾 GB。不能使用時（無痕瀏覽）才放在記憶體。
 * 使用中持有同名的鎖，清除時才認得出來。
 */
async function openTemporary() {
  let release = () => {}, directory, name, stream;
  try {
    name = `${crypto.randomUUID()}.inkbackup`;
    await new Promise((resolve, reject) => {
      navigator.locks.request(LOCK_PREFIX + name, () => new Promise((free) => { release = free; resolve(); })).catch(reject);
    });
    directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY, { create: true });
    await cleanUp(directory);
    const handle = await directory.getFileHandle(name, { create: true });
    stream = await handle.createWritable();
    return {
      write: (part) => stream.write(part),
      async close() {
        await stream.close();
        stream = null;
        return handle.getFile();
      },
      async discard() {
        await stream?.abort().catch(() => {});
        await directory.removeEntry(name).catch((error) => console.warn('暫存檔下次再清除', error));
        release();
      },
    };
  } catch (error) {
    release();
    if (isFatal(error)) throw error;
    console.warn('無法使用暫存檔，改放在記憶體', error);
    const parts = [];
    return { write: async (part) => { parts.push(part instanceof Blob ? part : new Blob([part])); }, close: async () => new Blob(parts), discard: async () => {} };
  }
}

async function cleanUp(directory) {
  const { held } = await navigator.locks.query(), used = new Set(held.map((it) => it.name));
  // Edge 寫入途中的檔案另外加上 .crswap。
  for await (const name of directory.keys()) if (!used.has(LOCK_PREFIX + name.replace(/\.crswap$/, ''))) await directory.removeEntry(name).catch(() => {});
}

/** 啟動時清除上次被強制結束時留下的檔案。 */
export async function cleanTemporaryFiles() {
  const root = await navigator.storage?.getDirectory?.();
  const directory = await root?.getDirectoryHandle(DIRECTORY).catch(() => null);
  if (directory) await cleanUp(directory);
}
