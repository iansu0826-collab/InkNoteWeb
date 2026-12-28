// 一頁的圖塊：每塊只重畫碰到的部分。畫布與圖層由外部提供，所以這裡不碰 DOM。
import { isHighlighter, splitLayers } from '../core/pens.js';
import { TILE_SIZE, hasTile, inflate, intersect, overlaps, pagePixels, tilesIn, union } from './geometry.js';

/** 平滑邊緣會超出筆跡的外框不到 1 像素。 */
const EDGE_MARGIN = 2;
/** 整頁縮圖的比例。圖塊還沒畫好時墊在下面，縮小與快速捲動時才不會空白。一頁約 75 萬像素。 */
export const BASE_SCALE = 0.35;
/** 所有圖塊合計的上限，約 128 MB。畫面本身最多約 1,100 萬像素，換比例時需要兩份。 */
export const MAX_PIXELS = 32_000_000;

/** 記錄用了多少像素。iPad 的畫布記憶體有限，超過時畫布會變成空白。 */
export class PixelBudget {
  used = 0;
  constructor(max = MAX_PIXELS) { this.max = max; }
  fits(pixels) { return this.used + pixels <= this.max; }
}

/**
 * host 提供：
 *   createCanvas(width, height, isUrgent)：沒有空間時為 null；isUrgent 代表現在就看得到，可以先釋放別的。
 *   releaseCanvas(canvas)
 *   createLayer(name)：'base'、'old'、'current'，回傳 { add(canvas, x, y), resize(canvas, width, height), setScale(k), setName(name), remove() }
 *   paint(canvas, scale, x, y, area, strokes)：清成白紙並畫出底紋、圖片與筆跡。area 是畫布上的整數像素範圍。
 *   paintMore(canvas, scale, x, y, strokes)：在現有內容上加畫。
 *   boundsOf(stroke)：筆跡的外框，頁面單位。畫不出來時為 null，還沒算好時為 undefined。
 *   strokes()：這一頁目前要顯示的筆跡。
 *   paper()：紙張大小，省略時是 A4。改變時要換一個新的 PageTiles。
 */
export class PageTiles {
  #host;
  #current;
  /** 換比例後新的圖塊還沒畫好，先放大舊的墊著。 */
  #old = null;
  #base = null;
  #baseLayer = null;
  /** 分批畫到一半的縮圖。next 是下一筆的順序，-1 代表要重頭開始。 */
  #baseJob = null;

  constructor(host, scale) {
    this.#host = host;
    this.#current = this.#newSet(scale);
  }

  /** 一頁在這個比例下的像素大小。 */
  #pixels(scale) { return pagePixels(scale, this.#host.paper?.()); }

  get scale() { return this.#current.scale; }
  get hasOld() { return this.#old !== null; }
  get hasBase() { return this.#base !== null; }
  get count() { return this.#current.tiles.size; }
  get needsBase() { return !this.#base || this.#base.dirty !== null; }

  #newSet(scale) { return { scale, tiles: new Map(), layer: this.#host.createLayer('current') }; }

  setScale(scale) {
    if (scale === this.scale) return;
    // 現在的還沒畫完整時，更早的那一份才是完整的。
    if (this.#old) this.#releaseSet(this.#current);
    else {
      this.#old = this.#current;
      this.#old.layer.setName('old');
    }
    this.#current = this.#newSet(scale);
    this.#old.layer.setScale(scale / this.#old.scale);
    this.#fitBase();
  }

  /** 新的圖塊已經蓋滿畫面。 */
  releaseOld() {
    if (this.#old) this.#releaseSet(this.#old);
    this.#old = null;
  }

  /** 目前看到的內容，由下往上：{ canvas, x, y, width, height }，單位是目前比例的像素。 */
  get pictures() {
    const { right: width, bottom: height } = this.#pixels(this.scale), old = this.#old, k = old ? this.scale / old.scale : 1;
    return [
      ...(this.#base ? [{ canvas: this.#base.canvas, x: 0, y: 0, width, height }] : []),
      ...(old ? [...old.tiles.values()].map((t) => ({ canvas: t.canvas, x: t.x * k, y: t.y * k, width: t.width * k, height: t.height * k })) : []),
      ...this.#current.tiles.values(),
    ];
  }

  releaseBase() {
    for (const holder of [this.#baseJob, this.#base]) if (holder) this.#host.releaseCanvas(holder.canvas);
    this.#baseLayer?.remove();
    this.#base = this.#baseLayer = this.#baseJob = null;
  }

  release() {
    this.releaseOld();
    this.releaseBase();
    this.#releaseSet(this.#current);
  }

  #releaseSet(set) {
    for (const { canvas } of set.tiles.values()) this.#host.releaseCanvas(canvas);
    set.tiles.clear();
    set.layer.remove();
  }

  /** 釋放 range 以外的圖塊。 */
  retain(range) {
    const { tiles } = this.#current;
    for (const [key, tile] of tiles) {
      if (hasTile(range, tile.column, tile.row)) continue;
      this.#host.releaseCanvas(tile.canvas);
      tiles.delete(key);
    }
  }

  /** range 內還沒畫好或需要重畫的一塊，都好了為 null。有 focus（這個比例的像素）時選最近的，否則由上往下。 */
  nextWaiting(range, focus = null) {
    let nearest = null, shortest = Infinity;
    for (let row = range.top; row < range.bottom; row++) {
      for (let column = range.left; column < range.right; column++) {
        const tile = this.#current.tiles.get(`${column},${row}`);
        if (tile && !tile.dirty) continue;
        if (!focus) return { column, row };
        const away = Math.hypot((column + 0.5) * TILE_SIZE - focus.x, (row + 0.5) * TILE_SIZE - focus.y);
        if (away < shortest) { shortest = away; nearest = { column, row }; }
      }
    }
    return nearest;
  }

  /** 畫好一塊，只重畫需要的部分。沒有空間時為 false。 */
  draw({ column, row }, isUrgent) {
    const { scale, tiles, layer } = this.#current, key = `${column},${row}`;
    let tile = tiles.get(key);
    if (tile) {
      if (tile.dirty) this.#paint(tile, scale, tile.dirty);
      tile.dirty = null;
      return true;
    }
    const page = this.#pixels(scale), x = column * TILE_SIZE, y = row * TILE_SIZE;
    const width = Math.min(TILE_SIZE, page.right - x), height = Math.min(TILE_SIZE, page.bottom - y);
    if (width <= 0 || height <= 0) return true;
    const canvas = this.#host.createCanvas(width, height, isUrgent);
    if (!canvas) return false;
    tile = { column, row, canvas, x, y, width, height, dirty: null };
    this.#paint(tile, scale, null);
    tiles.set(key, tile);
    layer.add(canvas, x, y);
    return true;
  }

  /** 立刻重畫 range 內已經存在而且過時的圖塊。 */
  refresh(range) {
    for (const tile of this.#current.tiles.values()) {
      if (tile.dirty && hasTile(range, tile.column, tile.row)) this.draw(tile, true);
    }
  }

  /**
   * 剛寫好的一筆，立刻加畫在上面，不重畫其他筆跡。visible 內還沒有圖塊的地方現在就要補上，提筆時才不會空一格。
   * isComplete 為 false 代表這一頁還有筆跡沒準備好，補上的圖塊之後要重畫。
   */
  append(stroke, visible, isComplete) {
    const bounds = this.#host.boundsOf(stroke);
    if (!bounds) return;
    const { scale, tiles } = this.#current, touched = this.#tilesOf(bounds);
    if (isHighlighter(stroke)) {
      // 要畫在字的下面，所以碰到的地方整個重畫。
      this.invalidate(bounds);
      for (let row = Math.max(touched.top, visible.top); row < Math.min(touched.bottom, visible.bottom); row++) {
        for (let column = Math.max(touched.left, visible.left); column < Math.min(touched.right, visible.right); column++) {
          if (this.draw({ column, row }, true) && !isComplete) tiles.get(`${column},${row}`).dirty = this.#whole(scale);
        }
      }
      return;
    }
    for (let row = touched.top; row < touched.bottom; row++) {
      for (let column = touched.left; column < touched.right; column++) {
        const key = `${column},${row}`, tile = tiles.get(key);
        if (tile) this.#host.paintMore(tile.canvas, scale, tile.x, tile.y, [stroke]);
        else if (hasTile(visible, column, row) && this.draw({ column, row }, true) && !isComplete) {
          tiles.get(key).dirty = this.#whole(scale);
        }
      }
    }
    if (this.#base) this.#host.paintMore(this.#base.canvas, BASE_SCALE, 0, 0, [stroke]);
    this.#restartBase();
  }

  /** area（頁面單位）的內容改變了，省略時是整頁。之後由 refresh 或 draw 重畫。 */
  invalidate(area = this.#whole(this.scale)) {
    const { scale, tiles } = this.#current, near = inflate(area, EDGE_MARGIN / scale);
    for (const tile of tiles.values()) {
      const left = tile.x / scale, top = tile.y / scale;
      const hit = intersect(near, { left, top, right: left + tile.width / scale, bottom: top + tile.height / scale });
      if (hit) tile.dirty = union(tile.dirty, hit);
    }
    if (this.#base) this.#base.dirty = union(this.#base.dirty, inflate(area, EDGE_MARGIN / BASE_SCALE));
    this.#restartBase();
  }

  #whole(scale) {
    const { right, bottom } = this.#pixels(scale);
    return { left: 0, top: 0, right: right / scale, bottom: bottom / scale };
  }

  #tilesOf(bounds) {
    const { scale } = this;
    const area = { left: bounds.left * scale, top: bounds.top * scale, right: bounds.right * scale, bottom: bounds.bottom * scale };
    return tilesIn(inflate(area, EDGE_MARGIN), { left: 0, top: 0, ...this.#pixels(scale) });
  }

  #paint(tile, scale, area) {
    const all = { left: 0, top: 0, right: tile.width, bottom: tile.height };
    const shown = area ? intersect({
      left: Math.floor(area.left * scale - tile.x), top: Math.floor(area.top * scale - tile.y),
      right: Math.ceil(area.right * scale - tile.x), bottom: Math.ceil(area.bottom * scale - tile.y),
    }, all) : all;
    if (!shown) return;
    // 多找一點，平滑邊緣落在範圍內的筆跡才不會漏掉。
    const near = inflate({
      left: (shown.left + tile.x) / scale, top: (shown.top + tile.y) / scale,
      right: (shown.right + tile.x) / scale, bottom: (shown.bottom + tile.y) / scale,
    }, EDGE_MARGIN / scale);
    this.#host.paint(tile.canvas, scale, tile.x, tile.y, shown, this.#strokesIn(near));
  }

  #strokesIn(area) {
    return this.#host.strokes().filter((s) => {
      const bounds = this.#host.boundsOf(s);
      return bounds && overlaps(bounds, area);
    });
  }

  // ---- 整頁縮圖 ----

  #restartBase() { if (this.#baseJob) this.#baseJob.next = -1; }

  #fitBase() {
    const { right, bottom } = this.#pixels(this.scale);
    if (this.#base) this.#baseLayer.resize(this.#base.canvas, right, bottom);
  }

  /** 做一小部分，回傳是否還沒做完。空檔才呼叫，寫滿的頁面也不會停頓。 */
  stepBase(strokesPerStep = 40) {
    if (this.#base && !this.#baseJob) {
      const { dirty } = this.#base;
      if (!dirty) return false;
      if (this.#strokesIn(dirty).length <= strokesPerStep) {
        this.#paint(this.#base, BASE_SCALE, dirty);
        this.#base.dirty = null;
        return false;
      }
    }
    // 要畫的很多時另外畫一張，畫完才換上，途中仍顯示舊的。
    const { right: width, bottom: height } = this.#pixels(BASE_SCALE);
    if (!this.#baseJob) {
      const canvas = this.#host.createCanvas(width, height, false);
      // 沒有空間時寧可沒有縮圖，也不留下過時的。
      if (!canvas) { this.releaseBase(); return false; }
      this.#baseJob = { canvas, next: -1 };
    }
    // 分批加畫，所以螢光筆要先畫完。
    const job = this.#baseJob, { highlights, pens } = splitLayers(this.#host.strokes()), strokes = [...highlights, ...pens];
    if (job.next < 0) {
      this.#host.paint(job.canvas, BASE_SCALE, 0, 0, { left: 0, top: 0, right: width, bottom: height }, []);
      job.next = 0;
    }
    const part = strokes.slice(job.next, job.next + strokesPerStep).filter((s) => this.#host.boundsOf(s));
    this.#host.paintMore(job.canvas, BASE_SCALE, 0, 0, part);
    job.next += strokesPerStep;
    if (job.next < strokes.length) return true;
    if (this.#base) this.#host.releaseCanvas(this.#base.canvas);
    this.#base = { canvas: job.canvas, x: 0, y: 0, width, height, dirty: null };
    this.#baseJob = null;
    this.#baseLayer ??= this.#host.createLayer('base');
    this.#baseLayer.add(this.#base.canvas, 0, 0);
    this.#fitBase();
    return false;
  }
}
