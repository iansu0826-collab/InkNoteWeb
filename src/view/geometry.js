// 頁面座標與畫布像素的換算、捲動範圍與頁面位置（PageTransform.kt、PageStack.kt、PageViewState.kt、TileRange）。
// 這裡的「像素」都是實體像素，所以整數位置就是清晰的位置，devicePixelRatio 不是整數也一樣。
import { A4, PaperLayout, paperRect, samePaper } from '../core/paper.js';
import { PAGE_GAP } from '../core/units.js';

export const MAX_ZOOM = 3;
export const TILE_SIZE = 512;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// ---- 長方形 ----
export const inflate = (r, by) => ({ left: r.left - by, top: r.top - by, right: r.right + by, bottom: r.bottom + by });
export const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
/** 任一邊可以是 null。 */
export function union(a, b) {
  if (!a || !b) return a ?? b ?? null;
  return { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) };
}
/** 沒有重疊時為 null。 */
export function intersect(a, b) {
  const r = { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
  return r.right > r.left && r.bottom > r.top ? r : null;
}
export const centerOf = (r) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });
/** 擦除範圍是否碰到頁面，頁面單位。 */
export const reachesPage = (from, to, radius, paper = A4) => overlaps(paperRect(paper), inflate({
  left: Math.min(from.x, to.x), top: Math.min(from.y, to.y), right: Math.max(from.x, to.x), bottom: Math.max(from.y, to.y),
}, radius));

// ---- 換算 ----
const ALL_A4 = new PaperLayout();
/** 不可變。scale 是一個頁面單位等於幾個像素，(x, y) 是內容左上角的位置，layout 是整疊頁面的大小。 */
export class PageTransform {
  constructor(scale, x = 0, y = 0, layout = ALL_A4) { this.scale = scale; this.x = x; this.y = y; this.layout = layout; }

  withLayout(layout) { return new PageTransform(this.scale, this.x, this.y, layout); }

  toPage(p) { return { x: (p.x - this.x) / this.scale, y: (p.y - this.y) / this.scale }; }

  toScreen(p) { return { x: p.x * this.scale + this.x, y: p.y * this.scale + this.y }; }

  rectToScreen(r) {
    const { scale, x, y } = this;
    return { left: r.left * scale + x, top: r.top * scale + y, right: r.right * scale + x, bottom: r.bottom * scale + y };
  }

  movedBy(dx, dy) { return new PageTransform(this.scale, this.x + dx, this.y + dy, this.layout); }

  /** focus 底下的內容留在原處。 */
  scaledTo(scale, focus) {
    const k = scale / this.scale;
    return new PageTransform(scale, focus.x - (focus.x - this.x) * k, focus.y - (focus.y - this.y) * k, this.layout);
  }

  /** 內容的邊緣不離開畫布邊緣。比畫布窄時置中，比畫布矮時靠上。 */
  within(viewport, content) {
    const spareX = viewport.width - content.width * this.scale, spareY = viewport.height - content.height * this.scale;
    return new PageTransform(this.scale, spareX > 0 ? spareX / 2 : clamp(this.x, spareX, 0), spareY > 0 ? 0 : clamp(this.y, spareY, 0), this.layout);
  }

  alignedToPixels() { return new PageTransform(this.scale, Math.round(this.x), Math.round(this.y), this.layout); }

  /** 換成第 index 頁自己的座標。每頁的左上角都對齊整數像素。 */
  ofPage(index) {
    const { x, y } = this.layout.originOf(index);
    return this.movedBy(Math.round(x * this.scale), Math.round(y * this.scale));
  }

  bottomOfPage(index) { return this.ofPage(index).y + Math.round(this.layout.sizeOf(index).height * this.scale); }

  equals(other) { return this.scale === other.scale && this.x === other.x && this.y === other.y; }
}

export const fitScale = (viewport, paper = A4) => Math.min(viewport.width / paper.width, viewport.height / paper.height);

// ---- 上下排列的頁面 ----
/** 範圍都是 { first, last }，兩端包含在內；last < first 代表空的。 */
export class PageStack {
  /** papers 是每一頁的大小，只給數字時都是 A4。 */
  constructor(papers) {
    this.layout = new PaperLayout(Array.isArray(papers) ? papers : Array(papers).fill(A4));
    this.count = this.layout.count;
  }

  /** footer 是最後一頁下方另外保留的高度，頁面單位。 */
  size(footer = 0) { return { width: this.layout.largest.width, height: this.layout.height + footer }; }

  /** 在間隔或頁面以外時為 null。 */
  pageAt(position, transform) {
    const row = this.#rowAt(position.y, transform);
    if (row < 0 || row >= this.count || position.y >= transform.bottomOfPage(row)) return null;
    const { x } = transform.ofPage(row).toPage(position);
    return x >= 0 && x <= this.layout.sizeOf(row).width ? row : null;
  }

  pagesBetween(top, bottom, transform) {
    const row = this.#rowAt(top, transform);
    const first = row >= 0 && top < transform.bottomOfPage(row) ? row : row + 1;
    return { first: Math.max(0, first), last: Math.min(this.count - 1, this.#rowAt(bottom - 1, transform)) };
  }

  /** 間隔的上半屬於前一頁，下半屬於後一頁。 */
  nearestPage(y, transform) {
    return clamp(this.#rowAt(y + (PAGE_GAP / 2) * transform.scale, transform), 0, Math.max(0, this.count - 1));
  }

  /** 第幾頁，或那一頁下方的間隔。第一頁上方是 -1，最後一頁下方可能是 count。 */
  #rowAt(y, transform) {
    let low = -1, high = this.count;
    while (low < high) {
      const middle = Math.floor((low + high + 1) / 2);
      if (y >= transform.ofPage(middle).y) low = middle; else high = middle - 1;
    }
    return low;
  }
}

// ---- 圖塊範圍 ----
export const NO_TILES = Object.freeze({ left: 0, top: 0, right: 0, bottom: 0 });
/** 碰到 area 的圖塊，不超出 page。結果是格數，right 與 bottom 不包含在內。 */
export function tilesIn(area, page) {
  const shown = intersect(area, page);
  if (!shown) return NO_TILES;
  return {
    left: Math.floor(shown.left / TILE_SIZE), top: Math.floor(shown.top / TILE_SIZE),
    right: Math.ceil(shown.right / TILE_SIZE), bottom: Math.ceil(shown.bottom / TILE_SIZE),
  };
}
export const hasTile = (range, column, row) => column >= range.left && column < range.right && row >= range.top && row < range.bottom;

// ---- 畫面狀態 ----
/** 看到整疊頁面的哪裡、放大多少。從 100% 的左上角開始。 */
export class ViewState {
  transform = new PageTransform(1);
  /** 圖塊是用哪個比例畫的。縮放途中只變換既有的圖塊，停下才改用新的比例。 */
  renderedScale = 1;
  viewport = { width: 0, height: 0 };
  /** 書寫或擦除途中為 true，這時不可移動畫面。layOut 不受限制，由呼叫端先中斷那一筆。 */
  isLocked = false;

  #stack = new PageStack(0);
  #actualScale = 0;
  #footer = 0;
  /** 打字時螢幕鍵盤蓋住下方多少，要能把內容捲到它上面。 */
  #covered = 0;
  /** 還不知道畫布大小時，先記住要顯示哪一頁。 */
  #firstPage = 0;
  /** 畫布大小改變前看到的位置。移動畫面之後才重新記錄，來回旋轉才不會越偏越多。 */
  #anchor = null;

  get isEmpty() { return !(this.viewport.width > 0 && this.viewport.height > 0); }

  get pageCount() { return this.#stack.count; }
  set pageCount(count) { this.#useStack(count); }
  get layout() { return this.#stack.layout; }

  #useStack(papers) {
    this.#stack = new PageStack(papers);
    this.transform = this.transform.withLayout(this.#stack.layout);
  }

  /** 捲動途中也對齊整數像素，圖塊才不會變模糊。 */
  get shownTransform() { return this.transform.scale === this.renderedScale ? this.transform.alignedToPixels() : this.transform; }

  get visiblePages() { return this.isEmpty ? { first: 0, last: -1 } : this.#stack.pagesBetween(0, this.viewport.height, this.transform); }

  /** 畫面中央的頁面。 */
  get currentPage() { return this.isEmpty ? this.#firstPage : this.#stack.nearestPage(this.viewport.height / 2, this.transform); }

  get zoom() { return this.#actualScale === 0 ? 1 : this.transform.scale / this.#actualScale; }

  get #minScale() { return this.#fitted(this.layout.largest); }

  /** 剛好看到整張紙的比例，不超過 100%。 */
  #fitted(paper) { return Math.min(fitScale(this.viewport, paper), this.#actualScale); }

  get #center() { return { x: this.viewport.width / 2, y: this.viewport.height / 2 }; }

  /** 實際尺寸換算成像素，與縮放比例無關。 */
  mmToScreen(mm) { return mm * 10 * this.#actualScale; }

  /** papers 是每一頁的大小，只給數字時都是 A4。currentMovedTo 是目前這一頁的新順序，null 代表已經不在了，這時停在同樣順序的頁面頂端。 */
  changePages(papers, currentMovedTo) {
    const current = this.currentPage, before = this.transform.ofPage(current), old = this.layout.papers;
    this.#useStack(papers);
    const last = Math.max(0, this.pageCount - 1), { papers: now } = this.layout;
    // 記住的位置以舊的紙張計算，旋轉後會偏移。
    if (old.some((a) => !now.some((b) => samePaper(a, b))) || now.some((a) => !old.some((b) => samePaper(a, b)))) this.#anchor = null;
    if (this.isEmpty) {
      this.#firstPage = clamp(currentMovedTo ?? this.#firstPage, 0, last);
      return;
    }
    let moved;
    if (currentMovedTo === null) moved = this.#pageTop(clamp(current, 0, last), this.transform);
    else {
      const after = this.transform.ofPage(currentMovedTo);
      moved = this.transform.movedBy(before.x - after.x, before.y - after.y);
      if (moved.scale < this.#minScale) moved = moved.scaledTo(this.#minScale, this.#center);
    }
    const allowed = this.#limited(moved).alignedToPixels();
    if (!allowed.equals(this.transform)) {
      this.#show(allowed);
      this.settle();
    }
  }

  /** 畫布大小改變時呼叫。保留比例與中央的位置；原本是整頁時仍是整頁。 */
  layOut(viewport, actualScale, footer = 0) {
    if (!(viewport.width > 0 && viewport.height > 0)) return;
    if (viewport.width === this.viewport.width && viewport.height === this.viewport.height && actualScale === this.#actualScale) return;
    const kept = this.isEmpty ? null : this.#anchor ?? this.#currentAnchor();
    this.#footer = footer;
    this.viewport = { width: viewport.width, height: viewport.height };
    this.#actualScale = actualScale;
    this.#show(kept ? this.#restored(kept) : this.#pageTop(this.#firstPage, new PageTransform(actualScale, 0, 0, this.layout)));
    this.#anchor = kept;
    this.settle();
  }

  #currentAnchor() {
    const page = this.currentPage, min = this.#fitted(this.layout.sizeOf(page));
    const isFitted = min < this.#actualScale && Math.abs(this.transform.scale / min - 1) < 0.005;
    return {
      zoom: this.zoom, center: this.transform.toPage(this.#center), isFitted, page,
      wholePage: isFitted && this.#shiftToShowAll(page, this.transform) === 0 ? page : null,
    };
  }

  #restored({ zoom, center, isFitted, page, wholePage }) {
    const scale = isFitted ? this.#fitted(this.layout.sizeOf(page)) : this.#allowedScale(zoom * this.#actualScale);
    const middle = this.#center;
    const centered = new PageTransform(scale, middle.x - center.x * scale, middle.y - center.y * scale, this.layout);
    return wholePage === null ? centered : centered.movedBy(0, this.#shiftToShowAll(wholePage, centered));
  }

  #shiftToShowAll(index, transform) {
    const top = transform.ofPage(index).y, bottom = transform.bottomOfPage(index);
    if (top < -0.5) return -top;
    return bottom > this.viewport.height + 0.5 ? Math.max(this.viewport.height - bottom, -top) : 0;
  }

  #allowedScale(scale) { return clamp(scale, this.#minScale, this.#actualScale * MAX_ZOOM); }

  /** 在 100% 與整頁之間切換，其他比例先回到 100%。 */
  toggleZoom() {
    if (this.isLocked || this.#actualScale === 0) return;
    const page = this.currentPage, wasActual = Math.abs(this.zoom - 1) < 0.005;
    this.#show(this.transform.scaledTo(wasActual ? this.#fitted(this.layout.sizeOf(page)) : this.#actualScale, this.#center));
    if (wasActual) this.showPage(page);
    this.settle();
  }

  setActualSize() { this.#scaleAtCenter(this.#actualScale); }

  fitWidth() { this.#scaleAtCenter(this.#allowedScale(this.viewport.width / this.layout.sizeOf(this.currentPage).width)); }

  #scaleAtCenter(scale) {
    if (this.isLocked || this.#actualScale === 0) return;
    // 從頁面頂端開始看時維持在頂端，否則第一頁會被捲掉一截。
    const page = this.currentPage, atTop = Math.abs(this.transform.ofPage(page).y) < 1;
    this.#show(this.transform.scaledTo(scale, this.#center));
    if (atTop) this.#show(this.#pageTop(page, this.transform));
    this.settle();
  }

  /** 捲到第 index 頁的頂端，比例與左右位置不變。 */
  showPage(index) {
    if (this.isLocked) return;
    if (this.isEmpty) { this.#firstPage = index; return; }
    this.#show(this.#pageTop(index, this.transform));
    this.settle();
  }

  /** 捲到第 index 頁頂端還要移動多少，已經考慮捲動範圍。 */
  distanceToPage(index) { return this.#limited(this.#pageTop(index, this.transform)).y - this.transform.y; }

  /** 比最寬的窄的頁面，也要移到看得到的地方。 */
  #pageTop(index, transform) {
    const page = transform.ofPage(index), { width } = this.layout.sizeOf(index), wide = width * transform.scale;
    const x = width === this.layout.largest.width ? 0 : Math.max(0, this.viewport.width - wide) / 2 - page.x;
    return transform.movedBy(x, -page.y);
  }

  /** area 使用第 index 頁的頁面座標。 */
  isVisible(index, area) {
    const r = this.transform.ofPage(index).rectToScreen(area);
    return r.right >= 0 && r.left <= this.viewport.width && r.bottom >= 0 && r.top <= this.viewport.height;
  }

  centerOn(index, area) {
    if (this.isLocked) return;
    const from = centerOf(this.transform.ofPage(index).rectToScreen(area)), to = this.#center;
    this.#show(this.transform.movedBy(to.x - from.x, to.y - from.y));
    this.settle();
  }

  /** 第 index 頁看得到的圖塊，座標是用 renderedScale 畫出來的像素。margin 是上下左右另外多算幾個像素。 */
  visibleTiles(index, margin = 0) {
    if (this.isEmpty || index < 0 || index >= this.pageCount) return NO_TILES;
    const page = this.shownTransform.ofPage(index), zoom = page.scale / this.renderedScale;
    return tilesIn({
      left: (-page.x - margin) / zoom, top: (-page.y - margin) / zoom,
      right: (this.viewport.width - page.x + margin) / zoom, bottom: (this.viewport.height - page.y + margin) / zoom,
    }, { left: 0, top: 0, ...pagePixels(this.renderedScale, this.layout.sizeOf(index)) });
  }

  pageAt(position) { return this.#stack.pageAt(position, this.transform); }

  moveBy(dx, dy) { if (!this.isLocked) this.#show(this.transform.movedBy(dx, dy)); }

  zoomBy(factor, focus) {
    if (this.isLocked || this.#actualScale === 0) return;
    this.#show(this.transform.scaledTo(this.#allowedScale(this.transform.scale * factor), focus));
  }

  /** 移動停止時呼叫。 */
  settle() {
    this.transform = this.transform.alignedToPixels();
    this.renderedScale = this.transform.scale;
  }

  set covered(value) {
    if (value === this.#covered) return;
    this.#covered = value;
    this.transform = this.#limited(this.transform);
  }

  #limited(next) { return next.within(this.viewport, this.#stack.size((this.#footer + this.#covered) / next.scale)); }

  #show(next) {
    this.#anchor = null;
    this.transform = this.#limited(next);
  }
}

/** 一頁在這個比例下的像素大小，與 bottomOfPage 一致。 */
export const pagePixels = (scale, paper = A4) => ({ right: Math.round(paper.width * scale), bottom: Math.round(paper.height * scale) });
