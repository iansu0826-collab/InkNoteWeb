import { StoreError, openStore } from '../store/store.js';
import { loadEngine } from '../engine/ink.js';
import { PageView } from '../view/NotebookView.js';
import { Clipboard } from './clipboard.js';
import { createController } from './controller.js';
import { NotebookLocks } from './notebook-lock.js';
import { mountLibrary } from '../ui/library/LibraryScreen.js';
import { mountEditor } from '../ui/editor/EditorScreen.js';
import { readArchive, writeArchive } from '../format/archive.js';
import { cleanTemporaryFiles, createLibraryBackup } from './library-backup.js';
import { requestPersistence, storageStatus } from './storage.js';
import { prepareImage } from '../ui/editor/images.js';
import { exportNotebook } from '../ui/export/flow.js';
import { notebookImage, notebookPdf } from './notebook-export.js';
import { openDialog, toast } from '../ui/dialog.js';
import { endTransition, holdClosing, playOpening } from '../ui/transition.js';

const host = document.getElementById('app');
let screen = null;
let isSwitching = false;
/** 為了更新而存好並離開目前的筆記，回傳是否已經存好。在清單時沒有東西要存。 */
let leaveNotebook = async () => true;
const locks = new NotebookLocks();
/** 所有筆記共用，換一本也能貼上。 */
const clipboard = new Clipboard();
/** 放棄後仍有一次寫入沒有結束的筆記。這時重新打開的話，那次寫入可能蓋掉新的內容。 */
const stuck = new Set();

const paragraph = (textContent) => Object.assign(document.createElement('p'), { textContent });

/** 取得這本筆記。已在別的畫面打開時，問過使用者才接手；沒有取得時為 null。 */
async function claimNotebook(store, id, handlers) {
  const lock = await locks.claim(id, handlers);
  if (lock) return lock;
  if (await openDialog({
    title: '這本筆記還在另一個畫面打開',
    body: paragraph('可能是另一個分頁，或留在背景的 InkNote。在這裡打開的話，那邊會先存檔，再關閉這本筆記。'),
    actions: [{ label: '取消' }, { label: '在這裡打開', kind: 'primary', value: 'ask' }],
  }) !== 'ask') return null;
  const released = await locks.ask(id, handlers);
  if (released) return released;
  if (await openDialog({
    title: '另一個畫面沒有放開',
    body: paragraph('它可能停在背景，或還有內容存不進去。已經存好的內容不受影響，但那邊還沒存好的會消失，無法救回。'),
    actions: [{ label: '仍要在這裡打開', kind: 'danger', value: 'take' }, { label: '取消', kind: 'primary' }],
  }) !== 'take') return null;
  // 先換擁有者再接手，中途失敗時對方不受影響。
  await store.takeOver(id);
  return locks.take(id, handlers);
}

/** 是否放棄還沒存好的內容。 */
async function confirmDiscard(error) {
  const leave = await openDialog({
    title: '筆記還沒存好',
    body: Object.assign(document.createElement('p'), {
      textContent: `${error.message}。最近寫的內容還沒有存進 App。可以先留在這裡，從「更多」匯出筆記檔作為備份。`,
    }),
    actions: [{ label: '放棄並離開', kind: 'danger', value: 'leave' }, { label: '留在這裡', kind: 'primary' }],
  });
  if (leave !== 'leave') return false;
  return (await openDialog({
    title: '確定要放棄嗎？',
    body: Object.assign(document.createElement('p'), { textContent: '還沒存好的內容會消失，無法救回。先前已經存好的不受影響。' }),
    actions: [{ label: '放棄並離開', kind: 'danger', value: 'leave' }, { label: '取消' }],
  })) === 'leave';
}

async function start() {
  const [store, engine] = await Promise.all([openStore({ indexedDB, now: Date.now }), loadEngine()]);
  // 清掉已經沒有使用的圖片，失敗不影響使用。
  store.collectFiles().catch((error) => console.warn('沒有清除不用的圖片', error));
  cleanTemporaryFiles().catch((error) => console.warn('沒有清除備份的暫存檔', error));
  const backups = createLibraryBackup({ store });

  /** 清單上的一本筆記，匯出用的部分與 controller 相同，見 ui/export/flow.js。 */
  async function exportFromLibrary(id) {
    const [notebook, pages] = await Promise.all([store.notebook(id), store.pages(id)]);
    const source = { name: notebook.name, pages, strokesOf: (pageId) => store.strokes(pageId), objectsOf: (pageId) => store.objects(pageId), fileOf: (fileId) => store.file(fileId), engine };
    let exported = notebook.revision;
    // 清單上匯出多半是為了備份。
    await exportNotebook({
      state: { notebook, pages, currentPageId: null },
      exportPdf: (...options) => notebookPdf(source, ...options),
      exportImage: (...options) => notebookImage(source, ...options),
      async exportArchive() {
        const { original, parsed } = await store.exportSource(id);
        if (original) return original;
        exported = parsed.revision;
        return writeArchive(parsed);
      },
      markExported: () => store.markExported(id, exported),
    }, { prefer: 'inknote' });
  }

  /** Goodnotes 的另外有 report，是要告訴使用者的話。 */
  async function importArchive(file, folderId) {
    if (/\.goodnotes$/i.test(file.name)) {
      const [{ convertGoodnotes }, { inspectPdf }, { goodnotesReport }] = await Promise.all([
        import('../goodnotes/convert.js'), import('../pdf/read.js'), import('../ui/library/model.js'),
      ]);
      const { parsed, lost, notes } = await convertGoodnotes(file, { name: file.name.replace(/\.[^.]*$/, ''), countPages: async (bytes) => (await inspectPdf(bytes)).length, prepareImage: (bytes) => prepareImage(new Blob([bytes])) });
      return { ...await store.importArchive(parsed, folderId, null), report: goodnotesReport(lost, notes) };
    }
    return store.importArchive(await readArchive(file), folderId, file);
  }

  /** 正在別的畫面打開時不換掉內容，回傳 null。 */
  async function rereadOriginal(id) {
    const lock = await locks.claim(id, { onAsked() {}, onTaken() {} });
    if (!lock) return null;
    try {
      return await store.rereadOriginal(id, readArchive);
    } finally {
      lock.release();
    }
  }

  async function show(mount) {
    if (isSwitching) return;
    isSwitching = true;
    try {
      const next = await mount();
      if (next) screen = next;
    } catch (error) {
      // 第一個畫面就打不開時沒有東西可以顯示，交給啟動失敗的畫面說明。
      if (!screen) throw error;
      console.error(error);
      toast(`無法開啟：${error.message}`);
    } finally {
      isSwitching = false;
    }
  }

  /** closing 是離開筆記的動畫要用的 { id, picture }。 */
  const showLibrary = (closing = null) => show(async () => {
    endTransition();
    const shrink = closing && holdClosing(screen.node, closing.picture);
    screen?.destroy();
    host.replaceChildren();
    leaveNotebook = async () => true;
    const library = mountLibrary(host, { store, engine, onOpen: showEditor, onImport: importArchive, onReread: rereadOriginal, onExport: exportFromLibrary, storageStatus, updates: window.inkNoteUpdate, backups });
    shrink?.(library, closing.id);
    return library;
  });

  /** pageId 省略時是上次的那一頁。 */
  const showEditor = (notebookId, pageId) => show(async () => {
    if (stuck.has(notebookId)) {
      toast('這本筆記還有一次存檔沒有結束，重新開啟 App 之後才能再打開');
      return null;
    }
    // 畫面準備好之後才設定。在那之前收到請求時不理會，對方會再問使用者。
    let onAsked = () => {}, onTaken = () => {};
    const lock = await claimNotebook(store, notebookId, { onAsked: () => onAsked(), onTaken: () => onTaken() });
    if (!lock) return null;
    const controller = createController({
      store, engine, notebookId, clipboard, createView: (viewHost, ...rest) => new PageView(viewHost, ...rest),
      lockNotebook: (id) => locks.claim(id, { onAsked() {}, onTaken() {} }),
    });
    try {
      await controller.open(pageId);
      if (lock.isTaken) throw new StoreError('taken');
    } catch (error) {
      await controller.discard().catch(console.error);
      lock.release();
      throw error;
    }
    endTransition();
    // 從縮圖打開時，清單多留一下，由動畫移除。
    const opening = screen?.opening?.(notebookId) ?? null, list = opening && screen.node;
    screen?.destroy({ keepsNode: opening !== null });
    if (!list) host.replaceChildren();
    let isLeaving = false;
    const editor = mountEditor(host, {
      controller,
      engine,
      async onBack() {
        if (isLeaving) return;
        isLeaving = true;
        let picture = null;
        try {
          picture = controller.picture();
        } catch (error) {
          console.error('沒有關閉的動畫', error);
        }
        try {
          await controller.close();
          lock.release();
        } catch (error) {
          // 還沒存好，內容只在記憶體裡。空間不足時要能回清單騰出空間，所以不可完全擋住。
          console.error(error);
          if (!lock.isTaken && !(await confirmDiscard(error)) && !lock.isTaken) {
            isLeaving = false;
            return;
          }
          try {
            await controller.discard();
            lock.release();
          } catch (unfinished) {
            // 不釋放：這時重新打開的話，還沒結束的那次寫入可能蓋掉新的內容。
            console.error(unfinished);
            stuck.add(notebookId);
            toast('這本筆記還有一次存檔沒有結束，重新開啟 App 之後才能再打開');
          }
        }
        // 筆記都存好了才換新版本。回傳 true 代表正在重新載入。
        if (await window.inkNoteUpdate?.apply().catch(console.error)) return;
        await showLibrary({ id: notebookId, picture });
      },
    });
    controller.attachView(editor.viewHost);
    store.markOpened(notebookId).catch((error) => console.warn('沒有記下打開的時間', error));
    if (list) playOpening({ editor: editor.node, list, opening, pageRect: () => controller.pageRect, whenShown: () => controller.whenShown() });
    /** 存好並回到清單。回傳是否已經存好。 */
    const leaveFor = async (reason) => {
      if (isLeaving) return false;
      isLeaving = true;
      try {
        await controller.close();
      } catch (error) {
        // 存不進去時不放開，內容才不會消失。對方會問使用者要不要強制接手。
        console.error(error);
        isLeaving = false;
        if (lock.isTaken) onTaken();
        return false;
      }
      lock.release();
      await showLibrary();
      toast(reason);
      return true;
    };
    onAsked = () => leaveFor('這本筆記已改在另一個畫面打開');
    leaveNotebook = () => leaveFor('正在更新 InkNote，筆記已經存好');
    onTaken = async () => {
      if (isLeaving) return;
      isLeaving = true;
      await controller.discard().catch((error) => { console.error(error); stuck.add(notebookId); });
      await showLibrary();
      toast('這本筆記已改在另一個畫面打開');
    };
    return editor;
  });

  // 對話框裡打到一半的內容還沒進筆記，正在切換畫面時也不能確定已經存好。
  if (window.inkNoteUpdate) {
    window.inkNoteUpdate.leave = async () => !isSwitching && !document.querySelector('dialog[open]') && leaveNotebook();
  }
  // 先請系統保留，清單才會顯示正確的狀態。瀏覽器若要詢問使用者，不可擋住啟動。
  await Promise.race([requestPersistence(), new Promise((resolve) => setTimeout(resolve, 1000))]);
  await showLibrary();
  document.documentElement.dataset.ready = 'true';
}

start().catch((error) => {
  console.error(error);
  window.dispatchEvent(new CustomEvent('inknote-failed', { detail: error }));
});
