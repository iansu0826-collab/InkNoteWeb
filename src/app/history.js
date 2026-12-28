// 整本筆記共用的復原與重做步驟（EditHistory.kt）。這裡只決定下一步該做什麼，由 controller 套用到畫面與存檔。
//
// 步驟：
//   { type:'edit', edits:PageEdit[], papers?:{pageId, before, paper, pdfBefore?, pdf?}[] }   papers 是同時換掉的紙張與底圖位置
//   { type:'removePages'|'restorePages', deletion }   新增頁面記成 restorePages，復原就是把它們刪除
//   { type:'movePages'|'returnPages', move }
//
// deletion { pageIds, removed:{page, afterId, strokes, objects}[], replacement:Page|null } 與 move { destination, origin }
// 由同一個操作的復原與重做共用，每次套用後都要更新，因為途中底紋與前後的頁面可能已經改變。

const INVERSE = { removePages: 'restorePages', restorePages: 'removePages', movePages: 'returnPages', returnPages: 'movePages' };

export const inverseEdit = ({ pageId, removed, added, removedObjects, addedObjects }) =>
  ({ pageId, removed: added, added: removed, ...((removedObjects || addedObjects) && { removedObjects: addedObjects ?? [], addedObjects: removedObjects ?? [] }) });

export function inverseStep(step) {
  if (step.type === 'edit') {
    const papers = step.papers?.map(({ pageId, before, paper, pdfBefore, pdf }) => ({ pageId, before: paper, paper: before, ...(pdf && { pdfBefore: pdf, pdf: pdfBefore }) }));
    return { type: 'edit', edits: step.edits.map(inverseEdit), ...(papers && { papers }) };
  }
  return { ...step, type: INVERSE[step.type] };
}

export class EditHistory {
  #done = [];
  #undone = [];
  #limit;

  /** 每次變動加一，等待途中才知道下一步有沒有改變。 */
  version = 0;

  constructor(limit = 100) {
    this.#limit = limit;
  }

  get canUndo() { return this.#done.length > 0; }
  get canRedo() { return this.#undone.length > 0; }

  /** 下一次 undo() 會回傳的步驟，沒有時為 null。 */
  get nextUndo() { return this.canUndo ? inverseStep(this.#done.at(-1)) : null; }

  /** 下一次 redo() 會回傳的步驟，沒有時為 null。 */
  get nextRedo() { return this.#undone.at(-1) ?? null; }

  record(step) {
    this.version++;
    this.#done.push(step);
    if (this.#done.length > this.#limit) this.#done.shift();
    this.#undone = [];
  }

  /** 回傳要套用的步驟；沒有步驟時為 null。 */
  undo() {
    const step = this.#move(this.#done, this.#undone);
    return step && inverseStep(step);
  }

  redo() { return this.#move(this.#undone, this.#done); }

  #move(from, to) {
    if (from.length === 0) return null;
    this.version++;
    const step = from.pop();
    to.push(step);
    return step;
  }
}
