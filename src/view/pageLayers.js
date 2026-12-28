// 圖塊在網頁上的樣子：一頁一個元素，裡面是縮圖、舊比例與目前比例的圖塊。
import { paperOf } from '../core/paper.js';
import { paintBackground, paintObjects } from '../engine/images.js';
import { paintPattern, paintStrokes } from '../engine/paint.js';
import { pagePixels } from './geometry.js';
import { PageTiles } from './tiles.js';

const ORDER = { base: 0, old: 1, current: 2 };

export function newCanvas(width, height, options) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  // 記憶體不足時，Safari 會回傳 null。
  if (!canvas.getContext('2d', options)) { canvas.width = canvas.height = 0; return null; }
  Object.assign(canvas.style, { position: 'absolute', left: 0, top: 0 });
  return canvas;
}

const usePageUnits = (ctx, scale, x, y) => ctx.setTransform(scale, 0, 0, scale, -x, -y);

/**
 * entry 是 PageView 的一頁，提供 shown（要顯示的筆跡）、shownObjects、page 與 detail（見 paintBackground）。
 * pool 提供 createCanvas、releaseCanvas、boundsOf、imageOf。
 */
export class PageLayers {
  #entry;

  constructor(parent, entry, pool, engine, scale) {
    this.#entry = entry;
    this.element = document.createElement('div');
    Object.assign(this.element.style, {
      position: 'absolute', left: 0, top: 0, overflow: 'hidden', background: '#fff', transformOrigin: '0 0', willChange: 'transform',
    });
    parent.append(this.element);
    this.tiles = new PageTiles({
      createCanvas: (width, height, isUrgent) => {
        const canvas = pool.createCanvas(width, height, isUrgent);
        // 從背景回來時，系統可能已經收走內容。
        canvas?.addEventListener('contextrestored', () => { this.tiles.invalidate(); pool.onRestored(); });
        return canvas;
      },
      releaseCanvas: pool.releaseCanvas,
      boundsOf: pool.boundsOf,
      strokes: () => entry.shown,
      paper: () => paperOf(entry.page),
      createLayer: (name) => this.#createLayer(name),
      paint(canvas, scale, x, y, area, strokes) {
        const ctx = canvas.getContext('2d');
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.beginPath();
        ctx.rect(area.left, area.top, area.right - area.left, area.bottom - area.top);
        ctx.clip();
        ctx.fillStyle = '#fff';
        ctx.fillRect(area.left, area.top, area.right - area.left, area.bottom - area.top);
        usePageUnits(ctx, scale, x, y);
        paintBackground(ctx, entry.page, pool.imageOf, entry.detail);
        paintPattern(ctx, entry.page.style, scale, paperOf(entry.page));
        paintObjects(ctx, entry.shownObjects, pool.imageOf);
        paintStrokes(ctx, strokes, engine);
        ctx.restore();
      },
      paintMore(canvas, scale, x, y, strokes) {
        const ctx = canvas.getContext('2d');
        ctx.save();
        usePageUnits(ctx, scale, x, y);
        paintStrokes(ctx, strokes, engine);
        ctx.restore();
      },
    }, scale);
    this.#fit(scale);
  }

  #createLayer(name) {
    const div = document.createElement('div');
    Object.assign(div.style, { position: 'absolute', left: 0, top: 0, transformOrigin: '0 0', zIndex: ORDER[name] });
    this.element.append(div);
    return {
      add(canvas, x, y) { Object.assign(canvas.style, { left: `${x}px`, top: `${y}px` }); div.append(canvas); },
      resize(canvas, width, height) { Object.assign(canvas.style, { width: `${width}px`, height: `${height}px` }); },
      setScale(k) { div.style.transform = `scale(${k})`; },
      setName(next) { div.style.zIndex = ORDER[next]; },
      remove() { div.remove(); },
    };
  }

  #fit(scale) {
    const { right, bottom } = pagePixels(scale, paperOf(this.#entry.page));
    Object.assign(this.element.style, { width: `${right}px`, height: `${bottom}px` });
  }

  /** renderedScale 是圖塊的比例；縮放途中 transform 的比例不同，只變換既有的內容。 */
  place(transform, renderedScale) {
    if (renderedScale !== this.tiles.scale) {
      this.tiles.setScale(renderedScale);
      this.#fit(renderedScale);
    }
    this.element.style.transform = `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale / renderedScale})`;
  }

  release() {
    this.tiles.release();
    this.element.remove();
  }
}
