// 來回塗掉筆跡：畫鋸齒反覆跨過既有的筆跡，提筆後刪除被跨過的整筆。座標都是頁面單位。
//
// 門檻由使用者的附圖、手寫樣本與真實筆記重播而定：一般書寫幾乎不會剛好密集來回，又反覆跨過同一批筆跡。
import { isHighlighter } from '../core/pens.js';
import { mm } from '../core/units.js';
import { wholeErase } from './eraser.js';
import { strokesBounds } from './selection.js';

/** 至少來回幾趟，一上一下是兩趟。 */
const MIN_LEGS = 6;
/** 每一趟至少多長，螢幕上的毫米。 */
const MIN_LEG_MM = 3;
/** 回頭超過整體寬度的這個比例才算換一趟，筆尖的抖動才不會多算。 */
const TURN = 0.25;
/** 每一趟往旁邊移動的距離與一趟的長度相比，超過就是波形或文字，不是塗改。 */
const MAX_DRIFT = 0.6;
/** 至少有幾趟要跨過同一筆既有的筆跡，或整體至少幾趟碰到任何筆跡。 */
const MIN_SAME = 4, MIN_ANY = 6;

const overlaps = (a, b) => a.left <= b.right && b.left <= a.right && a.top <= b.bottom && b.top <= a.bottom;

/** 沿著來回的方向切成一趟一趟的 Point[][]。不像塗改時為 null。 */
export function scribbleLegs(points, zoom = 1) {
  if (points.length < MIN_LEGS + 1) return null;
  // 移動的主要方向，就是來回的方向。
  let xx = 0, xy = 0, yy = 0;
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x, dy = points[i].y - points[i - 1].y, length = Math.hypot(dx, dy);
    if (length > 0) { xx += (dx * dx) / length; xy += (dx * dy) / length; yy += (dy * dy) / length; }
  }
  const angle = Math.atan2(2 * xy, xx - yy) / 2, ux = Math.cos(angle), uy = Math.sin(angle);
  const along = points.map((p) => p.x * ux + p.y * uy), across = points.map((p) => p.y * ux - p.x * uy);
  const span = Math.max(...along) - Math.min(...along), turn = span * TURN;
  if (span < mm(MIN_LEG_MM) / zoom) return null;

  const turns = [0];
  let extreme = 0, direction = 0;
  for (let i = 1; i < points.length; i++) {
    if (direction === 0) { if (Math.abs(along[i] - along[0]) >= turn) { direction = Math.sign(along[i] - along[0]); extreme = i; } }
    else if ((along[i] - along[extreme]) * direction > 0) extreme = i;
    else if ((along[extreme] - along[i]) * direction >= turn) { turns.push(extreme); extreme = i; direction = -direction; }
  }
  turns.push(extreme);
  const legs = turns.slice(1).map((to, i) => [turns[i], to]), lengths = legs.map(([from, to]) => Math.abs(along[to] - along[from])).sort((a, b) => a - b);
  const middle = lengths[Math.floor(lengths.length / 2)];
  if (legs.length < MIN_LEGS || middle < mm(MIN_LEG_MM) / zoom) return null;
  const width = Math.max(...across) - Math.min(...across);
  if (width / legs.length > middle * MAX_DRIFT) return null;
  return legs.map(([from, to]) => points.slice(from, to + 1));
}

/** 接近紙的顏色是用來蓋住底下的講義，常常重複來回塗，不是要刪除。 */
const isCover = (color) => 0.299 * ((color >> 16) & 255) + 0.587 * ((color >> 8) & 255) + 0.114 * (color & 255) > 175;

/** 塗掉的筆跡，沒有時是空的。strokes 是同一頁既有的筆跡，style 是塗改這一筆的粗細與顏色。 */
export function scribbledOut(points, strokes, { widthMicrometers, color }, zoom = 1) {
  const legs = isCover(color) ? null : scribbleLegs(points, zoom), radius = widthMicrometers / 200;
  if (!legs) return [];
  const area = boundsOf(points);
  const near = strokes.map((stroke) => { try { return { stroke, bounds: strokesBounds([stroke]) }; } catch { return null; } }).filter((it) => it && overlaps(it.bounds, area));
  const hits = new Map(); // 編號 → 有幾趟碰到
  let touching = 0;
  for (const leg of legs) {
    const box = boundsOf(leg), found = new Set(), candidates = near.filter((it) => overlaps(it.bounds, box)).map((it) => it.stroke);
    for (let i = 1; i < leg.length && candidates.length > 0; i++) for (const id of wholeErase(candidates, leg[i - 1], leg[i], radius)) found.add(id);
    if (found.size > 0) touching++;
    for (const id of found) hits.set(id, (hits.get(id) ?? 0) + 1);
  }
  if (Math.max(0, ...hits.values()) < MIN_SAME && touching < MIN_ANY) return [];
  // 只掠過一次的相鄰筆跡不刪，除非它整筆都在塗改的範圍裡，例如一點。
  const isInside = ({ left, top, right, bottom }) => left >= area.left && top >= area.top && right <= area.right && bottom <= area.bottom;
  const gone = near.filter(({ stroke, bounds }) => { const count = hits.get(stroke.id) ?? 0; return count >= 2 || (count === 1 && isInside(bounds)); }).map((it) => it.stroke);
  // 塗掉螢光筆上的字時，螢光筆留著；只塗螢光筆才刪除它。
  const pens = gone.filter((it) => !isHighlighter(it));
  return pens.length > 0 ? pens : gone;
}

function boundsOf(points) {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const { x, y } of points) {
    box.left = Math.min(box.left, x); box.top = Math.min(box.top, y); box.right = Math.max(box.right, x); box.bottom = Math.max(box.bottom, y);
  }
  return box;
}
