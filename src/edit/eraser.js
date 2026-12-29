// 橡皮擦。移植自 StrokeCutter.kt、PageEraser.kt、StrokeBoxes.kt 與 InkCanvasState.erase。
// 只看中心線與筆寬，不碰筆跡的形狀，所以擦得再久也不會變慢。區間的單位是輸入點的順序，可以落在兩點之間。
import { settingsFor } from '../core/pens.js';
import { decodeErasures, encodeErasures } from '../format/erasures.js';
import { decodeInputs } from '../format/strokeInput.js';
import { PatternLayout } from './pattern-layout.js';
import { lerpAt } from './slice.js';

/** 橡皮擦的邊緣碰進筆跡這個比例的半寬就切斷。留一點餘裕，只是剛好相切時不算碰到。 */
const REACH_IN_HALF_WIDTHS = 0.9;
/** 切口至少這麼寬。兩端各有圓頭，太窄的切口會被圓頭填滿，看起來像沒有擦到。 */
const MIN_CUT_IN_HALF_WIDTHS = 2;
/** 0.4 毫米。擦除後剩下的一段比這更小時，看起來只是一個碎點。 */
const MIN_PIECE = 4;
/** 0.005 毫米，遠小於一個像素。比這更小的改變不必重畫。 */
const MIN_CHANGE = 0.05;
/** 檢查舊的擦除路徑時，取樣點的間隔。0.2 毫米，遠小於擦除範圍。 */
const HIDDEN_SPACING = 2;
/** 消除計算誤差，相鄰兩段的區間才會接起來。 */
const ROUNDING = 1e-6;

const { min, max, hypot, ceil, floor } = Math;
const clamp = (value, low, high) => min(max(value, low), high);
/** 存檔是單精度，建立時就捨入，存檔前後才會切在同一處。 */
const range = (start, end) => ({ start: Math.fround(start), end: Math.fround(end) });

// ---- 頁面上的筆跡 ----

/** 碰到的整筆筆跡的編號。已經擦掉的部分不算碰到。鎖定的筆跡都不會碰到，局部擦除與來回塗掉也一樣。 */
export function wholeErase(strokes, from, to, radius) {
  const ids = [];
  forEachCut(strokes, from, to, radius, (stroke) => ids.push(stroke.id), true);
  return ids;
}

/** 碰到的筆跡擦除後的樣子，編號不變。null 代表什麼都不剩。 */
export function partialErase(strokes, from, to, radius) {
  const changed = new Map();
  forEachCut(strokes, from, to, radius, (stroke, target, ranges) => {
    if (target.cutter.isGone(ranges)) {
      changed.set(stroke.id, null);
      return;
    }
    const erasures = { paths: target.erasures.paths, ranges };
    const rest = { ...stroke, erasures: encodeErasures(erasures) };
    // 輸入點沒有改變，下一步沿用。
    targets.set(rest, { ...target, erasures });
    changed.set(stroke.id, rest);
  });
  return changed;
}

/** 切掉擦除區間之後，沒有擦到的每一段。不含舊格式的擦除路徑。資料損毀時丟出錯誤。 */
export function keptRanges(stroke) {
  const { size, erasures } = targets.get(stroke) ?? measure(stroke);
  return kept(erasures.ranges, size - 1);
}

/** 要各自重畫的每一段 { start, end, isSolid }。isSolid 是短線被擦掉一部分後剩下的，要用實線畫。 */
export function drawnPieces(stroke) {
  const pieces = keptRanges(stroke), pattern = settingsFor(stroke.penName, stroke.penVersion)?.pattern;
  if (!pattern) return pieces;
  const layout = new PatternLayout(decodeInputs(stroke.inputs), pattern, stroke.widthMicrometers / 100);
  return pieces.flatMap((piece) => layout.piecesOf(piece));
}

/** 先算好外框。頁面載入後在空檔呼叫，第一次擦除才不會停頓。 */
export function prepareErasing(strokes) {
  for (const stroke of strokes) targetOf(stroke);
}

/** countsGaps：只碰到虛線的空白時也算碰到。擦除整筆時使用。 */
function forEachCut(strokes, from, to, radius, action, countsGaps = false) {
  const sweep = createSweep(from, to, radius);
  for (const stroke of strokes) {
    if (stroke.isLocked) continue;
    const target = targetOf(stroke);
    if (!target || !overlaps(target.box, sweep.bounds)) continue;
    // 碰到時才留下輸入點，寫滿的頁面才不會多佔好幾 MB 的記憶體。
    target.cutter ??= new StrokeCutter(decodeInputs(stroke.inputs), target.halfWidth, target.erasures.paths, settingsFor(stroke.penName, stroke.penVersion).pattern);
    const ranges = target.cutter.cut(target.erasures.ranges, sweep, countsGaps);
    if (ranges) action(stroke, target, ranges);
  }
}

/** Stroke → { size, box, halfWidth, erasures, cutter }。畫不出來的是 null：看不見，不可擦掉。 */
const targets = new WeakMap();

function targetOf(stroke) {
  let target = targets.get(stroke);
  if (target !== undefined) return target;
  target = null;
  if (settingsFor(stroke.penName, stroke.penVersion)) {
    try {
      target = measure(stroke);
      kept(target.erasures.ranges, target.size - 1);
    } catch {
      target = null;
    }
  }
  targets.set(stroke, target);
  return target;
}

function measure(stroke) {
  const { x, y } = decodeInputs(stroke.inputs);
  const erasures = stroke.erasures ? decodeErasures(stroke.erasures) : { paths: [], ranges: [] };
  // 頁面單位是 0.1 毫米，等於 100 微米。
  const halfWidth = stroke.widthMicrometers / 200;
  let left = x[0], right = left, top = y[0], bottom = top;
  for (let i = 1; i < x.length; i++) {
    left = min(left, x[i]);
    right = max(right, x[i]);
    top = min(top, y[i]);
    bottom = max(bottom, y[i]);
  }
  const box = { left: left - halfWidth, top: top - halfWidth, right: right + halfWidth, bottom: bottom + halfWidth };
  return { size: x.length, box, halfWidth, erasures, cutter: null };
}

export const overlaps = (box, area) =>
  box.left <= area.right && box.top <= area.bottom && box.right >= area.left && box.bottom >= area.top;

// ---- 一次擦除的手勢 ----

/** 範圍要小，才不會擦到隔壁的字。擦除整筆時固定使用這個大小。 */
export const DEFAULT_ERASER_DIAMETER_MM = 2;
/** 局部擦除可以選擇的直徑，單位是螢幕上的毫米。 */
export const ERASER_DIAMETER_RANGE_MM = Object.freeze([1, 20]);
/** 0.1 毫米，遠小於擦除範圍。 */
const MIN_STEP_MM = 0.1;

/** 把筆尖的移動變成一段段的擦除，單位是像素。擦除範圍在螢幕上的大小固定，所以放大後可以擦得更細。 */
export class PageEraser {
  /** 擦除中的筆尖位置。null 代表沒有在擦除。 */
  position = null;
  /** 這次擦除實際使用的直徑，單位是螢幕上的毫米。 */
  diameterMm = DEFAULT_ERASER_DIAMETER_MM;
  #mode = 'whole';
  #lastErased = null;

  /** sweep(from, to, radius, mode)：擦掉兩點之間的範圍。finish()：這次擦除結束。 */
  constructor({ mmToScreen, sweep, finish = () => {}, isPaused = () => false }) {
    Object.assign(this, { mmToScreen, sweep, finish, isPaused });
  }

  /** mode 是 'whole' 或 'partial'，與大小都在下筆時決定，途中不會改變。partialDiameterMm 只用於局部擦除。 */
  start(at, mode, partialDiameterMm) {
    if (this.isPaused()) return;
    this.#mode = mode;
    this.diameterMm = mode === 'partial'
      ? clamp(partialDiameterMm, ...ERASER_DIAMETER_RANGE_MM)
      : DEFAULT_ERASER_DIAMETER_MM;
    this.#erase(at, at);
  }

  moveTo(to) {
    if (!this.position) return;
    this.position = to;
    // 筆停著時每秒仍會回報數百個幾乎相同的點，累積到一定距離再處理。
    const moved = hypot(to.x - this.#lastErased.x, to.y - this.#lastErased.y);
    if (moved >= this.mmToScreen(MIN_STEP_MM)) this.#erase(this.#lastErased, to);
  }

  /** 途中呼叫也可以：之後到下次下筆為止都不再擦除。 */
  end() {
    this.position = null;
    this.finish();
  }

  /** 檢查兩個取樣點之間的整段路徑，快速劃過才不會漏掉筆跡。 */
  #erase(from, to) {
    this.position = to;
    this.#lastErased = to;
    this.sweep(from, to, this.mmToScreen(this.diameterMm / 2), this.#mode);
  }
}

// ---- 一筆筆跡 ----

/** 橡皮擦從 from 移動到 to 掃過的範圍，兩端是半徑 radius 的圓。 */
export function createSweep(from, to, radius) {
  const bounds = {
    left: min(from.x, to.x) - radius,
    top: min(from.y, to.y) - radius,
    right: max(from.x, to.x) + radius,
    bottom: max(from.y, to.y) + radius,
  };
  return { from, to, radius, bounds };
}

/** 計算橡皮擦切掉一筆筆跡的哪些區間。paths 是舊格式的擦除路徑，被它們清掉的地方看不見，不可再算是碰到。 */
export class StrokeCutter {
  #x;
  #y;
  #last;
  #halfWidth;
  #paths;
  #hidden = null;
  /** 虛線或點線的排列，實線為 null。 */
  #layout;

  constructor(raw, halfWidth, paths = [], pattern = null) {
    this.#x = raw.x;
    this.#y = raw.y;
    this.#last = raw.x.length - 1;
    this.#halfWidth = halfWidth;
    this.#paths = paths;
    this.#layout = pattern ? new PatternLayout(raw, pattern, halfWidth * 2) : null;
  }

  kept(ranges) {
    return kept(ranges, this.#last);
  }

  /** 切掉 ranges 之後，是否已經什麼都看不見。 */
  isGone(ranges) {
    return this.#visible(ranges).every((it) => this.#isBlank(it));
  }

  /** 要畫的每一段，虛線與點線的間隔和沒有切開時相同。 */
  drawn(ranges) {
    return this.#layout ? this.kept(ranges).flatMap((it) => this.#layout.piecesOf(it)) : this.kept(ranges);
  }

  /** 只剩下虛線的空白，什麼都看不見。 */
  #isBlank(piece) {
    return this.#layout !== null && this.#layout.piecesOf(piece).length === 0;
  }

  /** 已經切掉 ranges 的筆跡再被 sweep 擦過之後的區間。沒有碰到看得見的部分時為 null。 */
  cut(ranges, sweep, countsGaps = false) {
    // 先看有沒有碰到，大多數的筆跡到這裡就結束。
    const reached = this.#reachedBy(sweep, sweep.radius + this.#halfWidth * REACH_IN_HALF_WIDTHS)
      .filter((it) => countsGaps || !this.#layout || this.#layout.touchesInk(it));
    if (reached.length === 0) return null;
    const before = this.#visible(ranges);
    // 橡皮擦很大時，同一次擦除會反覆經過已經擦光的筆跡。
    if (before.length === 0) return null;
    const merged = mergedWith(ranges, reached.map((it) => this.#widenedWithin(it, before)));
    const after = this.#visible(merged);
    if (after.length === before.length && this.#lengthOf(before) - this.#lengthOf(after) < MIN_CHANGE) return null;
    // 只清除這一步產生的碎段。使用者本來就寫的點與短筆畫沒有被擦到，不可消失。
    const minPiece = max(MIN_PIECE, this.#halfWidth);
    const isKnown = (piece) => before.some((it) => it.start === piece.start && it.end === piece.end);
    return mergedWith(merged, after.filter((it) => !isKnown(it) && (this.#extentOf(it) < minPiece || this.#isBlank(it))));
  }

  #visible(ranges) {
    this.#hidden ??= this.#paths.length === 0 ? [] : this.#hiddenByPaths();
    return gaps(mergedWith(ranges, this.#hidden), this.#last);
  }

  /** 切在一段的中間時，確保切口夠寬。碰到既有的切口或頭尾時不必加寬，否則會擦掉沒碰到的地方。 */
  #widenedWithin(cut, visible) {
    const piece = visible.find((it) => it.start < cut.start && cut.end < it.end);
    if (!piece) return cut;
    const missing = this.#halfWidth * MIN_CUT_IN_HALF_WIDTHS - this.#lengthBetween(cut.start, cut.end);
    if (missing <= 0) return cut;
    return range(
      max(this.#moved(cut.start, -missing / 2), piece.start),
      min(this.#moved(cut.end, missing / 2), piece.end),
    );
  }

  /** 中心線與 sweep 的中線距離在 reach 以內的區間。 */
  #reachedBy(sweep, reach) {
    const x = this.#x;
    const y = this.#y;
    const { from, to, bounds } = sweep;
    if (this.#last === 0) {
      return distanceSquared(x[0], y[0], from, to) <= reach * reach ? [range(0, 0)] : [];
    }
    const margin = reach - sweep.radius;
    const left = bounds.left - margin;
    const top = bounds.top - margin;
    const right = bounds.right + margin;
    const bottom = bounds.bottom + margin;
    const found = [];
    for (let i = 0; i < this.#last; i++) {
      const x0 = x[i], x1 = x[i + 1], y0 = y[i], y1 = y[i + 1];
      const isFar = (x0 < left && x1 < left) || (x0 > right && x1 > right) ||
        (y0 < top && y1 < top) || (y0 > bottom && y1 > bottom);
      if (isFar) continue;
      const part = reachOf(x0, y0, x1, y1, from, to, reach);
      if (!part) continue;
      const { start, end } = range(i + part.start, i + part.end);
      const previous = found.at(-1);
      if (previous && previous.end === start) previous.end = end;
      else found.push({ start, end });
    }
    return found;
  }

  /** 整段寬度都被舊路徑清掉的區間。 */
  #hiddenByPaths() {
    const x = this.#x;
    const y = this.#y;
    if (this.#last === 0) return this.#isHiddenAt(0, 0, 0) ? [range(0, 0)] : [];
    const found = [];
    let current = null;
    for (let i = 0; i < this.#last; i++) {
      const dx = x[i + 1] - x[i];
      const dy = y[i + 1] - y[i];
      const length = hypot(dx, dy);
      const steps = max(ceil(length / HIDDEN_SPACING), 1);
      const unitX = length > 0 ? dx / length : 0;
      const unitY = length > 0 ? dy / length : 0;
      for (let step = i === 0 ? 0 : 1; step <= steps; step++) {
        const position = Math.fround(i + step / steps);
        if (!this.#isHiddenAt(position, unitX, unitY)) current = null;
        else if (current) current.end = position;
        else found.push(current = range(position, position));
      }
    }
    return found;
  }

  /** 這個位置橫跨筆寬的每一點是否都被清掉。兩側都擦到、中間卻還留著一條線時不算。 */
  #isHiddenAt(position, unitX, unitY) {
    const isCovered = (px, py) => this.#paths.some((path) => covers(path, px, py));
    const px = lerpAt(this.#x, position);
    const py = lerpAt(this.#y, position);
    const half = this.#halfWidth * REACH_IN_HALF_WIDTHS;
    const steps = max(ceil(half / HIDDEN_SPACING), 1);
    // 頭尾是圓的，超出中心線的部分也要檢查。
    const isTip = position === 0 || position === this.#last;
    for (let step = -steps; step <= steps; step++) {
      const across = half * step / steps;
      if (!isCovered(px - unitY * across, py + unitX * across)) return false;
      if (isTip && !isCovered(px + unitX * across, py + unitY * across)) return false;
    }
    // 沒有方向的筆跡是一個圓點。
    if (unitX === 0 && unitY === 0) {
      return isCovered(px - half, py) && isCovered(px + half, py) && isCovered(px, py - half) && isCovered(px, py + half);
    }
    return true;
  }

  #lengthOf(pieces) {
    return pieces.reduce((total, it) => total + this.#lengthBetween(it.start, it.end), 0);
  }

  #lengthBetween(start, end) {
    let total = 0;
    this.#forEachLine(start, end, (x0, y0, x1, y1) => { total += hypot(x1 - x0, y1 - y0); });
    return total;
  }

  /** 外框的對角線長。停筆時的抖動會讓長度變長，所以碎段要看範圍，不看長度。 */
  #extentOf(piece) {
    let left = lerpAt(this.#x, piece.start), right = left;
    let top = lerpAt(this.#y, piece.start), bottom = top;
    this.#forEachLine(piece.start, piece.end, (_x, _y, x, y) => {
      left = min(left, x);
      right = max(right, x);
      top = min(top, y);
      bottom = max(bottom, y);
    });
    return hypot(right - left, bottom - top);
  }

  #forEachLine(start, end, action) {
    const x = this.#x;
    const y = this.#y;
    let fromX = lerpAt(x, start);
    let fromY = lerpAt(y, start);
    for (let i = floor(start) + 1; i < ceil(end); i++) {
      action(fromX, fromY, x[i], y[i]);
      fromX = x[i];
      fromY = y[i];
    }
    action(fromX, fromY, lerpAt(x, end), lerpAt(y, end));
  }

  /** 從 index 沿著筆跡移動 distance，負數代表往起點。不會超出頭尾。 */
  #moved(index, distance) {
    const x = this.#x;
    const y = this.#y;
    const forward = distance >= 0;
    let position = index;
    let rest = Math.abs(distance);
    while (rest > 0) {
      const i = forward ? floor(position) : ceil(position) - 1;
      if (i < 0 || i >= this.#last) break;
      const length = hypot(x[i + 1] - x[i], y[i + 1] - y[i]);
      const available = (forward ? i + 1 - position : position - i) * length;
      if (rest < available) return position + (forward ? rest : -rest) / length;
      rest -= available;
      position = forward ? i + 1 : i;
    }
    return position;
  }
}

/** 一段直線落在膠囊形範圍內的比例，沒有時為 null。膠囊是凸的，所以兩個圓與中間長方形各自的範圍合起來一定是連續的一段。 */
function reachOf(x, y, x1, y1, from, to, reach) {
  const dx = x1 - x;
  const dy = y1 - y;
  let start = Infinity;
  let end = -Infinity;
  const include = (a, b) => {
    const low = max(a, 0);
    const high = min(b, 1);
    if (low > high) return;
    start = min(start, low);
    end = max(end, high);
  };

  const crossCircle = (center) => {
    const fx = x - center.x;
    const fy = y - center.y;
    const a = dx * dx + dy * dy;
    const c = fx * fx + fy * fy - reach * reach;
    if (a === 0) {
      if (c <= 0) include(0, 1);
      return;
    }
    const b = fx * dx + fy * dy;
    const discriminant = b * b - a * c;
    if (discriminant < 0) return;
    const root = Math.sqrt(discriminant);
    include((-b - root) / a, (-b + root) / a);
  };

  crossCircle(from);
  if (to.x !== from.x || to.y !== from.y) {
    crossCircle(to);
    const length = hypot(to.x - from.x, to.y - from.y);
    const ux = (to.x - from.x) / length;
    const uy = (to.y - from.y) / length;
    const fx = x - from.x;
    const fy = y - from.y;
    // 依序是沿著移動方向、垂直於移動方向的限制。
    const along = within(fx * ux + fy * uy, dx * ux + dy * uy, 0, length);
    const across = within(fy * ux - fx * uy, dy * ux - dx * uy, -reach, reach);
    if (along && across) include(max(along[0], across[0]), min(along[1], across[1]));
  }
  if (end < start) return null;
  return { start: start < ROUNDING ? 0 : start, end: end > 1 - ROUNDING ? 1 : end };
}

/** `value + t * slope` 介於 low 與 high 之間的 t。 */
function within(value, slope, low, high) {
  if (slope === 0) return value >= low && value <= high ? [0, 1] : null;
  const a = (low - value) / slope;
  const b = (high - value) / slope;
  return a < b ? [a, b] : [b, a];
}

/** 合併成由小到大、互不重疊也不相連的區間。 */
export function mergedWith(ranges, added) {
  if (added.length === 0) return ranges;
  const merged = [];
  for (const { start, end } of [...ranges, ...added].sort((a, b) => a.start - b.start)) {
    const previous = merged.at(-1);
    if (!previous || start > previous.end) merged.push({ start, end });
    else if (end > previous.end) previous.end = end;
  }
  return merged;
}

function kept(ranges, last) {
  if (ranges.length > 0 && ranges.at(-1).end > last) throw new RangeError('擦除範圍超出筆跡');
  return gaps(ranges, last);
}

/** 從 0 到 last 之間沒有被切掉的區間。 */
function gaps(ranges, last) {
  const found = [];
  let from = 0;
  for (const { start, end } of ranges) {
    if (start > from) found.push({ start: from, end: start });
    from = max(from, end);
  }
  // 只有一點的筆跡，起點就是終點。
  if (from < last || ranges.length === 0) found.push({ start: from, end: last });
  return found;
}

function covers({ diameter, points }, px, py) {
  const limit = diameter * diameter / 4;
  if (points.length === 1) return distanceSquared(px, py, points[0], points[0]) <= limit;
  for (let i = 1; i < points.length; i++) {
    if (distanceSquared(px, py, points[i - 1], points[i]) <= limit) return true;
  }
  return false;
}

/** 與 from 到 to 線段的距離平方。 */
function distanceSquared(px, py, from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const fx = px - from.x;
  const fy = py - from.y;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared > 0 ? clamp((fx * dx + fy * dy) / lengthSquared, 0, 1) : 0;
  return (fx - t * dx) ** 2 + (fy - t * dy) ** 2;
}
