// 電路符號與邏輯閘辨識共用的計算。點一律是 {x, y}。

export const clamp = (value, low, high) => (value < low ? low : value > high ? high : value);

/** from 以下是 0，to 以上是 1，中間依比例。 */
export const ramp = (value, from, to) => clamp((value - from) / (to - from), 0, 1);

/** 在 goodFrom 到 goodTo 之間是 1，往外遞減，超出 from 到 to 是 0。 */
export const window = (value, from, goodFrom, goodTo, to) =>
  ramp(value, from, goodFrom) * (1 - ramp(value, goodTo, to));

export const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
export const times = (p, k) => ({ x: p.x * k, y: p.y * k });
export const isAt = (a, b) => a.x === b.x && a.y === b.y;

/** 以原點為中心轉 quarterTurns 次 90 度（可以是負的）。不用三角函數，水平與垂直線才會完全對齊。 */
export function turned(p, quarterTurns) {
  switch (((quarterTurns % 4) + 4) % 4) {
    case 0: return p;
    case 1: return { x: -p.y, y: p.x };
    case 2: return { x: -p.x, y: -p.y };
    default: return { x: p.y, y: -p.x };
  }
}

/** 點 (x, y) 到線段 (x1, y1)–(x2, y2) 的距離。 */
export function segmentDistance(x1, y1, x2, y2, x, y) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const squared = dx * dx + dy * dy;
  const t = squared === 0 ? 0 : clamp(((x - x1) * dx + (y - y1) * dy) / squared, 0, 1);
  const ex = x - x1 - t * dx;
  const ey = y - y1 - t * dy;
  return Math.sqrt(ex * ex + ey * ey);
}

/** 沒有內容時是 NaN，與 Kotlin 的 average 相同。 */
export function average(values) {
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

/** score 最大的第一項，空的時候是 null。最小的用負值取。 */
export function maxBy(items, score) {
  let best = null;
  let highest = -Infinity;
  for (const item of items) {
    const value = score(item);
    if (best === null || value > highest) {
      best = item;
      highest = value;
    }
  }
  return best;
}

/** y 的最大減最小，空的時候是 0。 */
export function spreadY(points) {
  let low = Infinity;
  let high = -Infinity;
  for (const { y } of points) {
    if (y < low) low = y;
    if (y > high) high = y;
  }
  return points.length === 0 ? 0 : high - low;
}

/** 沿著折線每隔 spacing 取一點，包含起點。用 32 位元計算，點數才會與三星版相同。 */
export function resampled(points, spacing) {
  const f = Math.fround;
  const step = f(spacing);
  let px = f(points[0].x);
  let py = f(points[0].y);
  const result = [{ x: px, y: py }];
  let remaining = step;
  for (let i = 1; i < points.length; i++) {
    const x = f(points[i].x);
    const y = f(points[i].y);
    let dx = f(x - px);
    let dy = f(y - py);
    let distance = f(Math.sqrt(f(f(dx * dx) + f(dy * dy))));
    while (distance >= remaining) {
      const part = f(remaining / distance);
      px = f(px + f(dx * part));
      py = f(py + f(dy * part));
      result.push({ x: px, y: py });
      dx = f(x - px);
      dy = f(y - py);
      distance = f(Math.sqrt(f(f(dx * dx) + f(dy * dy))));
      remaining = step;
    }
    remaining = f(remaining - distance);
    px = x;
    py = y;
  }
  return result;
}

/**
 * 標準座標換成頁面座標：先翻轉（mirrored 是以主軸為準上下翻轉），再轉 quarterTurns 次 90 度，
 * 最後縮放與平移。
 */
export class SymbolPlacement {
  constructor(center, scale, quarterTurns, mirrored) {
    this.center = center;
    this.scale = scale;
    this.quarterTurns = quarterTurns;
    this.mirrored = mirrored;
  }

  toPage(point) {
    const p = this.directionToPage(point);
    return { x: this.center.x + p.x * this.scale, y: this.center.y + p.y * this.scale };
  }

  /** 只翻轉與旋轉，用於方向。 */
  directionToPage(point) {
    return turned({ x: point.x, y: this.mirrored ? -point.y : point.y }, this.quarterTurns);
  }
}
