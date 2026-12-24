// 圈選框、把手、角度與橡皮擦的範圍圈（SelectionOverlay.kt）。座標是實體像素。
import { mapPoint } from '../edit/selection.js';

const COLOR = '#1a73e8';
/** 看得到的把手比抓得到的範圍小，才不會擋住筆跡。 */
const HANDLE_RADIUS_MM = 1.1;
const ROTATE_RADIUS_MM = 1.8;
const SVG = 'http://www.w3.org/2000/svg';

const set = (node, attributes) => { for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value); };
function element(name, attributes, parent) {
  const node = document.createElementNS(SVG, name);
  set(node, attributes);
  parent?.append(node);
  return node;
}

export class Overlay {
  constructor(parent) {
    this.svg = element('svg', { 'aria-hidden': 'true' });
    Object.assign(this.svg.style, { position: 'absolute', pointerEvents: 'none', display: 'none', overflow: 'hidden' });
    this.frame = element('g', {}, this.svg);
    this.outline = element('polygon', { fill: 'none', stroke: COLOR, 'stroke-linejoin': 'round' }, this.frame);
    this.stem = element('line', { stroke: COLOR }, this.frame);
    this.corners = [0, 1, 2, 3].map(() => element('circle', { fill: '#fff', stroke: COLOR }, this.frame));
    // 半徑 1 的旋轉把手，裡面是順時針的箭頭。
    this.rotate = element('g', {}, this.frame);
    element('circle', { r: 1, fill: COLOR }, this.rotate);
    element('path', { d: 'M.25 .433A.5 .5 0 1 1 .5 0', fill: 'none', stroke: '#fff', 'stroke-width': 0.16 }, this.rotate);
    element('path', { d: 'M.15 -.175H.85L.5 .21Z', fill: '#fff' }, this.rotate);
    this.angle = element('text', {
      fill: COLOR, 'dominant-baseline': 'central', 'font-family': 'system-ui, sans-serif', 'font-weight': 600,
    }, this.frame);
    this.cursor = element('circle', { fill: 'none', stroke: '#888' }, this.svg);
    parent.append(this.svg);
  }

  layOut(width, height, ratio, left, top) {
    this.ratio = ratio;
    set(this.svg, { viewBox: `0 0 ${width} ${height}` });
    Object.assign(this.svg.style, { width: `${width / ratio}px`, height: `${height / ratio}px`, left: `${left}px`, top: `${top}px` });
  }

  /**
   * frame 是 selectionFrame 的結果或 null，similarity 是拖曳中的變換（像素）或 null，degrees 只在旋轉時不是 null。
   * cursor 是 { x, y, radius } 或 null。線條與把手的大小不隨拖曳縮放。
   */
  update({ frame, similarity, degrees, cursor, pixelsPerMm }) {
    this.svg.style.display = frame || cursor ? '' : 'none';
    this.frame.style.display = frame ? '' : 'none';
    this.cursor.style.display = cursor ? '' : 'none';
    if (cursor) set(this.cursor, { cx: cursor.x, cy: cursor.y, r: cursor.radius, 'stroke-width': this.ratio });
    if (!frame) return;
    const map = (p) => (similarity ? mapPoint(similarity, p) : p);
    const line = 1.5 * this.ratio;
    const corners = Object.values(frame.corners).map(map), base = map(frame.rotateBase), handle = map(frame.rotateHandle);
    set(this.outline, { points: corners.map((p) => `${p.x},${p.y}`).join(' '), 'stroke-width': line });
    set(this.stem, { x1: base.x, y1: base.y, x2: handle.x, y2: handle.y, 'stroke-width': line });
    corners.forEach((p, i) => set(this.corners[i], { cx: p.x, cy: p.y, r: HANDLE_RADIUS_MM * pixelsPerMm, 'stroke-width': line }));
    set(this.rotate, { transform: `translate(${handle.x} ${handle.y}) scale(${ROTATE_RADIUS_MM * pixelsPerMm})` });
    this.angle.style.display = degrees === null ? 'none' : '';
    if (degrees === null) return;
    this.angle.textContent = `${degrees}°`;
    const size = 18 * this.ratio, gap = 3 * pixelsPerMm;
    // 慣用右手時手在右下方，所以放左邊；太靠左時才改到右邊。
    const isLeft = handle.x - gap > 3 * size;
    set(this.angle, { x: isLeft ? handle.x - gap : handle.x + gap, y: handle.y, 'font-size': size, 'text-anchor': isLeft ? 'end' : 'start' });
  }
}
