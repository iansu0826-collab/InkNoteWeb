import { openStore } from '../store/store.js';
import { loadEngine } from '../engine/ink.js';
import { PageView } from '../view/NotebookView.js';
import { createController } from './controller.js';
import { mountLibrary } from '../ui/library/LibraryScreen.js';
import { mountEditor } from '../ui/editor/EditorScreen.js';
import { readArchive, writeArchive } from '../format/archive.js';
import { requestPersistence, storageStatus } from './storage.js';
import { exportNotebookFile } from '../ui/editor/exporting.js';
import { openDialog, toast } from '../ui/dialog.js';

const host = document.getElementById('app');
let screen = null;
let isSwitching = false;

/**
 * 同一本筆記只讓一個分頁打開，否則兩邊的頁面與復原順序會互相打亂。回傳釋放的函式，已在別處打開時為 null。
 * 分頁關閉或當掉時，瀏覽器會自動釋放。
 */
function claimNotebook(id) {
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(`inknote:${id}`, { ifAvailable: true }, (lock) => {
        if (!lock) return resolve(null);
        return new Promise((release) => resolve(release));
      })
      .catch(reject);
  });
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

  async function exportArchive(id) {
    const { name, revision } = await store.notebook(id);
    let exported = revision;
    await exportNotebookFile({
      name,
      async produce() {
        const source = await store.exportSource(id);
        if (source.original) return source.original;
        exported = source.parsed.revision;
        return writeArchive(source.parsed);
      },
      markExported: () => store.markExported(id, exported),
    });
  }

  async function importArchive(file, folderId) {
    await store.importArchive(await readArchive(file), folderId, file);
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

  const showLibrary = () => show(async () => {
    screen?.destroy();
    host.replaceChildren();
    return mountLibrary(host, { store, engine, onOpen: showEditor, onImport: importArchive, onExport: exportArchive, storageStatus });
  });

  const showEditor = (notebookId) => show(async () => {
    const release = await claimNotebook(notebookId);
    if (!release) {
      toast('這本筆記已在另一個分頁打開');
      return null;
    }
    const controller = createController({ store, engine, notebookId, createView: (viewHost, ...rest) => new PageView(viewHost, ...rest) });
    try {
      await controller.open();
    } catch (error) {
      release();
      throw error;
    }
    screen?.destroy();
    host.replaceChildren();
    let isLeaving = false;
    const editor = mountEditor(host, {
      controller,
      engine,
      async onBack() {
        if (isLeaving) return;
        isLeaving = true;
        try {
          await controller.close();
          release();
        } catch (error) {
          // 還沒存好，內容只在記憶體裡。空間不足時要能回清單騰出空間，所以不可完全擋住。
          console.error(error);
          if (!(await confirmDiscard(error))) {
            isLeaving = false;
            return;
          }
          try {
            await controller.discard();
            release();
          } catch (stuck) {
            // 不釋放：這時重新打開的話，還沒結束的那次寫入可能蓋掉新的內容。
            console.error(stuck);
            toast('這本筆記還有一次存檔沒有結束，重新開啟 App 之後才能再打開');
          }
        }
        // 筆記都存好了才換新版本。回傳 true 代表正在重新載入。
        if (await window.inkNoteUpdate?.apply().catch(console.error)) return;
        await showLibrary();
      },
    });
    controller.attachView(editor.viewHost);
    return editor;
  });

  // 先請系統保留，清單才會顯示正確的狀態。瀏覽器若要詢問使用者，不可擋住啟動。
  await Promise.race([requestPersistence(), new Promise((resolve) => setTimeout(resolve, 1000))]);
  await showLibrary();
  document.documentElement.dataset.ready = 'true';
}

start().catch((error) => {
  console.error(error);
  window.dispatchEvent(new CustomEvent('inknote-failed', { detail: error }));
});
