// 辨識共用的平面幾何（ShapeGeometry.kt、ShapePath.kt、ShapeRegularizer.kt）。
// 點與向量都是 {x,y}，單位是頁面單位。角度都是度，正的方向由 x 軸往 y 軸。

// ---- 點的運算（Offset） ----

export const plus = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
export const minus = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
export const times = (a, k) => ({ x: a.x * k, y: a.y * k });
export const div = (a, k) => ({ x: a.x / k, y: a.y / k });
export const negate = (a) => ({ x: -a.x, y: -a.y });
/** 向量長度。 */
export const getDistance = (a) => Math.sqrt(a.x * a.x + a.y * a.y);
export const getDistanceSquared = (a) => a.x * a.x + a.y * a.y;
/** 兩點的距離。 */
export const distanceBetween = (a, b) => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
export const isAt = (a, b) => a.x === b.x && a.y === b.y;

export const coerceIn = (v, low, high) => Math.min(Math.max(v, low), high);
const floorMod = (a, n) => ((a % n) + n) % n;
const sum = (values) => values.reduce((a, b) => a + b, 0);

/** 最小值所在的項目，相同時取第一個；沒有項目時為 null。 */
export function minBy(items, of) {
  let best = null;
  let lowest;
  for (const item of items) {
    const value = of(item);
    if (best === null || value < lowest) {
      best = item;
      lowest = value;
    }
  }
  return best;
}

/** 四捨六入，剛好一半時取偶數，與 Kotlin 的 round 相同。 */
function roundHalfEven(v) {
  const low = Math.floor(v);
  const rest = v - low;
  if (rest !== 0.5) return rest < 0.5 ? low : low + 1;
  return low % 2 === 0 ? low : low + 1;
}

// ---- ShapeGeometry ----

/** 兩個方向的外積。 */
export const cross = (a, b) => a.x * b.y - a.y * b.x;

export const dot = (a, b) => a.x * b.x + a.y * b.y;

/** 通過 p 方向 u 與通過 q 方向 v 兩線的交點。夾角小於約 9 度時交點不可靠，回傳 null。 */
export function intersection(p, u, q, v) {
  const sine = cross(u, v) / (getDistance(u) * getDistance(v));
  if (Number.isNaN(sine) || Math.abs(sine) < 0.15) return null;
  return plus(p, times(u, cross(minus(q, p), v) / cross(u, v)));
}

export const center = (v) => div(v.reduce(plus), v.length);

export const unit = (v) => div(v, getDistance(v));

/** 轉 90 度，由 x 軸往 y 軸的方向。 */
export const perpendicular = (v) => ({ x: -v.y, y: v.x });

/** 兩個方向的夾角，0 到 180 度。 */
export const angleBetween = (a, b) =>
  (Math.acos(coerceIn(dot(a, b) / (getDistance(a) * getDistance(b)), -1, 1)) * 180) / Math.PI;

/** 由 x 軸往 y 軸的方向旋轉。 */
export function rotate(v, degrees) {
  const radians = (degrees * Math.PI) / 180;
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  return { x: v.x * c - v.y * s, y: v.x * s + v.y * c };
}

/** 與最近的水平或垂直方向相差幾度，-45 到 45。 */
export function offAxis(v) {
  const angle = (Math.atan2(v.y, v.x) * 180) / Math.PI;
  return angle - roundHalfEven(angle / 90) * 90;
}

/** 單獨一條邊與水平或垂直相差在此角度內時對齊。 */
export const EDGE_SNAP_DEGREES = 5;

/** 整個圖形的方向由好幾條邊一起決定，比單獨一條邊可靠，所以放寬一些。 */
export const SHAPE_SNAP_DEGREES = 7;

/** 單位向量 u 接近水平或垂直時，換成正好水平或垂直。 */
export function snap(u, degrees = SHAPE_SNAP_DEGREES) {
  if (Math.abs(offAxis(u)) > degrees) return u;
  if (Math.abs(u.x) > Math.abs(u.y)) return { x: u.x > 0 ? 1 : -1, y: 0 };
  return { x: 0, y: u.y > 0 ? 1 : -1 };
}

/** 面積。頂點由 x 軸往 y 軸的方向繞時為正。 */
export const signedArea = (v) =>
  sum(v.map((p, i) => cross(minus(p, v[0]), minus(v[(i + 1) % v.length], v[0])))) / 2;

// ---- 端點（Drawing.kt 的 Terminal） ----

/** 這一側沒有任何線的端點時，Terminal.line 的值。 */
export const NO_LINE = -1;

/** 直線的兩端。 */
export function lineTerminals(start, end) {
  const direction = unit(minus(end, start));
  return [
    { line: 0, isEnd: false, isLead: true, root: end, outward: negate(direction) },
    { line: 0, isEnd: true, isLead: true, root: start, outward: direction },
  ];
}

// ---- ShapePath ----

/** 重新取樣後的點數。夠描述八邊形的轉角，又能讓辨識在幾毫秒內完成。 */
const SAMPLES = 96;

const average = (values) => sum(values) / values.length;

/** 等距取樣後的一段筆跡，供圖形辨識使用。x、y 是 Float64Array。 */
export class ShapePath {
  #length;
  #diagonal;

  constructor(x, y) {
    this.x = x;
    this.y = y;
    this.size = x.length;
  }

  at(index) {
    return { x: this.x[index], y: this.y[index] };
  }

  distance(i, j) {
    const dx = this.x[i] - this.x[j];
    const dy = this.y[i] - this.y[j];
    return Math.sqrt(dx * dx + dy * dy);
  }

  get length() {
    if (this.#length === undefined) {
      this.#length = 0;
      for (let i = 1; i < this.size; i++) this.#length += this.distance(i - 1, i);
    }
    return this.#length;
  }

  /** 外框的對角線。 */
  get diagonal() {
    this.#diagonal ??= Math.hypot(
      Math.max(...this.x) - Math.min(...this.x),
      Math.max(...this.y) - Math.min(...this.y),
    );
    return this.#diagonal;
  }

  /** 第 from 到 to 點，包含 to。 */
  slice(from, to) {
    return new ShapePath(this.x.slice(from, to + 1), this.y.slice(from, to + 1));
  }

  reversed() {
    return new ShapePath(this.x.toReversed(), this.y.toReversed());
  }

  /** 去掉停住時的抖動後等距取樣。所有的點都擠在一起時回傳 null。 */
  static from(points) {
    if (points.length < 2) return null;
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    for (const { x, y } of points) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    const minStep = Math.max(3, Math.hypot(right - left, bottom - top) * 0.01);
    const kept = [];
    for (const point of points) {
      if (kept.length === 0 || distanceBetween(point, kept.at(-1)) >= minStep) kept.push(point);
    }
    return kept.length < 2 ? null : resample(kept);
  }
}

function resample(p) {
  const along = new Float64Array(p.length);
  for (let i = 1; i < p.length; i++) along[i] = along[i - 1] + distanceBetween(p[i], p[i - 1]);
  const outX = new Float64Array(SAMPLES);
  const outY = new Float64Array(SAMPLES);
  let end = 1;
  for (let k = 0; k < SAMPLES; k++) {
    const target = (along[p.length - 1] * k) / (SAMPLES - 1);
    while (end < p.length - 1 && along[end] < target) end++;
    const t = coerceIn((target - along[end - 1]) / (along[end] - along[end - 1]), 0, 1);
    outX[k] = p[end - 1].x + (p[end].x - p[end - 1].x) * t;
    outY[k] = p[end - 1].y + (p[end].y - p[end - 1].y) * t;
  }
  return new ShapePath(outX, outY);
}

/** 每段至少跨過這麼多個取樣間隔。 */
const MIN_LINE_STEPS = 4;

const MAX_REFINE_ROUNDS = 10;

/**
 * 把一段筆跡切成幾條直線，讓所有點到各自直線的距離平方和最小。
 *
 * 用累加值讓任何一段的誤差都能直接算出。封閉時索引可以繞回開頭。
 * 切法是 { error, ends }，ends 是各段的端點，比段數多一個；封閉時可能超過點數，代表繞回開頭。
 */
export class LineSplitter {
  #path;
  #n;
  #sumX;
  #sumY;
  #sumXX;
  #sumYY;
  #sumXY;
  #originX;
  #originY;

  constructor(path, closed) {
    const n = path.size;
    const count = closed ? 2 * n : n;
    this.#path = path;
    this.#n = n;
    const sumX = (this.#sumX = new Float64Array(count + 1));
    const sumY = (this.#sumY = new Float64Array(count + 1));
    const sumXX = (this.#sumXX = new Float64Array(count + 1));
    const sumYY = (this.#sumYY = new Float64Array(count + 1));
    const sumXY = (this.#sumXY = new Float64Array(count + 1));
    // 以中心為原點，平方和才不會損失精度。
    this.#originX = average(path.x);
    this.#originY = average(path.y);
    for (let i = 0; i < count; i++) {
      const x = path.x[i % n] - this.#originX;
      const y = path.y[i % n] - this.#originY;
      sumX[i + 1] = sumX[i] + x;
      sumY[i + 1] = sumY[i] + y;
      sumXX[i + 1] = sumXX[i] + x * x;
      sumYY[i + 1] = sumYY[i] + y * y;
      sumXY[i + 1] = sumXY[i] + x * y;
    }
  }

  /** 第 from 到 to 點（含）到最佳直線的距離平方和。 */
  error(from, to) {
    const m = to - from + 1;
    const mx = this.#sumX[to + 1] - this.#sumX[from];
    const my = this.#sumY[to + 1] - this.#sumY[from];
    const xx = this.#sumXX[to + 1] - this.#sumXX[from] - (mx * mx) / m;
    const yy = this.#sumYY[to + 1] - this.#sumYY[from] - (my * my) / m;
    const xy = this.#sumXY[to + 1] - this.#sumXY[from] - (mx * my) / m;
    return Math.max(0, (xx + yy - Math.sqrt((xx - yy) * (xx - yy) + 4 * xy * xy)) / 2);
  }

  /** 一次算出 error(start + i, to)，i 由 MIN_LINE_STEPS 到 limit，放進 out[i]。算法與 error 相同。 */
  #errorsTo(to, start, limit, out) {
    const sumX = this.#sumX;
    const sumY = this.#sumY;
    const sumXX = this.#sumXX;
    const sumYY = this.#sumYY;
    const sumXY = this.#sumXY;
    const endX = sumX[to + 1];
    const endY = sumY[to + 1];
    const endXX = sumXX[to + 1];
    const endYY = sumYY[to + 1];
    const endXY = sumXY[to + 1];
    for (let i = MIN_LINE_STEPS; i <= limit; i++) {
      const from = start + i;
      const m = to - from + 1;
      const mx = endX - sumX[from];
      const my = endY - sumY[from];
      const xx = endXX - sumXX[from] - (mx * mx) / m;
      const yy = endYY - sumYY[from] - (my * my) / m;
      const xy = endXY - sumXY[from] - (mx * my) / m;
      const difference = xx - yy;
      out[i] = Math.max(0, (xx + yy - Math.sqrt(difference * difference + 4 * xy * xy)) / 2);
    }
  }

  /** 最佳直線 { center, direction }，方向與畫的方向相同。 */
  fit(first, last) {
    const n = this.#n;
    const from = first % n;
    const to = from + last - first;
    const m = to - from + 1;
    const mx = this.#sumX[to + 1] - this.#sumX[from];
    const my = this.#sumY[to + 1] - this.#sumY[from];
    const xx = this.#sumXX[to + 1] - this.#sumXX[from] - (mx * mx) / m;
    const yy = this.#sumYY[to + 1] - this.#sumYY[from] - (my * my) / m;
    const xy = this.#sumXY[to + 1] - this.#sumXY[from] - (mx * my) / m;
    const angle = Math.atan2(2 * xy, xx - yy) / 2;
    const direction = { x: Math.cos(angle), y: Math.sin(angle) };
    const drawn = minus(this.#path.at(to % n), this.#path.at(from % n));
    return {
      center: { x: mx / m + this.#originX, y: my / m + this.#originY },
      direction: dot(direction, drawn) < 0 ? negate(direction) : direction,
    };
  }

  /**
   * 從 start 到 end 分別切成 1 到 maxLines 段，相鄰兩段共用一點。
   * 第 k 項是切成 k + 1 段的結果。點數不夠切時誤差為無限大。
   */
  split(start, end, maxLines) {
    const m = end - start + 1;
    const best = Array.from({ length: maxLines }, () => new Float64Array(m).fill(Infinity));
    const previous = Array.from({ length: maxLines }, () => new Int32Array(m));
    // 計算量最大的地方：先算好每一段的誤差，再逐段數比較。
    const lasts = new Float64Array(m);
    for (let j = MIN_LINE_STEPS; j < m; j++) {
      best[0][j] = this.error(start, start + j);
      const limit = j - MIN_LINE_STEPS;
      this.#errorsTo(start + j, start, limit, lasts);
      for (let k = 1; k < maxLines; k++) {
        const before = best[k - 1];
        let lowest = Infinity;
        let from = 0;
        for (let i = MIN_LINE_STEPS; i <= limit; i++) {
          const total = before[i] + lasts[i];
          if (total < lowest) {
            lowest = total;
            from = i;
          }
        }
        best[k][j] = lowest;
        previous[k][j] = from;
      }
    }
    return best.map((errors, k) => {
      const ends = new Array(k + 2).fill(start);
      let at = m - 1;
      for (let line = k; line >= 0; line--) {
        ends[line + 1] = start + at;
        at = previous[line][at];
      }
      return { error: errors[m - 1], ends };
    });
  }

  /**
   * 封閉時，輪流把每個轉角移到誤差最小的位置，直到不再變小。
   * split 的起點固定，沒有剛好落在轉角上時，需要這一步才會準確。
   */
  refine(split) {
    const n = this.#n;
    const sides = split.ends.length - 1;
    if (split.error === Infinity || sides < 3) return split;
    const corners = split.ends.slice(0, sides);
    let moved = true;
    let rounds = 0;
    while (moved && rounds++ < MAX_REFINE_ROUNDS) {
      moved = false;
      for (let i = 0; i < sides; i++) {
        // 換成以 before 為準的連續索引，跨過開頭時才不會出錯。
        const before = corners[(i + sides - 1) % sides] % n;
        const current = before + floorMod(corners[i] - before, n);
        const after = current + floorMod(corners[(i + 1) % sides] - corners[i], n);
        let best = current;
        let lowest = this.#cyclicError(before, current) + this.#cyclicError(current, after);
        for (let j = before + MIN_LINE_STEPS; j <= after - MIN_LINE_STEPS; j++) {
          const error = this.#cyclicError(before, j) + this.#cyclicError(j, after);
          if (error < lowest - 1e-6) {
            lowest = error;
            best = j;
          }
        }
        if (best !== current) moved = true;
        corners[i] = best % n;
      }
    }
    const ends = [corners[0]];
    let error = 0;
    for (let i = 1; i <= sides; i++) {
      ends.push(ends[i - 1] + floorMod(corners[i % sides] - corners[i - 1], n));
      error += this.#cyclicError(ends[i - 1], ends[i]);
    }
    return { error, ends };
  }

  #cyclicError(from, to) {
    return this.error(from % this.#n, (from % this.#n) + to - from);
  }
}

// ---- ShapeRegularizer ----

/** 對邊相差在此角度內視為平行。 */
const PARALLEL_DEGREES = 13;

/** 鄰邊夾角與 90 度相差在此角度內視為直角。 */
const RIGHT_ANGLE_DEGREES = 11;

/** 長短邊的比例在此之內視為等長。 */
const EQUAL_SIDES = 1.14;

/** 頂點偏離正多邊形的程度（均方根，除以半徑）在此之內時轉成正多邊形。 */
const REGULAR_LIMIT = 0.13;

const ratio = (a, b) => Math.max(a, b) / Math.min(a, b);
const isExactlyOnAxis = (u) => Math.min(Math.abs(u.x), Math.abs(u.y)) === 0;
const edgesOf = (v) => v.map((p, i) => minus(v[(i + 1) % v.length], p));
const list = (n, at) => Array.from({ length: n }, (_, i) => at(i));
const shape = (kind, vertices, isFreeform = false) => ({ kind, vertices, isFreeform });

/**
 * 把手繪凸多邊形的頂點整理成工整的圖形，位置與大小貼近原本的頂點。
 * 回傳 { kind, vertices, isFreeform }。vertices 頭尾不重複；isFreeform 代表沒有平行、等長之類的規律，只是把邊拉直。
 */
export function regularize(vertices) {
  if (vertices.length === 3) return shape('TRIANGLE', regularTriangle(vertices));
  if (vertices.length === 4) return regularQuadrilateral(vertices);
  const regular = nearlyRegular(vertices);
  return regular ? shape('POLYGON', regular) : shape('POLYGON', alignEdges(vertices), true);
}

function regularTriangle(v) {
  const sides = edgesOf(v).map(getDistance);
  if (Math.max(...sides) / Math.min(...sides) < EQUAL_SIDES) return regularPolygon(v);

  const angles = list(3, (i) =>
    angleBetween(minus(v[(i + 1) % 3], v[i]), minus(v[(i + 2) % 3], v[i])),
  );
  const widest = angles.indexOf(Math.max(...angles));
  if (Math.abs(angles[widest] - 90) < SHAPE_SNAP_DEGREES) return rightTriangle(v, widest);

  for (let apex = 0; apex < 3; apex++) {
    const left = distanceBetween(v[(apex + 1) % 3], v[apex]);
    const right = distanceBetween(v[(apex + 2) % 3], v[apex]);
    if (ratio(left, right) < 1.08) return isoscelesTriangle(v, apex);
  }
  return alignEdges(v);
}

function rightTriangle(v, corner) {
  const a = minus(v[(corner + 1) % 3], v[corner]);
  const b = minus(v[(corner + 2) % 3], v[corner]);
  const lengthA = getDistance(a);
  const lengthB = getDistance(b);
  const isEqual = ratio(lengthA, lengthB) < EQUAL_SIDES;
  const middle = (lengthA + lengthB) / 2;
  const [u, w] = squareAxes(a, b);
  const raw = [
    { x: 0, y: 0 },
    times(u, isEqual ? middle : lengthA),
    times(w, isEqual ? middle : lengthB),
  ];
  const shift = minus(center(v), center(raw));
  return list(3, (i) => plus(raw[(i - corner + 3) % 3], shift));
}

/** 頂角移到底邊的中垂線上。 */
function isoscelesTriangle(v, apex) {
  const left = v[(apex + 1) % 3];
  const right = v[(apex + 2) % 3];
  const base = minus(right, left);
  const middle = div(plus(left, right), 2);
  const u = snap(unit(base));
  const half = times(u, getDistance(base) / 2);
  const top = plus(middle, times(perpendicular(u), cross(u, minus(v[apex], middle))));
  const result = [top, minus(middle, half), plus(middle, half)];
  return list(3, (i) => result[(i - apex + 3) % 3]);
}

function regularQuadrilateral(v) {
  const edges = edgesOf(v);
  const offParallel = list(2, (i) => angleBetween(edges[i], negate(edges[i + 2])));
  if (Math.max(...offParallel) < PARALLEL_DEGREES) return regularParallelogram(v);
  const lowest = Math.min(...offParallel);
  if (lowest < PARALLEL_DEGREES) {
    return shape('TRAPEZOID', regularTrapezoid(v, offParallel.indexOf(lowest)));
  }
  return shape('QUADRILATERAL', alignEdges(v), true);
}

function regularParallelogram(v) {
  const middle = center(v);
  // 兩組對邊各取平均，結果必定是平行四邊形。
  const a = div(plus(minus(v[1], v[0]), minus(v[2], v[3])), 2);
  const b = div(plus(minus(v[2], v[1]), minus(v[3], v[0])), 2);
  const lengthA = getDistance(a);
  const lengthB = getDistance(b);
  const isEqual = ratio(lengthA, lengthB) < EQUAL_SIDES;

  if (Math.abs(angleBetween(a, b) - 90) < RIGHT_ANGLE_DEGREES) {
    const [u, w] = squareAxes(a, b);
    if (!isEqual) {
      return shape('RECTANGLE', parallelogram(middle, times(u, lengthA), times(w, lengthB)));
    }
    const side = (lengthA + lengthB) / 2;
    return shape('SQUARE', parallelogram(middle, times(u, side), times(w, side)));
  }
  if (isEqual) {
    // 菱形的兩條對角線互相垂直。對角線對齊後，頂點就會在正上方與正側方。
    const p = plus(a, b);
    const q = minus(b, a);
    const [u, w] = squareAxes(p, q);
    const halfP = times(u, getDistance(p) / 2);
    const halfQ = times(w, getDistance(q) / 2);
    const rhombus = [
      minus(middle, halfP),
      minus(middle, halfQ),
      plus(middle, halfP),
      plus(middle, halfQ),
    ];
    return shape('RHOMBUS', isExactlyOnAxis(u) ? rhombus : alignOneEdge(rhombus));
  }
  return shape('PARALLELOGRAM', alignOneEdge(parallelogram(middle, a, b)));
}

function parallelogram(middle, a, b) {
  const corner = (i, j) => ({
    x: middle.x + (i * a.x) / 2 + (j * b.x) / 2,
    y: middle.y + (i * a.y) / 2 + (j * b.y) / 2,
  });
  return [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
}

/** 第 base 條邊與它的對邊平行。一腰幾乎垂直時變成直角梯形，兩腰幾乎等長時變成等腰梯形。 */
function regularTrapezoid(v, base) {
  const p = list(4, (i) => v[(base + i) % 4]);
  const middle = center(v);
  const u = snap(unit(plus(minus(p[1], p[0]), minus(p[2], p[3]))));
  const w = perpendicular(u);
  const along = p.map((it) => dot(minus(it, middle), u));
  const across = p.map((it) => dot(minus(it, middle), w));
  const near = (across[0] + across[1]) / 2;
  const far = (across[2] + across[3]) / 2;
  const height = Math.abs(far - near);
  // 兩腰各自往旁邊偏移多少。
  const legA = along[3] - along[0];
  const legB = along[2] - along[1];
  const upright = height * Math.sin((SHAPE_SNAP_DEGREES * Math.PI) / 180);
  if (Math.abs(legA) < upright) {
    along[0] = along[3] = (along[0] + along[3]) / 2;
  } else if (Math.abs(legB) < upright) {
    along[1] = along[2] = (along[1] + along[2]) / 2;
  } else if (Math.abs(legA + legB) < 0.2 * height) {
    const axis = average(along);
    const halfNear = (along[1] - along[0]) / 2;
    const halfFar = (along[2] - along[3]) / 2;
    along[0] = axis - halfNear;
    along[1] = axis + halfNear;
    along[2] = axis + halfFar;
    along[3] = axis - halfFar;
  }
  const result = along.map((at, i) =>
    plus(plus(middle, times(u, at)), times(w, i < 2 ? near : far)),
  );
  return list(4, (i) => result[(i - base + 4) % 4]);
}

/** 頂點夠接近正多邊形時轉正，否則回傳 null。 */
function nearlyRegular(v) {
  const ideal = regularPolygon(v, false);
  const error = Math.sqrt(average(v.map((p, i) => getDistanceSquared(minus(p, ideal[i])))));
  const radius = distanceBetween(ideal[0], center(v));
  return error < REGULAR_LIMIT * radius ? regularPolygon(v) : null;
}

/** 最接近 v 的正多邊形。有一條邊接近水平或垂直時對齊。 */
function regularPolygon(v, align = true) {
  const middle = center(v);
  const radius = average(v.map((p) => distanceBetween(p, middle)));
  const step = (signedArea(v) > 0 ? 360 : -360) / v.length;
  // 每個頂點轉回第一個頂點的位置後相加，得到平均方向。
  const turnedBack = v.map((p, i) => rotate(unit(minus(p, middle)), -step * i));
  const first = unit(turnedBack.reduce(plus));
  const polygon = v.map((_, i) => plus(middle, times(rotate(first, step * i), radius)));
  return align ? alignOneEdge(polygon, SHAPE_SNAP_DEGREES) : polygon;
}

/** 整體旋轉，讓最接近水平或垂直的那條邊對齊。 */
function alignOneEdge(v, degrees = EDGE_SNAP_DEGREES) {
  const offset = minBy(edgesOf(v).map(offAxis), Math.abs);
  if (Math.abs(offset) >= degrees) return v;
  const middle = center(v);
  return v.map((p) => plus(middle, rotate(minus(p, middle), -offset)));
}

/** 各邊接近水平、垂直或彼此平行時對齊，再重新求頂點。頂點因此移動太多時保留原樣。 */
function alignEdges(v) {
  const n = v.length;
  const edges = edgesOf(v);
  const lengths = edges.map(getDistance);
  const directions = edges.map((edge) => snap(unit(edge), EDGE_SNAP_DEGREES));
  // 從最長的邊開始，後面的邊跟著前面已經決定的方向。
  const decided = [];
  for (const i of [...edges.keys()].sort((a, b) => lengths[b] - lengths[a])) {
    if (!isExactlyOnAxis(directions[i])) {
      const parallel = decided.find((it) => {
        const between = angleBetween(it, directions[i]);
        return Math.min(between, 180 - between) < EDGE_SNAP_DEGREES;
      });
      if (parallel) directions[i] = parallel;
    }
    decided.push(directions[i]);
  }
  const xs = v.map((p) => p.x);
  const ys = v.map((p) => p.y);
  const limit =
    0.06 * Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const result = [];
  for (let i = 0; i < n; i++) {
    const before = (i + n - 1) % n;
    const corner = intersection(
      div(plus(v[before], v[i]), 2),
      directions[before],
      div(plus(v[i], v[(i + 1) % n]), 2),
      directions[i],
    );
    if (!corner || distanceBetween(corner, v[i]) > limit) return v;
    result.push(corner);
  }
  return result;
}

/** 把幾乎垂直的 a 與 b 變成正好垂直的兩個單位向量 [u, w]，接近水平或垂直時對齊。較長的方向比較準，所以用長度加權。 */
export function squareAxes(a, b) {
  const turn = cross(a, b) > 0 ? 1 : -1;
  const u = snap(unit(minus(a, times(perpendicular(b), turn))));
  return [u, times(perpendicular(u), turn)];
}
