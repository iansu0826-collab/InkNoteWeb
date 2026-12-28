// 移動剛辨識出的圖形，讓它的端點接上附近既有的線（WireSnapper.kt）。
//
// snapDrawing(drawing, existing, reach = SNAP_REACH): Drawing
//   existing 是同一頁的其他筆跡，不含即將被取代的：{ points, isShape, bounds? }[]
//     points   輸入點 Point[]。可以寫成 getter，只有靠近的筆跡才會讀取，寫滿的頁面才不會停頓。
//     isShape  由圖形辨識畫出的工整線條，否則是手寫。
//     bounds   { left, top, right, bottom }，可以略大於筆跡，例如包含線的粗細。省略時由 points 計算，會讀取每一筆。
//   reach 是容許距離，頁面單位。放大時傳入 SNAP_REACH / Math.max(zoom, 1)。
//   沒有可以接的線時回傳 drawing 本身；有接上時是新的物件，不含 terminals。
//
// 本體只平移，長短由引線吸收，所以比例、大小與方向都不變；既有的筆跡永遠不動。資料庫沒有記錄哪幾筆是同一個符號，
// 所以可以接的位置都由既有線條的幾何關係判斷，重新開啟之後也一樣。

import { mm } from '../core/units.js';
import {
  coerceIn,
  cross,
  distanceBetween,
  dot,
  getDistance,
  isAt,
  minus,
  offAxis,
  plus,
  times,
  unit,
} from './geometry.js';

/** 100% 顯示時，端點離目標 5 毫米以內會接上。放大書寫時要跟著縮小，因為在螢幕上的距離並沒有變短。 */
export const SNAP_REACH = mm(5);

/** 容許距離不超過本體大小的這個比例，否則小符號會被拉離原本的位置。 */
const SYMBOL_REACH = 0.5;

/** 直線沒有本體，移動太多就不是原本想畫的位置。同時也是每一端最多可以剪短多少。 */
const LINE_REACH = 0.35;

/** 相距 0.1 毫米以內視為碰在一起，遠小於筆跡的粗細。 */
const TOUCH = 1;

/** 兩端各自的目標相差這麼少時算同軸，看不出沒有對齊。 */
const COAXIAL = 0.5;

const EXACT = 0.01;

/** 比這更大的封閉圖形不會是符號的本體，裡面的線就當成一般的電線。50 毫米。 */
const MAX_BODY = 500;

/** 手寫線最多可以歪幾度。 */
const HAND_TILT = 10;

/** 數字越小越優先。 */
const Rank = { TIDY_END: 0, JOINT: 1, TIDY_WIRE: 2, HAND_END: 3, HAND_WIRE: 4 };

export function snapDrawing(drawing, existing, reach = SNAP_REACH) {
  if (!drawing.terminals?.length || !existing.length) return drawing;
  // 既有筆跡存成 32 位元，精度相同才能判斷是不是已經接上。
  const lines = drawing.lines.map((line) => line.map(rounded));
  const isLine = lines.length === 1 && lines[0].length === 2;
  const size = bodySize(lines, drawing.terminals);
  const limit = Math.min(reach, size * (isLine ? LINE_REACH : SYMBOL_REACH));
  const area = inflate(boundsOf(lines.flat()), limit + TOUCH);
  // 手寫的短線多半是文字，所以要夠長才算電線。
  const handLength = isLine ? reach * 3 : Math.max(reach * 3, size * 0.8);
  const targets = new Surroundings(existing.map((it) => new ExistingStroke(it))).targetsIn(area, handLength);
  if (targets.isEmpty) return drawing;
  const pins = drawing.terminals.map((terminal) => {
    const line = lines[terminal.line];
    const root = rounded(terminal.root);
    const tip = (terminal.isEnd ? line?.at(-1) : line?.[0]) ?? root;
    const length = distanceBetween(tip, root);
    return new LeadPin(terminal, root, tip, isLine ? length * LINE_REACH : length);
  });
  const snapped = pins.every((it) => it.isAxisAligned)
    ? snapAligned(lines, pins, targets, limit, isLine)
    : snapSlanted(lines, pins, targets, limit);
  return snapped ? { lines: snapped, score: drawing.score, terminals: [] } : drawing;
}

/**
 * area 附近可以接上的端點：元件懸空的引線、已經相接的交點，以及手寫電線的兩端。existing 與 snapDrawing 相同，手寫的線至少要
 * handLength 才算電線。回傳 { points, isTaken(point, outward) }，isTaken 是沿著 outward 接到 point 時，引線會不會疊在既有的線上。
 */
export function endsIn(existing, area, handLength) {
  const targets = new Surroundings(existing.map((it) => new ExistingStroke(it))).targetsIn(area, handLength);
  return {
    points: targets.nodes.map((it) => it.point),
    isTaken: (point, outward) => targets.nodes.some((it) => isAt(it.point, point) && targets.isNodeTaken(it, outward)),
  };
}

/** 頁面上既有的一筆。 */
class ExistingStroke {
  #source;
  #points;
  #corners;

  constructor(source) {
    this.#source = source;
    this.isTidy = source.isShape;
    this.bounds = source.bounds ?? boundsOf(this.points);
  }

  get points() {
    return (this.#points ??= this.#source.points);
  }

  /** 存檔時每 1 毫米補了一點，這裡只留下轉角。 */
  get corners() {
    return (this.#corners ??= cornersOf(this.points));
  }

  get isClosed() {
    return this.corners.length > 3 && distanceBetween(this.corners[0], this.corners.at(-1)) < EXACT;
  }

  get isStraight() {
    return this.corners.length === 2;
  }

  touches(point) {
    return isNearPoint(this.bounds, point, TOUCH) && distanceToPath(point, this.corners) <= TOUCH;
  }
}

class LeadPin {
  /** @param slack 最多可以縮短多少。 */
  constructor(terminal, root, tip, slack) {
    this.terminal = terminal;
    this.root = root;
    this.tip = tip;
    this.slack = slack;
    this.outward = terminal.outward;
    this.isHorizontal = this.outward.y === 0;
    this.isAxisAligned = this.outward.x === 0 || this.outward.y === 0;
  }
}

/** 本體的大小，不含引線。直線則是全長，直角是整個圖形。 */
function bodySize(lines, terminals) {
  const key = (line, isEnd) => line * 2 + (isEnd ? 1 : 0);
  const tips = new Set(terminals.filter((it) => it.isLead).map((it) => key(it.line, it.isEnd)));
  const body =
    lines.length === 1 && lines[0].length === 2
      ? lines[0]
      : lines.flatMap((line, i) =>
          line.filter(
            (_, j) =>
              !(j === 0 && tips.has(key(i, false))) && !(j === line.length - 1 && tips.has(key(i, true))),
          ),
        );
  // 直角扣掉兩端後只剩轉角一點，沒有大小可言。
  return longerSide(boundsOf(body.length > 1 ? body : lines.flat()));
}

// ---- 可以接的位置 ----

/**
 * 一個可以接的點。
 * facing 是這條既有的線往哪個方向懸空，交點沒有方向，是 null。length 是這條線有多長，新的引線可能整段疊在上面。
 */
const nodeOf = (point, rank, facing, length = 0) => ({ point, rank, facing, length });

/** 水平或垂直的線，可以在中途接成 T 形。 */
class Wire {
  constructor(path, rank) {
    this.path = path;
    this.rank = rank;
    const d = minus(path.at(-1), path[0]);
    this.isHorizontal = Math.abs(d.x) > Math.abs(d.y);
  }

  /** 沿著 pin 的方向會碰到這條線的哪裡，tip 是平移後的端點。手寫線不完全筆直，所以要找實際的交點。 */
  crossing(pin, tip) {
    if (pin.isHorizontal === this.isHorizontal) return null;
    const at = this.isHorizontal ? tip.x : tip.y;
    for (let i = 1; i < this.path.length; i++) {
      const a = this.path[i - 1];
      const b = this.path[i];
      const from = this.isHorizontal ? a.x : a.y;
      const to = this.isHorizontal ? b.x : b.y;
      if (at < Math.min(from, to) - EXACT || at > Math.max(from, to) + EXACT) continue;
      const t = from === to ? 0 : coerceIn((at - from) / (to - from), 0, 1);
      return this.isHorizontal ? { x: at, y: a.y + (b.y - a.y) * t } : { x: a.x + (b.x - a.x) * t, y: at };
    }
    return null;
  }

  /** 斜線沿著自己的方向延伸，與這條線的交點。 */
  crossingAlong(pin) {
    const start = this.path[0];
    const end = this.path.at(-1);
    const steps = this.isHorizontal
      ? (start.y - pin.tip.y) / pin.outward.y
      : (start.x - pin.tip.x) / pin.outward.x;
    const reached = plus(pin.tip, times(pin.outward, steps));
    const point = this.isHorizontal ? { x: reached.x, y: start.y } : { x: start.x, y: reached.y };
    const [at, from, to] = this.isHorizontal ? [point.x, start.x, end.x] : [point.y, start.y, end.y];
    return at >= Math.min(from, to) && at <= Math.max(from, to) ? point : null;
  }
}

class Targets {
  constructor(nodes, wires, tidy) {
    this.nodes = nodes;
    this.wires = wires;
    this.tidy = tidy;
    this.isEmpty = nodes.length === 0 && wires.length === 0;
  }

  isNodeTaken(node, outward) {
    return (node.facing !== null && dot(node.facing, outward) > 0.5) || this.isTaken(node.point, outward);
  }

  /** 從 point 往回走已經有線。接上去的話，新的引線會疊在它上面。 */
  isTaken(point, outward) {
    const behind = minus(point, times(outward, 4 * TOUCH));
    return this.tidy.some((it) => it.touches(behind));
  }
}

/** 從既有筆跡的幾何關係找出電線與懸空的端點，排除符號本體的線條、文字與小筆畫。 */
class Surroundings {
  constructor(existing) {
    this.existing = existing;
    this.tidy = existing.filter((it) => it.isTidy);
  }

  targetsIn(area, handLength) {
    const near = this.existing.filter((it) => isNear(it.bounds, area, 0));
    const nodes = [];
    const wires = [];
    const joints = [];
    for (const stroke of near) {
      if (!stroke.isTidy) this.addHandwritten(stroke, handLength, nodes, wires);
      else if (stroke.isClosed) nodes.push(...this.bareSourceEnds(stroke));
      else if (stroke.corners.length > 1 && !this.isPartOfBody(stroke)) this.addTidy(stroke, nodes, wires, joints);
    }
    // 端點接在另一條電線上才是交點，接在符號本體上的不是。
    const tidyWires = wires.filter((it) => it.rank === Rank.TIDY_WIRE);
    for (const joint of joints) {
      const meeting = tidyWires.filter((it) => distanceToSegment(joint, it.path[0], it.path.at(-1)) <= TOUCH);
      if (meeting.length > 1) nodes.push(nodeOf(joint, Rank.JOINT, null));
    }
    return new Targets(nodes, wires, near.filter((it) => it.isTidy));
  }

  addTidy(stroke, nodes, wires, joints) {
    const { corners } = stroke;
    const isFree = [this.isFree(corners[0], stroke), this.isFree(corners.at(-1), stroke)];
    // 沒有引線的鋸齒與線圈，兩端連成的主軸仍然是水平或垂直。
    const isWave = corners.length > 5 && isAligned(corners[0], corners.at(-1));
    const ends = [
      [corners[0], corners[1]],
      [corners.at(-1), corners.at(-2)],
    ];
    ends.forEach(([end, next], i) => {
      if (isAligned(end, next)) {
        if (i === 0 || !stroke.isStraight) wires.push(new Wire([end, next], Rank.TIDY_WIRE));
        if (isFree[i]) nodes.push(nodeOf(end, Rank.TIDY_END, unit(minus(end, next)), distanceBetween(end, next)));
        else joints.push(end);
      } else if (isWave && isFree[i]) {
        nodes.push(nodeOf(end, Rank.TIDY_END, unit(minus(end, ends[1 - i][0]))));
      } else if (stroke.isStraight && isFree.every(Boolean)) {
        // 斜線只要有一端碰到東西，就可能是開關的臂或發光二極體的箭頭。
        nodes.push(nodeOf(end, Rank.TIDY_END, unit(minus(end, next)), distanceBetween(end, next)));
      }
    });
  }

  isFree(end, stroke) {
    return !this.tidy.some((it) => it !== stroke && it.touches(end));
  }

  /** 極板、短棒、正負號與圓圈裡的箭頭等，不是電線。 */
  isPartOfBody(stroke) {
    if (this.isInsideBody(stroke)) return true;
    if (!stroke.isStraight) return false;
    const [start, end] = stroke.corners;
    if (!this.isFree(start, stroke) || !this.isFree(end, stroke)) return false;
    const length = distanceBetween(start, end);
    const middle = times(plus(start, end), 0.5);
    const direction = times(minus(end, start), 1 / length);
    const around = inflate(boundsOf(stroke.corners), length);
    return this.tidy.some((other) => {
      if (other === stroke || !isNear(other.bounds, around, 0)) return false;
      // 二極體的頂點接在橫槓中間。
      if (other.isClosed) return other.touches(middle);
      if (other.isStraight) {
        // 電容、電池、接地與 MOS 的閘極：平行而且中點對齊。
        const [a, b] = other.corners;
        const between = minus(times(plus(a, b), 0.5), middle);
        const apart = Math.abs(cross(direction, between));
        return (
          Math.abs(cross(direction, unit(minus(b, a)))) < 0.01 &&
          Math.abs(dot(between, direction)) <= TOUCH &&
          apart >= TOUCH &&
          apart <= Math.max(length, distanceBetween(a, b), TOUCH)
        );
      }
      // BJT 的射極與集極斜斜地接在短棒上。
      const { corners } = other;
      return [
        [corners[0], corners[1]],
        [corners.at(-1), corners.at(-2)],
      ].some(([tip, next]) => next && !isAligned(tip, next) && distanceToSegment(tip, start, end) <= TOUCH);
    });
  }

  isInsideBody(stroke) {
    return this.tidy.some((it) => it !== stroke && isNear(it.bounds, stroke.bounds, 0) && surrounds(it, stroke));
  }

  /** 電源的圓圈（或菱形）可以沒有引線。這時從上下左右接上；已經有一側接了引線時只剩對側。 */
  bareSourceEnds(body) {
    const box = boundsOf(body.corners);
    const width = box.right - box.left;
    const height = box.bottom - box.top;
    if (Math.max(width, height) > MAX_BODY) return [];
    if (Math.abs(width - height) > 0.05 * width) return [];
    if (!this.tidy.some((it) => it !== body && isNear(it.bounds, box, 0) && surrounds(body, it))) return [];
    const directions = [
      { x: 1, y: 0 },
      { x: 0, y: 1 },
      { x: -1, y: 0 },
      { x: 0, y: -1 },
    ];
    const center = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
    const ends = directions.map((it) => ({ x: center.x + (it.x * width) / 2, y: center.y + (it.y * height) / 2 }));
    if (ends.some((it) => !body.touches(it))) return [];
    const isFree = ends.map((it) => this.isFree(it, body));
    return directions.flatMap((direction, i) =>
      isFree[i] && (isFree.every(Boolean) || !isFree[(i + 2) % 4])
        ? [nodeOf(ends[i], Rank.TIDY_END, direction)]
        : [],
    );
  }

  addHandwritten(stroke, minLength, nodes, wires) {
    if (longerSide(stroke.bounds) < minLength) return;
    const { points } = stroke;
    const first = points[0];
    const last = points.at(-1);
    const chord = minus(last, first);
    const length = getDistance(chord);
    if (length < minLength || Math.abs(offAxis(chord)) > HAND_TILT) return;
    if (points.some((it) => Math.abs(cross(chord, minus(it, first))) / length > length * 0.04)) return;
    let along = 0;
    for (let i = 1; i < points.length; i++) along += distanceBetween(points[i - 1], points[i]);
    if (along > length * 1.06) return;
    // 和好幾筆較短的筆畫相交的長橫，多半是文字的一部分。
    const crossing = this.existing.filter(
      (it) =>
        !it.isTidy && it !== stroke && longerSide(it.bounds) < length && isNear(it.bounds, stroke.bounds, 0),
    );
    if (crossing.length > 1) return;
    wires.push(new Wire(points, Rank.HAND_WIRE));
    // 手寫線很少剛好碰到，所以離工整的線稍遠也算已經接上。
    const isFree = (end) =>
      !this.tidy.some(
        (other) => isNearPoint(other.bounds, end, 10 * TOUCH) && distanceToPath(end, other.corners) < 10 * TOUCH,
      );
    if (isFree(first)) nodes.push(nodeOf(first, Rank.HAND_END, times(chord, -1 / length), length));
    if (isFree(last)) nodes.push(nodeOf(last, Rank.HAND_END, times(chord, 1 / length), length));
  }
}

function surrounds(outer, inner) {
  if (!outer.isClosed) return false;
  return longerSide(boundsOf(outer.corners)) <= MAX_BODY && inner.corners.every((it) => encloses(outer.corners, it));
}

// ---- 水平與垂直的引線 ----

/** offAxis：端點平移後仍偏離目標多少，只有兩端都接上時才可能不是 0。 */
const attachmentOf = (pin, point, rank, gap, offAxis = 0) => ({ pin, point, rank, gap, offAxis });

function planOf(shift, attachments) {
  let rank = 0;
  // 偏離軸線的權重較大，才會剛好對齊而不是只差一點。
  let cost = getDistance(shift);
  for (const it of attachments) {
    rank += it.rank;
    cost += it.gap + 10 * it.offAxis;
  }
  return { shift, attachments, rank, cost };
}

/** 先決定整個圖形平移多少，再伸縮引線。平移量只可能來自某個目標，所以逐一試過，選接上最多端點的。 */
function snapAligned(lines, pins, targets, reach, isLine) {
  const shiftsX = new Set([0]);
  const shiftsY = new Set([0]);
  for (const pin of pins) {
    const offer = (point, isNode) => {
      const d = minus(point, pin.tip);
      if (isNode) {
        if (pin.isHorizontal) shiftsY.add(d.y);
        else shiftsX.add(d.x);
      }
      // 既有的線伸進本體時，縮短引線還不夠，要把整個圖形往回推。
      const push = dot(d, pin.outward) + pin.slack;
      if (!isLine && push < 0) {
        if (pin.isHorizontal) shiftsX.add(push * pin.outward.x);
        else shiftsY.add(push * pin.outward.y);
      }
    };
    for (const node of targets.nodes) offer(node.point, true);
    for (const wire of targets.wires) {
      const point = wire.crossing(pin, pin.tip);
      if (point) offer(point, false);
    }
  }
  let best = null;
  for (const x of shiftsX) {
    if (Math.abs(x) > reach) continue;
    for (const y of shiftsY) {
      if (Math.abs(y) > reach || Math.hypot(x, y) > reach) continue;
      const shift = { x, y };
      const attachments = pins.map((it) => attach(it, shift, targets, reach)).filter(Boolean);
      if (attachments.length === 0) continue;
      const plan = planOf(shift, attachments);
      const order =
        best &&
        (best.attachments.length - attachments.length || plan.rank - best.rank || plan.cost - best.cost);
      if (!best || order < 0) best = plan;
    }
  }
  return !best || best.cost === 0 ? null : movedTo(lines, pins, best);
}

/** 平移 shift 之後，pin 只靠伸縮引線能接上的最佳目標。 */
function attach(pin, shift, targets, reach) {
  const tip = plus(pin.tip, shift);
  const candidates = [];
  for (const node of targets.nodes) {
    const d = minus(node.point, tip);
    const off = Math.abs(pin.isHorizontal ? d.y : d.x);
    if (off > COAXIAL) continue;
    // 兩條引線面對面時，常常整段疊在一起，縮短到剛好相接。
    const isFacing = node.facing !== null && dot(node.facing, pin.outward) < -0.9;
    const overlap = reach + (isFacing ? node.length : 0);
    const gap = dot(d, pin.outward);
    if (gap > reach || gap < -overlap || gap < -pin.slack - EXACT) continue;
    if (targets.isNodeTaken(node, pin.outward)) continue;
    candidates.push(attachmentOf(pin, node.point, node.rank, Math.abs(gap), off));
  }
  for (const wire of targets.wires) {
    const point = wire.crossing(pin, tip);
    if (!point) continue;
    const gap = dot(minus(point, tip), pin.outward);
    if (Math.abs(gap) > reach || gap < -pin.slack - EXACT) continue;
    if (targets.isTaken(point, pin.outward)) continue;
    candidates.push(attachmentOf(pin, point, wire.rank, Math.abs(gap)));
  }
  return closest(candidates);
}

function movedTo(lines, pins, plan) {
  // 主軸上的點直接使用目標的座標，不用加的，端點才會完全相同，引線也才會完全水平或垂直。
  const exactX = new Map();
  const exactY = new Map();
  for (const { pin, point } of [...plan.attachments].sort((a, b) => a.offAxis - b.offAxis)) {
    if (pin.isHorizontal) {
      if (!exactY.has(pin.tip.y)) exactY.set(pin.tip.y, point.y);
    } else if (!exactX.has(pin.tip.x)) exactX.set(pin.tip.x, point.x);
  }
  const move = (p) => ({ x: exactX.get(p.x) ?? p.x + plan.shift.x, y: exactY.get(p.y) ?? p.y + plan.shift.y });

  const moved = lines.map((line) => line.map(move));
  const grown = [];
  for (const { pin, point } of plan.attachments) {
    const { terminal } = pin;
    const axis = move(pin.tip);
    const tip = pin.isHorizontal ? { x: point.x, y: axis.y } : { x: axis.x, y: point.y };
    const root = move(pin.root);
    const isAtRoot = distanceBetween(tip, root) <= EXACT;
    const line = moved[terminal.line];
    if (!line) {
      if (!isAtRoot) grown.push([root, tip]);
    } else if (terminal.isLead) {
      const index = terminal.isEnd ? line.length - 1 : 0;
      if (isAtRoot) line.splice(index, 1);
      else line[index] = tip;
    } else if (!isAtRoot) {
      if (terminal.isEnd) line.push(tip);
      else line.unshift(tip);
    }
  }
  // 引線縮到底時只剩一個點。
  return [...moved.filter((it) => it.length > 1), ...grown];
}

/** 沒有對齊水平或垂直的直線，兩端各自接到最近的目標。 */
function snapSlanted(lines, pins, targets, reach) {
  const ends = pins.map((pin) => {
    const candidates = [];
    for (const node of targets.nodes) {
      const gap = distanceBetween(node.point, pin.tip);
      if (gap <= reach && !targets.isNodeTaken(node, pin.outward)) {
        candidates.push(attachmentOf(pin, node.point, node.rank, gap));
      }
    }
    for (const wire of targets.wires) {
      if (wire.rank !== Rank.TIDY_WIRE) continue;
      const point = wire.crossingAlong(pin);
      if (!point) continue;
      const gap = distanceBetween(point, pin.tip);
      if (gap <= reach && !targets.isTaken(point, pin.outward)) {
        candidates.push(attachmentOf(pin, point, wire.rank, gap));
      }
    }
    return closest(candidates)?.point ?? pin.tip;
  });
  const line = lines[0];
  if (isAt(ends[0], line[0]) && isAt(ends[1], line[1])) return null;
  if (distanceBetween(ends[0], ends[1]) < distanceBetween(line[0], line[1]) / 2) return null;
  return [ends];
}

function closest(attachments) {
  let best = null;
  for (const it of attachments) {
    if (!best || (it.rank - best.rank || it.gap - best.gap) < 0) best = it;
  }
  return best;
}

// ---- 幾何 ----

const rounded = (p) => ({ x: Math.fround(p.x), y: Math.fround(p.y) });

/** 由標準畫法產生的線完全水平或垂直，只需要容許旋轉、縮放過的微小誤差。 */
function isAligned(a, b) {
  const x = Math.abs(b.x - a.x);
  const y = Math.abs(b.y - a.y);
  return Math.min(x, y) <= 0.002 * Math.max(x, y);
}

function boundsOf(points) {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const { x, y } of points) {
    box.left = Math.min(box.left, x);
    box.top = Math.min(box.top, y);
    box.right = Math.max(box.right, x);
    box.bottom = Math.max(box.bottom, y);
  }
  return box;
}

const inflate = (box, by) => ({
  left: box.left - by,
  top: box.top - by,
  right: box.right + by,
  bottom: box.bottom + by,
});

const longerSide = (box) => Math.max(box.right - box.left, box.bottom - box.top);

/** 寬或高是 0 的外框也算。 */
const isNear = (a, b, margin) =>
  a.left - margin <= b.right &&
  b.left <= a.right + margin &&
  a.top - margin <= b.bottom &&
  b.top <= a.bottom + margin;

const isNearPoint = (box, p, margin) =>
  isNear(box, { left: p.x, top: p.y, right: p.x, bottom: p.y }, margin);

function encloses(path, point) {
  let isInside = false;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    if (a.y > point.y !== b.y > point.y && point.x < a.x + ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y)) {
      isInside = !isInside;
    }
  }
  return isInside;
}

function cornersOf(points) {
  if (points.length < 3) return points.length === 2 && isAt(points[0], points[1]) ? [points[0]] : points;
  const kept = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const point = points[i];
    if (isAt(point, kept.at(-1))) continue;
    // 折返的點也在同一條直線上，所以量的是到線段的距離。
    if (distanceToSegment(point, kept.at(-1), points[i + 1]) > 0.02) kept.push(point);
  }
  if (!isAt(points.at(-1), kept.at(-1))) kept.push(points.at(-1));
  return kept;
}

function distanceToPath(point, path) {
  let nearest = Infinity;
  for (let i = 1; i < path.length; i++) {
    nearest = Math.min(nearest, distanceToSegment(point, path[i - 1], path[i]));
  }
  return nearest;
}

function distanceToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const squared = dx * dx + dy * dy;
  const t = squared === 0 ? 0 : coerceIn(((p.x - a.x) * dx + (p.y - a.y) * dy) / squared, 0, 1);
  return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
}
