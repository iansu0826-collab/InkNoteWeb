// 一本打開的筆記：畫面、復原紀錄與存檔之間的協調（NotebookViewModel.kt、InkNotebook.kt、InkSelection.kt）。
//
// 所有變更都經過 #commit：同時更新記憶體並排入存檔佇列，所以畫面、復原與存檔的順序永遠一致。

import { PaperLayout, isPaper, movedPdf, paperOf, paperOfPdf, paperRect, placeOn, samePaper } from '../core/paper.js';
import {
  DEFAULT_STYLE, HIGHLIGHTER_PEN, LINES, SHAPE_PEN, isHighlighter, isShapePen, lineOf, penFor, shapePenFor, shownColor, withLine,
} from '../core/pens.js';
import { mm } from '../core/units.js';
import {
  archivedFiles, archivedObject, archivedPdf, centerOnPaper, duplicated, bottomOrder, croppedTo, fileIdsIn, inDrawingOrder, insertedSize, objectBounds, objectMoved, resized, turned, topOrder, withinReach, withLock,
} from '../edit/objects.js';
import { scribbledOut } from '../edit/scribble.js';
import {
  isIdentity, mapPoint, nearestPaper, nextPaste, PASTE_STEP_MM, pastePlacement, placeOnPages, restyleStroke, rotationAbout, selectionAngle, shiftInto, strokesBounds, totalTurn,
  transformStroke,
} from '../edit/selection.js';
import { measureText } from '../engine/text.js';
import { decodeInputs, encodeInputs } from '../format/strokeInput.js';
import { recognizeCircuit } from '../recognize/circuit.js';
import { MIN_SYMBOL_TRAVEL_MM } from '../recognize/hold.js';
import { recognizeShape } from '../recognize/shape.js';
import { shapeInputs } from '../recognize/shapeInputs.js';
import { SNAP_REACH, snapDrawing } from '../recognize/snap.js';
import { StoreError } from '../store/errors.js';
import { Clipboard, fileIn } from './clipboard.js';
import { EditHistory, inverseEdit } from './history.js';
import { notebookImage, notebookPdf } from './notebook-export.js';
import { targetsFor, writeCopies } from './page-sender.js';
import { PartAdjuster } from './part-adjuster.js';
import { SaveQueue, checkChanges } from './save-queue.js';
import { TextTyping } from './text-typing.js';

/** 記憶體中最多保留幾頁的筆跡。其他頁面需要時再讀取。 */
const MAX_CACHED_PAGES = 16;
/** 停留多久才記為上次使用的頁面，快速捲過的不算。 */
const MARK_PAGE_MILLIS = 300;
const LOAD_RETRY_MILLIS = [500, 1000, 2000, 5000, 10_000];
/** 停頓後仍繼續畫超過這個距離（螢幕上的毫米）時，剛才的辨識結果就不算數。 */
const MAX_TRAVEL_AFTER_HOLD_MM = 2;
const DEFAULT_ERASER_MM = 2;
/** 再試也不會成功的存檔錯誤（StoreError.code）。空間不足不在其中，使用者清出空間後就會成功。 */
const PERMANENT_ERRORS = new Set(['outdated', 'taken', 'missing', 'readonly', 'invalid']);
/** 確定什麼都沒有寫入的錯誤。其他的可能已經寫入，只是沒有收到結果。 */
const DEFINITE_ERRORS = new Set([...PERMANENT_ERRORS, 'quota']);
/** 事先領好的編號數量。領不到時還有剩下的可用，剛寫好的一筆才不會沒有編號。 */
const SPARE_IDS = 1000;
const ID_RETRY_MILLIS = 5000;
/** 最多等多久：save 是存檔或等它結束，read 是匯出時讀取頁面。 */
const TIMEOUTS = { save: 15_000, read: 3000 };

const byId = (a, b) => a.id - b.id;
const isPromise = (value) => typeof value?.then === 'function';
const inputsOf = (stroke) => { try { return decodeInputs(stroke.inputs); } catch { return null; } };
const pointsOf = (raw) => (raw ? Array.from(raw.x, (x, i) => ({ x, y: raw.y[i] })) : []);

/** 等 millis 毫秒仍沒有結果就丟出錯誤。原本的工作不會停止。 */
function within(promise, millis, message) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new StoreError('failed', message)), millis); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// ---- 頁面順序 ----

function withPage(pages, page, afterId) {
  const previous = pages.findIndex((p) => p.id === afterId);
  const index = afterId === null ? 0 : previous < 0 ? pages.length : previous + 1;
  return pages.toSpliced(index, 0, page);
}

/**
 * 把 moved 移到 afterId 之後（null 代表最前面），彼此的順序不變。afterId 本身也要移動時，改為跟在它前面不移動的那一頁之後。
 * 回傳依序套用的 { pageId, afterId }[]；順序不會改變時為空。
 */
export function placesAfterMoving(pageIds, moved, afterId) {
  let previous = pageIds.slice(0, pageIds.indexOf(afterId) + 1).findLast((id) => !moved.has(id)) ?? null;
  const places = pageIds.filter((id) => moved.has(id)).map((pageId) => {
    const place = { pageId, afterId: previous };
    previous = pageId;
    return place;
  });
  const isUnchanged = places.every((p) => (pageIds[pageIds.indexOf(p.pageId) - 1] ?? null) === p.afterId);
  return isUnchanged ? [] : places;
}

// ---- 一起辨識的筆畫（RecentStroke.kt） ----

const MAX_RECENT = 50;
/** 同一個圖形的兩筆之間最多停多久。接在一起的可以停更久；沒有接上的多半是前一個符號，不可放寬。 */
const MAX_PAUSE_MILLIS = 5000;
const MAX_TOUCHING_PAUSE_MILLIS = 8000;
/** 100% 顯示時，相隔不超過這個距離就算接在一起。 */
const TOUCHING_GAP = mm(1);
/** 100% 顯示時，同一個圖形的筆畫最多相隔多遠。 */
const MAX_GAP = mm(12);
const MAX_CHAIN = 14;

function boundsOf(points) {
  if (points.length === 0) return null;
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const { x, y } of points) {
    box.left = Math.min(box.left, x);
    box.top = Math.min(box.top, y);
    box.right = Math.max(box.right, x);
    box.bottom = Math.max(box.bottom, y);
  }
  return box;
}

const isNear = (a, b, gap) => a !== null && b !== null
  && a.right + gap > b.left && b.right > a.left - gap && a.bottom + gap > b.top && b.bottom > a.top - gap;

/** 每一筆是否都能經由距離不超過 gap 的其他筆畫連到最後一筆。 */
function isConnected(chain, gap) {
  let waiting = chain.map((s) => boundsOf(s.points)).filter(Boolean);
  const reached = waiting.splice(-1);
  while (reached.length > 0) {
    const area = reached.shift();
    reached.push(...waiting.filter((b) => isNear(area, b, gap)));
    waiting = waiting.filter((b) => !isNear(area, b, gap));
  }
  return waiting.length === 0;
}

/**
 * 從 last 往前找出可能屬於同一個圖形的連續筆畫，依書寫順序排列。每一筆是 { pageId, points, startMillis, endMillis }。
 *
 * 相鄰的兩筆不一定靠近，例如最後才畫的兩條引線，所以只要整組透過彼此相連就算。isAvailable 為 false 的直接跳過。
 * 放大書寫時，螢幕上同樣的距離在紙上比較短，所以相隔的上限跟著縮小。
 */
export function chainEndingAt(strokes, last, isAvailable, zoom = 1) {
  const magnification = Math.max(zoom, 1);
  const chain = [last];
  for (const stroke of strokes.slice(0, Math.max(strokes.indexOf(last), 0)).reverse()) {
    if (chain.length === MAX_CHAIN) break;
    if (!isAvailable(stroke) || stroke.points.length === 0) continue;
    const pause = chain[0].startMillis - stroke.endMillis;
    const touches = () => chain.some((s) => isNear(boundsOf(stroke.points), boundsOf(s.points), TOUCHING_GAP / magnification));
    const isRecent = pause <= MAX_PAUSE_MILLIS || (pause <= MAX_TOUCHING_PAUSE_MILLIS && touches());
    if (stroke.pageId !== last.pageId || !isRecent) break;
    chain.unshift(stroke);
  }
  while (chain.length > 1 && !isConnected(chain, MAX_GAP / magnification)) chain.shift();
  return chain;
}

/** 已經存檔的一筆。輸入點用到時才解碼。 */
class RecentStroke {
  #inputs;
  #points = null;

  constructor(pageId, stroke, endMillis) {
    this.pageId = pageId;
    this.id = stroke.id;
    this.endMillis = endMillis;
    this.#inputs = stroke;
  }

  #decode() {
    if (this.#points) return;
    const raw = inputsOf(this.#inputs);
    this.#points = pointsOf(raw);
    this.#inputs = null;
    this.start = this.endMillis - (raw?.t.at(-1) ?? 0);
  }

  get points() { this.#decode(); return this.#points; }
  get startMillis() { this.#decode(); return this.start; }
}

// ---- 控制器 ----

export const createController = (options) => new Controller(options);

class Controller extends EventTarget {
  #store;
  #engine;
  #createView;
  #notebookId;
  #now;
  #page; // document，與 #recognize、#pdfReader 都是測試時可以換掉
  #pdfReader;
  #recognize;
  #timeouts;
  #lockNotebook;

  #view = null;
  #queue;
  #history = new EditHistory();
  #state = {
    notebook: null, pages: [], currentPageId: null, zoom: 1, tool: 'pen', eraserSize: DEFAULT_ERASER_MM,
    penStyle: DEFAULT_STYLE, canUndo: false, canRedo: false, saveState: 'saved', saveError: null,
    selection: null, suggestions: [], readOnly: false, canPaste: false,
    recognizesShapes: true, recognizesCircuits: true, scribbleErases: true,
    /** 正在打字的文字框見 app/text-typing.js；typingAt 是它的左上角 { left, top, scale }，CSS 像素。 */
    typing: null, typingAt: null, textStyle: null,
    /** 旋轉角度要顯示在哪裡、最後一頁的下緣，見 PageView 的 #emitChange。不顯示時為 null。 */
    angleAt: null, footerTop: null,
  };

  /** pageId → Map(id → Stroke)，越後面越近才用過。包含還沒寫入的變更。 */
  #cache = new Map();
  /** pageId → Map(id → PageObject)，與 #cache 同時讀取、同時釋放。 */
  #objects = new Map();
  /** 正在讀取的頁面：pageId → { promise, log }。log 是讀取開始時還沒寫入，以及之後發生的變更。 */
  #loads = new Map();
  /** 進行中的頁面操作要用到的頁面，不可釋放。 */
  #pinned = new Set();
  /** 頁面順序的變更 → 那個操作之後所有頁面的編號。 */
  #orders = new WeakMap();

  /** 進行中的非同步操作。之後的操作要排在後面，使用者按下的順序才正確。 */
  #busy = null;
  #closing = null;
  /** 領好的編號，由 next 到 end 之前。編號會超過 32 位元。 */
  #ids = { next: 0, end: 0 };
  /** 暫時或永久不能再寫字的原因。 */
  #blocked = null;
  #idTimer = null;
  #unsubscribe = () => {};
  #isClosed = false;
  /** 打開時這本筆記的擁有者，被別的畫面接手後就不同。 */
  #owner;
  #markTimer = null;
  #loadTimers = new Set();
  #listeners = new AbortController();

  #selected = null; // { pageId, ids, objectId? }。選取圖片時 ids 是空的，不會與筆跡同時選取
  #selectionRect = null;
  /** 選取之後各轉了多少，只在角度不一致時使用。以內容為鍵，復原後角度才會跟著回去。 */
  #turns = new Map();
  #drag = null; // { radians }
  #clipboard;

  #recent = [];
  /** 停頓過但沒有換成圖形的一筆，提筆後才有編號。 */
  #held = null;
  /** 與 state.suggestions 一一對應：{ strokes, drawing }。 */
  #replacements = [];
  #typing = new TextTyping({
    paperOf: (pageId) => paperOf(this.#state.pages.find((p) => p.id === pageId)),
    objectsOf: (pageId) => this.#objectsNow(pageId),
    visibleRight: (pageId) => this.#view?.visibleArea?.(pageId)?.right ?? Infinity,
    replace: (pageId, original, fields) => {
      const added = fields && {
        kind: 'text', fileId: null, crop: { left: 0, top: 0, right: 1, bottom: 1 }, createdAt: this.#now(), ...fields,
        ...(!original && { id: this.#reserveIds(1), order: topOrder(this.#objectsNow(pageId)) }),
      };
      const edits = [{ pageId, removed: [], added: [], removedObjects: original ? [original] : [], addedObjects: added ? [added] : [] }];
      this.#commit(edits.map(asChange), { type: 'edit', edits });
      this.#view?.applyEdits(edits);
    },
    select: (pageId, objectId) => this.#select({ pageId, ids: [], objectId }),
    show: () => this.#showTyping(),
    measure: (...args) => this.#measure(...args),
  });
  #measure;
  /** 剛插入、還可以調整的電路元件。 */
  #parts = new PartAdjuster({
    strokesOf: (pageId, ids) => { const strokes = ids.map((id) => this.#cache.get(pageId)?.get(id)); return strokes.every(Boolean) ? strokes : null; },
    existing: (pageId, ids) => this.#wiresOn(pageId, new Set(ids)),
    save: (pageId, removed, lines) => {
      const added = removed.map((s, i) => ({ ...s, inputs: encodeInputs(shapeInputs(lines[i])) }));
      const edits = [{ pageId, removed, added }];
      this.#commit(edits.map(asChange), { type: 'edit', edits });
      this.#view?.applyEdits(edits);
      return added;
    },
    show: (shown) => this.#view?.setPart(shown),
  });

  constructor({ store, engine, createView, notebookId, now = Date.now, page = globalThis.document, retryDelays, timeouts = TIMEOUTS, pdfReader = () => import('../pdf/read.js'), measure = measureText, clipboard = new Clipboard(),
    lockNotebook = null, recognize = { shape: recognizeShape, circuit: recognizeCircuit } }) {
    super();
    this.#store = store;
    this.#engine = engine;
    this.#createView = createView;
    this.#notebookId = notebookId;
    this.#now = now;
    this.#page = page;
    this.#recognize = recognize;
    this.#pdfReader = pdfReader;
    this.#measure = measure;
    this.#clipboard = clipboard;
    this.#state.textStyle = this.#typing.style;
    this.#timeouts = timeouts;
    this.#lockNotebook = lockNotebook;
    this.#queue = new SaveQueue({
      write: (changes) => store.apply(notebookId, this.#withOrder(changes), this.#owner),
      onSaved: (notebook) => { if (notebook) this.#patch({ notebook }); },
      onState: () => this.#patchSaving(),
      canRecover: (error) => !PERMANENT_ERRORS.has(error.code),
      isDefinite: (error) => error.isUncertain !== true && DEFINITE_ERRORS.has(error.code),
      delays: retryDelays,
    });
  }

  get state() { return this.#state; }

  /** 內容相同時不通知。 */
  #patch(changes) {
    if (Object.keys(changes).every((key) => Object.is(this.#state[key], changes[key]))) return;
    this.#state = { ...this.#state, ...changes };
    this.dispatchEvent(new Event('change'));
  }

  #report(error) {
    console.error(error);
    this.dispatchEvent(Object.assign(new Event('failed'), { error }));
  }

  #patchSaving() {
    const { state, error } = this.#queue;
    this.#patch({ saveState: this.#blocked ? 'error' : state, saveError: this.#blocked ?? error });
  }

  /** 依序取得編號，回傳第一個。拿不到時丟出錯誤，所以要在改動內容之前呼叫。 */
  #reserveIds(count) {
    const ids = this.#ids;
    if (ids.end - ids.next < count) {
      ids.next = this.#store.reserveIds(count + SPARE_IDS);
      ids.end = ids.next + count + SPARE_IDS;
    }
    const first = ids.next;
    ids.next += count;
    if (ids.end - ids.next < SPARE_IDS / 2) this.#refillIds();
    return first;
  }

  /** 領不到編號時停止接受新的書寫，並持續再試。 */
  #refillIds() {
    clearTimeout(this.#idTimer);
    if (this.#isClosed || this.#isOutdated) return;
    try {
      const next = this.#store.reserveIds(SPARE_IDS);
      this.#ids = { next, end: next + SPARE_IDS };
      this.#block(null);
    } catch (error) {
      this.#block(error);
      this.#idTimer = setTimeout(() => this.#refillIds(), ID_RETRY_MILLIS);
    }
  }

  get #isOutdated() { return this.#blocked?.code === 'outdated'; }

  #block(error) {
    if (!error && !this.#blocked) return;
    this.#blocked = error;
    this.#view?.setReadOnly(this.#state.readOnly || error !== null, this.#state.readOnly);
    this.#patchSaving();
  }

  // ---- 開啟與關閉 ----

  /** 一開始顯示 pageId，省略或已經不在時是上次的那一頁。 */
  async open(pageId) {
    const [notebook, pages] = await Promise.all([
      this.#store.notebook(this.#notebookId), this.#store.pages(this.#notebookId),
    ]);
    if (!notebook) throw new Error('找不到這本筆記');
    this.#owner = notebook.owner;
    const current = pages.find((p) => p.id === pageId) ?? pages.find((p) => p.id === notebook.lastPageId) ?? pages[0];
    const stopChanges = this.#store.onChange(({ type }) => {
      if (type !== 'outdated') return;
      // 這個分頁不能再存檔，要重新開啟。還沒存好的內容仍然保留並顯示。
      clearTimeout(this.#idTimer);
      this.#block(new StoreError('outdated'));
    });
    // 其他分頁要升級資料庫，之後就不能再存檔，所以先收好手上的一筆、停止書寫，再把內容寫完。
    const stopNotice = this.#store.beforeOutdated?.(async () => {
      this.#settle();
      clearTimeout(this.#idTimer);
      this.#block(new StoreError('outdated'));
      await this.flush().catch((error) => console.warn('升級前沒有存完', error));
    });
    this.#unsubscribe = () => { stopChanges(); stopNotice?.(); };
    if (!notebook.readOnly) this.#refillIds();
    this.#patch({ notebook, pages, readOnly: Boolean(notebook.readOnly), canPaste: !notebook.readOnly && this.#clipboard.content !== null, currentPageId: current?.id ?? null });
    if (pages.length === 0 && !this.#state.readOnly) {
      const page = this.#newPage('blank');
      this.#commit([{ type: 'insertPage', page, afterId: null, strokes: [] }]);
      this.#patch({ currentPageId: page.id });
    }
    // 系統隨時可能結束背景的網頁，所以離開畫面時先收好手上的一筆並立刻寫入。
    const options = { signal: this.#listeners.signal };
    const save = () => { this.#settle(); this.#queue.retry(); };
    this.#page?.addEventListener('visibilitychange', () => {
      if (this.#page.visibilityState === 'hidden') save();
      else {
        this.#queue.retry();
        if (this.#blocked) this.#refillIds();
      }
    }, options);
    this.#page?.defaultView?.addEventListener('pagehide', save, options);
  }

  attachView(viewHost) {
    const view = this.#createView(viewHost, this.#engine, {
      onStroke: (pageId, draft) => this.#onStroke(pageId, draft),
      onErase: (edits) => this.#onErase(edits),
      onHold: (pageId, hold) => this.#onHold(pageId, hold),
      onLasso: (pageId, ids, objectId) => this.#onLasso(pageId, ids, objectId),
      onSelectionDrag: (phase, pageId, drag) => this.#onSelectionDrag(phase, pageId, drag),
      onPart: (phase, point, unitsPerMm) => this.#onPart(phase, point, unitsPerMm),
      onTextTap: (pageId, point) => this.#onTextTap(pageId, point),
      onViewChange: (change) => this.#onViewChange(change),
      // 有人處理時會呼叫 preventDefault。
      onLongPress: (press) => !this.dispatchEvent(Object.assign(new Event('longpress', { cancelable: true }), { press })),
      onLoadPage: (pageId) => { this.#showStrokes(pageId); },
      readFile: (fileId) => this.#store.file(fileId),
      onError: (error) => this.#report(error),
    });
    this.#view = view;
    const { pages, currentPageId, tool, eraserSize, penStyle, readOnly } = this.#state;
    view.setReadOnly(readOnly || this.#blocked !== null, readOnly);
    view.setTool(tool);
    view.setEraserSize(eraserSize);
    view.setPen(penStyle);
    this.#setHoldTravel();
    view.setPages(pages);
    if (currentPageId !== null) view.scrollToPage(currentPageId, false);
  }

  /** 全部存完才結束。失敗或太久沒有存好時丟出原因，仍可繼續使用，之後可以再呼叫一次。 */
  close() {
    if (this.#isClosed) return this.discard();
    this.#closing ??= this.#close().finally(() => { this.#closing = null; });
    return this.#closing;
  }

  async #close() {
    const end = performance.now() + this.#timeouts.save;
    const wait = (promise) => within(promise, end - performance.now(), '等了很久仍沒有存好');
    // 等待途中可能又寫了字，所以要重新確認。
    do {
      await wait(this.flush());
      await wait(this.#settle());
    } while (this.#busy || !this.#queue.isEmpty);
    this.#dispose();
    // 內容都存好了，記不到頁面也要能離開。
    await within(this.#markPage(), this.#timeouts.read).catch(() => {});
  }

  /**
   * 放棄還沒存好的內容並結束。只在使用者明確同意後呼叫。
   * 進行中的那一次寫入結束才完成；太久沒有結束時丟出錯誤，這時不可以再打開同一本筆記。
   */
  async discard() {
    if (!this.#isClosed) this.#dispose();
    await within(this.#queue.stop(), this.#timeouts.save, '還有一次存檔沒有結束');
  }

  #dispose() {
    this.#isClosed = true;
    this.#listeners.abort();
    this.#unsubscribe();
    clearTimeout(this.#idTimer);
    clearTimeout(this.#markTimer);
    this.#loadTimers.forEach(clearTimeout);
    // 畫面收起時還可能交出手上的一筆，所以之後才停止佇列。
    this.#view?.destroy();
    this.#view = null;
    this.#queue.stop();
  }

  /** 等到目前為止的操作都寫入。失敗時丟出原因。 */
  async flush() {
    await this.#idle();
    await this.#settle();
    await this.#queue.flush();
  }

  /** 結束進行中的書寫、擦除與打字，之後的操作順序才正確。 */
  #settle() {
    this.#view?.settle();
    this.finishTyping();
  }

  async #idle() {
    while (this.#busy) await this.#busy;
  }

  /**
   * 執行一個操作。沒有其他操作進行中時立刻執行，畫面才不會慢一拍；否則依序排隊。
   * 失敗會發出 failed 事件，回傳的 Promise 也會拒絕。
   */
  #run(action) {
    const start = () => (this.#isClosed ? undefined : action());
    let result;
    if (this.#busy) {
      result = this.#busy.then(start);
    } else {
      try {
        result = start();
      } catch (error) {
        result = Promise.reject(error);
      }
      if (!isPromise(result)) return Promise.resolve(result);
    }
    const settled = result.then(() => {}, (error) => this.#report(error)).then(() => {
      if (this.#busy === settled) this.#busy = null;
    });
    this.#busy = settled;
    return result;
  }

  /** 會改動內容的操作：只能看的筆記，或不能再存檔時不執行，執行前先結束書寫與擦除。 */
  #edit(action) {
    return this.#run(() => {
      if (this.#state.readOnly || this.#isOutdated) return undefined;
      this.#settle();
      return action();
    });
  }

  // ---- 內容 ----

  /**
   * 更新記憶體並排入存檔。所有變更都要經過這裡，而且一次呼叫就是一個交易。
   * steps 是依序記錄的復原步驟。內容不正確時丟出錯誤，什麼都不改變。
   */
  #commit(changes, ...steps) {
    checkChanges(changes);
    let pages = this.#state.pages;
    for (const change of changes) {
      const pageId = pageOf(change);
      this.#loads.get(pageId)?.log.push(change);
      if (change.type === 'insertPage') {
        pages = withPage(pages, change.page, change.afterId);
        this.#cache.set(pageId, new Map(change.strokes.map((s) => [s.id, s])));
        this.#objects.set(pageId, new Map((change.objects ?? []).map((it) => [it.id, it])));
      } else if (change.type === 'deletePage') {
        pages = pages.filter((p) => p.id !== pageId);
        this.#forget(pageId);
      } else if (change.type === 'movePage') {
        const page = pages.find((p) => p.id === pageId);
        pages = withPage(pages.filter((p) => p !== page), page, change.afterId);
      } else if (change.type === 'pageStyle') {
        pages = pages.map((p) => (p.id === pageId ? { ...p, style: change.style } : p));
      } else if (change.type === 'pagePaper') {
        pages = pages.map((p) => (p.id === pageId ? { ...p, paper: change.paper, ...(change.pdf && { pdf: change.pdf }) } : p));
      } else {
        const strokes = this.#cache.get(pageId);
        if (strokes) replay(strokes, this.#objects.get(pageId), change);
      }
    }
    const order = changes.findLast((c) => !['edit', 'pageStyle', 'pagePaper'].includes(c.type));
    if (order) this.#orders.set(order, pages.map((p) => p.id));
    this.#queue.push(changes);
    steps.forEach((step) => this.#history.record(step));
    if (pages !== this.#state.pages) this.#showPages(pages);
    this.#patchHistory();
    this.#parts.onStrokesChanged();
  }

  /**
   * 頁面的位置都是相對於前一頁。可能已經寫入的變更再寫一次時，起點不同，順序就會改變，所以最後再指定一次完整的順序。
   */
  #withOrder(changes) {
    const latest = changes.findLast((c) => this.#orders.has(c));
    if (!latest) return changes;
    const ids = this.#orders.get(latest);
    return [...changes, ...ids.map((pageId, i) => ({ type: 'movePage', pageId, afterId: ids[i - 1] ?? null }))];
  }

  #showPages(pages) {
    const { currentPageId, pages: before } = this.#state;
    const ordered = pages.map((page, position) => (page.position === position ? page : { ...page, position }));
    // 目前這一頁被刪除時，改看補上來的那一頁。
    const index = Math.min(before.findIndex((p) => p.id === currentPageId), ordered.length - 1);
    const isKept = ordered.some((p) => p.id === currentPageId);
    this.#patch({ pages: ordered, currentPageId: isKept ? currentPageId : ordered[Math.max(index, 0)]?.id ?? null });
    if (this.#selected && !this.#hasPage(this.#selected.pageId)) this.#select(null);
    this.#view?.setPages(ordered);
  }

  #patchHistory() {
    const steps = this.#state.typing ? this.#typing : this.#history;
    this.#patch({ canUndo: steps.canUndo, canRedo: steps.canRedo });
  }

  #hasPage(pageId) {
    return this.#state.pages.some((p) => p.id === pageId);
  }

  /** 已經在記憶體中的筆跡，依編號排序。 */
  #strokesNow(pageId) {
    return [...this.#cache.get(pageId).values()].sort(byId);
  }

  /** 已經在記憶體中的圖片，由下往上。 */
  #objectsNow(pageId) {
    return inDrawingOrder([...this.#objects.get(pageId).values()]);
  }

  #forget(pageId) {
    this.#cache.delete(pageId);
    this.#objects.delete(pageId);
  }

  /** 已經在記憶體中時回傳 null，不必等待。 */
  #load(pageId) {
    const cached = this.#cache.get(pageId);
    if (cached) {
      // 移到最後面，代表最近用過。
      this.#cache.delete(pageId);
      this.#cache.set(pageId, cached);
      return null;
    }
    const loading = this.#loads.get(pageId);
    if (loading) return loading.promise;
    if (!this.#hasPage(pageId)) return Promise.reject(new Error(`找不到頁面 ${pageId}`));
    // 讀到的內容可能已經包含其中一部分。每個變更都是直接指定結果，重複套用也不會改變。
    const entry = { log: this.#queue.changes };
    entry.promise = this.#read(pageId, entry.log).finally(() => this.#loads.delete(pageId));
    this.#loads.set(pageId, entry);
    return entry.promise;
  }

  async #read(pageId, log) {
    // 頁面還沒寫入時，筆跡都在變更裡。
    const isUnsaved = log.some((c) => c.type === 'insertPage' && c.page.id === pageId);
    const [saved, savedObjects] = isUnsaved ? [[], []] : await Promise.all([this.#store.strokes(pageId), this.#store.objects(pageId)]);
    const strokes = new Map(saved.map((s) => [s.id, s])), objects = new Map(savedObjects.map((it) => [it.id, it]));
    for (const change of log) {
      if (pageOf(change) === pageId) replay(strokes, objects, change);
    }
    if (!this.#hasPage(pageId)) return;
    this.#cache.set(pageId, strokes);
    this.#objects.set(pageId, objects);
    this.#releasePages(pageId);
  }

  /** 變更都在佇列或資料庫裡，所以釋放後隨時可以重新讀取。 */
  #releasePages(latest) {
    const isUsed = (id) => id === latest || id === this.#state.currentPageId || id === this.#selected?.pageId || id === this.#parts.pageId || id === this.#state.typing?.pageId || this.#pinned.has(id);
    for (const id of [...this.#cache.keys()]) {
      if (this.#cache.size <= MAX_CACHED_PAGES) return;
      if (!isUsed(id)) this.#forget(id);
    }
  }

  /**
   * 讀取 pageIds 的筆跡後執行 action，執行前先結束書寫與擦除。都在記憶體中時立刻執行。
   * 讀取失敗時什麼都不改變。
   */
  #withStrokes(pageIds, action) {
    pageIds.forEach((id) => this.#pinned.add(id));
    const release = () => pageIds.forEach((id) => this.#pinned.delete(id));
    const finish = () => { this.#settle(); return action(); };
    const waits = pageIds.map((id) => this.#load(id)).filter(Boolean);
    if (waits.length > 0) return Promise.all(waits).then(finish).finally(release);
    try {
      return finish();
    } finally {
      release();
    }
  }

  /** 頁面快看到時把筆跡交給畫面。讀取失敗時持續重試，否則那一頁會一直是空白。 */
  async #showStrokes(pageId, failures = 0) {
    try {
      while (this.#hasPage(pageId) && !this.#cache.has(pageId)) await this.#load(pageId);
      if (failures === 0) await null; // 畫面可能還在 setPages 途中
      const strokes = this.#cache.get(pageId);
      if (!strokes) { if (this.#hasPage(pageId)) await this.#showStrokes(pageId, failures); return; }
      this.#load(pageId);
      this.#view?.setStrokes(pageId, this.#strokesNow(pageId), this.#objectsNow(pageId));
    } catch (error) {
      if (this.#isClosed || !this.#hasPage(pageId)) return;
      if (failures === 0) this.#report(error);
      const timer = setTimeout(() => {
        this.#loadTimers.delete(timer);
        this.#showStrokes(pageId, failures + 1);
      }, LOAD_RETRY_MILLIS[Math.min(failures, LOAD_RETRY_MILLIS.length - 1)]);
      this.#loadTimers.add(timer);
    }
  }

  /** 目前的筆跡，依編號排序，包含還沒寫入的變更。 */
  async strokesOf(pageId) {
    while (!this.#cache.has(pageId)) await this.#load(pageId);
    return this.#strokesNow(pageId);
  }

  /** 目前的圖片，由下往上，包含還沒寫入的變更。 */
  async objectsOf(pageId) {
    while (!this.#cache.has(pageId)) await this.#load(pageId);
    return this.#objectsNow(pageId);
  }

  /** 圖片的檔案，找不到時為 null。 */
  fileOf(fileId) { return this.#store.file(fileId); }

  // ---- 畫面的回報 ----

  #onStroke(pageId, draft) {
    if (this.#state.readOnly || !this.#hasPage(pageId)) return null;
    try {
      const stroke = { erasures: null, radians: 0, ...draft, id: this.#reserveIds(1) };
      const edits = [{ pageId, removed: [], added: [stroke] }];
      const gone = this.#scribbledOut(pageId, stroke);
      if (gone.length > 0) {
        this.#scribble(pageId, stroke, gone);
        return null;
      }
      this.#commit(edits.map(asChange), { type: 'edit', edits });
      this.#remember(pageId, stroke);
      this.#select(null);
      return stroke;
    } catch (error) {
      this.#report(error);
      return null;
    }
  }

  /** 這一筆塗掉了哪些筆跡。停頓後已經列出電路符號時是在畫圖，不算。 */
  #scribbledOut(pageId, stroke) {
    const { tool, scribbleErases, suggestions, zoom } = this.#state;
    if (tool !== 'pen' || !scribbleErases || suggestions.length > 0 || !this.#cache.has(pageId)) return [];
    return scribbledOut(pointsOf(inputsOf(stroke)), this.#strokesNow(pageId), stroke, zoom);
  }

  /** 先照常寫下，再刪除，算兩個步驟：誤判時復原一次，原本的字與剛畫的線都會回來，再一次才拿掉剛畫的線。 */
  #scribble(pageId, stroke, gone) {
    const wrote = { pageId, removed: [], added: [stroke] }, erased = { pageId, removed: [...gone, stroke], added: [] };
    this.#commit([wrote, erased].map(asChange), { type: 'edit', edits: [wrote] }, { type: 'edit', edits: [erased] });
    this.#dismiss();
    // 畫面從來沒有顯示過完成的這一筆。
    this.#view?.applyEdits([{ ...erased, removed: gone }]);
    this.#select(null);
    this.#onStrokesChanged();
    this.dispatchEvent(Object.assign(new Event('scribbled'), { count: gone.length }));
  }

  #onErase(edits) {
    const kept = this.#validEdits(edits);
    if (this.#state.readOnly || kept.length === 0) return;
    try {
      this.#commit(kept.map(asChange), { type: 'edit', edits: kept });
    } catch (error) {
      this.#view?.applyEdits(kept.map(inverseEdit));
      this.#report(error);
      return;
    }
    this.#dismiss();
    this.#onStrokesChanged();
  }

  /** 頁面已經不在的話，寫入會失敗並擋住之後的所有變更。 */
  #validEdits(edits) {
    const size = ({ removed, added, removedObjects = [], addedObjects = [] }) => removed.length + added.length + removedObjects.length + addedObjects.length;
    return edits.filter((e) => this.#hasPage(e.pageId) && size(e) > 0);
  }

  #onViewChange({ zoom, currentPageId, selectionRect, typingAt = null, angleAt = null, footerTop = null }) {
    if (selectionRect !== undefined) this.#selectionRect = selectionRect;
    const isTurned = this.#hasPage(currentPageId) && currentPageId !== this.#state.currentPageId;
    this.#patch({ zoom: zoom ?? this.#state.zoom, typingAt, angleAt, footerTop, ...(isTurned && { currentPageId }) });
    this.#patchSelection();
    if (!isTurned) return;
    if (this.#cache.has(currentPageId)) this.#load(currentPageId);
    clearTimeout(this.#markTimer);
    this.#markTimer = setTimeout(() => this.#markPage(), MARK_PAGE_MILLIS);
  }

  /** 記錄上次使用的頁面。失敗不影響使用；還有變更沒寫入時先不記，離開前會再記一次。 */
  async #markPage() {
    const { currentPageId, notebook } = this.#state;
    if (!this.#queue.isEmpty || currentPageId === null || currentPageId === notebook.lastPageId) return;
    try {
      await this.#store.setLastPage(this.#notebookId, currentPageId);
      this.#patch({ notebook: { ...this.#state.notebook, lastPageId: currentPageId } });
    } catch (error) {
      console.warn('無法記錄上次使用的頁面', error);
    }
  }

  // ---- 工具 ----

  setTool(tool) {
    this.#settle();
    if (tool !== this.#state.tool) this.#parts.finish();
    if (tool !== 'lasso') this.#select(null);
    this.#view?.setTool(tool);
    this.#patch({ tool });
    this.#setHoldTravel();
  }

  setEraserSize(eraserSize) {
    this.#view?.setEraserSize(eraserSize);
    this.#patch({ eraserSize });
  }

  setPenStyle(style) {
    const penStyle = { ...this.#state.penStyle, ...style };
    // 用不正確的樣式寫的字全部存不進去。
    const { widthMicrometers, color, pressurePercent, line = 'solid' } = penStyle;
    if (![widthMicrometers, color, pressurePercent ?? 0].every(Number.isInteger) || !LINES.includes(line)) {
      this.#report(new StoreError('invalid', '筆的樣式不正確，沒有更改'));
      return;
    }
    this.#view?.setPen(penStyle);
    this.#patch({ penStyle });
  }

  /** 停頓時要不要換成圖形、列出電路符號，以及來回塗要不要刪除筆跡。省略的不變。 */
  setRecognition({ shapes = this.#state.recognizesShapes, circuits = this.#state.recognizesCircuits, scribble = this.#state.scribbleErases }) {
    if (!circuits) this.#dismiss();
    this.#patch({ recognizesShapes: shapes, recognizesCircuits: circuits, scribbleErases: scribble });
    this.#setHoldTravel();
  }

  /** 電路符號的最後一筆可能很短。沒有開啟時用較長的，一般書寫才不會誤判。 */
  #setHoldTravel() {
    this.#view?.setHoldTravel(this.#state.recognizesCircuits && this.#state.tool !== 'highlighter' ? MIN_SYMBOL_TRAVEL_MM : undefined);
  }

  // ---- 復原與重做 ----

  /** 打字途中只復原打的字。 */
  undo() { return this.#state.typing ? this.#run(() => this.#typing.undo()) : this.#edit(() => this.#applyStep('nextUndo', () => this.#history.undo())); }

  redo() { return this.#state.typing ? this.#run(() => this.#typing.redo()) : this.#edit(() => this.#applyStep('nextRedo', () => this.#history.redo())); }

  /** take 取出下一步，成功後才呼叫，失敗時可以再試一次。 */
  #applyStep(next, take) {
    const step = this.#history[next];
    if (!step) return undefined;
    if (step.type === 'edit') {
      this.#applyEdits(step.edits, step.papers);
      take();
      this.#patchHistory();
      return undefined;
    }
    const { version } = this.#history;
    return this.#withStrokes(this.#pagesToRead(step), () => {
      // 等待途中又寫了字的話，下一步已經不同。
      if (this.#history.version !== version) return this.#applyStep(next, take);
      this.#dismiss();
      const shown = this.#applyPages(step);
      take();
      this.#patchHistory();
      if (shown !== null) this.goToPage(shown);
      return undefined;
    });
  }

  /** 刪除前要先讀到筆跡，否則放不回來。 */
  #pagesToRead({ type, deletion }) {
    if (type === 'removePages') return deletion.pageIds;
    const blank = type === 'restorePages' ? deletion.replacement : null;
    return blank && this.#hasPage(blank.id) ? [blank.id] : [];
  }

  /** 套用頁面的步驟，並更新另一個方向要用的內容。回傳要捲到哪一頁，不必捲動時為 null。 */
  #applyPages({ type, deletion, move }) {
    if (type === 'removePages') {
      this.#removePages(deletion);
      return null;
    }
    if (type === 'restorePages') {
      const changes = deletion.removed.map(({ page, afterId, strokes, objects }) => ({ type: 'insertPage', page, afterId, strokes, objects }));
      const blank = this.#state.pages.find((p) => p.id === deletion.replacement?.id);
      if (blank && this.#cache.get(blank.id).size + this.#objects.get(blank.id).size === 0) {
        deletion.replacement = blank;
        changes.push({ type: 'deletePage', pageId: blank.id });
      }
      this.#commit(changes);
      return deletion.removed[0].page.id;
    }
    const isForward = type === 'movePages';
    const places = isForward ? move.destination : move.origin;
    move[isForward ? 'origin' : 'destination'] = this.#placePages(places);
    return places[0].pageId;
  }

  /** 復原或重做書寫、擦除與圈選，不另外記錄。 */
  #applyEdits(edits, papers = []) {
    const valid = this.#validEdits(edits), changed = papers.filter((it) => this.#hasPage(it.pageId));
    this.#dismiss();
    this.#commit([...changed.map(asPaperChange), ...valid.map(asChange)]);
    this.#view?.applyEdits(valid);
    this.#onStrokesChanged();
    const touched = [...changed, ...valid].map((e) => e.pageId);
    if (touched.length > 0 && !touched.includes(this.#state.currentPageId)) this.goToPage(touched[0]);
  }

  // ---- 頁面 ----

  /** 底紋與紙張沿用 like。pdf 是底圖，見 core/paper.js。 */
  #newPage(like, pdf = null) {
    return {
      id: this.#reserveIds(1), notebookId: this.#notebookId, position: 0, createdAt: this.#now(),
      style: like?.style ?? 'blank', ...(like?.paper && { paper: like.paper }), ...(pdf && { pdf }),
    };
  }

  /** 在 afterId 後面新增一頁並捲過去，沿用那一頁的底紋與紙張。null 是最前面，省略是最後面。回傳編號。 */
  addPage(afterId = this.#state.pages.at(-1)?.id ?? null) {
    return this.#edit(() => {
      const { pages } = this.#state;
      const page = this.#newPage(pages.find((p) => p.id === afterId) ?? pages[0]);
      this.#insertPages([{ page, strokes: [] }], afterId);
      this.goToPage(page.id);
      return page.id;
    });
  }

  /** 依序插入，算一個復原步驟。復原就是把它們刪除，那時才記下內容。 */
  #insertPages(added, afterId) {
    let previous = afterId;
    const changes = added.map(({ page, strokes, objects = [] }) => {
      const change = { type: 'insertPage', page, afterId: previous, strokes, objects };
      previous = page.id;
      return change;
    });
    const deletion = { pageIds: added.map(({ page }) => page.id), removed: [], replacement: null };
    this.#commit(changes, { type: 'restorePages', deletion });
  }

  /** 依顯示順序排列，不在的頁面略過。 */
  #existing(ids) {
    const wanted = new Set(ids);
    return this.#state.pages.filter((p) => wanted.has(p.id));
  }

  deletePages(ids) {
    return this.#edit(() => {
      const pageIds = this.#existing(ids).map((p) => p.id);
      if (pageIds.length === 0) return undefined;
      return this.#withStrokes(pageIds, () => this.#deleteLoaded(pageIds));
    });
  }

  /** 筆跡都已經在記憶體中。算一個復原步驟。 */
  #deleteLoaded(pageIds) {
    const deletion = { pageIds, removed: [], replacement: null };
    this.#dismiss();
    this.#removePages(deletion);
    this.#history.record({ type: 'removePages', deletion });
    this.#patchHistory();
  }

  /** 刪光時換成一張空白頁；重做時沿用上次的那一張，之後的步驟才找得到它。 */
  #removePages(deletion) {
    const { pages } = this.#state;
    const targets = this.#existing(deletion.pageIds);
    const last = targets.at(-1);
    if (!deletion.replacement && targets.length === pages.length) deletion.replacement = this.#newPage(last);
    deletion.removed = targets.map((page) => ({
      page, afterId: pages[pages.indexOf(page) - 1]?.id ?? null, strokes: this.#strokesNow(page.id), objects: this.#objectsNow(page.id),
    }));
    this.#commit([
      ...(deletion.replacement ? [{ type: 'insertPage', page: deletion.replacement, afterId: last.id, strokes: [] }] : []),
      ...targets.map(({ id }) => ({ type: 'deletePage', pageId: id })),
    ]);
  }

  /** 複本依原本的順序放在最後一頁的後面。回傳複本的編號。 */
  duplicatePages(ids) {
    return this.#edit(() => {
      const pageIds = this.#existing(ids).map((p) => p.id);
      if (pageIds.length === 0) return [];
      return this.#withStrokes(pageIds, () => {
        const copies = this.#existing(pageIds).map((page) => ({
          page: this.#newPage(page, page.pdf), strokes: this.#numbered(this.#strokesNow(page.id)), objects: this.#numbered(this.#objectsNow(page.id)),
        }));
        this.#insertPages(copies, pageIds.at(-1));
        this.goToPage(copies[0].page.id);
        return copies.map(({ page }) => page.id);
      });
    });
  }

  /** 同樣的筆跡或圖片換上新的編號，順序不變。圖片的檔案共用。 */
  #numbered(strokes) {
    if (strokes.length === 0) return [];
    const first = this.#reserveIds(strokes.length);
    return strokes.map((stroke, i) => ({ ...stroke, id: first + i }));
  }

  /** 移到 afterId 之後，null 代表最前面。順序沒有改變時不留下復原步驟。 */
  movePages(ids, afterId) {
    return this.#edit(() => {
      const destination = placesAfterMoving(this.#state.pages.map((p) => p.id), new Set(ids), afterId);
      if (destination.length === 0) return;
      const origin = this.#placePages(destination);
      this.#history.record({ type: 'movePages', move: { destination, origin } });
      this.#patchHistory();
    });
  }

  /** 依序套用，回傳原本的位置。 */
  #placePages(places) {
    const moved = new Set(places.map((p) => p.pageId));
    const ids = this.#state.pages.map((p) => p.id);
    this.#commit(places.map((place) => ({ type: 'movePage', ...place })));
    return ids.flatMap((pageId, i) => (moved.has(pageId) ? [{ pageId, afterId: ids[i - 1] ?? null }] : []));
  }

  /** 書籤只是整理用的標記，不列入復原，也不算改變內容。 */
  setBookmarked(ids, isBookmarked) {
    return this.#edit(async () => {
      const pageIds = this.#existing(ids).filter((p) => Boolean(p.isBookmarked) !== isBookmarked).map((p) => p.id);
      if (pageIds.length === 0) return;
      // 還沒寫入的頁面，標記會無聲無息地遺失。
      await within(this.#queue.flush(), this.#timeouts.save, '等了很久仍沒有存好');
      await this.#store.setBookmarked(this.#notebookId, pageIds, isBookmarked);
      const marked = new Set(pageIds);
      this.#patch({ pages: this.#state.pages.map((p) => {
        if (!marked.has(p.id)) return p;
        const { isBookmarked: _, ...page } = p;
        return isBookmarked ? { ...page, isBookmarked } : page;
      }) });
    });
  }

  /** 建立時沒有給 lockNotebook 的話，不能送到別本。 */
  get canSendPages() { return this.#lockNotebook !== null; }

  /** 可以送過去的筆記，見 page-sender.js。 */
  async sendTargets() { return targetsFor(await this.#store.library(), this.#notebookId); }

  /**
   * 把頁面複製到別本的最後面。移動時等複本確實寫好才從這一本刪除，算一個復原步驟；途中當機最多變成兩份，不會少。
   *
   * @param target { notebookId, name }，notebookId 是 null 時在同一個資料夾新增一本。
   * @returns {Promise<'copied'|'moved'|'both'|'busy'|'uncertain'|'failed'|undefined>} both 是複製好了但沒有刪除；
   *   busy 是正在別的畫面打開；uncertain 是分不出別本有沒有寫入。後三種與 undefined（不能修改）時這一本都沒有改變。
   */
  sendPages(ids, { notebookId, name }, isMoving) {
    return this.#edit(async () => {
      const pageIds = this.#existing(ids).map((p) => p.id);
      let version;
      try {
        if (pageIds.length === 0 || notebookId === this.#notebookId) throw new StoreError('invalid', '沒有可以送的頁面');
        await within(this.#queue.flush(), this.#timeouts.save, '等了很久仍沒有存好');
        const contents = await this.#withStrokes(pageIds, () => {
          version = this.#history.version;
          return this.#existing(pageIds).map((page) => ({
            page: { ...this.#newPage(page, page.pdf), ...(isMoving && page.isBookmarked && { isBookmarked: true }) },
            strokes: this.#numbered(this.#strokesNow(page.id)), objects: this.#numbered(this.#objectsNow(page.id)),
          }));
        });
        const folderId = (await this.#store.notebook(this.#notebookId))?.folderId ?? null;
        await writeCopies(this.#store, this.#lockNotebook, { notebookId, name, folderId }, contents);
      } catch (error) {
        console.error('頁面沒有送到別本', error);
        return error.code === 'busy' ? 'busy' : error.mayBeWritten ? 'uncertain' : 'failed';
      }
      if (!isMoving) return 'copied';
      try {
        return await this.#withStrokes(pageIds, () => {
          // 等待途中又寫了字的話，那些內容不在複本裡。
          if (this.#isClosed || this.#isOutdated || this.#history.version !== version) return 'both';
          this.#deleteLoaded(pageIds);
          return 'moved';
        });
      } catch (error) {
        console.error('頁面沒有從原本的筆記移除', error);
        return 'both';
      }
    });
  }

  /** 更換底紋，與三星版相同不列入復原。 */
  setPageStyle(ids, style) {
    return this.#edit(() => {
      const pages = this.#existing(ids).filter((p) => p.style !== style);
      if (pages.length > 0) this.#commit(pages.map(({ id }) => ({ type: 'pageStyle', pageId: id, style })));
    });
  }

  /** 換紙張，內容一起移動，算一個復原步驟。fit 見 placeOn。看不到的部分仍然保留。 */
  setPagePaper(ids, paper, fit = 'whole') {
    return this.#edit(() => {
      if (!isPaper(paper)) throw new StoreError('invalid', '紙張的大小不正確，沒有更改');
      const pageIds = this.#existing(ids).filter((p) => !samePaper(paperOf(p), paper)).map((p) => p.id);
      if (pageIds.length === 0) return undefined;
      const apply = (sizes) => this.#withStrokes(pageIds, () => {
        this.#select(null);
        const papers = [], edits = [];
        for (const page of this.#existing(pageIds)) {
          const before = paperOf(page), by = placeOn(before, paper, fit);
          papers.push({ pageId: page.id, before, paper, ...(page.pdf && { pdfBefore: page.pdf, pdf: movedPdf(page, sizes.get(page.id), by, paper) }) });
          const removed = [], added = [];
          if (!isIdentity(by)) for (const stroke of this.#strokesNow(page.id)) {
            try {
              added.push(transformStroke(stroke, by));
              removed.push(stroke);
            } catch { /* 解不開的留在原處，資料不變 */ }
          }
          const removedObjects = isIdentity(by) ? [] : this.#objectsNow(page.id);
          const addedObjects = removedObjects.map((it) => objectMoved(it, by));
          if (removed.length + removedObjects.length > 0) edits.push({ pageId: page.id, removed, added, removedObjects, addedObjects });
        }
        // 記下的書寫位置已經不正確。
        this.#recent = this.#recent.filter((s) => !pageIds.includes(s.pageId));
        this.#dismiss();
        this.#commit([...papers.map(asPaperChange), ...edits.map(asChange)], { type: 'edit', edits, papers });
        this.#view?.applyEdits(edits);
        this.#onStrokesChanged();
      });
      const withPdf = this.#existing(pageIds).filter((p) => p.pdf);
      return withPdf.length > 0 ? this.#pdfSizes(withPdf).then(apply) : apply();
    });
  }

  /** 頁面的編號 → 底圖的大小。讀不出來時什麼都不改變，否則筆跡會和底圖錯開。 */
  async #pdfSizes(pages) {
    const { pdfPageSize } = await this.#pdfReader(), sizes = new Map();
    for (const { id, pdf } of pages) {
      try {
        sizes.set(id, await pdfPageSize(pdf, (fileId) => this.fileOf(fileId)));
      } catch (error) {
        throw new StoreError('invalid', '底圖的 PDF 讀不出來，沒有換紙張', { cause: error });
      }
    }
    return sizes;
  }

  /**
   * 每一頁 PDF 加成一張筆記頁，放在目前這一頁後面，算一個復原步驟。回傳新頁面的編號。
   * pdf 是 { name, bytes, sizes }，sizes 見 pdf/read.js 的 inspectPdf。paper 省略時與 PDF 的每一頁相同，讀不出大小的用 A4。
   */
  importPdf({ name, bytes, sizes }, paper = null) {
    return this.#edit(async () => {
      const afterId = this.#state.currentPageId;
      const fileId = await this.#store.addFile({ kind: 'pdf', mimeType: 'application/pdf', name, pageCount: sizes.length, bytes });
      const added = sizes.map((size, pdfPage) => ({ page: this.#newPage({ paper: paper ?? (size ? paperOfPdf(size) : undefined) }, { fileId, pdfPage }), strokes: [] }));
      this.#insertPages(added, afterId);
      this.goToPage(added[0].page.id);
      return added.map((it) => it.page.id);
    });
  }

  /** 把 PDF 的一頁像圖片一樣放在目前這一頁，並選取它。 */
  insertPdfPage({ name, bytes, sizes }, pdfPage) {
    return this.#edit(async () => {
      const pageId = this.#state.currentPageId, size = sizes[pdfPage];
      if (pageId === null || !size) return;
      const fileId = await this.#store.addFile({ kind: 'pdf', mimeType: 'application/pdf', name, pageCount: sizes.length, bytes });
      await this.#insertObject(pageId, (paper) => ({ kind: 'pdf', fileId, pdfPage, ...insertedSize(size.width, size.height, paper, 72) }));
    });
  }

  goToPage(pageId) {
    if (!this.#hasPage(pageId)) return;
    if (this.#view) this.#view.scrollToPage(pageId, true);
    else this.#patch({ currentPageId: pageId });
  }

  /** 最近幾筆的輸入品質，只有數字。 */
  inputStats() { return this.#view?.inputStats() ?? []; }
  fingerStats() { return this.#view?.fingerStats() ?? []; }

  /** 在 100% 與整頁之間切換。 */
  toggleZoom() { this.#view?.toggleZoom(); }

  /** 打開與離開的動畫使用，見 PageView。picture 會先交出途中的書寫與打字。 */
  get pageRect() { return this.#view?.pageRect ?? null; }
  whenShown() { return this.#view?.whenShown() ?? Promise.resolve(); }
  picture() { this.#settle(); return this.#view?.picture() ?? null; }

  /** 不列入復原。 */
  async rename(name) {
    try {
      this.#patch({ notebook: await this.#store.renameNotebook(this.#notebookId, name) });
    } catch (error) {
      console.error(error);
      this.#report(Object.assign(new Error('名稱沒有更改，請再試一次。'), { isNotice: true }));
    }
  }

  // ---- 圈選 ----

  #onLasso(pageId, ids, objectId = null) {
    if ((ids.length === 0 && objectId === null) || !this.#hasPage(pageId)) return this.#select(null);
    const wait = this.#load(pageId), selected = { pageId, ids, objectId };
    if (!wait) return this.#select(selected);
    this.#select(null);
    wait.then(() => { if (!this.#selected && this.#state.tool === 'lasso') this.#select(selected); }, () => {});
    return undefined;
  }

  clearSelection() { this.#select(null); }

  /** 重新選取或取消選取。只記編號，內容一律從頁面取得，才不會指向過時的筆跡。 */
  #select(selected) {
    if (selected) this.#parts.finish();
    if (!selected && !this.#selected && !this.#drag) return;
    this.#turns = new Map();
    this.#setSelection(selected);
  }

  #setSelection(selected) {
    this.#cancelDrag();
    const strokes = selected && this.#cache.get(selected.pageId);
    const ids = strokes ? selected.ids.filter((id) => strokes.has(id)) : [];
    const objectId = this.#objects.get(selected?.pageId)?.has(selected.objectId) ? selected.objectId : null;
    this.#selected = objectId !== null ? { pageId: selected.pageId, ids: [], objectId } : ids.length > 0 ? { pageId: selected.pageId, ids } : null;
    if (!this.#selected) this.#selectionRect = null;
    this.#view?.setSelection(this.#selected);
    this.#patchSelection();
  }

  #cancelDrag() {
    if (!this.#drag) return;
    this.#drag = null;
    this.#view?.setPreview(null);
  }

  /** 筆跡被復原或擦除改變。已經不在的從選取中移除，仍在的更新成新的樣子。 */
  #onStrokesChanged() {
    if (this.#selected || this.#drag) this.#setSelection(this.#selected);
  }

  /** 選取的筆跡，依編號排序。 */
  #selectedStrokes() {
    if (!this.#selected) return [];
    const strokes = this.#cache.get(this.#selected.pageId);
    return this.#selected.ids.map((id) => strokes.get(id)).sort(byId);
  }

  /** 選取的圖片，沒有時為 null。 */
  #selectedObject() {
    return this.#objects.get(this.#selected?.pageId)?.get(this.#selected.objectId) ?? null;
  }

  /** 選取的裡面有鎖定的。這時整組都不能修改，只能複製或解除鎖定。 */
  get #isSelectionLocked() { return [this.#selectedObject(), ...this.#selectedStrokes()].some((it) => it?.isLocked); }

  /** 會修改選取內容的操作都經過這裡，有鎖定的就不執行。 */
  #changeSelection(action) {
    return this.#edit(() => (this.#isSelectionLocked ? undefined : action()));
  }

  /** 鎖定或解除鎖定選取的內容，算一個復原步驟。 */
  setSelectionLocked(isLocked) {
    return this.#edit(() => {
      const object = this.#selectedObject(), pageId = this.#selected?.pageId, isChanged = (it) => Boolean(it.isLocked) !== isLocked;
      if (object) {
        if (isChanged(object)) this.#replaceObject(pageId, object, pageId, withLock(object, isLocked));
        return;
      }
      const strokes = this.#selectedStrokes(), removed = strokes.filter(isChanged);
      if (removed.length === 0) return;
      const alsoSelected = strokes.filter((s) => !isChanged(s)).map((s) => s.id);
      this.#editStrokes([{ pageId, removed, added: removed.map((s) => withLock(s, isLocked)) }], { alsoSelected });
    });
  }

  #patchSelection() {
    const object = this.#selectedObject();
    if (object) {
      const all = this.#objectsNow(this.#selected.pageId);
      this.#showSelection({
        ...this.#selected, kind: object.kind, angle: totalTurn(object.radians, this.#drag?.radians ?? 0), rect: this.#drag ? null : this.#selectionRect,
        canBringToFront: all.at(-1) !== object, canSendToBack: all[0] !== object,
        isLocked: Boolean(object.isLocked),
      });
      return;
    }
    if (!this.#selected) {
      this.#patch({ selection: null });
      return;
    }
    const strokes = this.#selectedStrokes();
    /** 不一致時：粗細與顏色為 null，壓感為 undefined，因為壓感的 null 代表預設。 */
    const main = restylable(strokes).map((s) => ({ ...s, color: shownColor(s) }));
    const common = (key, mixed) => (main.every((s) => s[key] === main[0][key]) ? main[0][key] : mixed);
    const next = {
      ...this.#selected,
      angle: selectionAngle(strokes, this.#turns) + (this.#drag?.radians ?? 0),
      // 拖曳途中不顯示選單。
      rect: this.#drag ? null : this.#selectionRect,
      style: {
        widthMicrometers: common('widthMicrometers', null),
        color: common('color', null),
        pressurePercent: common('pressurePercent', undefined),
        line: main.every((s) => lineOf(s) === lineOf(main[0])) ? lineOf(main[0]) : null,
      },
      isHighlighter: strokes.length > 0 && strokes.every(isHighlighter),
      isLocked: strokes.some((s) => s.isLocked === true),
    };
    this.#showSelection(next);
  }

  #showSelection(next) {
    if (JSON.stringify(next) !== JSON.stringify(this.#state.selection)) this.#patch({ selection: next });
  }

  #onSelectionDrag(phase, pageId, drag) {
    if (phase === 'cancel') {
      this.#cancelDrag();
      this.#patchSelection();
      return;
    }
    if (this.#state.readOnly || this.#isOutdated || this.#selected?.pageId !== pageId || this.#isSelectionLocked) return;
    if (phase === 'start') {
      this.#drag = { radians: 0 };
      return;
    }
    // 途中被復原等操作取消後，要等下一次開始。
    if (!this.#drag) return;
    if (phase === 'move') {
      this.#drag.radians = drag.similarity.radians;
      this.#view?.setPreview({ pageId, similarity: drag.similarity });
      this.#patchSelection();
      return;
    }
    // 先放到新的位置再收掉預覽，畫面才不會閃回原位。
    try {
      this.#drop(drag.similarity);
    } catch (error) {
      this.#report(error);
    }
    this.#cancelDrag();
    this.#patchSelection();
  }

  /** 對選取的筆跡進行一個操作。沒有選取時不做任何事。 */
  #editSelection(action) {
    return this.#changeSelection(() => {
      const strokes = this.#selectedStrokes();
      if (strokes.length > 0) action(strokes, this.#selected.pageId);
    });
  }

  /** 放到 similarity 之後的位置。筆跡歸到中心所在的頁面，換頁的要用新的編號。 */
  #drop(similarity) {
    if (isIdentity(similarity)) return;
    if (this.#selectedObject()) { this.#dropObject(similarity); return; }
    const strokes = this.#selectedStrokes();
    const { pages } = this.#state;
    const home = pages.findIndex((p) => p.id === this.#selected.pageId);
    const { placements } = placeOnPages(strokes, similarity, home, pages.map(paperOf));
    // 已經在邊緣又往外拖的話，會移回原位，不可留下沒有作用的復原步驟。
    if (placements.every((p) => p.pageIndex === home && isIdentity(p.similarity))) return;
    const leaving = placements.filter((p) => p.pageIndex !== home).length;
    let nextId = leaving > 0 ? this.#reserveIds(leaving) : 0;
    const added = new Map(); // 頁面的順序 → Stroke[]
    for (const { stroke, pageIndex, similarity: by } of placements) {
      const moved = transformStroke(stroke, by, { id: pageIndex === home ? stroke.id : nextId++ });
      added.set(pageIndex, [...(added.get(pageIndex) ?? []), moved]);
    }
    const edits = pages.flatMap(({ id }, i) => {
      const edit = { pageId: id, removed: i === home ? strokes : [], added: added.get(i) ?? [] };
      return edit.removed.length + edit.added.length > 0 ? [edit] : [];
    });
    this.#editStrokes(edits, { turnedBy: similarity.radians });
  }

  /**
   * 套用圈選算好的步驟，顯示並選取結果。只能選取同一頁的，所以分散到好幾頁時選取最多的那一頁。
   * turnedBy 是這一步轉了多少；alsoSelected 是同一頁沒有改變但仍要選取的編號。
   */
  #editStrokes(edits, { turnedBy = 0, alsoSelected = [] } = {}) {
    const total = this.#selected ? selectionAngle(this.#selectedStrokes(), this.#turns) + turnedBy : 0;
    if (total !== 0 || this.#turns.size > 0) {
      for (const { added } of edits) for (const stroke of added) this.#turns.set(stroke, total);
    }
    // 記下的書寫位置已經不正確，不可再和之後的筆畫一起辨識。
    const removed = new Set(edits.flatMap((e) => e.removed.map((s) => s.id)));
    this.#recent = this.#recent.filter((s) => !removed.has(s.id));
    this.#dismiss();
    this.#commit(edits.map(asChange), { type: 'edit', edits });
    this.#view?.applyEdits(edits);
    const main = edits.reduce((a, b) => (b.added.length > a.added.length ? b : a));
    const ids = [...main.added.map((s) => s.id), ...alsoSelected];
    this.#setSelection({ pageId: main.pageId, ids });
  }

  // ---- 圖片 ----

  /** 對選取的圖片進行一個操作。change 回傳新的樣子，沒有改變時回傳原本的。 */
  #editObject(change) {
    return this.#changeSelection(() => {
      const object = this.#selectedObject();
      if (!object) return;
      const { pageId } = this.#selected;
      const next = change(object, paperOf(this.#state.pages.find((p) => p.id === pageId)), this.#objectsNow(pageId));
      if (next !== object) this.#replaceObject(pageId, object, pageId, next);
    });
  }

  /** 一個復原步驟：由 fromId 頁拿掉 before，在 toId 頁放上 after，並選取它。兩者都可以是 null。 */
  #replaceObject(fromId, before, toId, after) {
    const edit = (pageId, removedObjects, addedObjects) => ({ pageId, removed: [], added: [], removedObjects, addedObjects });
    const [gone, put] = [before ? [before] : [], after ? [after] : []];
    const edits = fromId === toId ? [edit(toId, gone, put)] : [edit(fromId, gone, []), edit(toId, [], put)];
    this.#dismiss();
    this.#commit(edits.map(asChange), { type: 'edit', edits });
    this.#view?.applyEdits(edits);
    this.#setSelection(after && { pageId: toId, ids: [], objectId: after.id });
  }

  /** 放到中心最靠近的頁面，中心留在紙內。跨頁時要用新的編號，否則會與原本那一頁的寫入衝突。 */
  #dropObject(similarity) {
    const object = this.#selectedObject(), { pageId } = this.#selected, { pages } = this.#state;
    const home = pages.findIndex((p) => p.id === pageId), layout = new PaperLayout(pages.map(paperOf));
    const center = mapPoint(similarity, object), origin = layout.originOf(home);
    const papers = pages.map((_, i) => {
      const { x, y } = layout.originOf(i), { width, height } = layout.sizeOf(i), left = x - origin.x, top = y - origin.y;
      return { left, top, right: left + width, bottom: top + height };
    });
    const to = nearestPaper(center, papers), isHome = to === home;
    const moved = centerOnPaper({
      ...resized(object, similarity.scale), x: center.x - papers[to].left, y: center.y - papers[to].top, radians: totalTurn(object.radians, similarity.radians),
    }, paperOf(pages[to]));
    const { x, y, radians, width } = object;
    if (isHome && moved.x === x && moved.y === y && moved.radians === radians && moved.width === width) return;
    const order = isHome ? object.order : null;
    if (isHome) { this.#replaceObject(pageId, object, pageId, { ...moved, order }); return; }
    const target = pages[to].id, put = () => this.#replaceObject(pageId, object, target, { ...moved, id: this.#reserveIds(1), order: topOrder(this.#objectsNow(target)) });
    // 相鄰的頁面通常已經讀好。還沒讀好時先不移動，才不會不知道該放在第幾層。
    if (this.#objects.has(target)) put();
  }

  /** 把圖片放在目前這一頁看得見的中央，並選取它。image 是 { mimeType, width, height, bytes }，見 app/images.js。 */
  insertImage(image) {
    return this.#edit(async () => {
      const pageId = this.#state.currentPageId;
      if (pageId === null) return;
      const fileId = await this.#store.addFile({ ...image, kind: 'image' });
      await this.#insertObject(pageId, (paper) => ({ kind: 'image', fileId, ...insertedSize(image.width, image.height, paper) }));
    });
  }

  /** make(paper, center) 回傳種類、內容與大小，center 是看得見的中央。 */
  #insertObject(pageId, make) {
    return this.#withStrokes([pageId], () => {
      const page = this.#state.pages.find((p) => p.id === pageId);
      if (!page) return;
      const paper = paperOf(page), center = this.#view?.visibleCenter?.(pageId) ?? { x: paper.width / 2, y: paper.height / 2 };
      const object = {
        radians: 0, crop: { left: 0, top: 0, right: 1, bottom: 1 }, ...center, ...make(paper, center),
        id: this.#reserveIds(1), order: topOrder(this.#objectsNow(pageId)), createdAt: this.#now(),
      };
      const shift = shiftInto(paperRect(paper), objectBounds(object));
      this.setTool('lasso');
      this.#replaceObject(pageId, null, pageId, { ...object, x: object.x + shift.x, y: object.y + shift.y });
    });
  }

  // ---- 打字 ----

  #onTextTap(pageId, point) {
    if (this.#state.readOnly || this.#blocked || !this.#cache.has(pageId)) return;
    this.#dismiss();
    this.#select(null);
    this.#typing.tap(pageId, point);
  }

  #showTyping() {
    const { typing, style: textStyle } = this.#typing, isNew = typing?.key !== this.#state.typing?.key;
    // 立刻知道位置，輸入欄位才能在同一次觸碰裡取得焦點並跳出鍵盤。
    const typingAt = isNew ? this.#view?.setTyping(typing) ?? null : this.#state.typingAt;
    this.#patch({ typing, typingAt, textStyle });
    this.#patchHistory();
  }

  /** 完成打字並存檔。存不進佇列時打的字還留在畫面上。 */
  finishTyping() {
    if (!this.#state.typing) return;
    try {
      this.#typing.finish();
    } catch (error) {
      this.#report(error);
    }
  }

  /** 修改選取的文字框。 */
  editSelectedText() {
    return this.#changeSelection(() => {
      const object = this.#selectedObject(), pageId = this.#selected?.pageId;
      if (object?.kind !== 'text') return;
      this.setTool('text');
      this.#typing.edit(pageId, object);
    });
  }

  typeText(text, caret, isComposing) { this.#typing.type(text, caret, isComposing); }
  setTextFormat(change, from, to) { this.#typing.setFormat(change, from, to); }
  setTextAlign(align) { this.#typing.setAlign(align); }
  setTextWidth(width, isStep) { this.#typing.setWidth(width, isStep); }
  showTextFormat(format) { this.#typing.showFormat(format); }

  /** 捲到看得見第 caret 個字。covered 是螢幕鍵盤蓋住畫布下方多少 CSS 像素。 */
  revealTyping(caret, covered) {
    const { typing } = this.#state;
    if (typing) this.#view?.reveal(typing.pageId, this.#typing.lineAt(caret), covered);
  }

  /**
   * 把電路元件放在目前這一頁靠近中央的空白處並開始調整，工具不變。part 見 edit/placed-part.js，style 是線的粗細與顏色。
   */
  insertPart(part, style = this.#state.penStyle) {
    return this.#edit(() => {
      const pageId = this.#state.currentPageId;
      if (pageId === null) return undefined;
      return this.#withStrokes([pageId], () => {
        this.#parts.finish();
        this.#select(null);
        this.#dismiss();
        const paper = paperOf(this.#state.pages.find((p) => p.id === pageId)), area = this.#view?.visibleArea?.(pageId) ?? paperRect(paper);
        const inkBounds = this.#strokesNow(pageId).flatMap((s) => { try { return [strokesBounds([s])]; } catch { return []; } });
        const placed = this.#parts.place(pageId, part, { paper, area, inkBounds, unitsPerMm: mm(1) / this.#state.zoom });
        const added = placed.lines.map((line) => this.#newStroke(SHAPE_PEN, encodeInputs(shapeInputs(line)), { ...style, pressurePercent: null }));
        const edits = [{ pageId, removed: [], added }];
        this.#commit(edits.map(asChange), { type: 'edit', edits });
        this.#view?.applyEdits(edits);
        this.#parts.start(pageId, paper, placed, added);
      });
    });
  }

  /** 筆碰到調整中的元件。down 回傳是否抓到，沒有抓到時就結束調整。 */
  #onPart(phase, point, unitsPerMm) {
    if (phase === 'move') this.#parts.penMove(point);
    else if (phase === 'up') this.#parts.penUp();
    else {
      if (!this.#state.readOnly && !this.#blocked && this.#parts.penDown(point, unitsPerMm)) return true;
      this.#parts.finish();
    }
    return false;
  }

  duplicateObject() {
    return this.#changeSelection(() => {
      const object = this.#selectedObject();
      if (!object) return;
      const { pageId } = this.#selected, paper = paperOf(this.#state.pages.find((p) => p.id === pageId));
      this.#replaceObject(pageId, null, pageId, { ...duplicated(object, paper), id: this.#reserveIds(1), order: topOrder(this.#objectsNow(pageId)), createdAt: this.#now() });
    });
  }

  bringToFront() { return this.#editObject((it, _, all) => (all.at(-1) === it ? it : { ...it, order: topOrder(all) })); }

  sendToBack() { return this.#editObject((it, _, all) => (all[0] === it ? it : { ...it, order: bottomOrder(all) })); }

  /** 只顯示 crop 的範圍，原圖保留。 */
  cropObject(crop) {
    return this.#editObject((it, paper) => (it.kind === 'text' || ['left', 'top', 'right', 'bottom'].every((k) => crop[k] === it.crop[k]) ? it : withinReach(croppedTo(it, crop), paper)));
  }

  /** 選取的圖片或 PDF，沒有時為 null。 */
  get selectedImage() { const object = this.#selectedObject(); return object?.kind === 'text' ? null : object; }

  selectionCopy() {
    return this.#run(() => {
      this.#settle();
      this.#copy();
    });
  }

  /** 貼上的複本不鎖定。 */
  #copy() {
    const object = this.#selectedObject(), strokes = this.#selectedStrokes();
    if (object) this.#clipboard.putObject(withLock(object, false), this.#store);
    else if (strokes.length > 0) this.#clipboard.putStrokes(strokes.map((s) => withLock(s, false)), paperOf(this.#state.pages.find((p) => p.id === this.#selected.pageId)));
    else return;
    this.#patch({ canPaste: !this.#state.readOnly });
  }

  selectionCut() {
    return this.#changeSelection(() => { this.#copy(); this.#deleteSelected(); });
  }

  selectionDelete() { return this.#changeSelection(() => this.#deleteSelected()); }

  #deleteSelected() {
    const object = this.#selectedObject(), removed = this.#selectedStrokes(), pageId = this.#selected?.pageId;
    if (object) this.#replaceObject(pageId, object, pageId, null);
    else if (removed.length > 0) this.#editStrokes([{ pageId, removed, added: [] }]);
  }

  /** style 只需要包含要改的項目。 */
  selectionRestyle(style) {
    return this.#editSelection((strokes, pageId) => {
      const changed = restylable(strokes).map((s) => [s, restyled(s, style)]).filter(([before, after]) => before !== after);
      if (changed.length === 0) return;
      const removed = changed.map(([before]) => before);
      const alsoSelected = strokes.filter((s) => !removed.includes(s)).map((s) => s.id);
      this.#editStrokes([{ pageId, removed, added: changed.map(([, after]) => after) }], { alsoSelected });
    });
  }

  /** 以選取範圍的中心旋轉，直到顯示這個角度。 */
  selectionRotateTo(radians) {
    if (this.#selectedObject()) return this.#editObject((it) => { const next = totalTurn(radians, 0); return next === it.radians ? it : { ...it, radians: next }; });
    return this.#editSelection((strokes) => {
      const turning = radians - selectionAngle(strokes, this.#turns);
      const by = Math.atan2(Math.sin(turning), Math.cos(turning));
      if (Math.abs(by) <= 1e-5) return;
      const { left, top, right, bottom } = strokesBounds(strokes);
      this.#drop(rotationAbout({ x: (left + right) / 2, y: (top + bottom) / 2 }, by));
    });
  }

  /** 貼到目前這一頁看得見的中央，並選取貼上的內容。可能來自別本筆記。 */
  paste() {
    return this.#edit(() => {
      const pageId = this.#state.currentPageId, { content } = this.#clipboard;
      if (!content || pageId === null) return undefined;
      if (content.object) return this.#pasteObject(pageId, content);
      const { strokes, paper: from } = content;
      return this.#withStrokes([pageId], () => {
        this.#select(null);
        const { similarity, paste } = pastePlacement({
          bounds: strokesBounds(strokes), pageId, from, last: this.#clipboard.last, zoom: this.#state.zoom,
          paper: paperOf(this.#state.pages.find((p) => p.id === pageId)),
          center: this.#view?.visibleCenter?.(pageId) ?? null,
        });
        this.#clipboard.last = paste;
        const createdAt = this.#now();
        const first = this.#reserveIds(strokes.length);
        const added = strokes.map((s, i) => transformStroke(s, similarity, { id: first + i, createdAt }));
        this.#editStrokes([{ pageId, removed: [], added }]);
      });
    });
  }

  async #pasteObject(pageId, content) {
    const fileId = await fileIn(content, this.#store);
    await this.#insertObject(pageId, (_, center) => {
      const paste = this.#clipboard.last = nextPaste(this.#clipboard.last, pageId, center), apart = mm(PASTE_STEP_MM) * paste.step;
      return { ...content.object, fileId, x: center.x + apart, y: center.y + apart };
    });
  }

  // ---- 停頓辨識 ----

  /** 記下剛寫好的一筆，停頓時可以一起辨識。繼續書寫時，之前的建議就消失。 */
  #remember(pageId, stroke) {
    const held = this.#held;
    this.#held = null;
    const { recognizesShapes, recognizesCircuits, zoom } = this.#state;
    if ((!recognizesShapes && !recognizesCircuits) || isHighlighter(stroke)) return this.#dismiss();
    const recent = new RecentStroke(pageId, stroke, this.#now());
    this.#recent = [...this.#recent, recent].slice(-MAX_RECENT);
    // 停頓過的那一筆提筆了，建議仍然有效，除非之後又畫了一段。
    const isHeld = held?.pageId === pageId && isSamePoint(held.points[0], recent.points[0]);
    if (isHeld) {
      const [from, to] = [held.points.at(-1), recent.points.at(-1)];
      held.id = stroke.id;
      this.#replacements = this.#replacements.map((r) => ({ ...r, strokes: r.strokes.map((s) => (s === held ? recent : s)) }));
      if (Math.hypot(to.x - from.x, to.y - from.y) <= mm(MAX_TRAVEL_AFTER_HOLD_MM) / zoom) return undefined;
    }
    return this.#dismiss();
  }

  /** 仍在頁面上而且沒有擦過或鎖定。還沒提筆的也算。 */
  #isAvailable = (recent) => {
    if (recent.id === null) return true;
    const stroke = this.#cache.get(recent.pageId)?.get(recent.id);
    return stroke !== undefined && !stroke.isLocked && !(stroke.erasures?.length > 0);
  };

  /**
   * 辨識停住的一筆與之前相鄰的筆畫。電路符號列成建議，等使用者選取；幾何圖形立刻換上，除非它只是符號的一部分。
   * 回傳 true 代表已經換成圖形，畫面要收回這一筆。
   */
  #onHold(pageId, { points, startedAt }) {
    const { recognizesShapes, recognizesCircuits, readOnly } = this.#state;
    if (readOnly || points.length === 0 || !this.#cache.has(pageId)) return false;
    if (!recognizesShapes && !recognizesCircuits) return false;
    this.#dismiss();
    if (this.#state.tool === 'highlighter') return recognizesShapes && this.#straighten(pageId, points);
    const endMillis = this.#now();
    const last = { pageId, points, id: null, endMillis, startMillis: endMillis - elapsedSince(startedAt) };
    this.#recent = [...this.#recent, last].slice(-MAX_RECENT);
    const zoom = Math.max(this.#state.zoom, 1);
    const chain = chainEndingAt(this.#recent, last, this.#isAvailable, zoom);
    // 提筆後才會真的加入。
    this.#recent = this.#recent.filter((s) => s !== last);
    const lines = chain.map((s) => s.points.map(({ x, y }) => ({ x, y })));

    const matches = recognizesCircuits ? this.#recognize.circuit(lines, zoom) : [];
    // 符號的其中幾筆可能剛好像圖形。這時等使用者選取，「保持原樣」才會全部維持手寫。
    let shape = recognizesShapes ? this.#recognize.shape(lines, this.#state.zoom, true) : null;
    if (shape && matches.some((m) => m.strokeCount > shape.strokeCount)) shape = null;

    let converted = [];
    let shapes = [];
    if (shape) {
      const used = chain.slice(-shape.strokeCount);
      try {
        // 手寫的筆跡先存成自己的步驟，復原一次就會回到手寫的樣子。全部算好才提交，出錯時就維持手寫。
        const written = this.#handwritten(points);
        const wrote = { pageId, removed: [], added: [written] };
        const plan = this.#planReplacement(used, shape.drawing, { written });
        this.#commit([wrote, plan.edit].map(asChange), { type: 'edit', edits: [wrote] }, { type: 'edit', edits: [plan.edit] });
        last.id = written.id;
        this.#recent = [...this.#recent, last, ...plan.shapes].slice(-MAX_RECENT);
        ({ shapes } = plan);
        converted = used;
        // 畫面從來沒有顯示過手寫的這一筆。
        this.#showReplacement({ ...plan.edit, removed: plan.edit.removed.filter((s) => s !== written) });
      } catch (error) {
        this.#report(error);
        // 已經提交的話，畫面一定要收回，否則會再存一次。
        if (converted.length === 0) shape = null;
      }
    }
    const offers = matches.flatMap((match) => {
      const used = chain.slice(-match.strokeCount);
      if (!converted.every((s) => used.includes(s))) return [];
      return [{ match, strokes: [...used.filter((s) => !converted.includes(s)), ...shapes] }];
    });
    this.#replacements = offers.map(({ match, strokes }) => ({ strokes, drawing: match.drawing }));
    this.#patch({ suggestions: offers.map(({ match }) => ({ name: match.name, lines: match.drawing.lines })) });
    if (!shape) this.#held = last;
    return shape !== null;
  }

  /** 把停住的螢光筆拉直，不與其他筆畫一起辨識。不像直線時維持手繪，回傳 false。 */
  #straighten(pageId, points) {
    const shape = this.#recognize.shape([points.map(({ x, y }) => ({ x, y }))], this.#state.zoom);
    if (shape?.kind !== 'LINE') return false;
    let written = null;
    try {
      written = this.#handwritten(points);
      const wrote = { pageId, removed: [], added: [written] };
      const straight = { pageId, removed: [written], added: shape.drawing.lines.map((line) => this.#newStroke(HIGHLIGHTER_PEN, encodeInputs(shapeInputs(line)), written)) };
      this.#commit([wrote, straight].map(asChange), { type: 'edit', edits: [wrote] }, { type: 'edit', edits: [straight] });
      this.#showReplacement({ ...straight, removed: [] });
      return true;
    } catch (error) {
      this.#report(error);
      // 已經提交的話，畫面一定要收回，否則會再存一次。
      return written !== null && this.#cache.get(pageId)?.has(written.id) === true;
    }
  }

  /** 由停頓時的輸入點產生手寫的一筆，格式與 engine 完成的相同。 */
  #handwritten(held) {
    // 筆刷引擎不接受重複的點。
    const points = held.filter(({ x, y }, i) => i === 0 || Math.fround(x) !== Math.fround(held[i - 1].x) || Math.fround(y) !== Math.fround(held[i - 1].y));
    const [first] = points;
    const list = (key) => Float32Array.from(points, (p) => p[key] ?? 0);
    let time = 0;
    const raw = {
      toolType: 3, // 觸控筆
      noiseSeed: 0,
      strokeUnitLengthCm: Math.fround(0.01),
      x: list('x'),
      y: list('y'),
      t: Float64Array.from(points, (p) => (time = Math.max(time, Math.round((p.t ?? 0) - (first.t ?? 0))))),
      pressure: list('p'),
      tilt: first.tilt === undefined ? null : list('tilt'),
      orientation: first.orientation === undefined ? null : list('orientation'),
    };
    return this.#newStroke(this.#state.tool === 'highlighter' ? HIGHLIGHTER_PEN : penFor(this.#state.penStyle.line), encodeInputs(raw), this.#state.penStyle);
  }

  #newStroke(pen, inputs, { widthMicrometers, color, pressurePercent }) {
    return {
      id: this.#reserveIds(1), ...pen, inputs, createdAt: this.#now(), erasures: null, radians: 0,
      widthMicrometers, color, pressurePercent,
    };
  }

  /**
   * 算出以工整的圖形取代手寫筆跡的變更，還不提交。粗細與顏色沿用最後一筆。
   * isSymbol 是電路符號，一律是實線；圖形沿用最後一筆的線型。written 是還沒提交的一筆，在 recents 中是還沒有編號的那一個。
   */
  #planReplacement(recents, drawing, { written = null, isSymbol = false } = {}) {
    const { pageId } = recents.at(-1);
    const strokes = this.#cache.get(pageId);
    const removed = recents.map((s) => (s.id === null ? written : strokes.get(s.id))).sort(byId);
    const style = { ...removed.at(-1), pressurePercent: null };
    const last = recents.at(-1), pen = isSymbol ? SHAPE_PEN : shapePenFor(lineOf(last.id === null ? written : strokes.get(last.id)));
    const { lines } = this.#connected(drawing, pageId, new Set(removed.map((s) => s.id)));
    const added = lines.map((line) => this.#newStroke(pen, encodeInputs(shapeInputs(line)), style));
    const [startMillis, endMillis] = [recents[0].startMillis, recents.at(-1).endMillis];
    const shapes = added.map(({ id }, i) => ({ pageId, id, points: lines[i], startMillis, endMillis }));
    return { edit: { pageId, removed, added }, shapes };
  }

  #showReplacement(edit) {
    this.#select(null);
    this.#view?.applyEdits([edit]);
  }

  /** 讓圖形接上附近的線。 */
  #connected(drawing, pageId, replaced) {
    return snapDrawing(drawing, this.#wiresOn(pageId, replaced), SNAP_REACH / Math.max(this.#state.zoom, 1));
  }

  /** 可以接上的既有筆跡，不含編號在 without 裡的。擦過的筆跡不知道還剩哪一段，所以略過。 */
  #wiresOn(pageId, without) {
    const existing = [];
    for (const stroke of this.#cache.get(pageId).values()) {
      if (without.has(stroke.id) || stroke.erasures?.length > 0 || isHighlighter(stroke)) continue;
      try {
        const bounds = strokesBounds([stroke]);
        existing.push({ bounds, isShape: isShapePen(stroke), get points() { return pointsOf(inputsOf(stroke)); } });
      } catch { /* 損毀的筆跡不影響其他的 */ }
    }
    return existing;
  }

  acceptSuggestion(index) {
    return this.#edit(() => {
      // 提筆前就點選時，這一筆已經由 #edit 收好並換上編號。
      const chosen = this.#replacements[index];
      this.#dismiss();
      if (!chosen || !chosen.strokes.every((s) => s.id !== null && this.#isAvailable(s))) return;
      const { edit, shapes } = this.#planReplacement(chosen.strokes, chosen.drawing, { isSymbol: true });
      this.#commit([asChange(edit)], { type: 'edit', edits: [edit] });
      this.#recent = [...this.#recent, ...shapes].slice(-MAX_RECENT);
      this.#showReplacement(edit);
    });
  }

  dismissSuggestions() { this.#dismiss(); }

  #dismiss() {
    this.#replacements = [];
    if (this.#state.suggestions.length > 0) this.#patch({ suggestions: [] });
  }

  // ---- 匯出 ----

  #exportable() {
    return {
      name: this.#state.notebook.name, pages: this.#state.pages, strokesOf: (id) => this.strokesOf(id), objectsOf: (id) => this.objectsOf(id),
      fileOf: (id) => this.fileOf(id), engine: this.#engine,
    };
  }

  /** 回傳 Blob。取消時丟出 signal.reason，與存檔狀態無關。options 見 notebook-export.js。 */
  async exportPdf(onProgress, signal, options) {
    await this.#idle();
    await this.#settle();
    return notebookPdf(this.#exportable(), onProgress, signal, options);
  }

  /** 把一頁做成範本，內容是只有一頁的 .inknote。 */
  async makeTemplate(pageId, name) {
    await this.#idle();
    this.#exportWarning = null;
    const { writeArchive } = await import('../format/archive.js');
    const content = await this.#unsavedContent(this.#existing([pageId]));
    if (this.#exportWarning || content.pages.length !== 1) throw new Error('這一頁讀不完整，沒有存成範本');
    const blob = await writeArchive(content);
    return this.#store.addTemplate({ name, bytes: await blob.arrayBuffer() });
  }

  /** 以 PDF 的一頁當底圖，建立 A4 的範本。pdf 與 importPdf 相同，pdfPage 從 0 開始。回傳編號。 */
  async makePdfTemplate({ name: fileName, bytes, sizes }, pdfPage, name) {
    const { writeArchive } = await import('../format/archive.js'), createdAt = this.#now();
    const blob = await writeArchive({
      uid: crypto.randomUUID(), name, revision: 1, createdAt, modifiedAt: createdAt, unsupported: [],
      pages: [{ style: 'blank', createdAt, strokes: [], unsupported: [], pdf: { pdf: 0, pdfPage } }],
      pdfs: [{ name: fileName, pageCount: sizes.length, createdAt, bytes }],
    });
    return this.#store.addTemplate({ name, bytes: await blob.arrayBuffer() });
  }

  templates() { return this.#store.templates(); }

  renameTemplate(id, name) { return this.#store.renameTemplate(id, name); }

  deleteTemplate(id) { return this.#store.deleteTemplate(id); }

  /** 範本的編號 → 已經放進 store 的檔案。同一份 PDF 用很多次時才不會每頁各存一份。 */
  // shortcut: 只在這次打開期間共用，範本的 PDF 很大又常用時改成記在 templates 裡
  #templateFiles = new Map();

  async #filesOfTemplate(id, images, pdfs) {
    const known = this.#templateFiles.get(id);
    // 很久沒有頁面使用的檔案可能已經清除。
    if (known && (await Promise.all([...known.imageIds, ...known.pdfIds].map((it) => this.fileOf(it)))).every(Boolean)) return known;
    const files = { imageIds: [], pdfIds: [] };
    for (const image of images) files.imageIds.push(await this.#store.addFile({ ...image, kind: 'image' }));
    for (const pdf of pdfs) files.pdfIds.push(await this.#store.addFile({ ...pdf, kind: 'pdf', mimeType: 'application/pdf' }));
    this.#templateFiles.set(id, files);
    return files;
  }

  /** 在 afterId 後面加上範本的一頁，省略時是目前這一頁。 */
  insertTemplate({ id, bytes }, afterId = this.#state.currentPageId) {
    return this.#edit(async () => {
      const { readArchive } = await import('../format/archive.js');
      const { pages: [content], images = [], pdfs = [], unsupported } = await readArchive(new Blob([bytes]));
      if (unsupported.length > 0) throw new Error('範本裡有不支援的內容');
      const { imageIds, pdfIds } = await this.#filesOfTemplate(id, images, pdfs);
      const page = this.#newPage(content, content.pdf && { ...content.pdf, fileId: pdfIds[content.pdf.pdf] }), createdAt = this.#now();
      const strokes = this.#numbered(content.strokes.map((s) => ({ ...s, createdAt })));
      const objects = this.#numbered((content.objects ?? []).map(({ image, pdf, ...it }) => ({ ...it, createdAt, fileId: it.kind === 'image' ? imageIds[image] : it.kind === 'pdf' ? pdfIds[pdf] : null })));
      this.#insertPages([{ page, strokes, objects }], afterId);
      this.goToPage(page.id);
      return page.id;
    });
  }

  /** 取色用：交出途中的筆跡與打字、收起選取，等看得到的都畫好之後擷取畫布（實體像素）。沒有記憶體時為 null。 */
  async stillPicture() {
    this.#settle();
    this.#parts.finish();
    this.clearSelection();
    this.dismissSuggestions();
    // 一直畫不好時，就用目前看到的樣子。
    await Promise.race([this.whenShown(), new Promise((resolve) => { setTimeout(resolve, 1000); })]);
    return this.picture();
  }

  /** 視窗上的這個位置是不是紙張。 */
  isOnPaper(x, y) { return Boolean(this.#view?.pointAt(x, y)); }

  /** 一頁或圈選的筆跡的圖片，見 engine/pageImage.js。 */
  async exportImage(pageId, options) {
    await this.#idle();
    await this.#settle();
    return notebookImage(this.#exportable(), pageId, options);
  }

  /**
   * 產生 `.inknote`，回傳 Blob。檔案真的存好之後要呼叫 markExported。
   * 存不進 App 或一直沒有結果時改用記憶體裡的內容，這是使用者唯一能保住它的方法。
   */
  async exportArchive() {
    this.#exportedRevision = null;
    this.#exportWarning = null;
    const { writeArchive } = await import('../format/archive.js');
    let source;
    try {
      source = await within(this.#savedContent(), this.#timeouts.save, '等了很久仍沒有存好');
    } catch (error) {
      if (this.#state.notebook.readOnly) throw error;
      console.warn('內容還沒存好，改從記憶體匯出', error);
      return writeArchive(await this.#unsavedContent());
    }
    this.#exportedRevision = source.parsed?.revision ?? this.#state.notebook.revision;
    return source.original ?? writeArchive(source.parsed);
  }

  /** 最近一次 exportArchive 缺少哪些頁面，可以直接顯示。沒有缺少時為 null。 */
  get exportWarning() { return this.#exportWarning; }

  #exportWarning = null;

  async #savedContent() {
    await this.flush();
    return this.#store.exportSource(this.#notebookId);
  }

  /** 讀不到的頁面只放還沒存好的筆跡，並記下頁碼，其他頁面才不會跟著匯不出去。 */
  async #unsavedContent(pages = this.#state.pages) {
    this.#settle();
    const { uid, name, revision, createdAt } = this.#state.notebook;
    const missing = [], pageObjects = [];
    const contents = await this.#readPages(pages.map((p) => p.id));
    const exported = pages.map((page, i) => {
      let [strokes, objects] = contents[i] ?? [];
      if (!strokes) {
        missing.push(i + 1);
        const unsaved = new Map(), unsavedObjects = new Map();
        for (const change of this.#queue.changes) if (pageOf(change) === page.id) replay(unsaved, unsavedObjects, change);
        strokes = [...unsaved.values()].sort(byId);
        objects = inDrawingOrder([...unsavedObjects.values()]);
      }
      pageObjects.push(objects);
      return { style: page.style, createdAt: page.createdAt, ...(page.paper && { paper: page.paper }), strokes: strokes.map((s) => ({ ...s, id: 0 })), unsupported: [] };
    });
    const wanted = fileIdsIn(pages, pageObjects), files = await this.#readFiles([...wanted.imageIds, ...wanted.pdfIds]);
    const [imageIds, pdfIds] = [wanted.imageIds, wanted.pdfIds].map((ids) => ids.filter((id) => files.has(id)));
    let lost = 0;
    pageObjects.forEach((objects, i) => {
      const kept = objects.filter((it) => it.fileId === null || files.has(it.fileId)), { pdf } = pages[i];
      lost += objects.length - kept.length;
      if (kept.length > 0) exported[i].objects = kept.map((it) => archivedObject(it, imageIds, pdfIds));
      if (pdf && files.has(pdf.fileId)) Object.assign(exported[i], archivedPdf(pages[i], pdfIds));
      else if (pdf) lost++;
    });
    const warnings = [];
    if (missing.length > 0) warnings.push(`第 ${missing.join('、')} 頁讀不到，檔案裡沒有這幾頁先前存好的內容。`);
    if (lost > 0) warnings.push(`有 ${lost} 張圖片或 PDF 讀不到，檔案裡沒有它們。`);
    if (warnings.length > 0) this.#exportWarning = warnings.join('');
    return { uid, name, revision, createdAt, modifiedAt: this.#now(), pages: exported, unsupported: [], ...archivedFiles(imageIds.map((id) => files.get(id)), pdfIds.map((id) => files.get(id))) };
  }

  /** 讀不到的略過。逾時後其餘的不再等。 */
  async #readFiles(fileIds) {
    const files = new Map();
    try {
      for (const id of fileIds) {
        const file = await within(this.#store.file(id), this.#timeouts.read);
        if (file) files.set(id, file);
      }
    } catch (error) {
      console.warn('圖片讀不到', error);
    }
    return files;
  }

  /**
   * 依序讀取，每一頁是 [筆跡, 圖片]，讀不到的為 null。資料庫沒有回應時不可每一頁都等一次，所以逾時之後其餘的一起讀，
   * 一直沒有任何一頁讀到才放棄。
   */
  async #readPages(pageIds) {
    const contents = pageIds.map(() => null);
    const read = async (i) => { const strokes = await this.strokesOf(pageIds[i]); contents[i] = [strokes, await this.objectsOf(pageIds[i])]; };
    let next = 0;
    try {
      for (; next < pageIds.length; next++) {
        let failure = null;
        await within(read(next).catch((error) => { failure = error; }), this.#timeouts.read);
        if (failure) console.warn('頁面讀不到', failure);
      }
    } catch {
      let waiting = pageIds.length - next;
      let onProgress = () => {};
      const done = () => { waiting--; onProgress(); };
      for (let i = next; i < pageIds.length; i++) read(i).then(done, done);
      while (waiting > 0) {
        const progress = new Promise((resolve) => { onProgress = resolve; });
        try { await within(progress, this.#timeouts.read); } catch { break; }
      }
    }
    return contents;
  }

  #exportedRevision = null;

  /** 使用者存好 exportArchive 的檔案後呼叫。 */
  async markExported() {
    if (this.#exportedRevision === null) return;
    await this.#store.markExported(this.#notebookId, this.#exportedRevision);
  }
}

const pageOf = (change) => change.pageId ?? change.page?.id ?? change.edit.pageId;
/** 更換粗細與顏色的對象。同時選到兩種筆時只改一般的筆，兩者的粗細與顏色差很多，不能共用。 */
function restylable(strokes) {
  const pens = strokes.filter((s) => !isHighlighter(s));
  return pens.length > 0 ? pens : strokes;
}

/** 螢光筆的新顏色包含不透明度，所以換成可以選透明度的筆刷，形狀相同。 */
function restyled(stroke, style) {
  const changed = restyleStroke(style.color !== undefined && isHighlighter(stroke) ? { ...stroke, ...HIGHLIGHTER_PEN } : stroke, style);
  return style.line === undefined ? changed : withLine(changed, style.line);
}

const asPaperChange = ({ pageId, paper, pdf }) => ({ type: 'pagePaper', pageId, paper, ...(pdf && { pdf }) });
const asChange = (edit) => ({ type: 'edit', edit });
const isSamePoint = (a, b) => a !== undefined && b !== undefined && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;

/** startedAt 可能是事件的時間（performance.now）或日期。 */
function elapsedSince(startedAt) {
  const now = startedAt > 1e12 ? Date.now() : performance.now();
  return Math.max(0, now - (startedAt ?? now)) || 0;
}

/** 把一個變更套用到那一頁的筆跡與圖片。 */
function replay(strokes, objects, change) {
  if (change.type === 'edit') {
    const { removed, added, removedObjects = [], addedObjects = [] } = change.edit;
    removed.forEach((s) => strokes.delete(s.id));
    added.forEach((s) => strokes.set(s.id, s));
    removedObjects.forEach((it) => objects.delete(it.id));
    addedObjects.forEach((it) => objects.set(it.id, it));
  } else if (change.type === 'deletePage' || change.type === 'insertPage') {
    strokes.clear();
    objects.clear();
    change.strokes?.forEach((s) => strokes.set(s.id, s));
    change.objects?.forEach((it) => objects.set(it.id, it));
  }
}
