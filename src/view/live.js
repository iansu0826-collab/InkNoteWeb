// 書寫中的低延遲畫布。圈選途中的線也畫在這裡。座標是實體像素。
import { cssColor } from '../core/pens.js';
import { outlineBounds, traceOutlines } from '../engine/paint.js';
import { paperOf } from '../core/paper.js';
import { inflate, pagePixels, union } from './geometry.js';

const LASSO_COLOR = '#1a73e8';

export class LiveCanvas {
  #ctx;
  #ratio = 1;
  /** 上次畫到的範圍，只清除這裡。 */
  #dirty = null;
  /** 還要顯示幾格才清掉。 */
  #lingering = 0;
  #pen = null;

  constructor(parent) {
    this.canvas = document.createElement('canvas');
    Object.assign(this.canvas.style, { position: 'absolute', pointerEvents: 'none' });
    this.canvas.width = this.canvas.height = 1;
    // 低延遲選項只能在第一次取得時指定。
    this.#ctx = this.canvas.getContext('2d', { desynchronized: true });
    parent.append(this.canvas);
  }

  layOut(width, height, ratio, left, top) {
    this.#ratio = ratio;
    this.#dirty = null;
    this.#lingering = 0;
    this.canvas.width = width; this.canvas.height = height; // 同時清空
    Object.assign(this.canvas.style, { width: `${width / ratio}px`, height: `${height / ratio}px`, left: `${left}px`, top: `${top}px` });
  }

  /** transform 是下筆那一頁的換算。超出頁面的部分不顯示，與完成後相同。 */
  start(color, transform, page) {
    this.clear();
    const { right, bottom } = pagePixels(transform.scale, paperOf(page));
    this.#pen = { color: cssColor(color), transform, paper: { left: transform.x, top: transform.y, right: transform.x + right, bottom: transform.y + bottom } };
  }

  draw(outlines) {
    this.clear();
    const box = outlineBounds(outlines);
    if (!box) return;
    const ctx = this.#ctx, { color, transform, paper } = this.#pen;
    ctx.save();
    ctx.beginPath();
    ctx.rect(paper.left, paper.top, paper.right - paper.left, paper.bottom - paper.top);
    ctx.clip();
    ctx.setTransform(transform.scale, 0, 0, transform.scale, transform.x, transform.y);
    ctx.fillStyle = color;
    ctx.beginPath();
    traceOutlines(ctx, outlines);
    ctx.fill();
    ctx.restore();
    this.#dirty = inflate(transform.rectToScreen(box), 2);
  }

  /** 頭尾會自動相連，所以淡淡塗滿目前圈住的範圍。 */
  drawLasso(points, bounds) {
    this.clear();
    if (points.length < 2) return;
    const ctx = this.#ctx;
    ctx.save();
    ctx.beginPath();
    points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.fillStyle = ctx.strokeStyle = LASSO_COLOR;
    ctx.globalAlpha = 0.08;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.5 * this.#ratio;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.setLineDash([6 * this.#ratio, 5 * this.#ratio]);
    ctx.stroke();
    ctx.restore();
    this.#dirty = inflate(bounds, 2 + 2 * this.#ratio);
  }

  clear() {
    this.#lingering = 0;
    const area = this.#dirty;
    if (!area) return;
    const left = Math.floor(area.left), top = Math.floor(area.top);
    this.#ctx.clearRect(left, top, Math.ceil(area.right) - left, Math.ceil(area.bottom) - top);
    this.#dirty = null;
  }

  /** 低延遲畫布可能比圖塊早一格更新，所以多留一格再清，兩者交接時才不會空一格。 */
  clearSoon() {
    if (document.hidden) this.clear();
    else if (this.#dirty) this.#lingering = 2;
  }

  /** 每一格開始時呼叫，回傳是否還要再等一格。 */
  nextFrame() {
    if (!this.#lingering) return false;
    if (--this.#lingering === 0) this.clear();
    return this.#lingering > 0;
  }

  /** 內容可能被系統清掉了，也不知道還剩什麼。 */
  reset() { this.#dirty = union(this.#dirty, { left: 0, top: 0, right: this.canvas.width, bottom: this.canvas.height }); this.clear(); }

  release() {
    this.canvas.width = this.canvas.height = 0;
    this.canvas.remove();
  }
}
