// 上下排列的頁面：顯示、捲動縮放，以及書寫、擦除與圈選的輸入（InkCanvas.kt、InkNotebook.kt、PenInput.kt）。
// 不存檔也不管復原。內部一律使用實體像素，只有對外的 selectionRect 是相對於 host 的 CSS 像素。
import { paperOf, paperRect, pdfAreaOf, samePaper } from '../core/paper.js';
import { DEFAULT_STYLE, HIGHLIGHTER_PEN, isHighlighter, penFor } from '../core/pens.js';
import { PageEraser, prepareErasing } from '../edit/eraser.js';
import { inDrawingOrder, objectAt, objectBounds, objectScaleLimits } from '../edit/objects.js';
import { sizeGripOf } from '../edit/placed-part.js';
import {
  DRAG_SLOP_MM, HANDLE_REACH_MM, MIN_LASSO_MM, LASSO_SPACING_MM, compose, dragSelection, handleAt, lassoSelect, mapPoint, scaleLimits, selectionAngle,
  selectionFrame, strokesBounds,
} from '../edit/selection.js';
import { ImageCache, decodeSource, paintObjects, releasePdfs } from '../engine/images.js';
import { outlineBounds, paintStrokes } from '../engine/paint.js';
import { HoldDetector } from '../recognize/hold.js';
import { FingerGestures, LONG_PRESS_MILLIS, PALM_CONTACT_MM, canErase, flingDistance, flingSpeed } from './gestures.js';
import { NO_TILES, ViewState, centerOf, inflate, intersect, pagePixels, reachesPage, union } from './geometry.js';
import { LiveCanvas } from './live.js';
import { Overlay } from './overlay.js';
import { PageLayers, newCanvas } from './pageLayers.js';
import { PenClock } from './penClock.js';
import { EraseSession, looksSame, withEdit } from './strokes.js';
import { PixelBudget } from './tiles.js';

/** 頁面以外的區域。 */
const DESK_COLOR = '#dadada';
/** 最後一頁下方保留的高度，CSS 像素。 */
const FOOTER = 96;
/** 手指移動超過這個距離才開始捲動，CSS 像素。 */
const TOUCH_SLOP = 8;
/** 慣性最快每毫秒幾個 CSS 像素。 */
const MAX_FLING = 8;
const PAGE_ANIMATION_MILLIS = 280;
/** 每一格最多花多久整理圖塊。筆還在寫字的兩筆之間時，下一筆才不會等。 */
const WORK_MILLIS = 8;
/** 提筆後安靜這麼久，才處理畫面外的部分。 */
const QUIET_MILLIS = 350;
/** 寫滿的頁面要準備好一陣子，途中每隔這麼久先顯示已經好的。 */
const PARTIAL_MILLIS = 250;
/** 少於這個數量時當場算好，結果才會立刻出現。 */
const FEW_STROKES = 60;
/** 離畫面超過這麼多頁就放掉筆跡，需要時再請外部提供。 */
const KEPT_PAGES = 4;
/** 拖動圈選的筆跡時，畫布最大的邊長與總像素。 */
const MAX_PREVIEW_SIDE = 4096;
const MAX_PREVIEW_PIXELS = 4_000_000;
/** 沒有空間時，隔多久再試。 */
const RETRY_MILLIS = 1000;
/** 底圖 PDF 放大超過這麼多倍才另外畫清楚。 */
const SHARP_ENOUGH = 1.1;
/** 畫清楚的部分最多幾個像素，約 32 MB。 */
const MAX_DETAIL_PIXELS = 8_000_000;
const NOWHERE = { left: 0, top: 0, right: 0, bottom: 0 };
/** 診斷保留最近幾筆。 */
const MAX_STATS = 20;
/** 重複的點只往回找這麼多點，至少要涵蓋一次重送的整批。 */
const REPEAT_WINDOW = 64;
/** 文字工具點一下時，筆最多移動幾毫米。 */
const MAX_TEXT_TAP_MM = 2;
/** 打字的那一行離畫布上下緣至少多遠，CSS 像素。 */
const TYPING_MARGIN = 24;
/** 放開之後角度再顯示多久，才來得及點它輸入數字。 */
const ANGLE_LINGER_MILLIS = 3000;
/** 筆壓在螢幕上會一直送出事件。太久沒有消息又有手指碰到，代表漏掉了提筆。 */
const PEN_LOST_MILLIS = 3000;
/** 結束調整元件的那一下在這個時間與距離內時只是點一下，不留下墨點。 */
const MAX_TAP_MILLIS = 400, MAX_TAP_TRAVEL_MM = 0.8;

/** 螢幕上 1 毫米等於幾個 CSS 像素。iPad 是每英寸 132，iPad mini 是 163。 */
const defaultPixelsPerMm = () => (Math.min(screen.width, screen.height) === 744 ? 163 : 132) / 25.4;

class Entry {
  strokes = null;
  /** 圖片，由下往上。 */
  objects = [];
  hiddenObject = null;
  /** 底圖 PDF 看得到的部分另外畫清楚：{ image, area, scale }，area 是頁面單位，scale 是 1 個頁面單位等於幾個像素。 */
  detail = null;
  /** 還沒載入時就寫下的筆跡，載入後併進去。 */
  waiting = [];
  /** 拖動圈選時暫時不畫的編號。 */
  hidden = null;
  isRequested = false;
  layers = null;
  /** 輪廓都算好了。next 是下一筆要檢查的順序。 */
  isPrepared = false;
  next = 0;
  shownAt = 0;
  hasReported = false;
  #shown = null;

  constructor(page) { this.page = page; }

  get id() { return this.page.id; }
  get shown() { return (this.#shown ??= this.hidden ? this.strokes.filter((s) => !this.hidden.has(s.id)) : this.strokes ?? this.waiting); }

  setStrokes(strokes) { this.strokes = strokes; this.#shown = null; }
  setWaiting(strokes) { this.waiting = strokes; this.#shown = null; }
  setHidden(ids) { this.hidden = ids; this.#shown = null; }
  get shownObjects() { return this.hiddenObject === null ? this.objects : this.objects.filter((it) => it.id !== this.hiddenObject); }
}

export class PageView {
  #host; #engine; #callbacks;
  #root; #stage; #live; #overlay;
  #view = new ViewState();
  #entries = [];
  #budget = new PixelBudget();
  #bounds = new WeakMap(); // Stroke → 外框，畫不出來時為 null
  #listeners = new AbortController();
  #observer;
  #gestures;
  /** 還在螢幕上的觸碰，由舊到新。 */
  #touches = new Set();
  /** 壓著的筆上次送來消息的時間，以及最近一次提筆的事件時間。 */
  #penSeen = 0;
  #penUpStamp = -Infinity;
  #isDestroyed = false;

  #pixelsPerMm = defaultPixelsPerMm();
  #ratio = 1;
  /** 畫布左上角在視窗裡的位置，已對齊實體像素。 */
  #origin = { left: 0, top: 0 };
  #offset = { left: 0, top: 0 };

  #tool = 'pen';
  #eraserMode = 'whole';
  #eraserSize = 2;
  #style = DEFAULT_STYLE;
  #isReadOnly = false;
  #canSelect = false;
  #acceptsMouse = new URLSearchParams(location.search).has('mouse');

  /** 筆目前在做什麼：{ kind:'write'|'erase'|'lasso'|'drag'|'none', id, … }。沒有碰到螢幕時為 null。 */
  #pen = null;
  /** 拖動選取框，可能是筆或手指。 */
  #drag = null;
  /** 旋轉途中與之後的一小段時間才顯示角度，點一下旋轉把手也會。 */
  #showsAngle = false;
  #isHolding = false;
  #lastPenUp = -Infinity;
  #eraser;
  #session = new EraseSession();
  /** 擦除改變了但還沒計算形狀的：Entry → { gone: 原本顯示的筆跡, ids }。每格只算一次。 */
  #erased = new Map();
  /** 至少要畫過多長才算停頓，毫米。undefined 時使用預設值。 */
  #holdTravel;
  #stats = [];

  #selection = null; // { pageId, ids:Set, objectId, bounds, isLocked }
  #images;
  /** 正在打字的 { pageId, corner, objectId }，原本的文字框先隱藏。 */
  #typing = null;
  /** 調整中的電路元件，見 app/part-adjuster.js 的 shown。 */
  #part = null;
  #preview = null; // { pageId, similarity, canvas, … }
  /** 拖動已經結束，但新的位置還沒畫好，暫時留著。 */
  #leaving = null;

  #frameRequest = 0;
  #motion = null; // 慣性或捲到某一頁的動畫
  #batchDepth = 0;
  #timers = new Map();
  /** 等待頁面畫好的，見 whenShown。 */
  #waiters = [];
  #lastChange = '';

  constructor(host, engine, callbacks) {
    this.#host = host;
    this.#engine = engine;
    this.#callbacks = callbacks;
    this.#images = new ImageCache((fileId) => callbacks.readFile(fileId), (isSame) => this.#onImage(isSame), this.#isPaused);

    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    const root = this.#root = document.createElement('div');
    Object.assign(root.style, {
      position: 'absolute', inset: 0, overflow: 'hidden', background: DESK_COLOR, touchAction: 'none', userSelect: 'none',
      webkitUserSelect: 'none', webkitTouchCallout: 'none', webkitTapHighlightColor: 'transparent', overscrollBehavior: 'none',
    });
    // 裡面的單位是實體像素，縮小後剛好一比一，位置永遠是整數。
    this.#stage = document.createElement('div');
    Object.assign(this.#stage.style, { position: 'absolute', transformOrigin: '0 0', pointerEvents: 'none' });
    root.append(this.#stage);
    this.#live = new LiveCanvas(root);
    this.#overlay = new Overlay(root);
    host.append(root);

    this.#eraser = new PageEraser({
      mmToScreen: (mm) => this.#view.mmToScreen(mm),
      sweep: (from, to, radius, mode) => this.#sweep(from, to, radius, mode),
      finish: () => this.#finishErasing(),
    });
    this.#layOut();
    this.#listen();
  }

  // ---- 對外的介面 ----

  /** 依顯示順序。已經存在的頁面保留內容，畫面停在目前這一頁的同一個位置。 */
  setPages(pages) {
    this.settle();
    const existing = new Map(this.#entries.map((e) => [e.id, e]));
    const current = this.#entries[this.#view.currentPage];
    const index = current ? pages.findIndex((p) => p.id === current.id) : -1;
    this.#view.changePages(pages.map(paperOf), index < 0 ? null : index);
    this.#entries = pages.map((page) => {
      const entry = existing.get(page.id);
      if (!entry) return new Entry(page);
      existing.delete(page.id);
      const isRestyled = entry.page.style !== page.style;
      if (!samePaper(paperOf(entry.page), paperOf(page))) this.#releaseLayers(entry);
      entry.page = page;
      if (isRestyled) entry.layers?.tiles.invalidate();
      return entry;
    });
    for (const entry of existing.values()) this.#releaseLayers(entry);
    if (this.#selection && !this.#find(this.#selection.pageId)) this.setSelection(null);
    this.#render();
    this.#refreshVisible();
    this.#schedule();
  }

  setStrokes(pageId, strokes, objects = []) {
    const entry = this.#find(pageId);
    if (!entry) return;
    entry.objects = objects;
    // 外部的內容通常已經包含等待期間寫下的，同編號的以外部為準。
    const known = new Set(strokes.map((s) => s.id));
    entry.setStrokes([...strokes, ...entry.waiting.filter((s) => !known.has(s.id))].sort((a, b) => a.id - b.id));
    entry.setWaiting([]);
    entry.isPrepared = false;
    entry.next = 0;
    entry.hasReported = false;
    entry.layers?.tiles.invalidate();
    this.#updateSelection(pageId);
    this.#schedule();
  }

  /** 還沒載入時為 null。 */
  strokesOf(pageId) { return this.#find(pageId)?.strokes ?? null; }

  /** 同一個編號同時在 removed 與 added 代表換掉。畫面上已經是同樣的內容時沒有影響。 */
  applyEdits(edits) {
    for (const { pageId, removed, added, removedObjects = [], addedObjects = [] } of edits) {
      const entry = this.#find(pageId);
      if (!entry) continue;
      if (entry.strokes && removedObjects.length + addedObjects.length) this.#changeObjects(entry, removedObjects, addedObjects);
      const ids = new Set(removed.map((s) => s.id));
      if (entry.strokes) this.#change(entry, withEdit(entry.strokes, ids, added));
      else if (entry.waiting.some((s) => ids.has(s.id))) {
        // 還沒載入就復原了剛寫的一筆。
        const { strokes, changed } = withEdit(entry.waiting, ids, added.filter((s) => ids.has(s.id)));
        entry.setWaiting(strokes);
        for (const s of changed) { const area = this.#measure(s); if (area) entry.layers?.tiles.invalidate(area); }
      }
    }
    this.#refreshVisible();
    this.#schedule();
  }

  setTool(tool) {
    if (tool !== this.#tool) this.settle();
    this.#tool = tool;
    if (tool.startsWith('eraser')) this.#eraserMode = tool === 'eraser-partial' ? 'partial' : 'whole';
  }

  setEraserSize(mm) { this.#eraserSize = mm; }
  setPen(style) { this.#style = style; }
  /** 至少要畫過多長才算停頓，螢幕上的毫米。辨識電路符號時用較短的，省略時恢復預設。 */
  setHoldTravel(mm) { this.#holdTravel = mm ?? undefined; }

  /** canSelect：不能修改時，仍可用圈選工具選取要複製的內容。 */
  setReadOnly(isReadOnly, canSelect = false) {
    if (isReadOnly !== this.#isReadOnly) this.settle();
    this.#isReadOnly = isReadOnly;
    this.#canSelect = canSelect;
  }

  setSelection(selection) {
    const isSame = selection && this.#selection?.pageId === selection.pageId && (selection.objectId ?? null) === this.#selection.objectId && selection.ids.length === this.#selection.ids.size
      && selection.ids.every((id) => this.#selection.ids.has(id));
    if (!isSame) { this.#abandonDrag(); this.#showsAngle = false; }
    const objectId = selection?.objectId ?? null;
    this.#selection = selection && (selection.ids.length || objectId !== null) ? { pageId: selection.pageId, ids: new Set(selection.ids), objectId, bounds: null } : null;
    if (this.#selection) this.#updateSelection(this.#selection.pageId);
    this.#schedule();
  }

  setPart(part) {
    const old = this.#part;
    this.#part = part;
    if ((old?.moving ?? null) !== (part?.moving ?? null)) {
      const entry = this.#find((part ?? old).pageId);
      if (entry) this.#hide(entry, part?.moving ? new Set(part.moving) : null);
      this.#refreshVisible();
    }
    this.#schedule();
  }

  /** 開始或結束打字，回傳左上角的位置，見 #typingAt。 */
  setTyping(typing) {
    const old = this.#typing;
    this.#typing = typing && { pageId: typing.pageId, corner: typing.corner };
    if (!typing) this.#view.covered = 0;
    for (const [it, objectId] of [[old, null], [typing, typing?.objectId ?? null]]) {
      const entry = it && this.#find(it.pageId);
      if (entry && entry.hiddenObject !== objectId) this.#hide(entry, null, objectId);
    }
    this.#refreshVisible();
    this.#schedule();
    return this.#typingAt();
  }

  /** 相對於 host 的 { left, top, scale }，CSS 像素；scale 是 1 個頁面單位的大小。沒有在打字時為 null。 */
  #typingAt() {
    const index = this.#typing ? this.#entries.findIndex((e) => e.id === this.#typing.pageId) : -1;
    if (index < 0 || this.#view.isEmpty) return null;
    const transform = this.#view.shownTransform.ofPage(index), { x, y } = transform.toScreen(this.#typing.corner);
    return { left: x / this.#ratio + this.#offset.left, top: y / this.#ratio + this.#offset.top, scale: transform.scale / this.#ratio };
  }

  /** 捲到看得見這一頁的 top 到 bottom。covered 是下方被螢幕鍵盤蓋住多少 CSS 像素。 */
  reveal(pageId, { top, bottom }, covered) {
    const index = this.#entries.findIndex((e) => e.id === pageId);
    if (index < 0 || this.#view.isEmpty) return;
    this.#stopMotion();
    this.#view.covered = covered * this.#ratio;
    const transform = this.#view.transform.ofPage(index), y = (value) => transform.toScreen({ x: 0, y: value }).y;
    const lowest = this.#view.viewport.height - (covered + TYPING_MARGIN) * this.#ratio, highest = TYPING_MARGIN * this.#ratio;
    const by = y(top) < highest ? highest - y(top) : Math.min(0, Math.max(lowest - y(bottom), highest - y(top)));
    if (by) this.#view.moveBy(0, by);
    this.#schedule();
  }

  /** 由外部取消時，途中的拖動也到此為止。 */
  setPreview(preview) {
    if (!preview) this.#abandonDrag();
    this.#showPreview(preview);
  }

  scrollToPage(pageId, animate = false) {
    const index = this.#entries.findIndex((e) => e.id === pageId);
    if (index < 0) return;
    this.#stopMotion();
    const distance = this.#view.isEmpty ? 0 : this.#view.distanceToPage(index);
    if (animate && Math.abs(distance) > 1 && !this.#view.isLocked && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.#motion = { kind: 'page', index, distance, moved: 0, startedAt: null };
    } else this.#view.showPage(index);
    this.#schedule();
  }

  fitWidth() { this.#stopMotion(); this.#view.fitWidth(); this.#schedule(); }
  setActualSize() { this.#stopMotion(); this.#view.setActualSize(); this.#schedule(); }
  /** 在 100% 與整頁之間切換。 */
  toggleZoom() { this.#stopMotion(); this.#view.toggleZoom(); this.#schedule(); }

  /** 1 是實際尺寸。 */
  get zoom() { return this.#view.zoom; }
  get currentPageId() { return this.#entries[this.#view.currentPage]?.id ?? null; }

  /** 這一頁看得見的範圍，頁面座標。完全看不見時為 null。 */
  visibleArea(pageId) {
    const index = this.#entries.findIndex((e) => e.id === pageId);
    if (index < 0 || this.#view.isEmpty) return null;
    const transform = this.#view.transform.ofPage(index), { width, height } = this.#view.viewport;
    const from = transform.toPage({ x: 0, y: 0 }), to = transform.toPage({ x: width, y: height });
    return intersect(paperRect(paperOf(this.#entries[index].page)), { left: from.x, top: from.y, right: to.x, bottom: to.y });
  }

  /** 目前這一頁在視窗裡的 { left, top, width, height }，CSS 像素。還不知道畫布大小時為 null。 */
  get pageRect() {
    if (this.#view.isEmpty || !this.#entries.length) return null;
    const { currentPage: index, shownTransform } = this.#view, { x, y } = shownTransform.ofPage(index), { width, height } = paperOf(this.#entries[index].page);
    const scale = shownTransform.scale / this.#ratio;
    return { left: x / this.#ratio + this.#origin.left, top: y / this.#ratio + this.#origin.top, width: width * scale, height: height * scale };
  }

  /** 看得到的頁面都載入並畫好時完成。 */
  whenShown() { return new Promise((resolve) => { this.#waiters.push(resolve); this.#schedule(); }); }

  /** 把看得到的圖塊合成一張圖，離開的動畫使用。沒有記憶體時為 null。 */
  picture() {
    const { viewport: { width, height }, visiblePages: { first, last }, shownTransform, renderedScale, isEmpty } = this.#view;
    const canvas = isEmpty ? null : newCanvas(width, height, { alpha: false });
    if (!canvas) return null;
    const ctx = canvas.getContext('2d'), k = shownTransform.scale / renderedScale;
    ctx.fillStyle = DESK_COLOR;
    ctx.fillRect(0, 0, width, height);
    for (let index = first; index <= last; index++) {
      const { x, y } = shownTransform.ofPage(index), page = pagePixels(shownTransform.scale, paperOf(this.#entries[index].page));
      ctx.fillStyle = '#fff';
      ctx.fillRect(x, y, page.right, page.bottom);
      for (const tile of this.#entries[index].layers?.tiles.pictures ?? []) ctx.drawImage(tile.canvas, x + tile.x * k, y + tile.y * k, tile.width * k, tile.height * k);
    }
    Object.assign(canvas.style, { width: '100%', height: '100%' });
    return canvas;
  }

  visibleCenter(pageId) { const area = this.visibleArea(pageId); return area && centerOf(area); }

  /** 視窗座標換成 { pageId, point, scale }，不在頁面上時為 null。scale 是一個頁面單位等於幾個實體像素。 */
  pointAt(clientX, clientY) {
    this.#locate();
    const p = this.#at({ clientX, clientY }), index = this.#view.pageAt(p);
    if (index === null) return null;
    const transform = this.#view.transform.ofPage(index);
    return { pageId: this.#entries[index].id, point: transform.toPage(p), scale: transform.scale };
  }

  /** value 是螢幕上 1 毫米等於幾個 CSS 像素。 */
  setPixelsPerMm(value) {
    if (!(value > 0) || value === this.#pixelsPerMm) return;
    this.settle();
    this.#pixelsPerMm = value;
    this.#layOut();
  }

  /** 結束途中的書寫、擦除與拖動並立刻交出。筆還沒離開螢幕時，之後的移動都不算。 */
  settle() {
    // 停頓辨識途中的那一筆由 onHold 的結果決定去留。
    if (this.#isHolding) return;
    const pen = this.#pen;
    if (pen?.kind === 'write') this.#commitStroke();
    else if (pen?.kind === 'erase') this.#eraser.end();
    else if (pen?.kind === 'lasso') this.#live.clear();
    else if (pen?.kind === 'part') this.#call('onPart', 'up');
    if (this.#drag) this.#endDrag();
    if (this.#pen === pen) this.#pen = null;
    this.#view.isLocked = false;
    // 正要捲到某一頁時直接到達，否則會停在半路。
    if (this.#motion?.kind === 'page') this.#view.showPage(this.#motion.index);
    this.#stopMotion();
  }

  destroy() {
    if (this.#isDestroyed) return;
    this.settle();
    this.#isDestroyed = true;
    this.#listeners.abort();
    this.#observer.disconnect();
    cancelAnimationFrame(this.#frameRequest);
    this.#timers.forEach(clearTimeout);
    this.#showPreview(null);
    this.#dropLeaving();
    this.#entries.forEach((e) => this.#releaseLayers(e));
    this.#images.retain([]);
    releasePdfs();
    this.#live.release();
    this.#root.remove();
  }

  /** 最近幾筆的輸入狀況，由舊到新，用來診斷。沒有座標。 */
  inputStats() {
    const per = (value, count) => (count ? Math.round((value / count) * 100) / 100 : 0);
    return this.#stats.map(({ clock, points, events, coalesced, predicted, repeated, hadTouch }) => ({
      points, millis: Math.round(clock.elapsed), pointsPerSecond: Math.round(per(points * 1000, clock.elapsed)), events,
      coalescedPerEvent: per(coalesced, events), predictedPerEvent: per(predicted, events), fixedTimes: clock.fixes, repeated, hadTouch,
    }));
  }

  /** 最近幾次手指操作，由舊到新，用來診斷。沒有座標。 */
  fingerStats() { return this.#gestures.stats(performance.now()); }

  // ---- 大小與事件 ----

  #listen() {
    const { signal } = this.#listeners, root = this.#root;
    const on = (target, name, action, options) => target.addEventListener(name, (e) => {
      try { action(e); } catch (error) { this.#report(error); }
    }, { signal, ...options });

    this.#gestures = new FingerGestures({
      moveBy: (dx, dy) => {
        const { x, y } = this.#view.transform;
        this.#view.moveBy(dx, dy);
        this.#schedule();
        return Math.hypot(this.#view.transform.x - x, this.#view.transform.y - y);
      },
      zoomBy: (factor, focus) => {
        const { scale } = this.#view.transform;
        this.#view.zoomBy(factor, focus);
        this.#schedule();
        return this.#view.transform.scale / scale;
      },
      settle: () => { this.#view.settle(); this.#schedule(); },
      startFling: (velocity) => { this.#motion = { kind: 'fling', velocity, movedX: 0, movedY: 0, startedAt: null }; this.#schedule(); },
      stopFling: () => this.#stopMotion(),
    }, { touchSlop: TOUCH_SLOP * this.#ratio, maxVelocity: MAX_FLING * this.#ratio, pixelsPerMm: () => this.#view.mmToScreen(1) });

    on(root, 'pointerdown', (e) => this.#onDown(e));
    on(root, 'pointermove', (e) => this.#onMove(e));
    on(root, 'pointerup', (e) => this.#onUp(e, false));
    on(root, 'pointercancel', (e) => this.#onUp(e, true));
    on(root, 'lostpointercapture', (e) => this.#onUp(e, true));
    on(root, 'pointerleave', (e) => { if (e.pointerType === 'pen' && !this.#pen) this.#gestures.onPen(performance.now(), 'away'); });
    on(root, 'wheel', (e) => this.#onWheel(e), { passive: false });
    for (const name of ['touchstart', 'touchend', 'touchcancel']) on(root, name, (e) => this.#dropStale(e.touches));
    // 避免隨手寫、捲動與放大鏡攔走筆畫。
    for (const name of ['touchstart', 'touchmove', 'touchend', 'gesturestart', 'gesturechange', 'contextmenu', 'selectstart', 'dblclick']) {
      on(root, name, (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
    }
    // 之後可能不會再有機會執行，所以立刻交出。
    on(document, 'visibilitychange', () => {
      if (document.hidden) {
        this.settle();
        this.#pen = null;
        this.#touches.clear();
        this.#gestures.clear(performance.now());
        this.#live.clear();
      }
      // 系統可能在背景收走了畫布的內容，而且不一定會通知。
      else this.#repaintAll();
    });
    on(window, 'pagehide', () => this.settle());
    on(window, 'pageshow', (e) => { if (e.persisted) this.#repaintAll(); });
    on(window, 'resize', () => this.#layOut());
    this.#observer = new ResizeObserver(() => { try { this.#layOut(); } catch (error) { this.#report(error); } });
    this.#observer.observe(root);
  }

  /** 只更新畫布在視窗裡的位置。工具列移動時大小不變，也不會有通知。 */
  #locate() {
    const rect = this.#root.getBoundingClientRect(), ratio = devicePixelRatio;
    const snap = (value) => Math.round(value * ratio) / ratio - value;
    this.#offset = { left: snap(rect.left), top: snap(rect.top) };
    this.#origin = { left: rect.left + this.#offset.left, top: rect.top + this.#offset.top };
    return { width: Math.round(rect.width * ratio), height: Math.round(rect.height * ratio), ratio };
  }

  #layOut() {
    const { width, height, ratio } = this.#locate();
    const { left, top } = this.#offset;
    Object.assign(this.#stage.style, { left: `${left}px`, top: `${top}px` });
    if (!width || !height) { this.settle(); return; }
    const before = this.#view.viewport, actualScale = (this.#pixelsPerMm * ratio) / 10;
    const isSame = before.width === width && before.height === height && ratio === this.#ratio;
    // 座標的換算即將改變，所以要先結束途中的動作。畫布一改大小，書寫中的內容也會消失。
    if (!isSame) {
      this.settle();
      this.#gestures?.onResize();
      this.#ratio = ratio;
      this.#stage.style.transform = `scale(${1 / ratio})`;
      this.#live.layOut(width, height, ratio, left, top);
      this.#overlay.layOut(width, height, ratio, left, top);
    }
    this.#view.layOut({ width, height }, actualScale, FOOTER * ratio);
    if (this.#isDestroyed) return;
    // 改變畫布大小會立刻清空，所以同一格就要放好頁面。
    this.#render();
    this.#schedule();
  }

  #at(e) { return { x: (e.clientX - this.#origin.left) * this.#ratio, y: (e.clientY - this.#origin.top) * this.#ratio }; }

  #isPen(e) { return e.pointerType === 'pen' || (this.#acceptsMouse && e.pointerType === 'mouse'); }

  /** 只能看的筆記沒有可以書寫的地方，不是圈選時，筆就和手指一樣用來捲動。 */
  #isFinger(e) { return e.pointerType === 'touch' || (this.#isReadOnly && !(this.#canSelect && this.#tool === 'lasso') && this.#isPen(e)); }

  #onDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const isFinger = this.#isFinger(e);
    if (!isFinger && !this.#isPen(e)) return;
    // 觸碰的預設動作已經擋掉，所以要自己結束名稱等欄位的輸入。
    // 文字工具例外：用手指捲動時仍在打字。
    if (this.#tool !== 'text' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur();
    try { this.#root.setPointerCapture(e.pointerId); } catch { /* 模擬的輸入不能鎖定 */ }
    this.#locate();
    const p = this.#at(e);
    if (isFinger) this.#fingerDown(e, p);
    else this.#penDown(e, p);
  }

  #onMove(e) {
    if (this.#pen && this.#pen.id === e.pointerId) { this.#penSeen = performance.now(); this.#penMove(e); return; }
    if (this.#isFinger(e)) {
      if (this.#drag?.isFinger && this.#drag.id === e.pointerId) { this.#moveDrag(this.#at(e)); return; }
      const p = this.#at(e);
      const now = performance.now();
      this.#checkContact(e, now);
      this.#gestures.move(e.pointerId, p.x, p.y, now, e.timeStamp);
    // Safari 會重送輸入點，提筆之前的不是懸停。
    } else if (e.pointerType === 'pen' && !this.#pen && !e.buttons && e.timeStamp > this.#penUpStamp) this.#gestures.onPen(performance.now(), 'hovering', this.#at(e));
  }

  #onUp(e, isCancelled) {
    this.#touches.delete(e.pointerId);
    if (e.type === 'pointerup' && e.pointerType === 'pen') this.#penUpStamp = e.timeStamp;
    if (this.#pen && this.#pen.id === e.pointerId) { this.#penUp(e, isCancelled); this.#gestures.onPen(performance.now(), 'away'); return; }
    if (this.#drag?.isFinger && this.#drag.id === e.pointerId) {
      if (isCancelled) this.#cancelDrag(); else this.#endDrag();
      return;
    }
    // settle 之後才提筆的，也要解除對手指的限制。
    if (e.pointerType === 'pen' && !this.#isFinger(e) && e.type !== 'lostpointercapture') this.#gestures.onPen(performance.now(), 'away');
    else if (this.#isFinger(e)) this.#gestures.up(e.pointerId, performance.now(), isCancelled, e.timeStamp);
  }

  /** 離開的事件遺失時，那根手指會一直擋住其他手指。touches 是系統說還在螢幕上的，比記得的少時，丟掉最早的。 */
  #dropStale(touches) {
    const count = [...touches].filter((touch) => touch.touchType !== 'stylus').length;
    const stale = [...this.#touches].slice(0, Math.max(0, this.#touches.size - count));
    if (!stale.length) return;
    stale.forEach((id) => this.#touches.delete(id));
    if (this.#drag?.isFinger && stale.includes(this.#drag.id)) this.#cancelDrag();
    this.#gestures.drop(stale, performance.now());
  }

  /** 筆不在附近時，手指再大也能捲動與縮放，只是不算長按。 */
  #checkContact(e, now) {
    const size = Math.max(e.width, e.height) / this.#pixelsPerMm;
    this.#gestures.note(size, now - e.timeStamp);
    if (e.pointerType !== 'touch' || size < PALM_CONTACT_MM) return;
    if (this.#gestures.isPenNearby(now)) this.#gestures.onPalm(e.pointerId); else this.#gestures.spoilPress('large');
  }

  #fingerDown(e, p) {
    const now = performance.now();
    if (e.pointerType === 'touch') this.#touches.add(e.pointerId);
    if (this.#pen && now - this.#penSeen > PEN_LOST_MILLIS) {
      this.settle();
      this.#pen = null;
      this.#gestures.onPen(now, 'away');
    }
    if (this.#pen?.stats) this.#pen.stats.hadTouch = true;
    const drag = this.#drag;
    if (drag?.isFinger) {
      // 已經在拖動，不理會其他手指；還沒移動時改成兩指縮放。
      if (drag.hasMoved) return;
      this.#drag = null;
      this.#gestures.down(drag.id, drag.start.x, drag.start.y, now, e.timeStamp);
    } else if (!this.#pen && !this.#gestures.fingerCount && this.#gestures.isHandAway(now)
      && this.#tool === 'lasso' && this.#startDrag(e.pointerId, p, true)) { this.#gestures.noteDrag(now); return; }
    // 按住來停下捲動的不算長按。
    const cannotPress = this.#motion ? 'motion' : this.#isReadOnly || this.#part || this.#typing ? 'busy' : null;
    this.#gestures.down(e.pointerId, p.x, p.y, now, e.timeStamp);
    this.#checkContact(e, now);
    if (cannotPress) { this.#gestures.notePress(cannotPress); return; }
    const press = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    // 忙碌時移動的消息會晚到，等下一格再判斷，才不會把捲動當成長按。
    this.#later('press', LONG_PRESS_MILLIS, () => requestAnimationFrame(() => {
      // 畫面給的時間可能早於計時器，不可拿來比較。
      const now = performance.now();
      if (this.#isDestroyed || this.#part || this.#typing || !this.#gestures.isLongPress(now)) { this.#gestures.notePress('spoiled'); return; }
      // 交給外部之後，這根手指不再捲動。
      if (this.#call('onLongPress', press) === true) this.#gestures.takePress(press.pointerId, now);
      else this.#gestures.notePress('refused');
    }));
  }

  #onWheel(e) {
    e.preventDefault();
    if (this.#view.isLocked) return;
    this.#stopMotion();
    const step = e.deltaMode === 1 ? 16 : 1;
    if (e.ctrlKey) {
      this.#locate();
      this.#view.zoomBy(Math.exp(-e.deltaY * step * 0.01), this.#at(e));
    } else this.#view.moveBy(-e.deltaX * step * this.#ratio, -e.deltaY * step * this.#ratio);
    this.#later('wheel', 150, () => { if (!this.#gestures.isMoving) this.#view.settle(); });
    this.#schedule();
  }

  // ---- 筆 ----

  #penDown(e, p) {
    if (this.#pen) this.settle(); // 上一筆的提起遺失了
    if (this.#drag) this.#cancelDrag();
    this.#penSeen = performance.now();
    this.#gestures.onPen(this.#penSeen, 'touching');
    this.#clearTimer('wheel');
    this.#view.settle();
    this.#render();
    this.#live.clear();
    const id = e.pointerId;
    // 不能書寫的地方也要記住，這一筆之後的移動才不會被當成懸停。
    this.#pen = { kind: 'none', id };
    let isEnding = false;
    if (this.#part && !canErase('pen', e.buttons, false)) {
      const transform = this.#view.transform.ofPage(this.#entries.findIndex((it) => it.id === this.#part.pageId));
      if (this.#call('onPart', 'down', transform.toPage(p), this.#view.mmToScreen(1) / transform.scale)) {
        this.#pen = { kind: 'part', id, transform };
        this.#view.isLocked = true;
        return;
      }
      isEnding = true;
    }
    if (this.#tool === 'text' && !canErase('pen', e.buttons, false)) {
      // 點別處來結束元件的調整時，不可同時開始打字。
      if (!isEnding) this.#pen = { kind: 'text', id, start: p };
      return;
    }
    // 用滑鼠檢查時也當成筆。
    if (!this.#isReadOnly && canErase('pen', e.buttons, this.#tool.startsWith('eraser'))) {
      this.#pen = { kind: 'erase', id };
      this.#view.isLocked = true;
      this.#eraser.start(p, this.#eraserMode, this.#eraserSize);
      // 剛縮放或捲動過時還有沒畫好的地方，先補筆尖附近的，才看得到擦除的結果。
      this.#fillVisible(this.#timeLimit());
      this.#schedule();
    } else if (this.#tool === 'lasso') this.#startSelecting(id, p);
    else this.#startWriting(e, p, isEnding ? { at: performance.now(), start: p, travel: 0 } : null);
  }

  #penMove(e) {
    const pen = this.#pen;
    if (pen.kind === 'none') return;
    // Safari 的密集輸入點編號有誤，所以只看外層事件的編號。
    const list = e.getCoalescedEvents?.() ?? [];
    const all = list.length ? list : [e], events = this.#withoutRepeats(pen, all);
    if (pen.tap) for (const event of all) this.#trackTap(pen.tap, event);
    if (pen.kind === 'write') {
      const predicted = e.getPredictedEvents?.() ?? [];
      pen.stats.events++;
      pen.stats.coalesced += all.length;
      pen.stats.predicted += predicted.length;
      pen.stats.repeated += all.length - events.length;
      if (!events.length) return;
      this.#extend(events.map(this.#sample), predicted.map(this.#sample));
      return;
    }
    for (const event of events) {
      const p = this.#at(event);
      if (pen.kind === 'erase') this.#eraser.moveTo(p);
      else if (pen.kind === 'drag') this.#moveDrag(p);
      else if (pen.kind === 'text') { if (Math.hypot(p.x - pen.start.x, p.y - pen.start.y) > this.#view.mmToScreen(MAX_TEXT_TAP_MM)) pen.start = { x: Infinity, y: 0 }; }
      else if (pen.kind === 'part') this.#call('onPart', 'move', pen.transform.toPage(p));
      else this.#moveLasso(p);
    }
    if (pen.kind === 'lasso') this.#live.drawLasso(pen.path, pen.bounds);
    this.#schedule();
  }

  /** iPadOS 26.5 的 Safari 疑似會把同一批點再送一次。時間與位置都相同才略過，時間停住但仍在移動的要保留。 */
  #withoutRepeats(pen, events) {
    const seen = pen.seen ??= [];
    const fresh = events.filter((e) => {
      if (seen.some((s) => s.t === e.timeStamp && s.x === e.clientX && s.y === e.clientY)) return false;
      seen.push({ t: e.timeStamp, x: e.clientX, y: e.clientY });
      return true;
    });
    seen.splice(0, seen.length - REPEAT_WINDOW);
    return fresh;
  }

  #trackTap(tap, e) { const { x, y } = this.#at(e); tap.travel = Math.max(tap.travel, Math.hypot(x - tap.start.x, y - tap.start.y)); }

  /** 被系統中斷時，已經寫的部分仍要交出。 */
  #penUp(e, isCancelled) {
    const pen = this.#pen;
    if (pen.tap && !isCancelled) {
      this.#trackTap(pen.tap, e);
      if (performance.now() - pen.tap.at <= MAX_TAP_MILLIS && pen.tap.travel <= this.#view.mmToScreen(MAX_TAP_TRAVEL_MM)) {
        clearTimeout(pen.holdTimer);
        pen.live.cancel();
        this.#pen = null;
        this.#view.isLocked = false;
        this.#live.clear();
        this.#schedule();
        return;
      }
    }
    // 最後一次移動可能併進提筆的事件。這時筆壓是 0，沿用前一點的。
    // 書寫中的畫布不必再畫，交出時會換成完成的樣子。
    if (!isCancelled && pen.kind === 'write') {
      const end = [{ ...this.#sample(e), p: NaN }];
      pen.clock.stamp(end, [], performance.now());
      try { pen.live.extend(end); } catch (error) { this.#report(error); }
    }
    this.#lastPenUp = performance.now();
    if (pen.kind === 'lasso') {
      this.#pen = null;
      this.#view.isLocked = false;
      this.#live.clear();
      if (!isCancelled) this.#finishLasso(pen.path);
    } else if (pen.kind === 'text') {
      this.#pen = null;
      const index = isCancelled || pen.start.x === Infinity ? null : this.#view.pageAt(pen.start);
      if (index !== null) this.#call('onTextTap', this.#entries[index].id, this.#view.transform.ofPage(index).toPage(pen.start));
    } else if (pen.kind === 'drag' && isCancelled) {
      this.#cancelDrag();
      this.#pen = null;
      this.#view.isLocked = false;
    } else this.settle();
    this.#schedule();
  }

  // ---- 書寫 ----

  #sample = (e) => {
    const { x, y } = this.#pen.transform.toPage(this.#at(e));
    return {
      x, y, t: e.timeStamp, p: e.pressure,
      tilt: e.altitudeAngle === undefined ? undefined : Math.PI / 2 - e.altitudeAngle, orientation: e.azimuthAngle,
    };
  };

  /** tap 是這一筆同時結束了元件的調整，見 #penUp。 */
  #startWriting(e, p, tap) {
    const index = this.#view.pageAt(p), entry = index === null ? null : this.#entries[index];
    if (!entry) return;
    const version = this.#tool === 'highlighter' ? HIGHLIGHTER_PEN : penFor(this.#style.line);
    const style = this.#style, live = this.#engine.startLive({ ...version, ...style });
    const { widthMicrometers, color, pressurePercent } = style, perMm = this.#view.mmToScreen(1), now = performance.now();
    const transform = this.#view.transform.ofPage(index);
    this.#pen = { kind: 'write', id: e.pointerId, entry, live, version, transform, hasFailed: false, style: { widthMicrometers, color, pressurePercent }, holdTimer: 0, tap };
    const down = this.#sample(e), clock = new PenClock(down, now);
    Object.assign(this.#pen, {
      clock,
      // 一個依照輸入點的時間，一個依照實際收到的時間，兩個都停住才算。
      hold: new HoldDetector(p.x / perMm, p.y / perMm, down.t, this.#holdTravel),
      received: new HoldDetector(p.x / perMm, p.y / perMm, now, this.#holdTravel),
      stats: { clock, points: 1, events: 0, coalesced: 0, predicted: 0, repeated: 0, hadTouch: this.#gestures.fingerCount > 0 },
    });
    this.#stats = [...this.#stats, this.#pen.stats].slice(-MAX_STATS);
    this.#view.isLocked = true;
    this.#live.start(color, transform, entry.page);
    this.#draw([down], []);
  }

  #extend(samples, predicted) {
    const pen = this.#pen, perMm = this.#view.mmToScreen(1), now = performance.now();
    pen.clock.stamp(samples, predicted, now);
    pen.stats.points += samples.length;
    this.#draw(samples, predicted);
    for (const s of samples) {
      const p = pen.transform.toScreen(s), x = p.x / perMm, y = p.y / perMm;
      pen.hold.moveTo(x, y, s.t);
      pen.received.moveTo(x, y, now);
    }
    this.#watchHold(pen);
  }

  #draw(samples, predicted) {
    const pen = this.#pen;
    try {
      this.#live.draw(pen.live.extend(samples, predicted));
    } catch (error) {
      // 輸入點已經記下，提筆時仍會存檔，所以繼續收。
      if (!pen.hasFailed) this.#report(error);
      pen.hasFailed = true;
    }
  }

  /** 若沒有再移動，實際上什麼時候算停住。還沒畫夠長，或已經停頓過時為 null。 */
  #holdsAt({ hold, received, clock }) {
    return hold.holdsAt === null || received.holdsAt === null ? null : Math.max(clock.toActual(hold.holdsAt), received.holdsAt);
  }

  #watchHold(pen) {
    const at = this.#holdsAt(pen);
    if (at === null || pen.holdTimer) return;
    // 移動的事件在每一格畫面之前才送來。畫面卡住時計時器會先到，等下一格再問，才不會把還沒收到的移動當成停住。
    pen.holdTimer = setTimeout(() => requestAnimationFrame(() => {
      pen.holdTimer = 0;
      if (this.#pen !== pen) return;
      const now = performance.now();
      if (now >= this.#holdsAt(pen) && pen.hold.checkAt(pen.clock.toOutput(now)) && pen.received.checkAt(now)) this.#hold(pen);
      else this.#watchHold(pen);
    }), Math.max(1, at - performance.now()));
  }

  /** 外部可能立刻換上圖形，這時收回途中的筆跡，同一筆之後的移動都不算。 */
  #hold(pen) {
    const { x, y, t, pressure, tilt, orientation } = pen.live.raw();
    const points = Array.from(x, (value, i) => ({
      x: value, y: y[i], t: t[i], p: pressure[i], ...(tilt && { tilt: tilt[i] }), ...(orientation && { orientation: orientation[i] }),
    }));
    let isReplaced = false;
    this.#isHolding = true;
    try {
      isReplaced = this.#callbacks.onHold?.(pen.entry.id, { points, startedAt: pen.clock.startedAt }) === true;
    } catch (error) {
      this.#report(error);
    } finally {
      this.#isHolding = false;
    }
    if (isReplaced) {
      pen.live.cancel();
      this.#pen = { kind: 'none', id: pen.id };
      this.#view.isLocked = false;
      this.#refreshVisible();
      this.#live.clearSoon();
    }
    this.#schedule();
  }

  #commitStroke() {
    const { entry, live, version, style, holdTimer } = this.#pen;
    clearTimeout(holdTimer);
    this.#pen = null;
    this.#view.isLocked = false;
    this.#lastPenUp = performance.now();
    let stroke = null, outlines = null;
    try {
      const { inputs, ...shape } = live.finish();
      outlines = shape.outlines;
      stroke = this.#callbacks.onStroke(entry.id, { ...version, inputs, createdAt: Date.now(), erasures: null, radians: 0, ...style });
    } catch (error) {
      live.cancel();
      this.#report(error);
    }
    if (stroke) {
      // 先畫進圖塊，再把書寫中的畫布換成完成的樣子（沒有預測的末端），最後才清掉。
      if (entry.strokes) this.#change(entry, withEdit(entry.strokes, new Set(), [stroke]));
      else {
        this.#measure(stroke);
        entry.setWaiting(withEdit(entry.waiting, new Set(), [stroke]).strokes);
        entry.layers?.tiles.append(stroke, this.#visibleTiles(entry), false);
      }
      // 半透明的疊在一起會閃一下深色，所以立刻清掉。
      if (isHighlighter(version)) this.#live.clear();
      else {
        if (outlines) this.#live.draw(outlines);
        this.#live.clearSoon();
      }
    } else this.#live.clear();
    this.#refreshVisible();
    this.#schedule();
  }

  // ---- 擦除 ----

  /** 一次可能劃過好幾頁，座標是像素。 */
  #sweep(from, to, radius, mode) {
    this.#entries.forEach((entry, index) => {
      if (!entry.strokes?.length) return;
      const transform = this.#view.transform.ofPage(index), r = radius / transform.scale;
      const start = transform.toPage(from), end = transform.toPage(to);
      // 超出頁面的部分看不到，在頁面以外碰到時不可擦除。
      if (!reachesPage(start, end, r, paperOf(entry.page))) return;
      const change = this.#session.erase(entry.id, entry.strokes, start, end, r, mode);
      if (!change) return;
      // 判斷要逐點進行，形狀等到要畫的時候再算。
      let erased = this.#erased.get(entry);
      if (!erased) this.#erased.set(entry, erased = { gone: [], ids: new Set() });
      for (const s of change.changed) {
        erased.ids.add(s.id);
        if (this.#bounds.has(s)) erased.gone.push(s); // 途中的樣子沒有顯示過，不必重畫
      }
      entry.setStrokes(change.strokes);
    });
    this.#schedule(); // 同一格收到再多點，也只重畫一次
  }

  /** 算好擦除後的形狀並標出要重畫的地方。畫圖塊之前一定要先呼叫，否則擦過的筆跡會整筆消失。 */
  #flushErased() {
    for (const [entry, { gone, ids }] of this.#erased) {
      const areas = [...gone, ...(entry.strokes ?? []).filter((s) => ids.has(s.id))].map((s) => this.#measure(s));
      for (const area of areas) if (area) entry.layers?.tiles.invalidate(area);
      this.#updateSelection(entry.id);
    }
    this.#erased.clear();
  }

  #finishErasing() {
    this.#refreshVisible();
    const edits = this.#session.finish();
    if (edits.length) this.#call('onErase', edits);
  }

  // ---- 圈選 ----

  #startSelecting(id, p) {
    if (this.#startDrag(id, p, false)) {
      this.#pen = { kind: 'drag', id };
      this.#view.isLocked = true;
      return;
    }
    if (this.#selection) {
      const { pageId } = this.#selection;
      this.setSelection(null);
      this.#call('onLasso', pageId, []);
    }
    this.#pen = { kind: 'lasso', id, path: [p], bounds: { left: p.x, top: p.y, right: p.x, bottom: p.y } };
    this.#view.isLocked = true;
  }

  #moveLasso(p) {
    const { path, bounds } = this.#pen, last = path.at(-1);
    if (Math.hypot(p.x - last.x, p.y - last.y) < this.#view.mmToScreen(LASSO_SPACING_MM)) return;
    path.push(p);
    this.#pen.bounds = union(bounds, { left: p.x, top: p.y, right: p.x, bottom: p.y });
  }

  /** 選取只在同一頁，圈到好幾頁時取最多的那一頁。 */
  #finishLasso(path) {
    const reach = this.#view.mmToScreen(MIN_LASSO_MM), [start] = path;
    if (path.every((p) => Math.hypot(p.x - start.x, p.y - start.y) < reach) && this.#selectObjectAt(start)) return;
    let best = { pageId: this.currentPageId, ids: [] };
    this.#entries.forEach((entry, index) => {
      if (!entry.strokes?.length) return;
      const transform = this.#view.transform.ofPage(index), loop = path.map((p) => transform.toPage(p));
      if (!loop.some((p) => reachesPage(p, p, 1, paperOf(entry.page)))) return;
      // 看不見的（資料損毀或不認得筆刷）選了也不知道是什麼。
      const visible = entry.strokes.filter((s) => this.#measure(s));
      const ids = lassoSelect(visible, loop, this.zoom, paperOf(entry.page));
      if (ids.length > best.ids.length) best = { pageId: entry.id, ids };
    });
    this.setSelection(best);
    this.#call('onLasso', best.pageId, best.ids);
  }

  /** 點一下選圖片。沒有點到時為 false，選取不變。 */
  #selectObjectAt(p) {
    const index = this.#view.pageAt(p), entry = index === null ? null : this.#entries[index];
    const object = entry && objectAt(entry.objects, this.#view.transform.ofPage(index).toPage(p));
    if (!object) return false;
    this.setSelection({ pageId: entry.id, ids: [], objectId: object.id });
    this.#call('onLasso', entry.id, [], object.id);
    return true;
  }

  #selectedObject() {
    const { pageId, objectId } = this.#selection ?? {};
    return this.#find(pageId)?.objects.find((it) => it.id === objectId) ?? null;
  }

  #selectedStrokes() {
    const { pageId, ids } = this.#selection ?? {};
    return (this.#find(pageId)?.strokes ?? []).filter((s) => ids.has(s.id));
  }

  #updateSelection(pageId) {
    if (this.#selection?.pageId !== pageId) return;
    const object = this.#selectedObject();
    this.#selection.isLocked = object ? Boolean(object.isLocked) : this.#selectedStrokes().some((s) => s.isLocked);
    if (object) { this.#selection.bounds = objectBounds(object); return; }
    const strokes = this.#selectedStrokes();
    try { this.#selection.bounds = strokes.length ? strokesBounds(strokes) : null; } catch { this.#selection.bounds = null; }
  }

  /** 選取的可以拖動、縮放與旋轉。鎖定的與只能看的都不行。 */
  get #canDrag() { return !this.#isReadOnly && !this.#selection?.isLocked; }

  /** { frame, transform }，沒有選取時為 null。 */
  #frame() {
    const { bounds, pageId } = this.#selection ?? {};
    const index = bounds ? this.#entries.findIndex((e) => e.id === pageId) : -1;
    if (index < 0 || this.#view.isEmpty) return null;
    const transform = this.#view.transform.ofPage(index);
    return { transform, frame: selectionFrame(transform.rectToScreen(bounds), this.#view.mmToScreen(1), this.#view.viewport) };
  }

  /** 沒有抓住選取框時為 false。 */
  #startDrag(id, start, isFinger) {
    if (!this.#canDrag) return false;
    const found = this.#frame(), handle = found && handleAt(found.frame, start);
    if (!handle) return false;
    const strokes = this.#selectedStrokes(), object = this.#selectedObject(), { bounds, pageId } = this.#selection;
    const size = { width: bounds.right - bounds.left, height: bounds.bottom - bounds.top };
    this.#drag = {
      ...found, id, isFinger, start, handle, pageId, hasMoved: false, similarity: null,
      kind: handle === 'move' || handle === 'rotate' ? handle : 'scale',
      scales: object ? objectScaleLimits(object) : scaleLimits(strokes.map((s) => s.widthMicrometers), size, paperOf(this.#find(pageId).page)),
      turned: object ? object.radians : selectionAngle(strokes),
    };
    return true;
  }

  #moveDrag(p) {
    const drag = this.#drag;
    if (!drag) return;
    const isFirst = !drag.hasMoved;
    if (isFirst && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < this.#view.mmToScreen(DRAG_SLOP_MM)) return;
    drag.hasMoved = true;
    if (isFirst && drag.kind === 'rotate') { this.#clearTimer('angle'); this.#showsAngle = true; }
    const onScreen = dragSelection(drag.frame, drag.handle, drag.start, p, drag.scales, drag.turned);
    const { scale, x, y } = drag.transform;
    // 由頁面換成像素、變換、再換回頁面。倍率與角度不受影響，直接沿用才沒有誤差。
    const toScreen = { scale, radians: 0, dx: x, dy: y }, toPage = { scale: 1 / scale, radians: 0, dx: -x / scale, dy: -y / scale };
    drag.similarity = { ...compose(compose(toScreen, onScreen), toPage), scale: onScreen.scale, radians: onScreen.radians };
    this.#showPreview({ pageId: drag.pageId, similarity: drag.similarity });
    const phases = isFirst ? ['start', 'move'] : ['move'];
    for (const phase of phases) this.#call('onSelectionDrag', phase, drag.pageId, { kind: drag.kind, similarity: drag.similarity });
    this.#schedule();
  }

  #endDrag() {
    const drag = this.#drag;
    this.#drag = null;
    if (!drag.hasMoved) {
      // 只是點一下時，改選疊在上面的另一張。
      if (drag.handle === 'move' && this.#selection?.objectId != null) this.#selectObjectAt(drag.start);
      if (drag.handle === 'rotate') this.#lingerAngle();
      return;
    }
    // 外部會先放到新的位置，再收掉預覽，全部完成才重畫。
    this.#batch(() => {
      this.#call('onSelectionDrag', 'end', drag.pageId, { kind: drag.kind, similarity: drag.similarity });
      this.#showPreview(null);
    });
    if (drag.kind === 'rotate') this.#lingerAngle();
  }

  #lingerAngle() {
    this.#showsAngle = true;
    this.#later('angle', ANGLE_LINGER_MILLIS, () => { this.#showsAngle = false; });
    this.#schedule();
  }

  #cancelDrag() {
    const drag = this.#drag;
    this.#drag = null;
    this.#showsAngle = false;
    if (!drag?.hasMoved) return;
    this.#showPreview(null);
    this.#call('onSelectionDrag', 'cancel', drag.pageId, { kind: drag.kind, similarity: drag.similarity });
  }

  /** 外部已經取消，不必再通知。 */
  #abandonDrag() {
    if (this.#pen?.kind === 'drag') {
      this.#pen = { kind: 'none', id: this.#pen.id };
      this.#view.isLocked = false;
    }
    this.#drag = null;
    this.#showsAngle = false;
  }

  /** 選取的筆跡畫在自己的畫布上，拖動時只移動畫布。 */
  #showPreview(preview) {
    const old = this.#preview;
    if (preview && old?.pageId === preview.pageId) {
      old.similarity = preview.similarity;
      this.#schedule();
      return;
    }
    if (old) {
      this.#preview = null;
      this.#hide(old.entry, null);
      // 新的位置還沒準備好時先留著，筆跡才不會消失一下。
      if (old.canvas) {
        this.#dropLeaving();
        this.#leaving = old;
        if (old.entry.isPrepared && !this.#isDestroyed && !this.#batchDepth) this.#dropLeaving();
      }
    }
    if (preview && this.#selection?.pageId === preview.pageId && this.#selection.bounds) {
      const entry = this.#find(preview.pageId);
      const next = { ...preview, entry, canvas: null };
      this.#paintPreview(next);
      // 沒有空間時仍顯示原本的筆跡，只移動外框。
      if (next.canvas) this.#hide(entry, this.#selection.ids, this.#selection.objectId);
      this.#preview = next;
    }
    this.#refreshVisible();
    this.#render();
    this.#schedule();
  }

  #paintPreview(preview) {
    const { bounds } = this.#selection, strokes = this.#selectedStrokes();
    const width = bounds.right - bounds.left, height = bounds.bottom - bounds.top;
    const scale = Math.min(this.#view.renderedScale, MAX_PREVIEW_SIDE / width, MAX_PREVIEW_SIDE / height, Math.sqrt(MAX_PREVIEW_PIXELS / (width * height)));
    // 對齊像素，開始拖動時才不會變模糊。
    const left = Math.floor(bounds.left * scale) - 2, top = Math.floor(bounds.top * scale) - 2;
    const canvas = this.#createCanvas(Math.ceil(bounds.right * scale) + 2 - left, Math.ceil(bounds.bottom * scale) + 2 - top, true, undefined);
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(scale, 0, 0, scale, -left, -top);
    const object = this.#selectedObject();
    if (object) paintObjects(ctx, [object], this.#images.get);
    paintStrokes(ctx, strokes, this.#engine);
    Object.assign(canvas.style, { transformOrigin: '0 0', zIndex: 1, willChange: 'transform' });
    this.#stage.append(canvas);
    Object.assign(preview, { canvas, scale, left, top });
  }

  #dropLeaving() {
    if (!this.#leaving) return;
    this.#releaseCanvas(this.#leaving.canvas);
    this.#leaving = null;
  }

  #hide(entry, ids, objectId = null) {
    const strokesArea = entry.strokes?.filter((s) => (ids ?? entry.hidden)?.has(s.id)).reduce((all, s) => union(all, this.#measure(s)), null) ?? null;
    const object = entry.objects.find((it) => it.id === (objectId ?? entry.hiddenObject));
    const area = object ? union(strokesArea, objectBounds(object)) : strokesArea;
    entry.setHidden(ids);
    entry.hiddenObject = objectId;
    if (area) entry.layers?.tiles.invalidate(area);
  }

  // ---- 筆跡的改變 ----

  #find(pageId) { return this.#entries.find((e) => e.id === pageId); }

  /** 外框由輪廓取得，所以第一次會計算輪廓。 */
  #measure(stroke) {
    let bounds = this.#bounds.get(stroke);
    if (bounds === undefined) this.#bounds.set(stroke, bounds = outlineBounds(this.#engine.outlines(stroke) ?? []));
    return bounds;
  }

  #changeObjects(entry, removed, added) {
    const ids = new Set([...removed, ...added].map((it) => it.id));
    const gone = entry.objects.filter((it) => ids.has(it.id));
    entry.objects = inDrawingOrder([...entry.objects.filter((it) => !ids.has(it.id)), ...added]);
    const before = new Map(gone.map((it) => [it.id, it]));
    const relocked = new Set(added.filter((it) => before.has(it.id) && looksSame(before.get(it.id), it)).map((it) => it.id));
    for (const it of [...gone, ...added]) if (!relocked.has(it.id)) entry.layers?.tiles.invalidate(objectBounds(it));
    this.#updateSelection(entry.id);
  }

  /** 解碼好了，重畫用到它的地方。 */
  #onImage(isSame) {
    if (this.#isDestroyed) return;
    for (const { page, objects, layers } of this.#entries) {
      if (isSame(page.pdf)) layers?.tiles.invalidate();
      for (const it of objects) if (isSame(it)) layers?.tiles.invalidate(objectBounds(it));
    }
    this.#schedule();
  }

  /** 換上 withEdit 的結果，並標出要重畫的地方。 */
  #change(entry, { strokes, changed, isAppended }) {
    if (!changed.length) return;
    entry.setStrokes(strokes);
    // 只有鎖定不同的沿用原本的外框，也不重畫，選很多筆時才不會閃爍。
    const latest = new Map(changed.map((s) => [s.id, s])), relocked = new Set();
    for (const old of changed) {
      const next = latest.get(old.id);
      if (next === old || !this.#bounds.has(old) || !looksSame(old, next)) continue;
      this.#bounds.set(next, this.#bounds.get(old));
      relocked.add(old.id);
    }
    changed = changed.filter((s) => !relocked.has(s.id));
    const tiles = entry.layers?.tiles;
    const unknown = changed.filter((s) => !this.#bounds.has(s));
    if (unknown.length > FEW_STROKES) entry.isPrepared = false;
    else unknown.forEach((s) => this.#measure(s));
    if (!entry.isPrepared) entry.next = 0;
    if (isAppended && changed.length <= FEW_STROKES) {
      const visible = this.#visibleTiles(entry);
      for (const stroke of changed) if (!entry.hidden?.has(stroke.id)) tiles?.append(stroke, visible, entry.isPrepared);
    } else {
      // 相隔很遠的分開標示，才不會連中間也重畫。
      for (const stroke of changed) { const area = this.#bounds.get(stroke); if (area) tiles?.invalidate(area); }
    }
    this.#updateSelection(entry.id);
  }

  #visibleTiles(entry) { return this.#view.visibleTiles(this.#entries.indexOf(entry)); }

  /** 筆跡改變後立刻重畫看得到的部分。書寫中不做，等提筆。 */
  #refreshVisible() {
    if (this.#batchDepth || (this.#pen?.kind === 'write' && !this.#isHolding) || this.#view.isEmpty) return;
    this.#flushErased();
    const { first, last } = this.#view.visiblePages;
    for (let i = first; i <= last; i++) this.#entries[i]?.layers?.tiles.refresh(this.#view.visibleTiles(i));
  }

  #batch(action) {
    this.#batchDepth++;
    try { action(); } finally { this.#batchDepth--; }
    this.#refreshVisible();
    if (this.#leaving?.entry.isPrepared) this.#dropLeaving();
    this.#schedule();
  }

  #repaintAll() {
    this.#live.reset();
    for (const entry of this.#entries) entry.layers?.tiles.invalidate();
    this.#schedule();
  }

  // ---- 每一格 ----

  #schedule() {
    if (!this.#frameRequest && !this.#isDestroyed) this.#frameRequest = requestAnimationFrame(this.#onFrame);
  }

  #later(name, delay, action) {
    this.#clearTimer(name);
    this.#timers.set(name, setTimeout(() => { this.#timers.delete(name); action(); this.#schedule(); }, delay));
  }

  #clearTimer(name) { clearTimeout(this.#timers.get(name)); this.#timers.delete(name); }

  #onFrame = (now) => {
    this.#frameRequest = 0;
    try {
      let isBusy = this.#live.nextFrame();
      isBusy = this.#stepMotion(now) || isBusy;
      this.#render();
      isBusy = this.#work() || isBusy;
      this.#emitChange();
      if (isBusy) this.#schedule();
    } catch (error) {
      this.#report(error);
    }
  };

  #stepMotion(now) {
    const motion = this.#motion;
    if (!motion) return false;
    motion.startedAt ??= now;
    const elapsed = Math.max(0, now - motion.startedAt);
    if (motion.kind === 'page') {
      const t = Math.min(1, elapsed / PAGE_ANIMATION_MILLIS), moved = motion.distance * (1 - (1 - t) ** 3);
      this.#view.moveBy(0, moved - motion.moved);
      motion.moved = moved;
      if (t < 1) return true;
      this.#motion = null;
      this.#view.showPage(motion.index);
      return false;
    }
    const { x, y } = motion.velocity, before = this.#view.transform;
    const movedX = flingDistance(x, elapsed), movedY = flingDistance(y, elapsed);
    this.#view.moveBy(movedX - motion.movedX, movedY - motion.movedY);
    Object.assign(motion, { movedX, movedY });
    const isAtEdge = elapsed > 50 && this.#view.transform.equals(before);
    if (!isAtEdge && Math.hypot(flingSpeed(x, elapsed), flingSpeed(y, elapsed)) > 0.02 * this.#ratio) return true;
    this.#stopMotion();
    return false;
  }

  /** 停在整數像素上，接著可能馬上下筆。 */
  #stopMotion() {
    if (!this.#motion) return;
    this.#motion = null;
    this.#view.settle();
    this.#schedule();
  }

  /** 看得到的頁面，以及上下各一頁。 */
  #nearPages() {
    const { first, last } = this.#view.visiblePages;
    if (this.#view.isEmpty || !this.#entries.length) return [];
    // 只看得到間隔時，以最近的一頁為準。
    const from = first <= last ? first : this.#view.currentPage, to = first <= last ? last : from;
    return this.#entries.slice(Math.max(0, from - 1), to + 2);
  }

  /** 把頁面、預覽與選取框放到目前的位置。不重畫筆跡。 */
  #render() {
    if (this.#view.isEmpty || this.#isDestroyed) return;
    const { renderedScale, shownTransform, viewport } = this.#view, near = new Set(this.#nearPages());
    const isWriting = this.#pen?.kind === 'write', current = this.#view.currentPage;
    this.#entries.forEach((entry, index) => {
      if (!near.has(entry)) {
        this.#releaseLayers(entry);
        if (this.#leaving?.entry === entry) this.#dropLeaving();
        const isKept = Math.abs(index - current) <= KEPT_PAGES || entry.id === this.#selection?.pageId;
        if (!isKept && entry.strokes && !this.#pen) { entry.setStrokes(null); entry.objects = []; entry.isPrepared = false; entry.isRequested = false; }
        return;
      }
      const isNew = !entry.layers;
      entry.layers ??= new PageLayers(this.#stage, entry, this.#pool, this.#engine, renderedScale);
      entry.layers.place(shownTransform.ofPage(index), renderedScale);
      if (isNew && !entry.strokes) for (const s of entry.waiting) entry.layers.tiles.append(s, this.#view.visibleTiles(index), false);
      if (!isWriting && shownTransform.scale === renderedScale) entry.layers.tiles.retain(this.#view.visibleTiles(index, viewport.height));
      if (!entry.strokes && !entry.isRequested) {
        entry.isRequested = true;
        // 不可在放置途中呼叫外部，內容可能立刻改變。
        queueMicrotask(() => { if (!this.#isDestroyed && !entry.strokes) this.#call('onLoadPage', entry.id); });
      }
    });
    this.#images.retain([...near].flatMap((entry) => [entry.page.pdf, ...entry.objects]));
    for (const shown of [this.#preview, this.#leaving]) if (shown?.canvas) this.#placePreview(shown, shownTransform);
    this.#renderOverlay();
  }

  #placePreview({ entry, similarity, canvas, scale, left, top }, shownTransform) {
    const page = shownTransform.ofPage(this.#entries.indexOf(entry));
    const toPage = { scale: 1 / scale, radians: 0, dx: left / scale, dy: top / scale };
    const all = compose(compose(toPage, similarity), { scale: page.scale, radians: 0, dx: page.x, dy: page.y });
    canvas.style.transform = `translate(${all.dx}px, ${all.dy}px) rotate(${all.radians}rad) scale(${all.scale})`;
  }

  #renderOverlay() {
    const found = this.#frame();
    const { position, diameterMm } = this.#eraser;
    this.#overlay.update({
      frame: found?.frame ?? null, hasHandles: this.#canDrag, similarity: this.#dragOnScreen(found), pixelsPerMm: this.#view.mmToScreen(1),
      part: this.#partOnScreen(),
      cursor: position && { ...position, radius: this.#view.mmToScreen(diameterMm / 2) },
    });
  }

  /** 拖曳中的變換，由頁面單位換成像素。沒有在拖曳時為 null。 */
  #dragOnScreen(found) {
    const { similarity } = this.#preview ?? {};
    if (!found || !similarity) return null;
    const { scale, x, y } = found.transform;
    return compose(compose({ scale: 1 / scale, radians: 0, dx: -x / scale, dy: -y / scale }, similarity), { scale, radians: 0, dx: x, dy: y });
  }

  /** 旋轉把手與它伸出來的地方，相對於 host 的 CSS 像素。不顯示角度時為 null。 */
  #angleOnScreen(toHost) {
    const found = this.#showsAngle && this.#canDrag && this.#frame();
    if (!found) return null;
    const drag = this.#dragOnScreen(found), place = (p) => { const { x, y } = drag ? mapPoint(drag, p) : p; return { x: toHost(x, this.#offset.left), y: toHost(y, this.#offset.top) }; };
    return {
      handle: place(found.frame.rotateHandle), base: place(found.frame.rotateBase), gap: HANDLE_REACH_MM * this.#pixelsPerMm,
    };
  }

  #partOnScreen() {
    const { pageId, part, attachedTo, moving } = this.#part ?? {}, entry = part && this.#find(pageId);
    if (!entry || this.#view.isEmpty) return null;
    const transform = this.#view.transform.ofPage(this.#entries.indexOf(entry)), toScreen = (p) => transform.toScreen(p);
    // 途中由這裡代為顯示，筆跡已經隱藏。
    const stroke = moving && entry.strokes?.find((s) => s.id === moving[0]);
    return {
      tips: part.tips.map(toScreen), sizeGrip: toScreen(sizeGripOf(part, this.#view.mmToScreen(1) / transform.scale)), attachedTo: attachedTo && toScreen(attachedTo),
      ink: stroke ? { lines: part.lines.map((line) => line.map(toScreen)), color: stroke.color, width: (stroke.widthMicrometers / 100) * transform.scale } : null,
    };
  }

  /** 筆在螢幕上時不解析也不畫 PDF。 */
  #isPaused = () => this.#pen !== null && !this.#isDestroyed;

  #isSharpening = false;

  /** 放大之後底圖會模糊，停下來時把看得到的部分依目前的比例再畫一次。一次一頁，畫好前沿用舊的。 */
  async #sharpen() {
    if (this.#isSharpening) return;
    const { renderedScale: scale, viewport, visiblePages: { first, last } } = this.#view;
    for (let index = first; index <= last; index++) {
      const entry = this.#entries[index], image = entry?.page.pdf && entry.layers ? this.#images.get(entry.page.pdf) : null;
      if (!image) continue;
      const whole = pdfAreaOf(entry.page, image.points), wide = whole.right - whole.left, high = whole.bottom - whole.top;
      if (scale * wide <= image.width * SHARP_ENOUGH) continue;
      const transform = this.#view.transform.ofPage(index), from = transform.toPage({ x: 0, y: 0 }), to = transform.toPage({ x: viewport.width, y: viewport.height });
      const seen = intersect(intersect({ left: from.x, top: from.y, right: to.x, bottom: to.y }, paperRect(paperOf(entry.page))) ?? NOWHERE, whole);
      const old = entry.detail;
      if (!seen || (old?.scale === scale && ['left', 'top'].every((side) => old.area[side] <= seen[side]) && ['right', 'bottom'].every((side) => old.area[side] >= seen[side]))) continue;
      // 多畫一點，稍微捲動時不必重畫。
      const area = intersect(inflate(seen, viewport.height / scale / 8), whole);
      const part = { left: (area.left - whole.left) / wide, top: (area.top - whole.top) / high, right: (area.right - whole.left) / wide, bottom: (area.bottom - whole.top) / high };
      this.#isSharpening = true;
      try {
        const sharp = await decodeSource(entry.page.pdf, (id) => this.#callbacks.readFile(id), MAX_DETAIL_PIXELS, { area: part, scale: (scale * wide) / image.points.width, isPaused: this.#isPaused });
        if (this.#isDestroyed || !entry.layers || this.#images.get(entry.page.pdf) !== image) sharp.close();
        else {
          entry.detail?.image.close();
          entry.detail = { image: sharp, area, scale };
          entry.layers.tiles.invalidate(area);
        }
      } catch (error) {
        console.error('PDF 沒有畫清楚', error);
        return; // 粗略的仍然看得到，下次停下來再試
      } finally {
        this.#isSharpening = false;
      }
      this.#schedule();
      return;
    }
  }

  #timeLimit() {
    const deadline = performance.now() + WORK_MILLIS;
    return () => performance.now() >= deadline;
  }

  /** 在時間內準備筆跡與圖塊，回傳下一格是否還要繼續。書寫中完全不做，提筆後會再排入。 */
  #work() {
    if (this.#view.isEmpty || this.#pen?.kind === 'write') return false;
    const isLate = this.#timeLimit();
    if (this.#pen || this.#drag) {
      this.#refreshVisible();
      return this.#fillVisible(isLate) === 'late';
    }
    // 縮放途中只變換既有的內容。
    if (this.#view.transform.scale !== this.#view.renderedScale) return false;
    const result = this.#fillVisible(isLate);
    if (result !== 'done') return result === 'late';
    if (this.#waiters.length) {
      const { first, last } = this.#view.visiblePages;
      if (this.#entries.slice(first, last + 1).every((e) => e.strokes && e.layers)) for (const resolve of this.#waiters.splice(0)) resolve();
    }
    if (isLate()) return true;
    const quiet = this.#lastPenUp + QUIET_MILLIS - performance.now();
    if (quiet > 0) { this.#later('quiet', quiet, () => {}); return false; }
    // 捲動途中只顧看得到的。
    if (this.#motion || this.#gestures.isMoving) return false;
    this.#sharpen();
    return this.#prefetch(isLate);
  }

  /** 補上看得到的圖塊。擦除中由筆尖附近開始。結果與 #drawTiles 相同。 */
  #fillVisible(isLate) {
    const { first, last } = this.#view.visiblePages, { position } = this.#eraser;
    const order = this.#entries.slice(first, last + 1).map((entry, i) => ({ entry, index: first + i }));
    if (position) {
      const away = ({ index }) => {
        const { y } = this.#view.transform.ofPage(index);
        return Math.max(y - position.y, position.y - this.#view.transform.bottomOfPage(index), 0);
      };
      order.sort((a, b) => away(a) - away(b));
    }
    let isWaiting = false;
    for (const { entry, index } of order) {
      if (!entry.strokes || !entry.layers) continue;
      const { x, y } = this.#view.transform.ofPage(index), focus = position && { x: position.x - x, y: position.y - y };
      const result = this.#drawTiles(entry, this.#view.visibleTiles(index), true, isLate, focus);
      if (result === 'full') { this.#later('retry', RETRY_MILLIS, () => {}); return 'full'; }
      if (result === 'late') isWaiting = true;
      else {
        entry.layers.tiles.releaseOld();
        if (this.#leaving?.entry === entry) this.#dropLeaving();
      }
      if (isLate() && entry !== order.at(-1).entry) return 'late';
    }
    return isWaiting ? 'late' : 'done';
  }

  /** 'done'、'late'（時間到了）或 'full'（沒有空間）。 */
  #drawTiles(entry, range, isUrgent, isLate, focus = null) {
    this.#flushErased();
    const { tiles } = entry.layers;
    if (!this.#prepare(entry, isLate)) {
      if (isUrgent && performance.now() - entry.shownAt > PARTIAL_MILLIS && entry.next > 0) {
        // 先顯示已經好的，之後再整個重畫。
        tiles.invalidate();
        for (let tile; (tile = tiles.nextWaiting(range));) if (!tiles.draw(tile, true)) return 'full';
        entry.shownAt = performance.now();
      }
      return 'late';
    }
    for (let tile; (tile = tiles.nextWaiting(range, focus));) {
      if (!tiles.draw(tile, isUrgent)) return 'full';
      if (isLate()) return tiles.nextWaiting(range) ? 'late' : 'done';
    }
    return 'done';
  }

  /** 計算輪廓很花時間，所以分成很多格。 */
  #prepare(entry, isLate) {
    if (entry.isPrepared) return true;
    const { strokes } = entry;
    if (entry.next === 0) entry.shownAt = performance.now();
    while (entry.next < strokes.length) {
      const stroke = strokes[entry.next++];
      if (this.#bounds.has(stroke)) continue;
      this.#measure(stroke);
      prepareErasing([stroke]);
      if (isLate()) return false;
    }
    entry.isPrepared = true;
    entry.layers.tiles.invalidate();
    const omitted = strokes.filter((s) => this.#engine.outlines(s) === null).length;
    if (omitted && !entry.hasReported) {
      entry.hasReported = true;
      // 不是操作失敗，isNotice 讓介面直接顯示這句話。
      this.#report(Object.assign(new Error(`這一頁有 ${omitted} 筆無法顯示，資料仍然保留`), { isNotice: true }));
    }
    return true;
  }

  /** 畫面外的部分先畫好，捲動與縮小時才不會空白。 */
  #prefetch(isLate) {
    const margin = this.#view.viewport.height / 2;
    for (const entry of this.#nearPages()) {
      if (!entry.strokes) continue;
      const result = this.#drawTiles(entry, this.#view.visibleTiles(this.#entries.indexOf(entry), margin), false, isLate);
      if (result === 'late' || isLate()) return true;
      const { tiles } = entry.layers;
      if (result === 'done') tiles.releaseOld();
      while (tiles.needsBase && tiles.stepBase()) if (isLate()) return true;
      if (isLate()) return true;
    }
    return false;
  }

  // ---- 畫布的記憶體 ----

  #pool = {
    createCanvas: (width, height, isUrgent) => this.#createCanvas(width, height, isUrgent, { alpha: false }),
    releaseCanvas: (canvas) => this.#releaseCanvas(canvas),
    boundsOf: (stroke) => this.#bounds.get(stroke),
    imageOf: (source) => this.#images.get(source),
    onRestored: () => this.#schedule(),
  };

  #createCanvas(width, height, isUrgent, options) {
    const pixels = width * height;
    // 預先準備的只用一部分，留空間給現在就要看到的。
    if (isUrgent) this.#makeRoom(pixels);
    else if (!this.#budget.fits(pixels + this.#budget.max / 4)) return null;
    let canvas = newCanvas(width, height, options);
    if (!canvas && isUrgent) {
      this.#makeRoom(Infinity);
      canvas = newCanvas(width, height, options);
      if (!canvas) this.#reportOnce('記憶體不足，部分內容暫時無法顯示。筆記不受影響');
    }
    if (canvas) this.#budget.used += pixels;
    return canvas;
  }

  #releaseCanvas(canvas) {
    this.#budget.used -= canvas.width * canvas.height;
    canvas.remove();
    canvas.width = canvas.height = 0; // 系統才會立刻收回
  }

  /** 由最不需要的開始釋放：看不到的頁面、畫面外的圖塊、縮圖、舊的比例。 */
  #makeRoom(pixels) {
    if (this.#budget.fits(pixels)) return;
    const { first, last } = this.#view.visiblePages;
    const entries = this.#entries.filter((e) => e.layers), seen = entries.filter((e) => { const i = this.#entries.indexOf(e); return i >= first && i <= last; });
    const steps = [
      ...entries.filter((e) => !seen.includes(e)).map(({ layers: { tiles } }) => () => { tiles.releaseBase(); tiles.releaseOld(); tiles.retain(NO_TILES); }),
      ...seen.map((e) => () => e.layers.tiles.retain(this.#visibleTiles(e))),
      ...seen.map((e) => () => e.layers.tiles.releaseBase()),
      ...seen.map((e) => () => e.layers.tiles.releaseOld()),
    ];
    for (const step of steps) {
      step();
      if (this.#budget.fits(pixels)) return;
    }
  }

  #releaseLayers(entry) {
    entry.layers?.release();
    entry.layers = null;
    entry.detail?.image.close();
    entry.detail = null;
  }

  // ---- 通知外部 ----

  #call(name, ...args) {
    try { return this.#callbacks[name]?.(...args); } catch (error) { this.#report(error); return undefined; }
  }

  #emitChange() {
    if (this.#view.isEmpty) return;
    const outer = this.#preview || this.#drag?.hasMoved ? null : this.#frame()?.frame.outer;
    const toHost = (value, offset) => value / this.#ratio + offset, { left, top } = this.#offset;
    // 最後一頁的下緣。
    const last = this.#entries.length - 1, footer = last < 0 ? null : this.#view.shownTransform.bottomOfPage(last);
    const change = {
      zoom: this.zoom, currentPageId: this.currentPageId,
      selectionRect: outer
        ? { left: toHost(outer.left, left), top: toHost(outer.top, top), right: toHost(outer.right, left), bottom: toHost(outer.bottom, top) }
        : null,
      typingAt: this.#typingAt(),
      angleAt: this.#angleOnScreen(toHost),
      footerTop: footer !== null && footer < this.#view.viewport.height ? toHost(footer, top) : null,
    };
    const key = JSON.stringify(change);
    if (key === this.#lastChange) return;
    this.#lastChange = key;
    this.#call('onViewChange', change);
  }

  #reported = new Set();
  #reportOnce(message) {
    if (this.#reported.has(message)) return;
    this.#reported.add(message);
    this.#report(new Error(message));
  }

  #report(error) {
    if (this.#callbacks.onError) this.#callbacks.onError(error);
    else console.error(error);
  }
}
