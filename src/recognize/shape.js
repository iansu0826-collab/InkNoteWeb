// 把停住前畫的筆跡辨識成工整的圖形（ShapeRecognizer.kt）。
import { mm } from '../core/units.js';
import {
  EDGE_SNAP_DEGREES, LineSplitter, ShapePath, angleBetween, coerceIn, cross, distanceBetween, div,
  dot, getDistance, getDistanceSquared, intersection, isAt, lineTerminals, minBy, minus,
  perpendicular, plus, regularize, rotate, signedArea, snap, squareAxes, times,
} from './geometry.js';
import { rightAngle } from './right-angle.js';

/** 可以辨識的圖形與介面顯示的名稱。 */
export const SHAPE_NAMES = Object.freeze({
  LINE: '直線',
  CIRCLE: '圓形',
  ELLIPSE: '橢圓形',
  TRIANGLE: '三角形',
  SQUARE: '正方形',
  RECTANGLE: '矩形',
  RHOMBUS: '菱形',
  PARALLELOGRAM: '平行四邊形',
  TRAPEZOID: '梯形',
  /** 沒有任何一組對邊平行的四邊形，只把邊拉直。 */
  QUADRILATERAL: '四邊形',
  /** 五到八邊形。 */
  POLYGON: '多邊形',
  T_SHAPE: 'T 形',
  /** 一筆、一個轉角的折線。 */
  RIGHT_ANGLE: '直角',
});

/** 100% 顯示時，外框對角線小於 4 毫米不轉換。 */
export const MIN_SHAPE_SIZE = mm(4);

/** 不論放大多少，紙上小於 1.3 毫米的都不轉換，否則點與短撇也會變成圖形。 */
const MIN_SHAPE_SIZE_ON_PAPER = mm(1.3);

/** 顯示比例是 zoom 時要辨識的最小尺寸。放大書寫時，螢幕上同樣大小的圖形在紙上比較小。 */
export const minShapeSize = (zoom) =>
  Math.max(MIN_SHAPE_SIZE / Math.max(zoom, 1), MIN_SHAPE_SIZE_ON_PAPER);

const MAX_SIDES = 8;

// 以下的誤差都是除以外框對角線後的比例，直線則是除以長度。實際的上限還要乘以 slackFor。
const MAX_LINE_ERROR = 0.022;
const MAX_LINE_DEVIATION = 0.05;
const MAX_LOOP_ERROR = 0.026;
const MAX_LOOP_DEVIATION = 0.075;

/** 手抖占的份量。4 毫米的圖形放寬 35%，10 毫米 17%，更大的趨近 5%。 */
const TREMOR = 12;

/** 頭尾超出圈外的部分最多占全長的這個比例，否則是字母 a 或 A 之類帶有尾巴的字。 */
const MAX_TAIL = 0.15;

/** 每多一條邊，誤差必須多降這麼多才值得，否則圓掉的轉角會被當成額外的邊。 */
const SIDE_COST = 0.0035;

/** 橢圓相當於幾條邊的複雜度。 */
const ELLIPSE_SIDES = 4;

/** 沒有規律的多邊形多半是畫歪的簡單圖形，誤差必須再低這麼多才採用。 */
const FREEFORM_COST = 0.007;

/** 短軸超過長軸的這個比例時視為正圓。 */
const CIRCLE_RATIO = 0.85;

/**
 * 誤差上限的倍數。手抖與取樣造成的誤差是固定的長度，不隨圖形縮小，所以圖形越小，占的比例越大。
 * diagonal 是外框對角線，換算成 100% 顯示時的大小。
 */
const slackFor = (diagonal) => 1.05 + TREMOR / Math.max(diagonal, MIN_SHAPE_SIZE);

/** 抖動先讓畫過的長度變長，之後才看得出線變歪，所以與長度有關的上限放寬較多。 */
const detourSlack = (slack) => 2 * slack - 1;

const recognized = (kind, drawing, strokeCount = 1) => ({
  kind,
  name: SHAPE_NAMES[kind],
  drawing,
  strokeCount,
});

const drawingOf = (lines, score, terminals = []) => ({ lines, score, terminals });

/**
 * 做法：等距取樣並去掉頭尾的小鉤，先試直線；頭尾幾乎相接時，比較橢圓與三到八邊形哪個最貼近，再依夾角與邊長細分；
 * 再試一筆畫成的 T 形，最後試直角。每一步都有誤差上限，沒有把握就回傳 null。
 *
 * strokes 是最近幾筆的原始點，最後一筆是正在停住的那筆，只會用到最後兩筆。zoom 是顯示比例，1 是實際尺寸。
 * 回傳的 strokeCount 是用掉最後幾筆。includesRightAngle：其他圖形都不像時，是否把接近直角的折線轉成直角。
 */
export function recognizeShape(strokes, zoom = 1, includesRightAngle = false) {
  // 放大到 100% 顯示時的大小再辨識，抖動、小鉤與取樣間隔的門檻才會與螢幕上看到的一致。
  const magnification = MIN_SHAPE_SIZE / minShapeSize(zoom);
  const recent = strokes.slice(-2);
  if (magnification === 1) return recognizeMagnified(recent, includesRightAngle);
  const magnified = recent.map((stroke) => stroke.map((p) => times(p, magnification)));
  const found = recognizeMagnified(magnified, includesRightAngle);
  return found && shrunkBy(found, magnification);
}

function shrunkBy(shape, magnification) {
  const { lines, score, terminals } = shape.drawing;
  const drawing = drawingOf(
    lines.map((line) => line.map((p) => div(p, magnification))),
    score,
    terminals.map((it) => ({ ...it, root: div(it.root, magnification) })),
  );
  return { ...shape, drawing };
}

function recognizeMagnified(strokes, includesRightAngle) {
  const raw = strokes.length > 0 ? ShapePath.from(strokes.at(-1)) : null;
  if (!raw) return null;
  const slack = slackFor(raw.diagonal);
  const path = trimHooks(raw);
  const line = fitLine(path, slack);
  if (line) {
    const before = strokes.length > 1 ? ShapePath.from(strokes.at(-2)) : null;
    const previous = before && fitLine(trimHooks(before), slackFor(before.diagonal));
    const drawing = previous && (tShape(previous, line) ?? tShape(line, previous));
    if (drawing) return recognized('T_SHAPE', drawing, 2);
  }
  if (raw.diagonal < MIN_SHAPE_SIZE) return null;
  if (line) return recognized('LINE', lineDrawing(line));
  const closed = closedShape([path, raw], slack);
  if (closed) return closed;
  const drawing = oneStrokeT(path, slack) ?? oneStrokeT(path.reversed(), slack);
  if (drawing) return recognized('T_SHAPE', drawing);
  const corner = includesRightAngle ? rightAngle(path, fitLine, slackFor) : null;
  return corner && recognized('RIGHT_ANGLE', corner);
}

/** 去掉起筆與停筆時的小鉤。 */
const trimHooks = (path) => trimEndHook(trimEndHook(path).reversed()).reversed();

/** 小鉤靠近端點、長度很短，卻急轉了一個大角度。 */
function trimEndHook(path) {
  const zero = { x: 0, y: 0 };
  const limit = Math.min(40, 0.12 * path.length);
  const look = 5;
  let cut = -1;
  let sharpest = 50;
  let along = 0;
  for (let i = path.size - 2; i >= look; i--) {
    along += path.distance(i, i + 1);
    if (along > limit) break;
    const before = minus(path.at(i), path.at(i - look));
    const after = minus(path.at(path.size - 1), path.at(i));
    if (isAt(before, zero) || isAt(after, zero)) continue;
    const turn = angleBetween(before, after);
    if (turn > sharpest) {
      sharpest = turn;
      cut = i;
    }
  }
  return cut < 0 ? path : path.slice(0, cut);
}

/** 直線的結果 { start, end, score, length, direction }，slack 是誤差上限的倍數。 */
function fitLine(path, slack) {
  if (path.length > (1 + 0.15 * detourSlack(slack)) * path.distance(0, path.size - 1)) return null;
  const splitter = new LineSplitter(path, false);
  const { center, direction } = splitter.fit(0, path.size - 1);
  let first = Infinity;
  let last = -Infinity;
  let deviation = 0;
  for (let i = 0; i < path.size; i++) {
    const p = minus(path.at(i), center);
    const along = dot(p, direction);
    first = Math.min(first, along);
    last = Math.max(last, along);
    deviation = Math.max(deviation, Math.abs(cross(direction, p)));
  }
  const length = last - first;
  const error = Math.sqrt(splitter.error(0, path.size - 1) / path.size) / length;
  if (error > slack * MAX_LINE_ERROR) return null;
  if (deviation > slack * MAX_LINE_DEVIATION * length) return null;
  return {
    start: plus(center, times(direction, first)),
    end: plus(center, times(direction, last)),
    score: scoreOf(error, slack * MAX_LINE_ERROR),
    length,
    direction,
  };
}

function lineDrawing({ start, end, score, length, direction }) {
  const middle = div(plus(start, end), 2);
  const half = times(snap(direction, EDGE_SNAP_DEGREES), length / 2);
  const from = minus(middle, half);
  const to = plus(middle, half);
  return drawingOf([[from, to]], score, lineTerminals(from, to));
}

/** 誤差為 0 時是 1 分，剛好在上限時是 0.5 分。 */
const scoreOf = (error, limit) => coerceIn(1 - error / limit / 2, 0, 1);

/** paths 是同一筆去掉小鉤前後的兩種版本。從轉角旁邊起筆時，轉角會被誤認為小鉤，所以兩種都試，採用比較貼近的。 */
function closedShape(paths, slack) {
  const distinct = paths[0].size === paths[1].size ? [paths[0]] : paths;
  const loops = distinct.map(closeLoop).filter(Boolean);
  const ellipse = minBy(loops.map((it) => fitEllipse(it, slack)).filter(Boolean), (it) => it.error);
  const polygon = minBy(loops.map((it) => fitPolygon(it, slack)).filter(Boolean), (it) => it.cost);
  if (ellipse && (!polygon || ellipse.error + ELLIPSE_SIDES * SIDE_COST < polygon.cost)) {
    const isCircle = ellipse.minor > CIRCLE_RATIO * ellipse.major;
    const score = scoreOf(ellipse.error, slack * MAX_LOOP_ERROR);
    const drawing = drawingOf([ellipseOutline(ellipse, isCircle)], score);
    return recognized(isCircle ? 'CIRCLE' : 'ELLIPSE', drawing);
  }
  if (!polygon) return null;
  const { kind, vertices } = polygon.shape;
  const score = scoreOf(polygon.error, slack * MAX_LOOP_ERROR);
  return recognized(kind, drawingOf([[...vertices, vertices[0]]], score));
}

/** 找出頭尾最接近的地方，捨棄重疊或超出的部分。頭尾離太遠時是開放的筆跡，回傳 null。 */
function closeLoop(path) {
  const last = path.size - 1;
  const quarter = Math.floor(path.size / 4);
  const step = path.length / last;
  let from = 0;
  let to = last;
  let best = Infinity;
  for (let i = 0; i <= quarter; i++) {
    for (let j = last - quarter; j <= last; j++) {
      // 捨棄的長度也算成本，否則缺口會靠著不斷縮短筆跡來變小。
      const cost = path.distance(i, j) + 0.35 * step * (i + last - j);
      if (cost < best) {
        best = cost;
        from = i;
        to = j;
      }
    }
  }
  const loop = path.slice(from, to);
  const tail = [];
  for (let i = 0; i <= last; i++) if (i < from || i > to) tail.push(path.at(i));
  if (tail.length > MAX_TAIL * last && !tail.every((p) => passesNear(loop, p))) return null;
  const gap = path.distance(from, to);
  if (gap > 0.1 * loop.length || gap > 0.6 * narrowestWidth(loop)) return null;
  return loop;
}

/** 沿著圈重複描過的部分不算尾巴。 */
const passesNear = (path, p) => nearestDistance(path, p) < 0.1 * path.diagonal;

function nearestDistance(path, p) {
  let nearest = Infinity;
  for (let i = 0; i < path.size; i++) nearest = Math.min(nearest, distanceBetween(path.at(i), p));
  return nearest;
}

function narrowestWidth(path) {
  let narrowest = Infinity;
  for (let step = 0; step < 36; step++) {
    const c = Math.cos((Math.PI * step) / 36);
    const s = Math.sin((Math.PI * step) / 36);
    let low = Infinity;
    let high = -Infinity;
    for (let i = 0; i < path.size; i++) {
      const across = path.x[i] * c + path.y[i] * s;
      low = Math.min(low, across);
      high = Math.max(high, across);
    }
    narrowest = Math.min(narrowest, high - low);
  }
  return narrowest;
}

function ellipseOutline({ center, major, minor, degrees }, isCircle) {
  const a = isCircle ? Math.sqrt(major * minor) : major;
  const b = isCircle ? a : minor;
  // 橢圓越圓，軸的方向越不準，所以比直線放寬。
  const u = snap(rotate({ x: 1, y: 0 }, degrees), 10);
  const w = perpendicular(u);
  // 折線與真正曲線的距離不超過 0.01 毫米。
  const count = Math.max(Math.ceil((2 * Math.PI) / Math.sqrt(0.8 / a)), 48);
  const points = Array.from({ length: count }, (_, i) => {
    const t = (2 * Math.PI * i) / count;
    return plus(plus(center, times(u, a * Math.cos(t))), times(w, b * Math.sin(t)));
  });
  return [...points, points[0]];
}

/** 用圍住的面積計算長短軸，不受取樣疏密與局部抖動影響。 */
function fitEllipse(loop, slack) {
  let area = 0;
  let mx = 0;
  let my = 0;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  const originX = loop.x[0];
  const originY = loop.y[0];
  for (let i = 0; i < loop.size; i++) {
    const j = (i + 1) % loop.size;
    const x0 = loop.x[i] - originX;
    const y0 = loop.y[i] - originY;
    const x1 = loop.x[j] - originX;
    const y1 = loop.y[j] - originY;
    const c = x0 * y1 - x1 * y0;
    area += c / 2;
    mx += ((x0 + x1) * c) / 6;
    my += ((y0 + y1) * c) / 6;
    xx += ((x0 * x0 + x0 * x1 + x1 * x1) * c) / 12;
    yy += ((y0 * y0 + y0 * y1 + y1 * y1) * c) / 12;
    xy += ((x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * c) / 24;
  }
  if (Math.abs(area) < 0.05 * loop.diagonal * loop.diagonal) return null;
  mx /= area;
  my /= area;
  xx = xx / area - mx * mx;
  yy = yy / area - my * my;
  xy = xy / area - mx * my;
  const spread = Math.sqrt((xx - yy) * (xx - yy) + 4 * xy * xy);
  const small = (xx + yy - spread) / 2;
  if (small <= 0) return null;
  const major = 2 * Math.sqrt((xx + yy + spread) / 2);
  const minor = 2 * Math.sqrt(small);
  const angle = Math.atan2(2 * xy, xx - yy) / 2;

  // 畫過的長度要接近一圈的周長，繞了不只一圈或中途打結的不算。
  const perimeter =
    Math.PI * (3 * (major + minor) - Math.sqrt((3 * major + minor) * (major + 3 * minor)));
  if (!(loop.length >= 0.85 * perimeter && loop.length <= 1.15 * perimeter)) return null;

  const c = Math.cos(angle);
  const s = Math.sin(angle);
  let sum = 0;
  let worst = 0;
  for (let i = 0; i < loop.size; i++) {
    const dx = loop.x[i] - originX - mx;
    const dy = loop.y[i] - originY - my;
    const p = dx * c + dy * s;
    const q = dy * c - dx * s;
    // 橢圓方程式的值除以梯度，近似點到曲線的距離。
    const value = (p / major) * (p / major) + (q / minor) * (q / minor);
    const gradient = 2 * Math.hypot(p / (major * major), q / (minor * minor));
    const distance = gradient === 0 ? minor : Math.abs(value - 1) / gradient;
    sum += distance * distance;
    worst = Math.max(worst, distance);
  }
  const error = Math.sqrt(sum / loop.size) / loop.diagonal;
  if (error > slack * MAX_LOOP_ERROR) return null;
  if (worst > slack * MAX_LOOP_DEVIATION * loop.diagonal) return null;
  return {
    center: { x: mx + originX, y: my + originY },
    major,
    minor,
    degrees: (angle * 180) / Math.PI,
    error,
  };
}

function fitPolygon(loop, slack) {
  const splitter = new LineSplitter(loop, true);
  // 離中心最遠的點必定在轉角附近。轉角圓掉時位置不準，所以前後都試。
  const middleX = loop.x.reduce((a, b) => a + b) / loop.size;
  const middleY = loop.y.reduce((a, b) => a + b) / loop.size;
  const farthest = minBy(
    loop.x.keys(),
    (i) => -Math.hypot(loop.x[i] - middleX, loop.y[i] - middleY),
  );
  const splits = [-4, -2, 0, 2, 4].map((it) => {
    const start = (farthest + it + loop.size) % loop.size;
    return splitter.split(start, start + loop.size, MAX_SIDES);
  });
  const polygons = [];
  for (let sides = 3; sides <= MAX_SIDES; sides++) {
    const split = minBy(splits.map((it) => it[sides - 1]), (it) => it.error);
    const polygon = polygonFrom(loop, splitter, splitter.refine(split), slack);
    if (polygon) polygons.push(polygon);
  }
  return minBy(polygons, (it) => it.cost);
}

function polygonFrom(loop, splitter, split, slack) {
  if (split.error === Infinity) return null;
  const sides = split.ends.length - 1;
  const lines = [];
  for (let i = 0; i < sides; i++) {
    // 去掉兩端各 15%，圓掉的轉角才不會讓邊歪掉。
    const from = split.ends[i];
    const to = split.ends[i + 1];
    const margin = Math.trunc(((to - from) * 15) / 100);
    lines.push(splitter.fit(from + margin, to - margin));
  }
  const vertices = [];
  for (let i = 0; i < sides; i++) {
    const a = lines[(i + sides - 1) % sides];
    const b = lines[i];
    const vertex = intersection(a.center, a.direction, b.center, b.direction);
    if (!vertex) return null;
    vertices.push(vertex);
  }
  if (!isPlausible(vertices, lines, loop)) return null;

  let sum = 0;
  let worst = 0;
  for (let i = 0; i < loop.size; i++) {
    const p = loop.at(i);
    let distance = Infinity;
    for (let k = 0; k < sides; k++) {
      distance = Math.min(distance, distanceToSegment(p, vertices[k], vertices[(k + 1) % sides]));
    }
    sum += distance * distance;
    worst = Math.max(worst, distance);
  }
  const error = Math.sqrt(sum / loop.size) / loop.diagonal;
  if (error > slack * MAX_LOOP_ERROR) return null;
  if (worst > slack * MAX_LOOP_DEVIATION * loop.diagonal) return null;
  const shape = regularize(vertices);
  const cost = error + shape.vertices.length * SIDE_COST + (shape.isFreeform ? FREEFORM_COST : 0);
  return { shape, error, cost };
}

/** 必須是凸多邊形，邊不能太短，轉角不能太平或太尖，也不能離筆跡太遠。 */
function isPlausible(vertices, lines, loop) {
  const n = vertices.length;
  const turn = signedArea(vertices) > 0 ? 1 : -1;
  const edges = vertices.map((p, i) => minus(vertices[(i + 1) % n], p));
  const perimeter = edges.reduce((total, edge) => total + getDistance(edge), 0);
  if (!(loop.length >= 0.78 * perimeter && loop.length <= 1.12 * perimeter)) return false;
  let turned = 0;
  for (let i = 0; i < n; i++) {
    if (getDistance(edges[i]) < (0.2 * perimeter) / n) return false;
    // 頂點的順序顛倒時，邊的方向會與畫的方向相反。
    if (dot(edges[i], lines[i].direction) <= 0) return false;
    const next = edges[(i + 1) % n];
    if (cross(edges[i], next) * turn <= 0) return false;
    const angle = angleBetween(edges[i], next);
    if (!(angle >= 15 && angle <= 160)) return false;
    turned += angle;
    if (nearestDistance(loop, vertices[i]) > 0.16 * loop.diagonal) return false;
  }
  // 剛好繞一圈。
  return Math.abs(turned - 360) < 5;
}

function distanceToSegment(p, a, b) {
  const ab = minus(b, a);
  const t = coerceIn(dot(minus(p, a), ab) / getDistanceSquared(ab), 0, 1);
  return distanceBetween(p, plus(a, times(ab, t)));
}

/** bar 是橫，stem 從它的中間附近垂直伸出。 */
function tShape(bar, stem) {
  const middle = div(plus(bar.start, bar.end), 2);
  const startsAtBar = distanceBetween(stem.start, middle) < distanceBetween(stem.end, middle);
  const joint = startsAtBar ? stem.start : stem.end;
  const tip = startsAtBar ? stem.end : stem.start;
  if (Math.hypot(bar.length, stem.length) < MIN_SHAPE_SIZE) return null;
  if (!(stem.length >= 0.35 * bar.length && stem.length <= 3 * bar.length)) return null;
  if (Math.abs(angleBetween(bar.direction, minus(tip, joint)) - 90) > 17) return null;
  // 豎可能沒碰到橫，也可能稍微穿過。
  const shorter = Math.min(bar.length, stem.length);
  if (Math.abs(cross(bar.direction, minus(joint, middle))) > 0.18 * shorter) return null;
  const offset = dot(minus(joint, middle), bar.direction);
  if (Math.abs(offset) > 0.22 * bar.length) return null;

  const [u, w] = squareAxes(times(bar.direction, bar.length), minus(tip, joint));
  const foot = Math.abs(offset) < 0.12 * bar.length ? middle : plus(middle, times(u, offset));
  const half = times(u, bar.length / 2);
  return drawingOf(
    [
      [minus(middle, half), plus(middle, half)],
      [foot, plus(foot, times(w, dot(minus(tip, middle), w)))],
    ],
    (bar.score + stem.score) / 2,
  );
}

/** 一筆畫成的 T：畫完橫之後沿原路折回中間，再轉直。先畫豎的由呼叫端把筆跡倒過來。 */
function oneStrokeT(path, slack) {
  const splitter = new LineSplitter(path, false);
  const last = path.size - 1;
  const step = path.length / last;
  // 折回的一段與橫重疊，只看到直線的距離分不出來，所以另外要求每一段都沒有折返。
  const straight = (1 - 0.07 * detourSlack(slack)) * step;
  const isStraight = (from, to) => path.distance(from, to) > straight * (to - from);

  let best = Infinity;
  let turn = 0;
  let joint = 0;
  const shortest = Math.floor(path.size / 10);
  for (let b = shortest; b <= last - 2 * shortest; b++) {
    if (!isStraight(0, b)) continue;
    for (let c = b + shortest; c <= last - shortest; c++) {
      if (!isStraight(b, c) || !isStraight(c, last)) continue;
      const error = splitter.error(0, b) + splitter.error(b, c) + splitter.error(c, last);
      if (error < best) {
        best = error;
        turn = b;
        joint = c;
      }
    }
  }
  if (best === Infinity) return null;
  // 折返時轉角會圓掉，所以比單獨一條直線放寬。
  const bar = fitLine(path.slice(0, turn), 1.6 * slack);
  const stem = bar && fitLine(path.slice(joint, last), 1.6 * slack);
  if (!stem) return null;
  if (angleBetween(bar.direction, minus(path.at(joint), path.at(turn))) < 150) return null;
  return tShape(bar, stem);
}
