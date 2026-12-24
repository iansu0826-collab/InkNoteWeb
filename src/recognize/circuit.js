// 從最近幾筆手寫筆跡找出電路符號（CircuitRecognizer.kt）。
//
// recognizeCircuit(strokes, zoom = 1): { symbol, name, drawing, strokeCount, inputs }[]
//   strokes   依書寫順序的點 Point[][]，單位是頁面單位，最後一筆是剛停住的那筆。
//   zoom      顯示比例。放大書寫時可以辨識較小的符號，因為筆在螢幕上移動的距離並沒有變短。
//   依分數由高到低，最多 4 個，每種符號最多一個，沒有像樣的候選時是空的。
//   strokeCount 是用掉最後幾筆，轉換時要以 drawing 取代；inputs 是邏輯閘的輸入數，其他符號不使用。
//
// 做法是先假設再驗證：把最後 1 到 MAX_STROKES 筆各當成一組，依兩端引線擺正後，各符號從線條的位置推出
// 「如果是這個符號，應該長什麼樣子」，再檢查筆跡是否都落在上面、應有的線是否都畫了。
// 多出一條線就不算，所以「土、王、工、干」不會變成接地或電容。

import { mm } from '../core/units.js';
import { recognizeGates } from './gates.js';
import {
  SymbolPlacement, add, average, clamp, maxBy, ramp, resampled, segmentDistance, spreadY, sub,
  times, turned, window,
} from './math.js';
import {
  OP_AMP_HALF_WIDTH, bodyStart, defaultInputs, opAmpDrawing, symbolDrawing, symbolLabel,
  transistorDrawing,
} from './symbols.js';

/** 小於 5 mm 的多半是文字，不辨識。 */
export const MIN_CIRCUIT_SIZE = mm(5);

/** 筆畫最多的是 LED：三角形 3 筆、橫槓、兩條引線、兩支各 3 筆的箭頭。 */
const MAX_STROKES = 14;

/** 低於這個分數的不列出，寧可不跳出選項也不要打斷寫字。 */
const MIN_SCORE = 0.4;
const MAX_MATCHES = 4;

/** 邏輯閘的外形簡單，整行文字容易湊出相似的樣子，所以比其他符號嚴格。 */
const MIN_GATE_SCORE = 0.5;

/** 整個符號最多可以歪多少，以弧度表示，超過就不知道是要水平還是垂直。 */
const MAX_TILT = 0.36;

const DEVICES = new Set(['NpnTransistor', 'PnpTransistor', 'NmosTransistor', 'PmosTransistor', 'OpAmp']);

/** 意思相近或容易畫錯的其他符號，以及分數要打幾折，讓使用者可以改選。 */
const SIMILAR = {
  // 兩種電阻的意思相同，畫了其中一種時也提供另一種。
  ZigzagResistor: { BoxResistor: 0.6 },
  BoxResistor: { ZigzagResistor: 0.6 },
  NpnTransistor: { PnpTransistor: 0.6, NmosTransistor: 0.5, PmosTransistor: 0.45 },
  PnpTransistor: { NpnTransistor: 0.6, PmosTransistor: 0.5, NmosTransistor: 0.45 },
  NmosTransistor: { PmosTransistor: 0.6, NpnTransistor: 0.5, PnpTransistor: 0.45 },
  PmosTransistor: { NmosTransistor: 0.6, PnpTransistor: 0.5, NpnTransistor: 0.45 },
  // 轉角很圓的菱形與畫得不圓的圓圈很難分，而且內部的記號相同。
  DcSource: { DependentVoltageSource: 0.6 },
  DependentVoltageSource: { DcSource: 0.6 },
  CurrentSource: { DependentCurrentSource: 0.6 },
  DependentCurrentSource: { CurrentSource: 0.6 },
  // 容易混淆的其他閘。輸入數相同，所以引線可以沿用。
  Buffer: { NotGate: 0.6 },
  NotGate: { Buffer: 0.6 },
  AndGate: { NandGate: 0.6, OrGate: 0.5 },
  NandGate: { AndGate: 0.6, NorGate: 0.5 },
  OrGate: { NorGate: 0.6, XorGate: 0.55, AndGate: 0.5 },
  NorGate: { OrGate: 0.6, XnorGate: 0.55, NandGate: 0.5 },
  XorGate: { XnorGate: 0.6, OrGate: 0.55 },
  XnorGate: { XorGate: 0.6, NorGate: 0.55 },
};

const alternatives = (symbol) => Object.entries(SIMILAR[symbol] ?? {});

export function recognizeCircuit(strokes, zoom = 1) {
  const minSize = MIN_CIRCUIT_SIZE / Math.max(zoom, 1);
  const recent = strokes.filter((stroke) => stroke.length > 0).slice(-MAX_STROKES);
  // 最後 1 筆、2 筆……各成一組。
  const inks = recent.map((_, i) => Ink.of(recent.slice(recent.length - 1 - i), minSize));
  const best = new Map();
  const offer = (symbol, strokeCount, score, draw, inputs = defaultInputs(symbol)) => {
    if (score > (best.get(symbol)?.score ?? 0)) best.set(symbol, { symbol, strokeCount, score, draw, inputs });
  };
  inks.forEach((ink, i) => {
    if (!ink) return;
    const count = i + 1;
    for (const found of matchGroup(ink)) {
      // 用掉較多筆而一樣像的優先，否則只會認出其中一部分。
      const score = found.score * (1 - 0.12 / count);
      if (!(score >= MIN_SCORE)) continue;
      offer(found.symbol, count, score, found.draw);
      // 本身成立就一併列出，打折後低於門檻也沒關係，因為選項列已經會跳出來。
      for (const [other, likeness] of alternatives(found.symbol)) offer(other, count, score * likeness, found.draw);
    }
  });
  matchGates(inks, offer);
  // 同一批筆跡已經能完整解釋成兩端接腳的符號時，電晶體與運算放大器要排在後面。
  // 它們的形狀規則比較寬，否則畫得不整齊的二極體會被當成電晶體。
  const all = [...best.values()];
  const isCrowdedOut = (match) =>
    DEVICES.has(match.symbol) &&
    all.some((it) => !DEVICES.has(it.symbol) && it.strokeCount >= match.strokeCount);
  return all
    .map((match) => ({ match, isLast: isCrowdedOut(match) }))
    .sort((a, b) => a.isLast - b.isLast || b.match.score - a.match.score)
    .slice(0, MAX_MATCHES)
    .map(({ match: { symbol, strokeCount, score, draw, inputs } }) => ({
      symbol,
      name: symbolLabel(symbol, inputs),
      drawing: draw(symbol, score),
      strokeCount,
      inputs,
    }));
}

/**
 * 邏輯閘的候選。
 *
 * 少算最早畫的一條引線或 XOR 的外弧，剩下的仍然是完整的閘，所以只要多用幾筆也差不多像，就以筆數多的為準。
 */
function matchGates(inks, offer) {
  let gate = null;
  let count = 0;
  inks.forEach((ink, i) => {
    if (i === 0 || !ink) return;
    const match = maxBy(recognizeGates(ink.xs, ink.ys, ink.starts), (it) => it.score);
    if (!match || match.score < MIN_GATE_SCORE || match.score < (gate?.score ?? 0) * 0.65) return;
    gate = match;
    count = i + 1;
  });
  if (!gate) return;
  const score = gate.score * (1 - 0.12 / count);
  for (const [symbol, likeness] of [[gate.symbol, 1], ...alternatives(gate.symbol)]) {
    offer(symbol, count, score * likeness, (other, value) => gate.drawing(other, value), gate.inputs);
  }
}

/** 一組筆跡可能是哪些符號：{ symbol, score, draw(symbol, score) }，未排序。 */
function matchGroup(ink) {
  const found = [];
  for (let turn = 0; turn < 4; turn++) {
    const frame = Frame.of(ink, turn);
    if (!frame) continue;
    if (turn < 2) {
      // 這些符號轉 180 度後還是一樣，不必再試。
      found.push(matchBox(frame), matchAcSource(frame), ...matchWave(frame), ...matchPlates(frame));
    }
    found.push(matchGround(frame), matchDiode(frame), matchSwitch(frame), matchSwitch(frame.mirrored()));
    found.push(...matchPolarSources(frame));
  }
  found.push(...matchDevices(ink), matchLed(ink));
  return found.filter(Boolean);
}

/** 兩端接腳的符號。位置以 frame 的座標表示，主軸在 y = 0。引線沒有畫時是 null。 */
function twoPin(symbol, score, frame, { centerX, scale, leadStart, leadEnd, cells = 1, isFlipped = false }) {
  const along = (x) => (x === null ? null : ((x - centerX) / scale) * (isFlipped ? -1 : 1));
  const draw = (other, likeness) =>
    symbolDrawing(
      other,
      new SymbolPlacement(frame.toPage(centerX), scale, frame.turn + (isFlipped ? 2 : 0), frame.isMirrored),
      {
        leadStart: along(isFlipped ? leadEnd : leadStart),
        leadEnd: along(isFlipped ? leadStart : leadEnd),
        cells,
      },
      likeness,
    );
  return { symbol, score, draw, centerX, scale, leadStart, leadEnd };
}

// ---- 筆跡與座標 ----

const point = (x, y) => ({ x, y });
const inRange = (value, low, high) => value >= low && value <= high;
const countOf = (items, test) => {
  let count = 0;
  for (const item of items) if (test(item)) count++;
  return count;
};
const minOf = (items, of) => items.reduce((low, item) => Math.min(low, of(item)), Infinity);
const maxOf = (items, of) => items.reduce((high, item) => Math.max(high, of(item)), -Infinity);
const pairs = (items, of) => items.slice(1).map((item, i) => of(items[i], item));

/** 第 from 到 to（不含）項的最小值與最大值。 */
function extremesOf(values, from = 0, to = values.length) {
  let low = Infinity;
  let high = -Infinity;
  for (let i = from; i < to; i++) {
    if (values[i] < low) low = values[i];
    if (values[i] > high) high = values[i];
  }
  return [low, high];
}

const byLength = (a, b) => b.length - a.length;

class Segment {
  constructor(x1, y1, x2, y2, stroke = 0) {
    this.x1 = x1;
    this.y1 = y1;
    this.x2 = x2;
    this.y2 = y2;
    this.stroke = stroke;
    this.length = Math.hypot(x2 - x1, y2 - y1);
  }

  /** 與主軸的夾角，0 到 90 度，以弧度表示。 */
  get steepness() {
    return Math.atan2(Math.abs(this.y2 - this.y1), Math.abs(this.x2 - this.x1));
  }

  xAt(y) {
    if (this.y1 === this.y2) return this.x1;
    return this.x1 + ((this.x2 - this.x1) * (y - this.y1)) / (this.y2 - this.y1);
  }

  /** 斜率不變，長度延伸到包含 other。 */
  extendedBy(other) {
    const low = Math.min(this.y1, this.y2, other.y1, other.y2);
    const high = Math.max(this.y1, this.y2, other.y1, other.y2);
    return new Segment(this.xAt(low), low, this.xAt(high), high, this.stroke);
  }

  distanceTo(x, y) {
    return segmentDistance(this.x1, this.y1, this.x2, this.y2, x, y);
  }

  /** 起點在左邊。 */
  rightward() {
    return this.x1 < this.x2 ? this : new Segment(this.x2, this.y2, this.x1, this.y1, this.stroke);
  }
}

/** 兩條線段中點的距離。 */
const midpointDistance = (a, b) =>
  Math.hypot(a.x1 + a.x2 - b.x1 - b.x2, a.y1 + a.y2 - b.y1 - b.y2) / 2;

/** 兩條線段方向的內積除以長度，同方向是 1，垂直是 0。 */
const cosineOf = (a, b) =>
  ((a.x2 - a.x1) * (b.x2 - b.x1) + (a.y2 - a.y1) * (b.y2 - b.y1)) / (a.length * b.length);

/**
 * 一組筆跡，重新取樣成間隔相同的點，所以點數就代表長度。
 *
 * 第 i 筆的點是 starts[i] 到 starts[i + 1]（不含）。segments 是簡化後的直線段。
 */
class Ink {
  constructor(xs, ys, starts, spacing, segments) {
    this.xs = xs;
    this.ys = ys;
    this.starts = starts;
    this.spacing = spacing;
    this.segments = segments;
  }

  get strokeCount() {
    return this.starts.length - 1;
  }

  lengthOf(stroke) {
    return this.starts[stroke + 1] - this.starts[stroke];
  }

  /** 去掉第 from 到 to（不含）筆。 */
  without(from, to) {
    const { xs, ys, starts, spacing } = this;
    const removed = starts[to] - starts[from];
    const rest = (values) => {
      const kept = new Float32Array(values.length - removed);
      kept.set(values.subarray(0, starts[from]));
      kept.set(values.subarray(starts[to]), starts[from]);
      return kept;
    };
    const segments = this.segments
      .filter((it) => it.stroke < from || it.stroke >= to)
      .map((it) => (it.stroke < from ? it : new Segment(it.x1, it.y1, it.x2, it.y2, it.stroke - (to - from))));
    const kept = [...starts.slice(0, from), ...starts.slice(to).map((it) => it - removed)];
    return new Ink(rest(xs), rest(ys), kept, spacing, segments);
  }

  static of(group, minSize) {
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    for (const stroke of group) {
      for (const { x, y } of stroke) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
    if (!(Math.max(right - left, bottom - top) >= minSize)) return null;
    const size = Math.hypot(right - left, bottom - top);
    const spacing = size / 160;
    const starts = [0];
    const sampled = [];
    for (const stroke of group) {
      const points = resampled(stroke, spacing);
      sampled.push(points);
      starts.push(starts.at(-1) + points.length);
    }
    // 來回塗滿的一大片不可能是符號，而且會拖慢辨識。
    if (starts.at(-1) > 2400) return null;
    const all = sampled.flat();
    return new Ink(
      Float32Array.from(all, (p) => p.x),
      Float32Array.from(all, (p) => p.y),
      starts,
      spacing,
      sampled.flatMap((stroke, i) => straightSegments(stroke, size * 0.022, i)),
    );
  }
}

/** Ramer–Douglas–Peucker 簡化，只保留偏離超過 tolerance 的轉角。 */
function straightSegments(points, tolerance, stroke) {
  if (points.length < 2) return [];
  const last = points.length - 1;
  const corners = [0, last];
  const pending = [[0, last]];
  while (pending.length > 0) {
    const [from, to] = pending.pop();
    const a = points[from];
    const b = points[to];
    let farthest = -1;
    let distance = tolerance;
    for (let i = from + 1; i < to; i++) {
      const d = segmentDistance(a.x, a.y, b.x, b.y, points[i].x, points[i].y);
      if (d > distance) {
        distance = d;
        farthest = i;
      }
    }
    if (farthest < 0) continue;
    corners.push(farthest);
    pending.push([from, farthest], [farthest, to]);
  }
  corners.sort((a, b) => a - b);
  return pairs(corners, (a, b) => new Segment(points[a].x, points[a].y, points[b].x, points[b].y, stroke));
}

const COLUMNS = 80;

/** 把筆跡轉成主軸水平、兩端都在 y = 0 的座標。turn 是要轉幾次 90 度才回到頁面上的方向。 */
class Frame {
  #body = null;
  #circle;

  constructor(ink, turn, isMirrored, angle, origin, xs, ys, segments) {
    this.ink = ink;
    this.turn = turn;
    this.isMirrored = isMirrored;
    this.angle = angle;
    this.origin = origin;
    this.xs = xs;
    this.ys = ys;
    this.segments = segments;
    [this.left, this.right] = extremesOf(xs);
    [this.top, this.bottom] = extremesOf(ys);
    this.height = this.bottom - this.top;
  }

  /** 主軸上的位置在頁面上的座標。 */
  toPage(x) {
    return add(this.origin, turned(point(x * Math.cos(this.angle), x * Math.sin(this.angle)), this.turn));
  }

  /** 相對於原點的位置，只轉到標準方向而不扶正，才知道接腳在頁面上實際在哪裡。 */
  untilted(x, y) {
    const cosine = Math.cos(this.angle);
    const sine = Math.sin(this.angle);
    return point(x * cosine - y * sine, x * sine + y * cosine);
  }

  pageOf({ x, y }) {
    return add(this.origin, turned(this.untilted(x, y), this.turn));
  }

  /** 符合條件的點。 */
  points(take = () => true) {
    const taken = [];
    for (let i = 0; i < this.xs.length; i++) {
      if (take(this.xs[i], this.ys[i])) taken.push(point(this.xs[i], this.ys[i]));
    }
    return taken;
  }

  stroke(index) {
    const { starts } = this.ink;
    const points = [];
    for (let i = starts[index]; i < starts[index + 1]; i++) points.push(point(this.xs[i], this.ys[i]));
    return points;
  }

  mirrored() {
    return new Frame(
      this.ink,
      this.turn,
      !this.isMirrored,
      this.angle,
      this.origin,
      this.xs,
      this.ys.map((y) => -y),
      this.segments.map((it) => new Segment(it.x1, -it.y1, it.x2, -it.y2, it.stroke)),
    );
  }

  /** 主軸兩端只有一條細線的部分是引線，中間是本體。 */
  get body() {
    this.#body ??= this.#findBody();
    return this.#body;
  }

  get circle() {
    if (this.#circle === undefined) this.#circle = findCircle(this);
    return this.#circle;
  }

  #findBody() {
    const { xs, ys, left, height } = this;
    const low = new Float32Array(COLUMNS).fill(Infinity);
    const high = new Float32Array(COLUMNS).fill(-Infinity);
    const width = Math.max(this.right - left, 1e-3);
    for (let i = 0; i < xs.length; i++) {
      const column = Math.min(Math.trunc(((xs[i] - left) / width) * COLUMNS), COLUMNS - 1);
      low[column] = Math.min(low[column], ys[i]);
      high[column] = Math.max(high[column], ys[i]);
    }
    const isLead = (column) =>
      low[column] > high[column] ||
      (high[column] - low[column] < height * 0.14 &&
        low[column] > -height * 0.16 &&
        high[column] < height * 0.16);
    let first = 0;
    while (first < COLUMNS && isLead(first)) first++;
    let last = COLUMNS - 1;
    while (last > first && isLead(last)) last--;
    const start = left + (width * first) / COLUMNS;
    const end = left + (width * (last + 1)) / COLUMNS;
    return { start, end, width: end - start, isEmpty: first === COLUMNS };
  }

  /**
   * 主軸附近在 from 到 to 之間是不是斷開的。極板之間、開關的缺口都必須是空的，
   * 這是與「丰、申、王」最主要的差別。
   */
  isOpen(from, to, reach) {
    let inside = 0;
    for (let i = 0; i < this.xs.length; i++) {
      if (inRange(this.xs[i], from, to) && Math.abs(this.ys[i]) < reach) inside++;
    }
    return inside * this.ink.spacing < (to - from) * 0.4;
  }

  /** 落在任一條線上的點有多少比例。 */
  explained(lines, tolerance) {
    const { xs, ys } = this;
    let near = 0;
    for (let i = 0; i < xs.length; i++) {
      for (const line of lines) {
        if (line.distanceTo(xs[i], ys[i]) <= tolerance) {
          near++;
          break;
        }
      }
    }
    return near / xs.length;
  }

  /** 所有筆跡都落在 model 或 optional 上，而且 model 都畫了，才是 1。 */
  fit(model, tolerance, optional = []) {
    return fitScore(this.explained([...model, ...optional], tolerance), this.drawnPart(model, tolerance * 1.5));
  }

  /** 依長度加權，lines 整體有多少比例真的畫了。 */
  drawnPart(lines, reach) {
    let length = 0;
    let drawn = 0;
    for (const line of lines) {
      length += line.length;
      drawn += this.drawnPartOf(line, reach) * line.length;
    }
    return drawn / length;
  }

  /** line 有多少比例旁邊真的有筆跡。 */
  drawnPartOf(line, reach) {
    const { xs, ys } = this;
    const steps = clamp(Math.trunc((line.length / reach) * 1.5), 4, 40);
    let drawn = 0;
    for (let step = 0; step <= steps; step++) {
      const x = line.x1 + ((line.x2 - line.x1) * step) / steps;
      const y = line.y1 + ((line.y2 - line.y1) * step) / steps;
      for (let i = 0; i < xs.length; i++) {
        if (Math.abs(xs[i] - x) < reach && Math.abs(ys[i] - y) < reach) {
          drawn++;
          break;
        }
      }
    }
    return drawn / (steps + 1);
  }

  /** 以最左與最右端的連線為主軸擺正。太歪時是 null。 */
  static of(ink, turn) {
    const level = Frame.turnedOnly(ink, turn);
    const edge = (level.right - level.left) * 0.02;
    const start = level.#centerBetween(level.left, level.left + edge);
    const end = level.#centerBetween(level.right - edge, level.right);
    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    if (Math.abs(angle) > MAX_TILT) return null;
    return level.#straightened(angle, times(add(start, end), 0.5));
  }

  /** 以 bar 為準擺正：短棒垂直，中心是原點。 */
  static around(level, bar) {
    const sign = bar.y1 < bar.y2 ? 1 : -1;
    const angle = Math.atan2((bar.x1 - bar.x2) * sign, (bar.y2 - bar.y1) * sign);
    return level.#straightened(angle, point((bar.x1 + bar.x2) / 2, (bar.y1 + bar.y2) / 2));
  }

  /** 只轉 90 度的倍數，不擺正。 */
  static turnedOnly(ink, turn) {
    const [cosine, sine] = [[1, 0], [0, 1], [-1, 0], [0, -1]][turn];
    return moved(ink, turn, 0, point(0, 0), ink, cosine, sine, point(0, 0));
  }

  /** x 在 from 到 to 之間的點的平均位置。 */
  #centerBetween(from, to) {
    const { xs, ys } = this;
    let x = 0;
    let y = 0;
    let count = 0;
    for (let i = 0; i < xs.length; i++) {
      if (xs[i] < from || xs[i] > to) continue;
      x += xs[i];
      y += ys[i];
      count++;
    }
    return point(x / count, y / count);
  }

  #straightened(angle, middle) {
    return moved(this.ink, this.turn, angle, turned(middle, this.turn), this, Math.cos(angle), Math.sin(angle), middle);
  }
}

/** 以 middle 為原點反向旋轉 from 的點與線段。 */
function moved(ink, turn, angle, origin, { xs, ys, segments }, cosine, sine, middle) {
  const { x: middleX, y: middleY } = middle;
  const moveX = (x, y) => (x - middleX) * cosine + (y - middleY) * sine;
  const moveY = (x, y) => (y - middleY) * cosine - (x - middleX) * sine;
  const newXs = new Float32Array(xs.length);
  const newYs = new Float32Array(ys.length);
  for (let i = 0; i < xs.length; i++) {
    // 點很多，直接寫在這裡比呼叫函式快。
    const dx = xs[i] - middleX;
    const dy = ys[i] - middleY;
    newXs[i] = dx * cosine + dy * sine;
    newYs[i] = dy * cosine - dx * sine;
  }
  const newSegments = segments.map(
    (it) =>
      new Segment(moveX(it.x1, it.y1), moveY(it.x1, it.y1), moveX(it.x2, it.y2), moveY(it.x2, it.y2), it.stroke),
  );
  return new Frame(ink, turn, false, angle, origin, newXs, newYs, newSegments);
}

const fitScore = (explained, drawn) => ramp(explained, 0.84, 0.96) * ramp(drawn, 0.72, 0.92);

// ---- 極板、接地、二極體、開關 ----

/** 與主軸垂直的一條線，例如電容的極板。 */
class Plate {
  constructor(segment) {
    this.segment = segment;
    this.low = Math.min(segment.y1, segment.y2);
    this.high = Math.max(segment.y1, segment.y2);
    this.length = this.high - this.low;
    /** 與主軸相交的位置。 */
    this.x = segment.xAt(clamp(0, this.low, this.high));
    /** 主軸穿過中間，而不是碰到一端。 */
    this.isCentered = this.low < 0 && this.high > 0 && Math.min(-this.low, this.high) > this.length * 0.32;
  }
}

/** 陡的線段依位置合併，連筆來回畫的同一條線才不會算成兩條。由左到右。 */
function platesOf(frame, nearness = 0.075) {
  const { segments, height } = frame;
  const steep = segments.filter((it) => it.steepness > 1.1 && it.length > height * 0.12).sort(byLength);
  const plates = [];
  for (const segment of steep) {
    const x = (segment.x1 + segment.x2) / 2;
    const y = (segment.y1 + segment.y2) / 2;
    const index = plates.findIndex((it) => Math.abs(it.xAt(y) - x) < height * nearness);
    if (index < 0) plates.push(segment);
    else plates[index] = plates[index].extendedBy(segment);
  }
  return plates.map((it) => new Plate(it)).sort((a, b) => a.x - b.x);
}

const arePlatesSeparate = (frame, plates) =>
  pairs(plates, (a, b) => {
    const gap = b.x - a.x;
    return frame.isOpen(a.x + gap * 0.3, b.x - gap * 0.3, Math.min(a.length, b.length) * 0.3);
  }).every(Boolean);

/** 電容與電池：都是極板加兩側引線，差別在極板是否一樣長。 */
function matchPlates(frame) {
  const plates = platesOf(frame);
  if (!inRange(plates.length, 2, 8) || plates.length % 2 !== 0) return [];
  if (plates.some((it) => !it.isCentered)) return [];
  const first = plates[0];
  const last = plates.at(-1);
  const longest = maxOf(plates, (it) => it.length);
  // 沒有引線的兩條平行線是等號或「二」。
  const leads = ramp(Math.min(first.x - frame.left, frame.right - last.x) / longest, 0.12, 0.3);
  const gaps = pairs(plates, (a, b) => b.x - a.x);
  const spacing = window(Math.max(...gaps) / longest, 0.06, 0.1, 0.65, 1);
  if (leads * spacing === 0 || !arePlatesSeparate(frame, plates)) return [];
  const fit = frame.fit(
    [
      ...plates.map((it) => it.segment),
      new Segment(frame.left, 0, first.x, 0),
      new Segment(last.x, 0, frame.right, 0),
    ],
    longest * 0.09,
  );
  const common = fit * leads * spacing;
  if (common === 0) return [];
  const odd = plates.filter((_, i) => i % 2 === 0).map((it) => it.length);
  const even = plates.filter((_, i) => i % 2 === 1).map((it) => it.length);
  const isFlipped = average(odd) < average(even);
  const [long, short] = isFlipped ? [even, odd] : [odd, even];
  const ratio = Math.max(...short) / Math.min(...long);
  const place = {
    centerX: (first.x + last.x) / 2,
    scale: longest,
    leadStart: frame.left,
    leadEnd: frame.right,
    cells: plates.length / 2,
  };
  const found = [
    twoPin('Battery', common * window(ratio, 0.12, 0.25, 0.66, 0.95), frame, { ...place, isFlipped }),
  ];
  if (plates.length === 2) found.push(twoPin('Capacitor', common * ramp(ratio, 0.55, 0.82), frame, place));
  return found;
}

/** 引線接到最長的線，下面的線明顯較短，而且引線不可穿過。很多人把下面幾條畫得一樣長，所以只有第一條要求較長。 */
function matchGround(frame) {
  const plates = platesOf(frame);
  if (!inRange(plates.length, 3, 4)) return null;
  const first = plates[0];
  const longest = first.length;
  if (longest < frame.height * 0.8 || !first.isCentered) return null;
  // 最後一條線之後還有東西，就不是接地。
  if (frame.right - plates.at(-1).x > longest * 0.2) return null;
  const lead = (first.x - frame.left) / longest;
  let shape = ramp(lead, 0.1, 0.25);
  pairs(plates, (a, b) => {
    const shrink = ramp(1 - b.length / a.length, 0.04, 0.16);
    if (a === first) {
      shape *= shrink;
    } else {
      // 引線太短的是「言」寫到一半。
      const isEven = (1 - ramp(b.length / a.length, 1.2, 1.45)) * ramp(lead, 0.22, 0.32);
      shape *= Math.max(shrink, 0.9 * isEven * window(b.length / longest, 0.1, 0.18, 0.6, 0.75));
    }
    shape *= window((b.x - a.x) / longest, 0.04, 0.09, 0.5, 0.8);
    if (b.low > 0 || b.high < 0) shape = 0;
  });
  if (shape === 0 || !arePlatesSeparate(frame, plates)) return null;
  const fit = frame.fit(
    [...plates.map((it) => it.segment), new Segment(frame.left, 0, first.x, 0)],
    longest * 0.08,
  );
  return twoPin('Ground', fit * shape, frame, {
    centerX: first.x - longest * bodyStart('Ground'),
    scale: longest,
    leadStart: frame.left,
    leadEnd: null,
  });
}

/** 三角形的底在左、頂點在右，頂點接著一條與底平行的線。 */
function matchDiode(frame) {
  const plates = platesOf(frame).filter((it) => it.length > frame.height * 0.3);
  if (plates.length !== 2) return null;
  const [base, bar] = plates;
  if (!base.isCentered || !bar.isCentered) return null;
  const size = Math.max(base.length, bar.length);
  const width = bar.x - base.x;
  const start = base.x - frame.left;
  const end = frame.right - bar.x;
  // 只有一側有引線時也算，畫在電路末端很常見；兩側都沒有就太像播放鍵。
  const shape =
    window(width / base.length, 0.35, 0.55, 1.3, 1.8) *
    window(bar.length / base.length, 0.3, 0.5, 1.4, 2) *
    ramp(Math.max(start, end) / size, 0.12, 0.3) *
    (Math.min(start, end) < size * 0.15 ? 0.8 : 1);
  if (shape === 0) return null;
  const slants = frame.segments.filter(
    (it) =>
      inRange(it.steepness, 0.2, 1.3) &&
      it.length > size * 0.3 &&
      Math.max(it.x1, it.x2) < bar.x + size * 0.2,
  );
  if (slants.length < 2) return null;
  const apex = Math.min(maxOf(slants, (it) => Math.max(it.x1, it.x2)), bar.x + size * 0.05);
  if (bar.x - apex > size * 0.3) return null;
  const fit = frame.fit(
    [
      base.segment,
      bar.segment,
      new Segment(base.segment.xAt(base.low), base.low, apex, 0),
      new Segment(base.segment.xAt(base.high), base.high, apex, 0),
      new Segment(frame.left, 0, base.x, 0),
      new Segment(apex, 0, frame.right, 0),
    ],
    size * 0.1,
    // 有人習慣把電線直接穿過三角形。
    [new Segment(base.x, 0, apex, 0)],
  );
  return twoPin('Diode', fit * shape, frame, {
    centerX: (base.x + bar.x) / 2,
    scale: Math.sqrt((base.length * width) / 0.86),
    leadStart: start > size * 0.1 ? frame.left : null,
    leadEnd: end > size * 0.1 ? frame.right : null,
  });
}

/** 二極體加上同一側兩支往外的箭頭。箭頭要連續畫完，在二極體之前、之後或中間都可以。 */
function matchLed(ink) {
  let best = null;
  for (let arrows = 2; arrows <= Math.min(6, ink.strokeCount - 1); arrows++) {
    for (let first = 0; first <= ink.strokeCount - arrows; first++) {
      const last = first + arrows;
      // 先用長度排除大部分的組合。
      if (!mayBeArrows(ink, first, last)) continue;
      const core = ink.without(first, last);
      for (let turn = 0; turn < 4; turn++) {
        const frame = Frame.of(core, turn);
        const diode = frame && matchDiode(frame);
        const required = best?.score ?? MIN_SCORE;
        if (!diode || diode.score <= required) continue;
        const rays = matchRays(ink, first, last, frame, diode);
        if (!rays || diode.score * rays.score <= required) continue;
        best = twoPin('Led', diode.score * rays.score, rays.isBelow ? frame.mirrored() : frame, diode);
      }
    }
  }
  return best;
}

function mayBeArrows(ink, first, last) {
  const size = ink.xs.length;
  if (ink.starts[last] - ink.starts[first] >= size * 0.5) return false;
  for (let i = first; i < last; i++) if (ink.lengthOf(i) >= size * 0.28) return false;
  return true;
}

/** 像不像兩支往外的箭頭，以及是否在主軸下方（y 較大的一側）。不像時是 null。 */
function matchRays(ink, first, last, frame, diode) {
  const center = frame.toPage(diode.centerX);
  const axis = sub(frame.toPage(diode.centerX + 1), center);
  const local = (x, y) => {
    const dx = (x - center.x) / diode.scale;
    const dy = (y - center.y) / diode.scale;
    return point(dx * axis.x + dy * axis.y, dy * axis.x - dx * axis.y);
  };
  const points = [];
  for (let i = ink.starts[first]; i < ink.starts[last]; i++) points.push(local(ink.xs[i], ink.ys[i]));
  const isBelow = countOf(points, (p) => p.y > 0) > Math.trunc(points.length / 2);
  const side = isBelow ? 1 : -1;
  // 箭頭從三角形外面開始，不會碰到主軸，也不會離太遠。
  if (countOf(points, (p) => p.y * side < 0.12) > points.length * 0.05) return null;
  if (points.some((p) => Math.abs(p.x) > 1.6 || Math.abs(p.y) > 2.2)) return null;

  const candidates = ink.segments
    .filter((it) => it.stroke >= first && it.stroke < last)
    .map((it) => {
      const a = local(it.x1, it.y1);
      const b = local(it.x2, it.y2);
      // 從靠近三角形的一端到遠的一端。
      return a.y * side < b.y * side ? new Segment(a.x, a.y, b.x, b.y) : new Segment(b.x, b.y, a.x, a.y);
    })
    .sort(byLength);
  const shafts = [];
  for (const candidate of candidates) {
    if (shafts.length === 2) break;
    if (shafts.every((it) => midpointDistance(it, candidate) * 2 > it.length * 0.7)) shafts.push(candidate);
  }
  if (shafts.length < 2) return null;
  const [one, two] = shafts;
  let score = ramp(two.length / one.length, 0.4, 0.65) * ramp(cosineOf(one, two), 0.75, 0.92);
  for (const shaft of shafts) {
    score *= window(shaft.length, 0.15, 0.25, 1.1, 1.6) * ramp(shaft.steepness, 0.2, 0.4);
  }
  // 箭頭在筆跡較寬的那端。往內的箭頭是光電二極體，不是 LED。
  let outward = 0;
  let inward = 0;
  for (const { x, y } of points) {
    const shaft = two.distanceTo(x, y) < one.distanceTo(x, y) ? two : one;
    if (shaft.distanceTo(x, y) < 0.05) continue;
    if (Math.hypot(x - shaft.x2, y - shaft.y2) < Math.hypot(x - shaft.x1, y - shaft.y1)) outward++;
    else inward++;
  }
  if (inward > outward) return null;
  if (outward === 0) score *= 0.6;
  return score > 0 ? { score, isBelow } : null;
}

/** 兩端引線之間斷開，左側引線的末端有一支往上斜的臂。 */
function matchSwitch(frame) {
  const total = frame.right - frame.left;
  if (frame.height > total * 0.75 || frame.bottom > total * 0.1) return null;
  const segments = frame.segments.filter((it) => it.length > total * 0.07);
  const arm = maxBy(segments.filter((it) => inRange(it.steepness, 0.2, 1.15)), (it) => it.length)?.rightward();
  if (!arm || arm.y2 > arm.y1 || Math.abs(arm.y1) > total * 0.08) return null;
  const rightLead = minOf(
    segments.filter(
      (it) =>
        // 缺口一定要提筆，否則一條不太直的線也會像開關。
        it.stroke !== arm.stroke &&
        it.steepness < 0.3 &&
        Math.abs(it.y1 + it.y2) < total * 0.16 &&
        Math.min(it.x1, it.x2) > arm.x1 + arm.length * 0.4,
    ),
    (it) => Math.min(it.x1, it.x2),
  );
  if (rightLead === Infinity) return null;
  const gap = rightLead - arm.x1;
  const shape =
    window(gap / arm.length, 0.5, 0.75, 1.3, 1.7) *
    window(arm.steepness, 0.2, 0.3, 0.95, 1.15) *
    ramp((arm.x1 - frame.left) / gap, 0.12, 0.3) *
    ramp((frame.right - rightLead) / gap, 0.12, 0.3);
  if (shape === 0) return null;
  if (!frame.isOpen(arm.x1 + gap * 0.4, rightLead - gap * 0.1, arm.length * 0.1)) return null;
  const fit = frame.fit(
    [new Segment(frame.left, 0, arm.x1, arm.y1), arm, new Segment(rightLead, 0, frame.right, 0)],
    total * 0.035,
  );
  return twoPin('Switch', fit * shape, frame, {
    centerX: (arm.x1 + rightLead) / 2,
    scale: gap,
    leadStart: frame.left,
    leadEnd: frame.right,
  });
}

// ---- 電阻與電感 ----

/** 本體的筆跡都貼著外框，裡面是空的，而且兩側都有引線。 */
function matchBox(frame) {
  const { body, height, top, bottom, xs, ys } = frame;
  if (body.isEmpty) return null;
  // 沒有引線就是一般的矩形。
  const leads = Math.min(body.start - frame.left, frame.right - body.end) / height;
  const shape = ramp(leads, 0.12, 0.35) * window(body.width / height, 1, 1.5, 4.5, 6);
  // 引線要接在兩個短邊的中間，上下偏一邊的是「二」之類的字。
  if (shape === 0 || Math.abs(top + bottom) > height * 0.4) return null;
  const left = new Segment(body.start, bottom, body.start, top);
  const right = new Segment(body.end, top, body.end, bottom);
  if (frame.drawnPartOf(left, height * 0.2) < 0.8) return null;
  if (frame.drawnPartOf(right, height * 0.2) < 0.8) return null;
  // 圓形也會貼著外框，只有四個角落不會。越扁的橢圓離角落越遠，所以長方框可以歪一點。
  const cornerReach = height * (0.2 + 0.05 * ramp(body.width / height, 1.4, 2));
  const isDrawn = (x, y) => xs.some((it, i) => Math.hypot(it - x, ys[i] - y) < cornerReach);
  const hasCorners = [body.start, body.end].every((x) => isDrawn(x, top) && isDrawn(x, bottom));
  if (!hasCorners) return null;
  const fit = frame.fit(
    [
      new Segment(body.start, top, body.end, top),
      right,
      new Segment(body.end, bottom, body.start, bottom),
      left,
      new Segment(frame.left, 0, body.start, 0),
      new Segment(body.end, 0, frame.right, 0),
    ],
    height * 0.15,
  );
  return twoPin('BoxResistor', fit * shape, frame, {
    centerX: (body.start + body.end) / 2,
    scale: Math.sqrt((body.width / 3) * height),
    leadStart: frame.left,
    leadEnd: frame.right,
  });
}

/** 鋸齒電阻與電感：本體是一筆來回起伏的線。 */
function matchWave(frame) {
  const { body, height, ink } = frame;
  if (body.isEmpty || body.width < height * 0.6) return [];
  const strokes = Array.from({ length: ink.strokeCount }, (_, i) =>
    frame.stroke(i).filter((p) => inRange(p.x, body.start, body.end)),
  );
  const main = maxBy(strokes, (it) => it.length);
  if (main.length === 0 || main.length < strokes.reduce((sum, it) => sum + it.length, 0) * 0.88) return [];
  const points = main[0].x > main.at(-1).x ? main.reverse() : main;
  if (points.at(-1).x - points[0].x < body.width * 0.45) return [];
  const turns = turningPoints(points, height * 0.28);
  if (turns.length < 4) return [];

  const extremes = turns.map((i) => points[i]);
  const even = extremes.filter((_, i) => i % 2 === 0);
  const odd = extremes.filter((_, i) => i % 2 === 1);
  // 高低與間隔都要整齊，字跡連筆很少做到。
  const step = (a, b) => b.x - a.x;
  const steps = [...pairs(even, step), ...pairs(odd, step)];
  if (Math.min(...steps) <= 0) return [];
  const regular =
    (1 - ramp(Math.max(spreadY(even), spreadY(odd)) / height, 0.2, 0.4)) *
    ramp(Math.min(...steps) / Math.max(...steps), 0.2, 0.5);
  if (regular === 0) return [];

  const start = body.start - frame.left;
  const end = frame.right - body.end;
  // 沒有引線時要求起伏更多次，才不會把 w、m 當成符號。
  const hasLeads = Math.min(start, end) > height * 0.2;
  const common = regular * (hasLeads ? 1 : 0.75);
  const found = (symbol, score, scale, isMirrored) =>
    twoPin(symbol, common * score, isMirrored ? frame.mirrored() : frame, {
      centerX: (body.start + body.end) / 2,
      scale,
      leadStart: start > height * 0.15 ? frame.left : null,
      leadEnd: end > height * 0.15 ? frame.right : null,
    });

  const result = [];
  const { fullness, isBelow } = fullnessOf(points, body);
  const bend = average(pairs(turns, (a, b) => bendBetween(points, a, b)));
  const aspect = body.width / height;
  if (extremes.length >= (hasLeads ? 4 : 6) && pairs(extremes, (a, b) => b.x > a.x).every(Boolean)) {
    const score =
      (1 - ramp(bend, 0.07, 0.17)) *
      (1 - ramp(Math.abs(fullness - 0.5), 0.12, 0.24)) *
      window(aspect, 0.6, 0.9, 7, 10);
    result.push(found('ZigzagResistor', score, Math.sqrt((body.width / 3) * height), false));
  }
  // 連續繞圈時，最後一圈常蓋住那一側的引線，所以有一側就夠。
  const hasAnyLead = Math.max(start, end) > height * 0.2 && fullness > 0.8;
  if (Math.max(even.length, odd.length) >= (hasLeads || hasAnyLead ? 3 : 4)) {
    const score = ramp(fullness, 0.58, 0.68) * ramp(bend, 0.05, 0.11) * window(aspect, 1, 1.5, 14, 20);
    result.push(found('Inductor', score, body.width / 4, isBelow));
  }
  return result;
}

/** 外緣平均有多靠近頂端：鋸齒與正弦波是 0.5，一個個半圓約 0.79。isBelow 代表凸出的一側在下方。 */
function fullnessOf(points, body) {
  const columns = 48;
  const low = new Array(columns).fill(Infinity);
  const high = new Array(columns).fill(-Infinity);
  for (const { x, y } of points) {
    const column = clamp(Math.trunc(((x - body.start) / body.width) * columns), 0, columns - 1);
    low[column] = Math.min(low[column], y);
    high[column] = Math.max(high[column], y);
  }
  const top = Math.min(...low);
  const bottom = Math.max(...high);
  const isUsed = (_, i) => low[i] <= high[i];
  const up = average(low.filter(isUsed).map((y) => (bottom - y) / (bottom - top)));
  const down = average(high.filter(isUsed).map((y) => (y - top) / (bottom - top)));
  return down > up ? { fullness: down, isBelow: true } : { fullness: up, isBelow: false };
}

/** 上下起伏超過 threshold 的轉折點，不含頭尾。 */
function turningPoints(points, threshold) {
  const result = [];
  let low = 0;
  let high = 0;
  let direction = 0;
  const y = (i) => points[i].y;
  for (let i = 0; i < points.length; i++) {
    if (y(i) < y(low)) low = i;
    if (y(i) > y(high)) high = i;
    if (direction >= 0 && y(high) - y(i) > threshold) {
      if (direction > 0 || y(high) - y(0) > threshold * 0.4) result.push(high);
      direction = -1;
      low = i;
    } else if (direction <= 0 && y(i) - y(low) > threshold) {
      if (direction < 0 || y(0) - y(low) > threshold * 0.4) result.push(low);
      direction = 1;
      high = i;
    }
  }
  return result;
}

/** 兩個轉折點之間偏離直線多少，直線是 0，四分之一圓約 0.2。 */
function bendBetween(points, from, to) {
  const chord = new Segment(points[from].x, points[from].y, points[to].x, points[to].y);
  if (chord.length === 0) return 1;
  return maxOf(points.slice(from, to + 1), (p) => chord.distanceTo(p.x, p.y)) / chord.length;
}

// ---- 電源 ----
//
// 圓圈是獨立電源，菱形是相依電源，裡面的記號相同。本體以 Enclosure 表示：
//   { start, end, centerX, diameter, inner, score, isDistinct }
//   start、end 是在主軸上的左右端；diameter 在菱形是兩條對角線的平均；inner 是裡面有哪幾筆；
//   isDistinct 代表確定是菱形，不會是畫得不圓的圓圈。

const SECTORS = 36;

/** 由中心看去，方向屬於哪個扇區。 */
const sectorOf = (x, y) => clamp(Math.trunc((Math.atan2(y, x) / Math.PI + 1) * 18), 0, SECTORS - 1);

/** 每個方向都有筆跡時是 1。 */
const roundabout = (sectors) => ramp(countOf(sectors, Boolean) / SECTORS, 0.75, 0.92);

function findCircle(frame) {
  const { body, ink, height, xs, ys } = frame;
  if (body.isEmpty || ink.strokeCount < 2) return null;
  const round = window(body.width / height, 0.6, 0.75, 1.33, 1.6);
  const centerX = (body.start + body.end) / 2;
  const centerY = (frame.top + frame.bottom) / 2;
  if (round === 0 || Math.abs(centerY) > height * 0.2) return null;
  const inner = [];
  const sectors = new Array(SECTORS).fill(false);
  let ring = 0;
  let stray = 0;
  for (let stroke = 0; stroke < ink.strokeCount; stroke++) {
    let inside = 0;
    for (let i = ink.starts[stroke]; i < ink.starts[stroke + 1]; i++) {
      if (!inRange(xs[i], body.start, body.end)) continue;
      const x = (xs[i] - centerX) / (body.width / 2);
      const y = (ys[i] - centerY) / (height / 2);
      const radius = Math.hypot(x, y);
      if (radius < 0.78) {
        inside++;
      } else if (radius < 1.2) {
        ring++;
        sectors[sectorOf(x, y)] = true;
      } else {
        stray++;
      }
    }
    if (inside > ink.lengthOf(stroke) * 0.7) inner.push(stroke);
    else stray += inside;
  }
  if (ring === 0 || inner.length === 0) return null;
  const hasBothLeads = Math.min(body.start - frame.left, frame.right - body.end) > height * 0.15;
  // 圓圈裡的符號已經很特別，沒有引線也算，只是分數低一點。
  const score =
    round * (1 - ramp(stray / ring, 0.08, 0.25)) * roundabout(sectors) * (hasBothLeads ? 1 : 0.85);
  if (score === 0) return null;
  const diameter = (body.width + height) / 2;
  return { start: body.start, end: body.end, centerX, diameter, inner, score, isDistinct: false };
}

/** 有幾條引線時的分數。每多一條都要明顯較高，否則先畫的引線會因為比較歪而被留下來。 */
const LEAD_WEIGHTS = [0.72, 0.86, 1];

/**
 * 菱形本體，左右頂點在主軸上。頂點可以略圓、沒有封閉或偏一邊。
 *
 * 每一點換算成「菱形座標」：中心是 0，四條邊上都是 1。圓形在四條邊的中段會往外凸到約 1.4，
 * 所以只看中段就能與圓圈區分，不受轉角圓掉影響。
 */
function findDiamond(frame) {
  const { body, ink, height, xs, ys } = frame;
  if (body.isEmpty || ink.strokeCount < 2) return null;
  // 頂點很窄，body 會把它們算成引線，所以往外補回來。
  const missing = body.width * 0.08;
  const start = Math.max(frame.left, body.start - missing);
  const end = Math.min(frame.right, body.end + missing);
  const halfWidth = (end - start) / 2;
  const halfHeight = height / 2;
  const centerX = (start + end) / 2;
  const centerY = (frame.top + frame.bottom) / 2;
  const proportion = window(halfWidth / halfHeight, 0.4, 0.55, 1.8, 2.4);
  if (proportion === 0 || Math.abs(centerY) > height * 0.2) return null;

  // 上下頂點可以不在正中間。
  const upper = apexNear(frame, frame.top, start, end) - centerX;
  const lower = apexNear(frame, frame.bottom, start, end) - centerX;
  if (Math.max(Math.abs(upper), Math.abs(lower)) > halfWidth * 0.45) return null;

  const inner = [];
  const sectors = new Array(SECTORS).fill(false);
  const bulge = [0, 0, 0, 0];
  const bulgeCount = [0, 0, 0, 0];
  let ring = 0;
  let stray = 0;
  for (let stroke = 0; stroke < ink.strokeCount; stroke++) {
    let inside = 0;
    for (let i = ink.starts[stroke]; i < ink.starts[stroke + 1]; i++) {
      if (!inRange(xs[i], start, end)) continue;
      const y = (ys[i] - centerY) / halfHeight;
      const x = (xs[i] - centerX - (y < 0 ? upper : lower) * Math.abs(y)) / halfWidth;
      const reach = Math.abs(x) + Math.abs(y);
      if (reach < 0.78) {
        inside++;
      } else if (reach < 1.45) {
        ring++;
        sectors[sectorOf(x, y)] = true;
        if (inRange(Math.abs(x), reach * 0.3, reach * 0.7)) {
          const side = (x < 0 ? 0 : 1) + (y < 0 ? 0 : 2);
          bulge[side] += reach;
          bulgeCount[side]++;
        }
      } else {
        stray++;
      }
    }
    if (inside > ink.lengthOf(stroke) * 0.55) inner.push(stroke);
    else stray += inside;
  }
  if (inner.length === 0 || bulgeCount.includes(0)) return null;
  const sides = bulge.map((sum, i) => sum / bulgeCount[i]);
  const roundness = average(sides);
  const leads = countOf([start - frame.left, frame.right - end], (it) => it > height * 0.12);
  const score =
    proportion *
    (1 - ramp(roundness, 1.12, 1.26)) *
    (1 - ramp(Math.max(...sides), 1.28, 1.4)) *
    (1 - ramp(stray / ring, 0.08, 0.25)) *
    roundabout(sectors) *
    LEAD_WEIGHTS[leads];
  if (score === 0) return null;
  return { start, end, centerX, diameter: halfWidth + halfHeight, inner, score, isDistinct: roundness < 1.13 };
}

/** 最靠近 edge 這個高度的筆跡在主軸方向的平均位置。 */
function apexNear({ xs, ys, height }, edge, start, end) {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < xs.length; i++) {
    if (Math.abs(ys[i] - edge) < height * 0.05 && inRange(xs[i], start, end)) {
      sum += xs[i];
      count++;
    }
  }
  return count === 0 ? (start + end) / 2 : sum / count;
}

const source = (symbol, frame, enclosure, score) =>
  twoPin(symbol, enclosure.score * score, frame, {
    centerX: enclosure.centerX,
    scale: enclosure.diameter,
    leadStart: enclosure.start - frame.left > frame.height * 0.12 ? frame.left : null,
    leadEnd: frame.right - enclosure.end > frame.height * 0.12 ? frame.right : null,
  });

/** 圓圈裡有一筆由左到右、一上一下的波。 */
function matchAcSource(frame) {
  const { circle, ink } = frame;
  if (circle?.inner.length !== 1) return null;
  const [stroke] = circle.inner;
  // 不管引線的方向，正弦波都是照著頁面的水平方向畫。
  const drawn = [];
  for (let i = ink.starts[stroke]; i < ink.starts[stroke + 1]; i++) drawn.push(point(ink.xs[i], ink.ys[i]));
  if (drawn[0].x > drawn.at(-1).x) drawn.reverse();
  const width = maxOf(drawn, (p) => p.x) - minOf(drawn, (p) => p.x);
  if (width === 0) return null;
  // 整個波可以稍微歪斜，先扶正。N 與 Z 的頭尾落差大得多，扶正後仍然分得出來。
  const slope = clamp((drawn.at(-1).y - drawn[0].y) / width, -0.25, 0.25);
  const wave = drawn.map((p) => point(p.x, p.y - slope * p.x));
  const height = spreadY(wave);
  if (height === 0 || turningPoints(wave, height * 0.3).length !== 2) return null;
  const backward = pairs(wave, (a, b) => Math.max(0, a.x - b.x)).reduce((a, b) => a + b, 0);
  // N 與 Z 從最高或最低處開始，正弦波從中間開始。
  const middle = minOf(wave, (p) => p.y) + height / 2;
  const ends = Math.max(Math.abs(wave[0].y - middle), Math.abs(wave.at(-1).y - middle)) / height;
  const score =
    window(width / circle.diameter, 0.2, 0.32, 0.85, 1) *
    window(height / width, 0.05, 0.11, 1, 1.5) *
    (1 - ramp(backward / width, 0.08, 0.25)) *
    (1 - ramp(ends, 0.32, 0.48));
  return source('AcSource', frame, circle, score);
}

/** 有方向的電源。 */
function matchPolarSources(frame) {
  const diamond = findDiamond(frame);
  // 圓圈的規則也容得下有點鼓的菱形。確定是菱形時不再當成圓圈，圓圈仍會列為替代選項。
  const circle = diamond?.isDistinct ? null : frame.circle;
  const found = [];
  if (circle) found.push(matchPolarity(frame, circle, 'DcSource'), matchCurrentArrow(frame, circle, 'CurrentSource'));
  if (diamond) {
    found.push(
      matchPolarity(frame, diamond, 'DependentVoltageSource'),
      matchCurrentArrow(frame, diamond, 'DependentCurrentSource'),
    );
  }
  return found;
}

/**
 * 一筆之中相距最遠的兩點。記號只有一兩毫米，起筆與收筆的小回勾占了很大比例，
 * 用頭尾兩點會量得太短。
 */
function extentOf(frame, stroke) {
  const points = frame.stroke(stroke);
  let from = points[0];
  let to = points.at(-1);
  let longest = 0;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const distance = (points[j].x - points[i].x) ** 2 + (points[j].y - points[i].y) ** 2;
      if (distance > longest) {
        longest = distance;
        from = points[i];
        to = points[j];
      }
    }
  }
  return new Segment(from.x, from.y, to.x, to.y, stroke);
}

/** 圓圈或菱形裡左側是加號、右側是減號。 */
function matchPolarity(frame, enclosure, symbol) {
  if (enclosure.inner.length !== 3) return null;
  const { ink } = frame;
  const unit = enclosure.diameter;
  const marks = [];
  for (const stroke of enclosure.inner) {
    const drawn = (ink.lengthOf(stroke) - 1) * ink.spacing;
    // 裝不進本體的一定不是記號，先排除也避免逐點比較太久。
    if (drawn > unit * 1.5) return null;
    const mark = extentOf(frame, stroke);
    // 每一筆都要接近直線。
    if (mark.length < Math.max(unit * 0.06, drawn * 0.7)) return null;
    marks.push(mark);
  }
  let best = 0;
  for (const minus of marks) {
    const [a, b] = marks.filter((it) => it !== minus);
    const dx = (minus.x1 + minus.x2) / 2 - (a.x1 + a.x2 + b.x1 + b.x2) / 4;
    const dy = (minus.y1 + minus.y2) / 2 - (a.y1 + a.y2 + b.y1 + b.y2) / 4;
    if (dx <= 0) continue;
    const score =
      (1 - ramp(midpointDistance(a, b) / Math.max(a.length, b.length), 0.35, 0.65)) *
      (1 - ramp(Math.abs(cosineOf(a, b)), 0.45, 0.7)) *
      ramp(dx / unit, 0.2, 0.32) *
      (1 - ramp(Math.abs(dy) / dx, 0.45, 0.8));
    best = Math.max(best, score);
  }
  return source(symbol, frame, enclosure, best);
}

/** 圓圈或菱形裡一支沿著主軸、指向右端的箭頭。 */
function matchCurrentArrow(frame, enclosure, symbol) {
  const { inner, diameter: unit } = enclosure;
  if (inner.length > 3) return null;
  const level = frame.segments.filter((it) => inner.includes(it.stroke) && it.steepness < 0.45);
  const shaft = maxBy(level, (it) => it.length)?.rightward();
  if (!shaft) return null;
  const arrow = arrowOn(shaft, inner.map((it) => frame.stroke(it)), unit, true);
  if (!arrow?.pointsToEnd) return null;
  const middle = (shaft.y1 + shaft.y2) / 2 - (frame.top + frame.bottom) / 2;
  const score =
    window(shaft.length / unit, 0.28, 0.4, 0.95, 1.05) *
    (1 - ramp(Math.abs(middle) / unit, 0.14, 0.25)) *
    (0.5 + 0.5 * arrow.clarity) *
    arrow.likeness *
    // 箭尖要在桿子的末端，否則是 Y 或 T。
    (1 - ramp(Math.abs(arrow.tip - 1), 0.2, 0.4));
  return source(symbol, frame, enclosure, score);
}

// ---- 箭頭 ----

const ARROW_SHIFTS = [-0.07, -0.035, 0, 0.035, 0.07];
const ARROW_SIZES = [0.14, 0.19, 0.25];
const LONG_ARROW_SIZES = [0.14, 0.19, 0.25, 0.34, 0.45];
const ARROW_ANGLES = [0.45, 0.7].map((angle) => ({ cosine: Math.cos(angle), sine: Math.sin(angle) }));

/**
 * 在 shaft 上找 V 形箭頭：把各種位置、朝向與大小的 V 逐一與筆跡比對，取最接近的。
 * 只看筆跡靠哪一側較寬不夠可靠，因為線本身也會彎。不管箭頭畫成幾筆都適用。
 *
 * strokes 是可能有箭頭的筆跡，已經去掉其他零件。unit 是圓圈的直徑或短棒的長度，決定箭頭的合理大小。
 * allowsLongWings 代表兩翼可以很長。有引線的電晶體不接受，否則「平」之類的字容易被當成電晶體。
 *
 * 找不到時是 null，否則是：
 *   pointsToEnd 箭尖朝線段的終點；clarity 有多確定方向；likeness 有多像箭頭，都是 0 到 1；
 *   tip 箭尖在線段上的位置，起點是 0，終點是 1；isSeparate 箭頭是另外畫的短筆畫，而不是和線連在一起。
 */
function arrowOn(shaft, strokes, unit, allowsLongWings) {
  if (shaft.length === 0) return null;
  const sizes = allowsLongWings ? LONG_ARROW_SIZES : ARROW_SIZES;
  const ux = (shaft.x2 - shaft.x1) / shaft.length;
  const uy = (shaft.y2 - shaft.y1) / shaft.length;
  const end = shaft.length / unit;
  // 換成以線為橫軸、以 unit 為 1 的座標。
  const local = strokes.map((stroke) =>
    stroke.map(({ x, y }) => {
      const dx = (x - shaft.x1) / unit;
      const dy = (y - shaft.y1) / unit;
      return point(dx * ux + dy * uy, dy * ux - dx * uy);
    }),
  );
  // 箭頭通常另外畫。短短幾筆都在線旁邊時只看它們，線本身的彎曲就不會干擾。
  const separate = local.filter((it) => isArrowPart(it, end, allowsLongWings)).flat();
  const nearby = local.flat().filter((p) => Math.abs(p.y) < 0.36 && p.x > -0.3 && p.x < end + 0.3);
  // 桿子連著一翼一筆畫完、另一翼才補上時，只看補上的那一翼分不出箭頭朝哪邊。
  const isHalf = !isOnBothSides(separate) && isOnBothSides(nearby);
  const isSeparate = separate.length >= 4 && spreadY(separate) > 0.07 && !isHalf;
  const ink = isSeparate ? separate : nearby;
  const beside = isSeparate ? separate : nearby.filter((p) => Math.abs(p.y) > 0.035);
  // 箭頭的兩側都有短線，只有一側的是轉彎或字的筆畫。
  if (!isSeparate && !isOnBothSides(beside)) return null;
  if (beside.length < 4) return null;
  const inkSample = thinned(ink, 40);
  const besideSample = thinned(beside, 30);
  const steps = Math.trunc(end / 0.05) + 2;
  const forward = { error: Infinity, tip: 0 };
  const backward = { error: Infinity, tip: 0 };
  for (let step = 0; step <= steps; step++) {
    const x = step * 0.05;
    for (const shift of ARROW_SHIFTS) {
      for (const [direction, best] of [[-1, backward], [1, forward]]) {
        const error = arrowError(inkSample, besideSample, x, shift, direction, sizes, best.error);
        if (error < best.error) {
          best.error = error;
          best.tip = x;
        }
      }
    }
  }
  const pointsToEnd = forward.error < backward.error;
  return {
    pointsToEnd,
    clarity: ramp(Math.abs(forward.error - backward.error), 0.004, 0.02),
    tip: (pointsToEnd ? forward : backward).tip / end,
    likeness: 1 - ramp(Math.min(forward.error, backward.error), 0.04, 0.07),
    isSeparate,
  };
}

/** 線的兩側都有筆跡，座標以線為橫軸。 */
const isOnBothSides = (points) => points.some((p) => p.y > 0.045) && points.some((p) => p.y < -0.045);

/** 平均抽掉一些點，最多留 count 個左右，比對才不會太慢。 */
function thinned(points, count) {
  const step = Math.trunc((points.length + count - 1) / count);
  return step <= 1 ? points : points.filter((_, i) => i % step === 0);
}

/** 箭頭的一翼或整個 V。兩翼可能很長，這時要斜得夠明顯，才不會把線本身當成箭頭。 */
function isArrowPart(points, shaftLength, allowsLongWings) {
  if (points.length < 2) return false;
  const width = maxOf(points, (p) => p.x) - minOf(points, (p) => p.x);
  const isWithin = (height, margin) =>
    points.every((p) => Math.abs(p.y) < height && p.x > -margin && p.x < shaftLength + margin);
  if (width < Math.min(0.36, shaftLength * 0.6) && isWithin(0.3, 0.15)) return true;
  return allowsLongWings && width < shaftLength * 0.9 && spreadY(points) > width * 0.4 && isWithin(0.42, 0.2);
}

/**
 * 箭尖在 (x, y) 的 V 形與筆跡的平均距離，兩個方向都算：V 上要有筆跡，線外的筆跡也要在 V 上。
 * 手繪箭頭的兩翼常常不一樣長，所以各自取最接近的長度與角度。
 *
 * limit 是已經找到的最小距離。確定不會更小時提早結束，這時回傳的值只保證不小於它。
 */
function arrowError(ink, beside, x, y, direction, sizes, limit) {
  let total = 0;
  for (let side = -1; side <= 1; side += 2) {
    let best = Infinity;
    for (const size of sizes) {
      for (const { cosine, sine } of ARROW_ANGLES) {
        const dx = -direction * size * cosine;
        const dy = side * size * sine;
        let stray = 0;
        for (const p of beside) {
          if (p.y >= y === side > 0) stray += Math.min(segmentDistance(x, y, x + dx, y + dy, p.x, p.y), 0.15);
        }
        stray /= beside.length;
        if (stray >= best || (total + stray) / 2 >= limit) continue;
        let drawn = 0;
        for (let part = 1; part <= 4; part++) {
          const px = x + (dx * part) / 4;
          const py = y + (dy * part) / 4;
          let nearest = 0.0225;
          for (const p of ink) {
            const ex = p.x - px;
            const ey = p.y - py;
            const squared = ex * ex + ey * ey;
            if (squared < nearest) nearest = squared;
          }
          drawn += Math.sqrt(nearest);
        }
        best = Math.min(best, drawn / 8 + stray);
      }
    }
    total += best;
    if (total / 2 >= limit) break;
  }
  return total / 2;
}

// ---- 電晶體與運算放大器 ----

/** 整個符號比短棒大得多，所以合併線段的距離要比其他符號小，閘極才不會併進通道。 */
const DEVICE_NEARNESS = 0.035;

/** 同樣像的時候，以兩端接腳的符號優先，二極體等才不會被電晶體擠掉。 */
const DEVICE_WEIGHT = 0.96;

/** 接腳不只在主軸兩端的符號。四個方向都試，鏡像由射極與 − 的位置決定。 */
function matchDevices(ink) {
  if (ink.strokeCount < 2) return [];
  const found = [];
  const withoutOutline = removeOutline(ink);
  for (let turn = 0; turn < 4; turn++) {
    for (const candidate of withoutOutline ? [ink, withoutOutline] : [ink]) {
      const level = Frame.turnedOnly(candidate, turn);
      const extent = Math.max(level.height, level.right - level.left);
      for (const bar of platesOf(level, DEVICE_NEARNESS)) {
        if (bar.length < extent * 0.14) continue;
        const frame = Frame.around(level, bar.segment);
        // 先用右側的寬度排除大部分的線。
        if (frame.right < bar.length * 0.25) continue;
        if (frame.left < -bar.length * 0.15) {
          // 有外圈時略為加分，才會連外圈一起換掉。
          const weight = candidate === ink ? DEVICE_WEIGHT : DEVICE_WEIGHT * 1.02;
          found.push(...matchTransistor(frame, bar.length, weight));
        }
        if (candidate === ink) found.push(matchOpAmp(frame, bar.length));
      }
    }
  }
  return found;
}

/** 去掉電晶體的外圈。沒有外圈時是 null。 */
function removeOutline(ink) {
  const boundsOf = (from, to) => {
    const [left, right] = extremesOf(ink.xs, from, to);
    const [top, bottom] = extremesOf(ink.ys, from, to);
    return { left, top, width: right - left, height: bottom - top };
  };
  const whole = boundsOf(0, ink.xs.length);
  const extent = Math.max(whole.width, whole.height);
  for (let stroke = 0; stroke < ink.strokeCount; stroke++) {
    const count = ink.lengthOf(stroke);
    if (count < 20) continue;
    const from = ink.starts[stroke];
    const { left, top, width, height } = boundsOf(from, from + count);
    const small = Math.min(width, height);
    if (small < extent * 0.35 || Math.max(width, height) > small * 1.6) continue;
    const sectors = new Array(SECTORS).fill(false);
    let ring = 0;
    for (let i = from; i < from + count; i++) {
      const x = (2 * (ink.xs[i] - left)) / width - 1;
      const y = (2 * (ink.ys[i] - top)) / height - 1;
      if (inRange(Math.hypot(x, y), 0.8, 1.2)) ring++;
      sectors[sectorOf(x, y)] = true;
    }
    if (ring > count * 0.9 && countOf(sectors, Boolean) >= 31) return ink.without(stroke, stroke + 1);
  }
  return null;
}

/** 電晶體從短棒到一支接腳的線。 */
class Branch {
  /**
   * side 在短棒中心的上方是 -1，下方是 1。near 是接在短棒上的位置。
   * elbow 是轉成垂直引線的地方，沒有垂直引線時就是末端 end。
   */
  constructor(side, near, elbow, end) {
    this.side = side;
    this.near = near;
    this.elbow = elbow;
    this.end = end;
    this.hasLead = end.x !== elbow.x || end.y !== elbow.y;
    this.shaft = new Segment(near.x, near.y, elbow.x, elbow.y);
    this.rise = (elbow.y - near.y) * side;
    this.lead = new Segment(elbow.x, elbow.y, end.x, end.y);
    this.lines = [this.shaft, this.lead];
  }
}

/** 斜線可能接在短棒上的位置。 */
const rootsOn = (side, unit) => [0, 1, 2, 3, 4, 5, 6].map((i) => point(0, unit * 0.09 * i * side));

function branchOf(frame, side, unit) {
  const points = frame.points((x, y) => y * side > 0 && x > unit * 0.1);
  if (points.length < 5) return null;
  const steep = frame.segments.filter(
    (it) => it.steepness > 1.1 && Math.min(it.x1, it.x2) > unit * 0.15 && (it.y1 + it.y2) * side > 0,
  );
  const longest = steep
    // 比這短的是箭頭的短線，不是引線。
    .filter((it) => it.length > unit * 0.28)
    .sort(byLength)
    // 比對比較花時間，所以由長到短只找第一條。
    .find((it) => !isArrowWing(frame, it, side, unit));
  let elbow = maxBy(points, (p) => p.x * p.x + p.y * p.y);
  let end = elbow;
  if (longest) {
    // 引線可能因為彎曲而斷成幾段，但比 longest 更靠近短棒的短線是箭頭。
    const innermost = (it) => Math.min(it.y1 * side, it.y2 * side);
    const lead = steep
      .filter((it) => Math.abs(it.x1 + it.x2 - longest.x1 - longest.x2) < unit * 0.2)
      .filter((it) => it.length > unit * 0.28 || innermost(it) > innermost(longest))
      .concat(longest)
      .flatMap((it) => [point(it.x1, it.y1), point(it.x2, it.y2)]);
    elbow = maxBy(lead, (p) => -p.y * side);
    end = maxBy(lead, (p) => p.y * side);
  }
  const near = maxBy(rootsOn(side, unit), (root) =>
    countOf(points, (p) => segmentDistance(root.x, root.y, elbow.x, elbow.y, p.x, p.y) < unit * 0.06),
  );
  return new Branch(side, near, elbow, end);
}

/**
 * line 是不是很長的箭翼，而不是引線。引線從斜線的末端往外延伸，箭翼則從末端往回折，
 * 所以斜線碰到的是離短棒較遠的那一端。
 */
function isArrowWing(frame, line, side, unit) {
  const ends = [point(line.x1, line.y1), point(line.x2, line.y2)].sort((a, b) => (a.y - b.y) * side);
  const reached = (end) =>
    maxOf(rootsOn(side, unit), (root) =>
      frame.drawnPartOf(new Segment(root.x, root.y, end.x, end.y), unit * 0.06),
    );
  const outer = reached(ends[1]);
  return outer > 0.85 && outer > reached(ends[0]);
}

/** 短棒（BJT）或閘極與通道兩條平行線（MOS），加上三支接腳。長度以短棒 unit 為準。 */
function matchTransistor(frame, unit, weight) {
  const upper = branchOf(frame, -1, unit);
  const lower = upper && branchOf(frame, 1, unit);
  if (!lower) return [];
  const gate = maxBy(
    platesOf(frame, DEVICE_NEARNESS).filter(
      (it) => it.x < -unit * 0.07 && it.length > unit * 0.22 && it.isCentered,
    ),
    (it) => it.x,
  );
  const controlEnd = gate?.x ?? 0;
  let shape = weight * ramp((controlEnd - frame.left) / unit, 0.15, 0.3);
  for (const branch of [upper, lower]) {
    shape *= window(branch.elbow.x / unit, 0.15, 0.28, 1.1, 1.5);
    // 可以沒有垂直引線，但有畫時要一起用掉。
    if (!branch.hasLead) shape *= 0.94;
    // MOS 的上下兩條線是水平的，BJT 往外斜。
    shape *= gate
      ? (1 - ramp(Math.abs(branch.rise) / unit, 0.22, 0.42)) *
        ramp(Math.abs(branch.near.y) / unit, 0.04, 0.12)
      : window(branch.rise / unit, 0.06, 0.16, 0.9, 1.3);
  }
  // 只有一邊接了引線的多半是文字，例如「平」加上下一個字的第一筆，所以要畫得更像才算。
  if (upper.hasLead !== lower.hasLead) shape *= 0.7;
  if (gate) {
    shape *= window(gate.length / unit, 0.22, 0.32, 1.35, 1.7);
    shape *= window(-gate.x / unit, 0.06, 0.1, 0.5, 0.7);
  }
  if (shape === 0) return [];
  if (gate && !frame.isOpen(gate.x * 0.7, gate.x * 0.3, unit * 0.3)) return [];
  const controlY = heightAtLeft(frame);
  if (Math.abs(controlY) > unit * 0.3) return [];

  const model = [
    new Segment(0, -unit / 2, 0, unit / 2),
    ...(gate ? [gate.segment] : []),
    new Segment(frame.left, controlY, controlEnd, 0),
    ...upper.lines,
    ...lower.lines,
  ];
  const tolerance = unit * 0.1;
  const { xs, ys, ink } = frame;
  // PMOS 的閘極可以畫一個小圓圈，緊靠在閘極短棒的左邊。
  const bubble = gate ? bubblePoints(frame, gate, unit) : new Set();
  const rest = [];
  for (let i = 0; i < xs.length; i++) {
    if (!bubble.has(i) && model.every((it) => it.distanceTo(xs[i], ys[i]) > tolerance)) {
      rest.push(point(xs[i], ys[i]));
    }
  }
  // 基極那一側只有引線，多出筆畫的是「非」之類的字。
  if (countOf(rest, (p) => p.x < controlEnd - unit * 0.05) * ink.spacing > unit * 0.25) return [];
  // 剩下的筆跡應該都是射極上的箭頭。
  const heads = [upper, lower].map(({ shaft }) =>
    countOf(rest, (p) => p.x > 0 && shaft.distanceTo(p.x, p.y) < unit * 0.36),
  );
  const explained = 1 - (rest.length - Math.max(...heads)) / xs.length;
  const common = fitScore(explained, frame.drawnPart(model, tolerance * 1.2)) * shape;
  if (common === 0) return [];

  const strokes = Array.from({ length: ink.strokeCount }, (_, i) => frame.stroke(i));
  // 細小的箭頭可能整個貼著線，所以兩支接腳都要找，不能只看多出來的筆跡在哪一邊。
  const arrows = [upper, lower].map((branch, i) => {
    const headSize = (heads[i] * ink.spacing) / unit;
    const found = arrowOnBranch(branch, strokes, unit);
    const arrow = found && found.likeness > 0.2 && headSize < 1.3 ? found : null;
    return { branch, arrow, evidence: headSize + (arrow?.likeness ?? 0) };
  });
  const { branch: emitter, arrow } = maxBy(arrows, (it) => it.evidence);
  const found = (isOutward, score, from) => {
    const symbol = gate
      ? (isOutward ? 'NmosTransistor' : 'PmosTransistor')
      : (isOutward ? 'NpnTransistor' : 'PnpTransistor');
    return transistor(symbol, common * score, frame, unit, controlY, from, from === upper ? lower : upper);
  };
  const hasBubble = gate !== null && hasBubbleStroke(gate, strokes, unit, ink.spacing);
  if (arrow && hasBubble) return [found(false, 1, emitter)];
  if (!arrow) {
    // 沒有箭頭就不知道射極是哪一支。P 型習慣畫在頁面上方，N 型在下方。
    const isUpperOnTop = frame.pageOf(upper.end).y < frame.pageOf(lower.end).y;
    const [top, bottom] = isUpperOnTop ? [upper, lower] : [lower, upper];
    if (hasBubble || bubble.size > 0) return [found(false, 1, top)];
    // 還沒畫箭頭，或看不出來：接腳齊全才列，兩種都列。
    if (!upper.hasLead || !lower.hasLead) return [];
    return [found(true, 0.6, bottom), found(false, 0.58, top)];
  }
  // 連引線都沒有時，彎曲的筆畫很像箭頭，例如「大」。
  if (!upper.hasLead && !lower.hasLead && !arrow.isSeparate) return [];
  return [
    found(arrow.pointsToEnd, 0.62 + 0.38 * arrow.clarity, emitter),
    found(!arrow.pointsToEnd, 0.6 - 0.2 * arrow.clarity, emitter),
  ];
}

function arrowOnBranch({ shaft, lead, hasLead }, strokes, unit) {
  // 短棒與垂直引線不是箭頭的一部分，算進去會把方向弄反。
  const parts = strokes.map((stroke) =>
    stroke.filter((p) => p.x > unit * 0.06 && lead.distanceTo(p.x, p.y) > unit * 0.06),
  );
  return arrowOn(shaft, parts, unit, !hasLead);
}

/** 最左端的高度，引線可能稍微歪斜。 */
function heightAtLeft(frame) {
  const edge = (frame.right - frame.left) * 0.02;
  return average(frame.points((x) => x <= frame.left + edge).map((p) => p.y));
}

function heightAtRight(frame) {
  const edge = (frame.right - frame.left) * 0.02;
  return average(frame.points((x) => x >= frame.right - edge).map((p) => p.y));
}

/** 閘極短棒左邊有沒有單獨畫成一筆的小圓圈：繞了一圈，所以比自己的大小長得多。 */
const hasBubbleStroke = (gate, strokes, unit, spacing) =>
  strokes.some((points) => {
    const width = maxOf(points, (p) => p.x) - minOf(points, (p) => p.x);
    const extent = Math.max(width, spreadY(points));
    return (
      points.every((p) => inRange(p.x, gate.x - unit * 0.5, gate.x + unit * 0.1) && Math.abs(p.y) < unit * 0.3) &&
      inRange(extent, unit * 0.07, unit * 0.42) &&
      points.length * spacing > extent * 2.1
    );
  });

/** 閘極短棒左邊屬於小圓圈的點（索引），包括與引線連成一筆的。找不到時是空的。 */
function bubblePoints({ xs, ys, ink }, gate, unit) {
  const indices = [];
  for (let i = 0; i < xs.length; i++) {
    if (
      xs[i] < gate.x - unit * 0.02 &&
      xs[i] > gate.x - unit * 0.5 &&
      inRange(Math.abs(ys[i]), unit * 0.05, unit * 0.22) &&
      gate.segment.distanceTo(xs[i], ys[i]) > unit * 0.03
    ) {
      indices.push(i);
    }
  }
  const none = new Set();
  const count = indices.length;
  if (count * ink.spacing < unit * 0.2) return none;
  // 圓圈在引線的上下兩側都有，而且寬高差不多。
  const above = countOf(indices, (i) => ys[i] < 0);
  if (!inRange(above, Math.trunc(count / 4), Math.trunc((count * 3) / 4))) return none;
  const width = maxOf(indices, (i) => xs[i]) - minOf(indices, (i) => xs[i]);
  const height = maxOf(indices, (i) => ys[i]) - minOf(indices, (i) => ys[i]);
  if (width < unit * 0.08 || height > width * 2.6 || width > height * 2) return none;
  return new Set(indices);
}

function transistor(symbol, score, frame, unit, controlY, emitter, collector) {
  const emitterEnd = times(frame.untilted(emitter.end.x, emitter.end.y), 1 / unit);
  const collectorEnd = times(frame.untilted(collector.end.x, collector.end.y), 1 / unit);
  const pins = {
    control: frame.untilted(frame.left, controlY).x / unit,
    upper: collectorEnd.y * emitter.side,
    lower: emitterEnd.y * emitter.side,
    reach: clamp((emitterEnd.x + collectorEnd.x) / 2, 0.35, 1.1),
  };
  const placement = new SymbolPlacement(frame.toPage(0), unit, frame.turn, emitter.side < 0);
  return { symbol, score, draw: (other, likeness) => transistorDrawing(other, placement, pins, likeness) };
}

/** 底邊在左的三角形，底邊左側有兩條輸入引線，頂點有輸出引線，裡面有 − 與 +。 */
function matchOpAmp(frame, unit) {
  const tips = frame.segments
    .filter((it) => inRange(it.steepness, 0.2, 1.1) && it.length > unit * 0.3)
    // 斜邊從底邊開始，這樣才不會選到歪斜的輸出引線。
    .filter((it) => inRange(Math.min(it.x1, it.x2), -unit * 0.15, unit * 0.4))
    .map((it) => (it.x1 > it.x2 ? point(it.x1, it.y1) : point(it.x2, it.y2)))
    .filter((p) => Math.abs(p.y) < unit * 0.3);
  const apex = maxBy(tips, (p) => p.x);
  if (!apex) return null;
  // 兩條輸入引線分別在中線的兩側，離中線夠遠才不會與二極體混淆。
  const inputs = [-1, 1].map((side) => opAmpInput(frame, side, unit));
  const output =
    frame.right - apex.x > unit * 0.15 ? new Segment(apex.x, apex.y, frame.right, heightAtRight(frame)) : null;
  const drawnInputs = inputs.filter(Boolean);
  const isComplete = output !== null && drawnInputs.length === 2;
  if (!output && drawnInputs.length < 2) return null;
  let shape = window(apex.x / unit, 0.4, 0.55, 1.5, 1.9) * (isComplete ? 1 : 0.85);
  for (const line of drawnInputs) {
    shape *= window(Math.abs(line.y2) / unit, 0.06, 0.13, 0.48, 0.6) * ramp(line.length / unit, 0.1, 0.2);
  }
  if (output) shape *= 1 - ramp(Math.abs(output.y2) / unit, 0.25, 0.45);
  if (shape === 0) return null;

  const signs = signsInside(frame, unit, apex.x);
  const above = signs.filter((it) => it.y1 + it.y2 < 0);
  const below = signs.filter((it) => it.y1 + it.y2 >= 0);
  const isSigned = signs.length === 3 && above.length > 0 && below.length > 0;
  if (isSigned) {
    shape *= crossScore(...(above.length === 2 ? above : below));
  } else {
    // 正負號沒畫齊時，三條引線都要有。
    if (!isComplete || signs.length > 3) return null;
    shape *= 0.65;
  }
  if (shape === 0) return null;

  const model = [
    new Segment(0, -unit / 2, 0, unit / 2),
    new Segment(0, -unit / 2, apex.x, apex.y),
    new Segment(0, unit / 2, apex.x, apex.y),
    ...drawnInputs,
    ...(output ? [output] : []),
  ];
  const tolerance = unit * 0.1;
  const fit = fitScore(
    frame.explained([...model, ...signs], tolerance),
    frame.drawnPart(model, tolerance * 1.2),
  );

  // 標準畫法的寬高比固定，所以以面積決定大小。
  const scale = Math.sqrt((unit * apex.x) / (2 * OP_AMP_HALF_WIDTH));
  const middle = frame.untilted(apex.x / 2, 0);
  const along = (x, y) => (frame.untilted(x, y).x - middle.x) / scale;
  const [top, bottom] = inputs.map((line) => (line ? along(line.x1, line.y1) : null));
  const isMinusAbove = !isSigned || above.length === 1;
  const spread = drawnInputs.length === 0 ? unit * 0.25 : average(drawnInputs.map((it) => Math.abs(it.y2)));
  const pins = {
    inverting: isMinusAbove ? top : bottom,
    nonInverting: isMinusAbove ? bottom : top,
    output: output ? along(output.x2, output.y2) : null,
    spread: clamp(spread / scale, 0.18, 0.3),
  };
  const center = add(frame.toPage(0), turned(middle, frame.turn));
  const placement = new SymbolPlacement(center, scale, frame.turn, !isMinusAbove);
  return { symbol: 'OpAmp', score: fit * shape, draw: (_, score) => opAmpDrawing(placement, pins, score) };
}

/** 底邊左側的一條輸入引線，從外端到底邊。 */
function opAmpInput(frame, side, unit) {
  const points = frame.points((x, y) => x < -unit * 0.08 && y * side > 0);
  if (points.length < 4) return null;
  const end = maxBy(points, (p) => -p.x);
  return new Segment(end.x, end.y, 0, maxBy(points, (p) => p.x).y);
}

/** 完全在三角形裡面的短筆畫，也就是 − 與 + 的三劃，各以頭尾的連線表示。 */
function signsInside(frame, unit, apex) {
  const { ink } = frame;
  const signs = [];
  for (let i = 0; i < ink.strokeCount; i++) {
    if ((ink.lengthOf(i) - 1) * ink.spacing >= unit * 0.45) continue;
    const points = frame.stroke(i);
    const isInside = points.every((p) => {
      const x = p.x / apex;
      return x > 0.02 && Math.abs(p.y) < (unit / 2) * (1.08 - x);
    });
    if (isInside) signs.push(new Segment(points[0].x, points[0].y, points.at(-1).x, points.at(-1).y, i));
  }
  return signs;
}

/** 兩劃是不是互相垂直、中心重疊的加號。 */
function crossScore(a, b) {
  if (Math.min(a.length, b.length) === 0) return 0;
  return (
    (1 - ramp(midpointDistance(a, b) / Math.max(a.length, b.length), 0.8, 1.3)) *
    (1 - ramp(Math.abs(cosineOf(a, b)), 0.7, 0.92))
  );
}
