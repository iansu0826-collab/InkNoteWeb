// 圈選與變換的計算（SelectionGeometry.kt、StrokeTransform.kt、InkSelection.kt、AngleLabel.kt）。
// 除了選取框（selectionFrame、angleLabelPosition）使用畫面像素，其餘都是頁面單位。
// 角度由 x 軸轉向 y 軸，在畫面上是順時針。
import { A4, PaperLayout, paperRect, samePaper } from '../core/paper.js';
import { mm } from '../core/units.js';
import { settingsFor } from '../core/pens.js';
import { decodeInputs, encodeInputs } from '../format/strokeInput.js';
import { decodeErasures, encodeErasures } from '../format/erasures.js';
import { keptRanges } from './eraser.js';

const f = Math.fround;
const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

/** 移動超過這個距離才算拖曳。以下的毫米都是螢幕上的實際大小，與縮放比例無關。 */
export const DRAG_SLOP_MM = 0.5;
/** 圈的取樣間隔。 */
export const LASSO_SPACING_MM = 0.3;
/** 比這更小的圈當作誤觸。 */
export const MIN_LASSO_MM = 1.5;
/** 連續貼上時每次錯開的距離。 */
export const PASTE_STEP_MM = 3;
/** 錯開這麼多次之後從頭開始，才不會一直往角落跑。 */
export const MAX_PASTE_STEPS = 10;
/** 抓得到把手的範圍，直徑 7 毫米。 */
export const HANDLE_REACH_MM = 3.5;
/** 外框與筆跡之間的空隙。 */
export const FRAME_PADDING_MM = 1;
/** 外框的最小邊長，扣掉兩個角的把手後還要有地方可以拖曳。 */
export const MIN_FRAME_MM = 11;
/** 旋轉把手與外框的距離。 */
export const ROTATE_DISTANCE_MM = 8;
export const MIN_WIDTH_MICROMETERS = 20;
export const MAX_WIDTH_MICROMETERS = 10_000;

/** 縮小後至少留下的長度，1 毫米。再小就很難選到。 */
const MIN_SCALED_SIZE = 10;

// ---- 長方形與線段 ----

const subtract = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const centerOf = (r) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });
const contains = (r, p) => p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom;
const overlaps = (a, b) => a.right > b.left && b.right > a.left && a.bottom > b.top && b.bottom > a.top;
const isOnPage = (p, paper) => p.x >= 0 && p.x <= paper.width && p.y >= 0 && p.y <= paper.height;
const cornersOf = ({ left, top, right, bottom }) => [
  { x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom },
];

function boundsOf(points) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { x, y } of points) {
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return { left, top, right, bottom };
}

const inflate = (r, by) => ({ left: r.left - by, top: r.top - by, right: r.right + by, bottom: r.bottom + by });

const union = (rects) => rects.length === 0 ? null : rects.reduce((a, b) => ({
  left: Math.min(a.left, b.left), top: Math.min(a.top, b.top),
  right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom),
}));

/** 線段上最靠近 point 的一點。 */
function nearest(point, from, to) {
  const along = subtract(to, from);
  const lengthSquared = along.x * along.x + along.y * along.y;
  if (lengthSquared === 0) return from;
  const t = clamp(((point.x - from.x) * along.x + (point.y - from.y) * along.y) / lengthSquared, 0, 1);
  return { x: from.x + along.x * t, y: from.y + along.y * t };
}

const distanceToSegment = (point, from, to) => distance(point, nearest(point, from, to));

/** 線段 a–b 上離線段 c–d 不超過 reach 的一點，相交時是交點。碰不到時為 null。 */
function contact(a, b, c, d, reach) {
  const u = subtract(b, a);
  const v = subtract(d, c);
  const across = u.x * v.y - u.y * v.x;
  if (across !== 0) {
    const w = subtract(c, a);
    const t = (w.x * v.y - w.y * v.x) / across;
    const s = (w.x * u.y - w.y * u.x) / across;
    if (t >= 0 && t <= 1 && s >= 0 && s <= 1) return { x: a.x + u.x * t, y: a.y + u.y * t };
  }
  // 沒有相交時，最近的距離一定發生在其中一個端點。
  if (distanceToSegment(a, c, d) <= reach) return a;
  if (distanceToSegment(b, c, d) <= reach) return b;
  const end = [c, d].find((p) => distanceToSegment(p, a, b) <= reach);
  return end ? nearest(end, a, b) : null;
}

// ---- 變換 ----

// 轉 90 度時 cos 不會剛好是 0，直接去掉誤差，垂直的線才會保持垂直。
const withoutNoise = (value) => (Math.abs(value) < 1e-12 ? 0 : value);

function matrixOf({ scale, radians, dx, dy }) {
  const cosine = scale * withoutNoise(Math.cos(radians));
  const sine = scale * withoutNoise(Math.sin(radians));
  return { mapX: (x, y) => cosine * x - sine * y + dx, mapY: (x, y) => sine * x + cosine * y + dy };
}

export function mapPoint(similarity, { x, y }) {
  const { mapX, mapY } = matrixOf(similarity);
  return { x: f(mapX(x, y)), y: f(mapY(x, y)) };
}

export const translation = (dx, dy) => ({ scale: 1, radians: 0, dx, dy });

/** pivot 留在原處。 */
export function similarityAbout({ x, y }, scale, radians) {
  const { mapX, mapY } = matrixOf({ scale, radians, dx: 0, dy: 0 });
  return { scale, radians, dx: x - mapX(x, y), dy: y - mapY(x, y) };
}

export const rotationAbout = (center, radians) => similarityAbout(center, 1, radians);
export const scalingAbout = (anchor, scale) => similarityAbout(anchor, scale, 0);

/** 先 a 後 b。 */
export function compose(a, b) {
  const { mapX, mapY } = matrixOf(b);
  return { scale: a.scale * b.scale, radians: a.radians + b.radians, dx: mapX(a.dx, a.dy), dy: mapY(a.dx, a.dy) };
}

const movedBy = (similarity, { x, y }) => ({ ...similarity, dx: similarity.dx + x, dy: similarity.dy + y });

/** 什麼都不改變，不必留下復原步驟。 */
export const isIdentity = ({ scale, radians, dx, dy }) => scale === 1 && radians === 0 && dx === 0 && dy === 0;

/** 變換後的外框。旋轉後的四個角可能斜放，所以是包住它們的長方形。 */
export const mapBounds = (similarity, rect) => boundsOf(cornersOf(rect).map((p) => mapPoint(similarity, p)));

// ---- 角度 ----

/** 顯示用的角度，0 到 359。 */
export const degreesOf = (radians) => ((Math.round((radians * 180) / Math.PI) % 360) + 360) % 360;

/** 與 kotlin.math.round 相同，剛好一半時取偶數。 */
function roundHalfEven(value) {
  const low = Math.floor(value);
  const rest = value - low;
  return rest < 0.5 || (rest === 0.5 && low % 2 === 0) ? low : low + 1;
}

/** 換算成 -π 到 π，剛好半圈時不變。 */
export const normalizedAngle = (radians) =>
  Math.abs(radians) <= Math.PI ? radians : radians - roundHalfEven(radians / (2 * Math.PI)) * 2 * Math.PI;

/** 再轉 radians 之後的角度，-π 到 π。轉回原位時剛好是 0，不留下誤差。 */
export function totalTurn(before, radians) {
  const total = normalizedAngle(before + radians);
  return Math.abs(total) < 1e-5 ? 0 : f(total);
}

const SNAP_STEP = Math.PI / 4;
const SNAP_RADIANS = (4 * Math.PI) / 180;

/** 離 45 度的倍數 4 度以內時吸附。要傳入轉動後的總角度，不是這次轉了多少。 */
export function snapAngle(radians) {
  const near = Math.round(radians / SNAP_STEP) * SNAP_STEP;
  return Math.abs(radians - near) <= SNAP_RADIANS ? near : radians;
}

/**
 * 選取的筆跡共同的角度。角度不一致時沒有共同的角度，從 0 開始。
 * turns 是選取後各轉了多少（Map<Stroke, number>，以筆跡物件為鍵），只在角度不一致時使用。
 */
export function selectionAngle(strokes, turns = null) {
  if (strokes.length === 0) return 0;
  const [first] = strokes;
  const degrees = degreesOf(first.radians);
  if (strokes.every((s) => degreesOf(s.radians) === degrees)) return first.radians;
  return turns?.get(first) ?? 0;
}

// ---- 看得見的筆跡 ----

/** 每一筆取幾個點判斷是否被圈住。 */
const SAMPLES_PER_STROKE = 32;

const decoded = new WeakMap();
const inks = new WeakMap();

function rawOf(stroke) {
  let raw = decoded.get(stroke);
  if (!raw) decoded.set(stroke, (raw = decodeInputs(stroke.inputs)));
  return raw;
}

/** 一筆還沒被擦掉的部分。資料損毀時丟出錯誤。 */
export function visibleInk(stroke) {
  let ink = inks.get(stroke);
  if (!ink) inks.set(stroke, (ink = new VisibleInk(stroke)));
  return ink;
}

/** 位置用輸入點的順序表示，2.25 代表第 2 點到第 3 點之間的四分之一處。 */
class VisibleInk {
  #x; #y; #last; #kept; #erasedPaths; #lengths; #samples; #paths; #bounds;

  constructor(stroke) {
    const { x, y } = rawOf(stroke);
    this.#x = x;
    this.#y = y;
    this.#last = x.length - 1;
    this.halfWidth = mm(stroke.widthMicrometers / 1000) / 2;
    this.#erasedPaths = stroke.erasures ? decodeErasures(stroke.erasures).paths : [];
    const kept = stroke.erasures ? keptRanges(stroke) : [];
    // 理論上不會有完全擦光卻還在的筆跡。真的發生時當作沒擦過，至少選得到。
    this.#kept = kept.length > 0 ? kept : [{ start: 0, end: this.#last }];
  }

  /** 中線上的點，沿著長度平均分布。筆停住的地方有很多輸入點，直接使用時比重會不正確。 */
  get samples() {
    if (!this.#samples) {
      const all = this.#sample();
      const visible = all.filter((p) => this.isKept(p));
      this.#samples = visible.length > 0 ? visible : all;
    }
    return this.#samples;
  }

  /** 每一段沒被擦掉的中線。舊格式的擦除路徑要另外用 isKept 判斷。 */
  get paths() {
    return (this.#paths ??= this.#kept.map(({ start, end }) => {
      const points = [this.#at(start)];
      for (let i = Math.floor(start) + 1; i < Math.ceil(end); i++) points.push(this.#point(i));
      if (end > start) points.push(this.#at(end));
      return points;
    }));
  }

  /** 外框，包含線條的粗細。 */
  get bounds() {
    if (!this.#bounds) {
      let points = this.paths.flat();
      // 輸入點之間可能相隔很遠，擦過後要用取樣點補足。
      if (this.#erasedPaths.length > 0) points = [...points.filter((p) => this.isKept(p)), ...this.samples];
      this.#bounds = inflate(boundsOf(points), this.halfWidth);
    }
    return this.#bounds;
  }

  /** 沒有被舊格式的擦除路徑清掉。 */
  isKept(point) {
    return !this.#erasedPaths.some(({ diameter, points }) =>
      points.some((to, i) => distanceToSegment(point, points[Math.max(i - 1, 0)], to) <= diameter / 2));
  }

  #point(index) {
    return { x: this.#x[index], y: this.#y[index] };
  }

  #at(position) {
    const index = clamp(Math.floor(position), 0, this.#last);
    if (index === this.#last) return this.#point(index);
    const t = position - index;
    return {
      x: this.#x[index] + (this.#x[index + 1] - this.#x[index]) * t,
      y: this.#y[index] + (this.#y[index + 1] - this.#y[index]) * t,
    };
  }

  #lengthAt(position) {
    const index = clamp(Math.floor(position), 0, this.#last);
    if (index === this.#last) return this.#lengths[index];
    return this.#lengths[index] + (this.#lengths[index + 1] - this.#lengths[index]) * (position - index);
  }

  /** 全部大約取 SAMPLES_PER_STROKE 點，每一段至少一點。 */
  #sample() {
    const last = this.#last;
    const lengths = (this.#lengths = new Float64Array(last + 1));
    for (let i = 1; i <= last; i++) {
      lengths[i] = lengths[i - 1] + Math.hypot(this.#x[i] - this.#x[i - 1], this.#y[i] - this.#y[i - 1]);
    }
    const spans = this.#kept.map(({ start, end }) => [this.#lengthAt(start), this.#lengthAt(end)]);
    const spacing = spans.reduce((sum, [from, to]) => sum + (to - from), 0) / SAMPLES_PER_STROKE;
    const samples = [];
    let index = 0;
    for (const [from, to] of spans) {
      const steps = spacing > 0 ? Math.max(Math.ceil(f((to - from) / spacing)), 1) : 1;
      for (let step = 0; step < steps; step++) {
        const length = from + ((to - from) * (step + 0.5)) / steps;
        while (index < last - 1 && lengths[index + 1] < length) index++;
        const segment = index === last ? 0 : lengths[index + 1] - lengths[index];
        samples.push(this.#at(index + (segment > 0 ? clamp((length - lengths[index]) / segment, 0, 1) : 0)));
      }
    }
    return samples;
  }
}

/** 所有筆跡看得見的範圍，含線寬。沒有筆跡時為 null。 */
export const strokesBounds = (strokes) => union(strokes.map((s) => visibleInk(s).bounds));

// ---- 圈選 ----

const BANDS = 64;

/** 手畫的圈，頭尾自動相連。用繞行圈數判斷，頭尾重疊的地方才不會被當成圈外。 */
export class LassoArea {
  #points;
  #paper;
  /** 每個橫帶經過哪些邊，以邊的終點編號表示。圈住整頁時不必每次檢查上千個邊。 */
  #edges = Array.from({ length: BANDS }, () => []);

  constructor(points, paper = A4) {
    this.#points = points;
    this.#paper = paper;
    this.bounds = boundsOf(points);
    points.forEach((to, i) => {
      const from = points.at(i - 1);
      const end = this.#bandAt(Math.max(from.y, to.y));
      for (let band = this.#bandAt(Math.min(from.y, to.y)); band <= end; band++) this.#edges[band].push(i);
    });
  }

  #bandAt(y) {
    const height = this.bounds.bottom - this.bounds.top;
    return height > 0 ? clamp(Math.floor(((y - this.bounds.top) / height) * BANDS), 0, BANDS - 1) : 0;
  }

  contains(point) {
    if (!contains(this.bounds, point)) return false;
    let winding = 0;
    for (const i of this.#edges[this.#bandAt(point.y)]) {
      const from = this.#points.at(i - 1);
      const to = this.#points[i];
      if (from.y <= point.y === to.y <= point.y) continue;
      const side = (to.x - from.x) * (point.y - from.y) - (point.x - from.x) * (to.y - from.y);
      if (to.y > from.y && side < 0) winding++;
      if (to.y < from.y && side > 0) winding--;
    }
    return winding !== 0;
  }

  /** 看得見的部分有一半以上在圈內。超出頁面的不算；全部都超出時仍要選得到，才能移回來。 */
  mostlyContains(ink) {
    const onPage = ink.samples.filter((p) => isOnPage(p, this.#paper));
    const samples = onPage.length > 0 ? onPage : ink.samples;
    return samples.filter((p) => this.contains(p)).length * 2 > samples.length;
  }

  /** 畫出的線碰到它，或它有一半以上在圈內。 */
  selects(ink) {
    return this.mostlyContains(ink) || this.touches(ink);
  }

  /** 畫出的線是否碰到看得見的筆跡，包含筆跡的粗細。頭尾自動相連的那一段與頁面外的部分不算。 */
  touches(ink) {
    return ink.paths.some((path) =>
      path.length === 1
        ? this.#touchesLine(ink, path[0], path[0])
        : path.some((to, i) => i > 0 && this.#touchesLine(ink, path[i - 1], to)));
  }

  #touchesLine(ink, a, b) {
    const reach = ink.halfWidth;
    const top = Math.min(a.y, b.y) - reach;
    const bottom = Math.max(a.y, b.y) + reach;
    const left = Math.min(a.x, b.x) - reach;
    const right = Math.max(a.x, b.x) + reach;
    const { bounds } = this;
    if (bottom < bounds.top || top > bounds.bottom || right < bounds.left || left > bounds.right) return false;
    const end = this.#bandAt(bottom);
    for (let band = this.#bandAt(top); band <= end; band++) {
      for (const i of this.#edges[band]) {
        if (i === 0) continue;
        const from = this.#points[i - 1];
        const to = this.#points[i];
        if (Math.max(from.x, to.x) < left || Math.min(from.x, to.x) > right) continue;
        if (Math.max(from.y, to.y) < top || Math.min(from.y, to.y) > bottom) continue;
        const point = contact(a, b, from, to, reach);
        if (point && isOnPage(point, this.#paper) && ink.isKept(point)) return true;
      }
    }
    return false;
  }
}

/**
 * 選取的筆跡編號，順序與 strokes 相同。不認得筆刷的筆跡沒有顯示，所以不選。
 * zoom 用來判斷圈是否小到像誤觸（螢幕上 1.5 毫米），1 是實際尺寸。
 */
export function lassoSelect(strokes, path, zoom = 1, paper = A4) {
  if (path.length < 2) return [];
  const area = new LassoArea(path, paper);
  const { left, top, right, bottom } = area.bounds;
  if (Math.max(right - left, bottom - top) < mm(MIN_LASSO_MM) / zoom) return [];
  return strokes
    .filter((s) => settingsFor(s.penName, s.penVersion) !== null)
    .filter((s) => overlaps(visibleInk(s).bounds, area.bounds) && area.selects(visibleInk(s)))
    .map((s) => s.id);
}

// ---- 改變筆跡 ----

/** 方向角必須小於一整圈，用相同的 Float 數值比較。 */
const FULL_TURN = f(2 * Math.PI);

const bits = new DataView(new ArrayBuffer(4));

/** 下一個比較大的 Float。 */
function nextUp(value) {
  if (Number.isNaN(value) || value === Infinity) return value;
  if (value === 0) return 2 ** -149;
  bits.setFloat32(0, value);
  bits.setInt32(0, bits.getInt32(0) + (value > 0 ? 1 : -1));
  return bits.getFloat32(0);
}

function turnedOrientation(orientation, radians) {
  const rest = (orientation + radians) % (2 * Math.PI);
  const turned = f(rest < 0 ? rest + 2 * Math.PI : rest);
  // 轉成 Float 時可能進位成一整圈。
  return turned >= FULL_TURN ? 0 : turned;
}

function transformRaw(raw, by) {
  const { mapX, mapY } = matrixOf(by);
  const size = raw.x.length;
  const x = new Float32Array(size);
  const y = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    x[i] = mapX(raw.x[i], raw.y[i]);
    y[i] = mapY(raw.x[i], raw.y[i]);
    // Ink 不接受重複的點。縮小後兩點可能變成同一個位置，但不能刪掉：擦除的區間是用點的順序記錄的。
    const wasApart = i > 0 && (raw.x[i] !== raw.x[i - 1] || raw.y[i] !== raw.y[i - 1]);
    if (wasApart && x[i] === x[i - 1] && y[i] === y[i - 1]) x[i] = nextUp(x[i]);
  }
  const orientation = raw.orientation && by.radians !== 0
    ? raw.orientation.map((value) => turnedOrientation(value, by.radians))
    : raw.orientation;
  return { ...raw, x, y, orientation };
}

function transformErasures(bytes, by) {
  const { paths, ranges } = decodeErasures(bytes);
  return encodeErasures({
    paths: paths.map(({ diameter, points }) => ({
      diameter: f(diameter * by.scale),
      points: points.map((p) => mapPoint(by, p)),
    })),
    ranges,
  });
}

/** 線條粗細與舊格式的擦除路徑跟著縮放，方向角跟著旋轉。時間、筆壓與傾斜不變，筆觸才會和原本一樣。 */
export function transformStroke(stroke, similarity, { id = stroke.id, createdAt = stroke.createdAt } = {}) {
  return {
    ...stroke,
    id,
    createdAt,
    inputs: encodeInputs(transformRaw(rawOf(stroke), similarity)),
    erasures: stroke.erasures ? transformErasures(stroke.erasures, similarity) : null,
    widthMicrometers: Math.round(stroke.widthMicrometers * similarity.scale),
    radians: totalTurn(stroke.radians, similarity.radians),
  };
}

const STYLE_KEYS = ['widthMicrometers', 'color', 'pressurePercent'];

/** style 只需要包含想改的項目。沒有改變時回傳原本的物件，不必留下復原步驟。 */
export function restyleStroke(stroke, style) {
  const changed = { ...stroke };
  for (const key of STYLE_KEYS) if (style[key] !== undefined) changed[key] = style[key];
  if (style.widthMicrometers !== undefined) {
    changed.widthMicrometers = clamp(style.widthMicrometers, MIN_WIDTH_MICROMETERS, MAX_WIDTH_MICROMETERS);
  }
  return STYLE_KEYS.every((key) => changed[key] === stroke[key]) ? stroke : changed;
}

/**
 * 可以縮放的倍率 { min, max }，一定包含 1。粗細會一起縮放，所以要留在允許的範圍；放大後也不可超過一頁。
 * size 是選取範圍 { width, height }，頁面單位。
 */
export function scaleLimits(widthsMicrometers, { width, height }, paper = A4) {
  const smallest = Math.max(
    MIN_WIDTH_MICROMETERS / Math.min(...widthsMicrometers), MIN_SCALED_SIZE / Math.max(width, height));
  const largest = Math.min(
    MAX_WIDTH_MICROMETERS / Math.max(...widthsMicrometers), paper.width / width, paper.height / height);
  return { min: Math.min(smallest, 1), max: Math.max(largest, 1) };
}

// ---- 放下與貼上 ----

/** 包含 point 的紙張。不在任何紙張上時是最近的一張。papers 不可為空。 */
export function nearestPaper(point, papers) {
  const away = papers.map((r) =>
    distance(point, { x: clamp(point.x, r.left, r.right), y: clamp(point.y, r.top, r.bottom) }));
  return away.indexOf(Math.min(...away));
}

/** 要移動多少，才會讓 content 完全在 paper 內。比紙張大的方向則置中。 */
export function shiftInto(paper, content) {
  const shift = (low, high, min, max) => {
    if (high - low >= max - min) return (min + max - low - high) / 2;
    if (low < min) return min - low;
    return high > max ? max - high : 0;
  };
  return {
    x: shift(content.left, content.right, paper.left, paper.right),
    y: shift(content.top, content.bottom, paper.top, paper.bottom),
  };
}

/** 第 index 頁的紙張，以第 origin 頁的頁面座標表示。 */
const paperAt = (layout, index, origin) => {
  const from = layout.originOf(origin), to = layout.originOf(index), { width, height } = layout.sizeOf(index);
  const left = to.x - from.x, top = to.y - from.y;
  return { left, top, right: left + width, bottom: top + height };
};

/** 拖到紙張外面的筆跡會看不見，所以必要時整組往回移，相對位置不變。strokeBounds 是每一筆變換前的外框。 */
function settle(bounds, by, papers, strokeBounds) {
  const dropped = mapBounds(by, bounds);
  const paper = papers[nearestPaper(centerOf(dropped), papers)];
  if (!contains(paper, centerOf(dropped))) return movedBy(by, shiftInto(paper, dropped));
  const stack = union(papers);
  const isVisible = strokeBounds.every((r) => overlaps(mapBounds(by, r), stack));
  return isVisible ? by : movedBy(by, shiftInto(stack, dropped));
}

/**
 * 只有一頁時，放下後的位置。bounds 是變換前的範圍，strokes 是選取的筆跡。
 * 中心留在紙上而且每一筆都看得見時不變，否則整組移回紙內。
 * 沒有給 strokes 時無法確認每一筆都看得見，所以超出紙張就移回。
 */
export function limitToPage(bounds, similarity, strokes = null, paper = A4) {
  if (strokes) return settle(bounds, similarity, [paperRect(paper)], strokes.map((s) => visibleInk(s).bounds));
  return movedBy(similarity, shiftInto(paperRect(paper), mapBounds(similarity, bounds)));
}

/**
 * 可以拖到其他頁時，每一筆放下後的位置。strokes 都在第 pageIndex 頁，similarity 也用這一頁的座標。
 * 回傳 { similarity, placements: { stroke, pageIndex, similarity }[] }：外層的是整組移回紙內之後的，
 * placements 的已換算成新頁面的座標，可直接交給 transformStroke。筆跡歸到中心所在的頁面，順序不變。
 * sizes 是每一頁的紙張，只給數字時都是 A4。
 */
export function placeOnPages(strokes, similarity, pageIndex, sizes) {
  if (strokes.length === 0) return { similarity, placements: [] };
  const layout = new PaperLayout(Array.isArray(sizes) ? sizes : Array(sizes).fill(A4));
  const papers = layout.papers.map((_, index) => paperAt(layout, index, pageIndex));
  const settled = settle(strokesBounds(strokes), similarity, papers, strokes.map((s) => visibleInk(s).bounds));
  const placements = strokes.map((stroke) => {
    const bounds = mapBounds(settled, visibleInk(stroke).bounds);
    const index = nearestPaper(centerOf(bounds), papers);
    // 整筆落在兩頁之間的空隙時，移到最近的頁面邊緣。
    const nudge = overlaps(bounds, papers[index]) ? { x: 0, y: 0 } : shiftInto(papers[index], bounds);
    return {
      stroke,
      pageIndex: index,
      similarity: movedBy(settled, { x: nudge.x - papers[index].left, y: nudge.y - papers[index].top }),
    };
  });
  return { similarity: settled, placements };
}

/** 這一次貼上的位置與第幾份：停在同一個地方連續貼上時才增加。last 是上一次的，沒有時為 null。 */
export function nextPaste(last, pageId, { x, y }) {
  const isSamePlace = last !== null && last.pageId === pageId && last.center.x === x && last.center.y === y;
  return { pageId, center: { x, y }, step: ((isSamePlace ? last.step : 0) % MAX_PASTE_STEPS) + 1 };
}

/**
 * 貼上的位置：看得見的紙張中央，在同一個地方連續貼上時每次往右下再錯開一點，整組留在紙內。
 *
 * bounds：剪貼簿筆跡的 strokesBounds。pageId：貼到哪一頁。
 * center：這一頁看得見的部分的中央，頁面座標；null 代表頁面中央。
 * from：原本的紙張，與 paper 不同而且放不下時縮小；省略時不縮小。
 * last：上一次回傳的 paste，複製或剪下之後要改回 null。zoom：1 是實際尺寸，錯開的距離以螢幕為準。
 * 回傳 { similarity, paste }。
 */
export function pastePlacement({ bounds, pageId, center = null, last = null, zoom = 1, paper = A4, from = paper }) {
  const at = center ?? centerOf(paperRect(paper)), paste = nextPaste(last, pageId, at);
  const apart = (mm(PASTE_STEP_MM) * paste.step) / zoom;
  const middle = centerOf(bounds);
  const scale = samePaper(from, paper) ? 1 : Math.min(1, paper.width / (bounds.right - bounds.left), paper.height / (bounds.bottom - bounds.top));
  const moved = movedBy(scalingAbout(middle, scale), { x: at.x + apart - middle.x, y: at.y + apart - middle.y });
  return {
    similarity: movedBy(moved, shiftInto(paperRect(paper), mapBounds(moved, bounds))),
    paste,
  };
}

// ---- 選取框（畫面像素） ----

const angleTo = (from, to) => Math.atan2(to.y - from.y, to.x - from.x);

/**
 * 選取的外框與把手。content 是選取範圍，pixelsPerMm 是螢幕上 1 毫米的像素，viewport 是畫布的 { width, height }。
 * 回傳 { content, rect, corners, rotateBase, rotateHandle, outer, reach }；corners 的鍵與 handleAt 的結果相同。
 */
export function selectionFrame(content, pixelsPerMm, viewport) {
  const reach = HANDLE_REACH_MM * pixelsPerMm;
  const padded = inflate(content, FRAME_PADDING_MM * pixelsPerMm);
  const spareX = Math.max(0, MIN_FRAME_MM * pixelsPerMm - (padded.right - padded.left)) / 2;
  const spareY = Math.max(0, MIN_FRAME_MM * pixelsPerMm - (padded.bottom - padded.top)) / 2;
  const rect = {
    left: padded.left - spareX, top: padded.top - spareY, right: padded.right + spareX, bottom: padded.bottom + spareY,
  };
  const [topLeft, topRight, bottomRight, bottomLeft] = cornersOf(rect);
  // 旋轉把手通常在上方，放不下時才移到下方；外框比畫面還大時只能放在框內。
  const away = ROTATE_DISTANCE_MM * pixelsPerMm;
  let base = rect.top;
  let y = rect.top - away;
  if (y - reach < 0) {
    if (rect.bottom + away + reach <= viewport.height) {
      base = rect.bottom;
      y = rect.bottom + away;
    } else {
      y = Math.max(rect.top, 0) + away;
    }
  }
  const visibleLeft = Math.max(rect.left, 0);
  const visibleRight = Math.min(rect.right, viewport.width);
  const x = visibleLeft < visibleRight ? (visibleLeft + visibleRight) / 2 : centerOf(rect).x;
  const rotateHandle = { x, y };
  return {
    content,
    rect,
    corners: { topLeft, topRight, bottomRight, bottomLeft },
    rotateBase: { x, y: base },
    rotateHandle,
    // 包含把手的範圍，選單要避開它。
    outer: union([rect, inflate(boundsOf([rotateHandle]), reach)]),
    reach,
  };
}

/** 筆尖抓住哪裡：'rotate'、四個角的名稱、'move'，都不是時為 null。 */
export function handleAt(frame, position) {
  if (distance(position, frame.rotateHandle) <= frame.reach) return 'rotate';
  const [name, away] = Object.entries(frame.corners)
    .map(([key, corner]) => [key, distance(corner, position)])
    .reduce((a, b) => (b[1] < a[1] ? b : a));
  if (away <= frame.reach) return name;
  return contains(frame.rect, position) ? 'move' : null;
}

/**
 * 抓住 handle 從 start 拖到 current 的變換，單位是像素。
 * scales 是 scaleLimits 的結果；turned 是拖動之前的 selectionAngle，對準 45 度的倍數時要算進去。
 */
export function dragSelection(frame, handle, start, current, scales, turned = 0) {
  const center = centerOf(frame.rect);
  const delta = subtract(current, start);
  if (handle === 'move') return translation(delta.x, delta.y);
  if (handle === 'rotate') {
    const turning = angleTo(center, current) - angleTo(center, start);
    return rotationAbout(center, snapAngle(turned + turning) - turned);
  }
  const corner = frame.corners[handle];
  // 對角留在原處。
  const pivot = { x: center.x * 2 - corner.x, y: center.y * 2 - corner.y };
  const diagonal = subtract(corner, pivot);
  const scale = 1 + (delta.x * diagonal.x + delta.y * diagonal.y) / (diagonal.x ** 2 + diagonal.y ** 2);
  return scalingAbout(pivot, clamp(scale, scales.min, scales.max));
}

/**
 * 角度標籤左上角的位置。放在旋轉把手旁邊，避開把手與外框的連線；慣用右手時筆在右下方，所以先試左邊與上面。
 * handle、base 是 rotateHandle、rotateBase；label、viewport 是 { width, height }；gap 是與把手中心的距離。
 */
export function angleLabelPosition(handle, base, label, gap, viewport) {
  const beside = handle.y - label.height / 2;
  const middle = handle.x - label.width / 2;
  const isUpright = Math.abs(handle.y - base.y) >= Math.abs(handle.x - base.x);
  const places = isUpright
    ? [{ x: handle.x - gap - label.width, y: beside }, { x: handle.x + gap, y: beside }]
    : [{ x: middle, y: handle.y - gap - label.height }, { x: middle, y: handle.y + gap }];
  const widest = Math.max(viewport.width - label.width, 0);
  const lowest = Math.max(viewport.height - label.height, 0);
  return places.find((p) => p.x >= 0 && p.x <= widest && p.y >= 0 && p.y <= lowest)
    ?? { x: clamp(places[0].x, 0, widest), y: clamp(places[0].y, 0, lowest) };
}
