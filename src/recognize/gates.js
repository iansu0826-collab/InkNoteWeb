// 邏輯閘的標準畫法與辨識（LogicGates.kt、LogicGateRecognizer.kt）。
//
// recognizeGates(xs, ys, starts): GateMatch[]
//   與 Kotlin 的 LogicGateRecognizer.match 相同，由 circuit.js 傳入它重新取樣後的筆跡：
//     xs、ys   所有點的頁面座標（陣列或 Float32Array），各點的間隔相同。
//     starts   第 i 筆的點是 starts[i] 到 starts[i + 1]（不含），比筆數多一項。
//   四個方向各最多一個，沒有排序，也沒有套用最低分數，都由呼叫者決定。
//   GateMatch { symbol, inputs, score, drawing(symbol, score): Drawing }
//     inputs 是輸入數。drawing 可以指定容易混淆的其他閘，輸入數與引線沿用。
//
// symbol 是與 Kotlin 相同的名稱：'Buffer'、'NotGate'、'AndGate'、'NandGate'、'OrGate'、'NorGate'、'XorGate'、'XnorGate'。
// 標準畫法：gateDrawing(symbol, placement, pins, score)，pins 用 new GatePins(...) 或 standardPins(輸入數)。

import { SymbolPlacement, add, average, clamp, maxBy, ramp, segmentDistance, sub, turned, window } from './math.js';

const NO_LINE = -1;

/** 本體的寬度，高度是 1。Triangle 是緩衝器與 NOT；Or 的左邊內凹、右端是尖的。 */
const WIDTHS = { Triangle: 0.9, And: 1, Or: 1.12 };

const GATES = {
  Buffer: { shape: 'Triangle' },
  NotGate: { shape: 'Triangle', isInverting: true },
  AndGate: { shape: 'And' },
  NandGate: { shape: 'And', isInverting: true },
  OrGate: { shape: 'Or' },
  NorGate: { shape: 'Or', isInverting: true },
  XorGate: { shape: 'Or', isExclusive: true },
  XnorGate: { shape: 'Or', isInverting: true, isExclusive: true },
};

export const GATE_SYMBOLS = Object.keys(GATES);

/** 輸出端的小圓圈，代表反相。 */
const BUBBLE_RADIUS = 0.075;

/** OR 的背弧往內凹多深。 */
const BACK_DEPTH = 0.18;

/** XOR 多出來的弧線離背弧多遠。 */
const EXTRA_GAP = 0.16;

const ARC_STEPS = 24;

/** 'Triangle'、'And' 或 'Or'，不是邏輯閘時為 null。 */
export const gateShape = (symbol) => (Object.hasOwn(GATES, symbol) ? GATES[symbol].shape : null);

/** 沒有指定輸入數時的畫法。 */
export const defaultInputs = (symbol) => (gateShape(symbol) === 'Triangle' ? 1 : 2);

/** 顯示給使用者的名稱，label 是符號本身的名稱。兩個輸入以上的閘會標出輸入數。 */
export function gateLabel(symbol, label, inputs) {
  const shape = gateShape(symbol);
  return shape === null || shape === 'Triangle' ? label : `${label}（${inputs} 輸入）`;
}

/** 輸入越多排得越密，最外側仍在本體的高度以內。 */
const standardPitch = (count) => (count < 3 ? 0.5 : 0.8 / (count - 1));

/**
 * 邏輯閘接腳的位置，以本體的高度為 1，輸入在左、輸出在右。
 *
 * inputs 是每條輸入引線的起點，由上到下，數量就是輸入數；null 代表沒有畫那條引線。
 * output 是輸出引線的終點，null 代表沒有畫。pitch 是相鄰兩條輸入的距離。
 */
export class GatePins {
  constructor(inputs, output, pitch = standardPitch(inputs.length)) {
    this.inputs = inputs;
    this.output = output;
    this.pitch = pitch;
  }

  inputY(index) {
    return (index - (this.inputs.length - 1) / 2) * this.pitch;
  }
}

export const standardPins = (count) => new GatePins(Array(count).fill(-1.15), 1.25);

/** 邏輯閘的線條與端點，輸入由上到下，最後是輸出。 */
export function gateDrawing(symbol, placement, pins, score) {
  const { shape, isInverting, isExclusive } = GATES[symbol];
  const left = -WIDTHS[shape] / 2;
  const right = WIDTHS[shape] / 2;
  const backAt = (y) => (shape === 'Or' ? left + BACK_DEPTH * (1 - 4 * y * y) : left);
  const lines = [outline(shape)];
  if (isExclusive) lines.push(backLine((y) => backAt(y) - EXTRA_GAP));
  if (isInverting) lines.push(bubbleLine(right + BUBBLE_RADIUS));

  const terminals = [];
  const lead = (root, tipX, side) => {
    const isLead = tipX !== null && (tipX - root.x) * side > 0;
    if (isLead) lines.push([root, { x: tipX, y: root.y }]);
    terminals.push({
      line: isLead ? lines.length - 1 : NO_LINE,
      isEnd: isLead,
      isLead,
      root: placement.toPage(root),
      outward: turned({ x: side, y: 0 }, placement.quarterTurns),
    });
  };
  pins.inputs.forEach((tip, index) => {
    const y = pins.inputY(index);
    lead({ x: backAt(y) - (isExclusive ? EXTRA_GAP : 0), y }, tip, -1);
  });
  lead({ x: right + (isInverting ? 2 * BUBBLE_RADIUS : 0), y: 0 }, pins.output, 1);
  return { lines: lines.map((line) => line.map((p) => placement.toPage(p))), score, terminals };
}

/** from 到 to（含）的整數各算一次。 */
const steps = (from, to, at) => Array.from({ length: to - from + 1 }, (_, i) => at(from + i));

/** 本體是一筆封閉的線，轉角才不會多出筆跡的頭尾。 */
function outline(shape) {
  const left = -WIDTHS[shape] / 2;
  const right = WIDTHS[shape] / 2;
  const start = { x: left, y: -0.5 };
  if (shape === 'Triangle') return [start, { x: right, y: 0 }, { x: left, y: 0.5 }, start];
  if (shape === 'And') {
    const arc = steps(0, 2 * ARC_STEPS, (i) => {
      const angle = (Math.PI * i) / (2 * ARC_STEPS) - Math.PI / 2;
      return { x: right - 0.5 + 0.5 * Math.cos(angle), y: 0.5 * Math.sin(angle) };
    });
    return [start, ...arc, { x: left, y: 0.5 }, start];
  }
  const upper = steps(0, ARC_STEPS, (i) => orFront(right, -0.5 + (0.5 * i) / ARC_STEPS));
  const lower = upper.slice(0, -1).reverse().map((p) => ({ x: p.x, y: -p.y }));
  const back = backLine((y) => left + BACK_DEPTH * (1 - 4 * y * y)).reverse();
  return [start, ...upper, ...lower, ...back.slice(0, -1), start];
}

/** 上下兩條弧各以對側的邊為圓心，半徑等於本體的高度，在右端相交成尖角。 */
function orFront(right, y) {
  const across = 0.5 - Math.min(y, -y);
  return { x: right - Math.sqrt(0.75) + Math.sqrt(Math.max(1 - across * across, 0)), y };
}

const backLine = (x) =>
  steps(0, ARC_STEPS, (i) => {
    const y = -0.5 + i / ARC_STEPS;
    return { x: x(y), y };
  });

function bubbleLine(centerX) {
  const points = steps(0, ARC_STEPS - 1, (i) => {
    const angle = (2 * Math.PI * i) / ARC_STEPS;
    return { x: centerX + BUBBLE_RADIUS * Math.cos(angle), y: BUBBLE_RADIUS * Math.sin(angle) };
  });
  return [...points, points[0]];
}

// ---- 辨識 ----
//
// 與筆數、筆順無關，只看點的位置：先找出貫穿整個高度的背線，再由每個高度的最右端推出右側的外形，
// 接著數左邊有幾條引線、尖端有沒有小圓圈，最後檢查筆跡是否都落在推出來的樣子上。
// 至少要有一條輸入引線，字母 D 或播放鍵才不會被認成邏輯閘。

/** 沒有畫輸出引線的閘最高是 0.85，所以不可以比它高。 */
const ENOUGH = 0.8;

const TOLERANCE = 0.075;
const STEP = 0.06;

/** 右側外形上下最多差這麼多，再多就不是同一個方向的閘。 */
const MAX_SLANT = 0.36;

/** 小圓圈的寬高比。 */
const ASPECTS = [0.72, 1, 1.4];
const ROWS = 20;
const FRONT_ROWS = 12;

/** 千分之一。 */
const BIN = 45;
const BIN_OFFSET = 32;

/** 沿著引線走時，每一步最多偏離這麼多。五條輸入相隔不到 0.2，再寬就會跳到隔壁那條。 */
const REACH = 0.065;

/** 接近水平的筆跡最多歪這麼多，以弧度表示。 */
const MAX_LEAN = 0.36;

/** 高度由上緣 -1 到下緣 1。 */
const HEIGHTS = steps(-20, 20, (i) => i / 20);

export function recognizeGates(xs, ys, starts) {
  // 本體與輸入引線至少各一筆。
  if (starts.length < 3) return [];
  return [0, 1, 2, 3].map((turn) => bestOf(framesOf(xs, ys, starts, turn))).filter(Boolean);
}

/** 各種角度中最像的一個。已經夠像就不再試，因為每次停筆都要等這裡算完。 */
function bestOf(frames) {
  let best = null;
  const isEnough = (frame) => {
    const match = frame?.match();
    if (!match) return false;
    if (match.score > (best?.score ?? 0)) best = match;
    return match.score >= ENOUGH;
  };
  if (frames.some(isEnough)) return best;
  // 背線原本是垂直的，它歪多少就再修正多少。
  const straightened = frames.map((it) => it.straightened()).filter(Boolean);
  if (straightened.some(isEnough)) return best;
  [...frames, ...straightened].some((it) => isEnough(it.centered()));
  return best;
}

/** 一條背線：x = start + depth × (1 − v²) + slant × v，v 是高度，上緣 -1、下緣 1。 */
class Back {
  constructor(start, depth, slant, coverage) {
    this.start = start;
    this.depth = depth;
    this.slant = slant;
    this.coverage = coverage;
  }

  at(v) {
    return this.start + this.depth * (1 - v * v) + this.slant * v;
  }
}

function profile(shape, v) {
  if (shape === 'Triangle') return 1 - v;
  if (shape === 'And') return Math.sqrt(Math.max(1 - v * v, 0));
  return Math.sqrt(Math.max(1 - ((1 + v) * (1 + v)) / 4, 0) / 0.75);
}

/**
 * 右側的外形：x = start + reach × profile(|v|) + slant × v + point × (1 − |v|)。
 * point 是 OR 的尖端有多突出，每個人的弧度不同，其他外形是 0。error 是每個高度的平均誤差。
 */
class Front {
  constructor(shape, start, reach, slant, point) {
    this.shape = shape;
    this.start = start;
    this.reach = reach;
    this.slant = slant;
    this.point = point;
    this.error = 0;
    this.tip = start + reach + point;
  }

  at(v) {
    const height = Math.abs(v);
    return this.start + this.reach * profile(this.shape, height) + this.slant * v + this.point * (1 - height);
  }
}

/** 由本體往外走的一條引線，path 從靠近本體的一端開始。 */
class Lead {
  constructor(path) {
    this.path = path;
    this.root = path[0];
    this.tip = path.at(-1);
  }
}

/** 筆跡轉成輸入在左、輸出在右的座標，高度是 1，垂直方向的中央是 y = 0。 */
class GateFrame {
  #backs;
  #tipLean = 0;

  /** isSteep 是每一點的走向是不是陡的。tilt(lean) 回傳再轉正一點的樣子，轉太多時是 null。 */
  constructor({ xs, ys, isSteep, turn, strokeCount, toPage, unit, tilt }) {
    this.xs = xs;
    this.ys = ys;
    this.isSteep = isSteep;
    this.turn = turn;
    this.strokeCount = strokeCount;
    this.toPage = toPage;
    this.unit = unit;
    this.tilt = tilt;
    this.left = Infinity;
    this.right = -Infinity;
    for (const x of xs) {
      if (x < this.left) this.left = x;
      if (x > this.right) this.right = x;
    }
  }

  get backs() {
    const width = this.right - this.left;
    return (this.#backs ??= width >= 0.8 && width <= 8 ? this.findBacks() : []);
  }

  /** 比對之後，以尖端的位置再轉正一點。尖端已經在中線上時是 null。 */
  centered() {
    return Math.abs(this.#tipLean) < 0.02 ? null : this.tilt(this.#tipLean);
  }

  /** 以背線為準再轉正一點。已經夠正或找不到背線時是 null。 */
  straightened() {
    if (this.backs.length === 0) return null;
    const lean = -2 * average(this.backs.map((it) => it.slant));
    return Math.abs(lean) < 0.03 ? null : this.tilt(lean);
  }

  match() {
    const { backs } = this;
    if (backs.length === 0) return null;
    const leads = this.inputs(backs[0]);
    // 每條引線各是一筆，本體至少一筆。旁邊剛好有突出筆畫的 D 與 C 才不會被認成邏輯閘。
    if (leads.length < 1 || leads.length > 5 || this.strokeCount <= leads.length) return null;
    const shapes = leads.length === 1 ? ['Triangle'] : ['And', 'Or'];
    const extra = backs.length > 1 ? backs[0] : null;
    return maxBy(
      shapes.map((it) => this.matchShape(it, backs.at(-1), extra, leads)).filter(Boolean),
      (it) => it.score,
    );
  }

  matchShape(shape, back, extra, leads) {
    const isOr = shape === 'Or';
    if (extra && !isOr) return null;
    let quality = isOr ? ramp(back.depth, 0.03, 0.08) : 1 - ramp(back.depth, 0.08, 0.17);
    if (quality === 0) return null;
    const front = this.front(shape, back);
    if (!front) return null;
    const width = front.tip - back.start;
    // 尖端偏上或偏下，代表整個符號還有點歪。
    if (Math.abs(front.slant) > 0.1) this.#tipLean = front.slant / (2 * width * width);
    // AND 的上下兩邊一開始是直的，馬上就往內彎的是 OR。
    if (shape === 'And') quality *= ramp(front.start - back.start, -0.3, -0.05);
    quality *= 1 - ramp(front.error, 0.045, 0.12);
    quality *= window(width, 0.38, 0.52, 2, 2.6);
    quality *= 1 - ramp(Math.abs(front.slant), 0.16, MAX_SLANT);
    quality *= spread(leads);
    // 引線的長短要差不多，而且明顯超出本體。
    const lengths = leads.map((it) => it.root.x - it.tip.x);
    quality *= ramp(average(lengths), 0.1, 0.2) * (1 - ramp(Math.max(...lengths) / Math.min(...lengths), 3.5, 6));
    if (quality === 0) return null;

    const bubble = this.bubble(front);
    const end = bubble ? bubble.center.x + bubble.width : front.tip;
    let output = this.follow({ x: end + 0.03, y: bubble?.center.y ?? 0 }, 1, 0.12);
    if (output && !(output.tip.x - end > 0.12)) output = null;
    if (!output) quality *= 0.85;
    if (extra) quality *= ramp(extra.coverage, 0.55, 0.75);

    const limit = bubble ? bubble.center.x - bubble.width * 0.8 : Infinity;
    const frontAt = (v) => ({ x: Math.min(front.at(v), limit), y: v / 2 });
    // 轉角與尖端每個人差很多，推不準，所以只要求中間那一段真的有畫。
    const sides = HEIGHTS.filter((v) => Math.abs(v) >= 0.12 && Math.abs(v) <= 0.86);
    const spine = HEIGHTS.map((v) => ({ x: back.at(v), y: v / 2 }));
    const required = [spine, sides.filter((v) => v < 0).map(frontAt), sides.filter((v) => v >= 0).map(frontAt)];
    const extraAt = (v) => ({ x: extra.at(v), y: v / 2 });
    if (extra) required.push(HEIGHTS.filter((v) => Math.abs(v) <= 0.8).map(extraAt));
    if (bubble) required.push(circle(bubble));
    const allowed = [
      ...required,
      [spine[0], ...HEIGHTS.filter((v) => Math.abs(v) <= 0.86).map(frontAt), spine.at(-1)],
    ];
    if (extra) allowed.push(HEIGHTS.map(extraAt));
    for (const { root, path } of leads) {
      // 引線常常略為穿過背線，XOR 的引線有人停在外側的弧、有人畫到裡面。
      allowed.push([{ x: back.at(2 * root.y) + 0.14, y: root.y }, ...path]);
    }
    if (output) allowed.push([{ x: end - 0.08, y: output.root.y }, ...output.path]);
    quality *= ramp(this.explainedPart(allowed), 0.84, 0.96);
    if (quality === 0) return null;
    let drawn = 1;
    for (const line of required) {
      drawn = Math.min(drawn, ramp(this.drawnPart(line), 0.68, 0.88));
      if (drawn === 0) return null;
    }
    quality *= drawn;

    const symbol = GATE_SYMBOLS.find((it) => {
      const gate = GATES[it];
      return gate.shape === shape && !!gate.isInverting === !!bubble && !!gate.isExclusive === !!extra;
    });
    return this.found(symbol, shape, quality, back.start, width, leads, output);
  }

  found(symbol, shape, score, start, width, leads, output) {
    const { turn } = this;
    // 標準畫法的寬高比固定，所以以面積決定大小。
    const scale = this.unit * Math.sqrt(width / WIDTHS[shape]);
    const center = this.toPage({ x: start + width / 2, y: 0 });
    const along = (point) => turned(sub(this.toPage(point), center), -turn).x / scale;
    const standard = standardPitch(leads.length);
    const drawn =
      leads.length < 2
        ? standard
        : (((leads.at(-1).root.y - leads[0].root.y) / (leads.length - 1)) * this.unit) / scale;
    const pins = new GatePins(
      leads.map((it) => along(it.tip)),
      output ? along(output.tip) : null,
      clamp(drawn, standard * 0.8, standard * 1.05),
    );
    const placement = new SymbolPlacement(center, scale, turn, false);
    return {
      symbol,
      inputs: leads.length,
      score,
      drawing: (chosen, chosenScore) => gateDrawing(chosen, placement, pins, chosenScore),
    };
  }

  /**
   * 找出背線，由左到右最多兩條。
   *
   * 每個彎曲程度各自把陡的點推回起點，同一條線的點會落在一起，再看它涵蓋多少高度。
   */
  findBacks() {
    const { xs, ys } = this;
    const steep = [];
    for (let i = 0; i < xs.length; i++) if (this.isSteep[i] && Math.abs(ys[i]) < 0.52) steep.push(i);
    const first = this.findBack(steep, 0.72);
    if (!first) return [];
    const others = steep.filter((i) => {
      const away = Math.abs(xs[i] - first.at(2 * ys[i]));
      return away > 0.05 && away <= 0.45;
    });
    const second = this.findBack(others, 0.55);
    // 兩條都要內凹，否則是方框或極板。
    if (!second || Math.min(first.depth, second.depth) < 0.03) return [first];
    return [first, second].sort((a, b) => a.at(0) - b.at(0));
  }

  findBack(points, minCoverage) {
    if (points.length < 8) return null;
    const { xs, ys, left } = this;
    let best = 0;
    let bestDepth = 0;
    let bestStart = 0;
    // 涵蓋的高度常常相同，這時三星版選的是 HashMap 走訪時的第一個，所以依它的容量與順序比較。
    let capacity = 16;
    // 寬度最多是 8，所以格子的編號落在 -20 到 200 之間。order 是依加入順序的編號。
    const rows = new Int32Array(256);
    const order = [];
    const merge = (bin, row) => {
      if (order.length > capacity * 0.75) capacity *= 2;
      if (rows[bin + BIN_OFFSET] === 0) order.push(bin);
      rows[bin + BIN_OFFSET] |= row;
    };
    for (let step = -1; step <= 10; step++) {
      const depth = step * 0.04;
      rows.fill(0);
      order.length = 0;
      for (const i of points) {
        const v = 2 * ys[i];
        const bin = Math.floor(Math.trunc((xs[i] - left - depth * (1 - v * v)) * 1000) / BIN);
        const row = 1 << rowOf(ys[i]);
        // 落在交界的線會分成兩半，所以每一點也算進前一格。
        merge(bin, row);
        merge(bin - 1, row);
      }
      let most = best;
      let bucketOfMost = Infinity;
      for (const bin of order) {
        const count = bitCount(rows[bin + BIN_OFFSET]);
        if (count <= best || count < most) continue;
        const bucket = (bin ^ (bin >>> 16)) & (capacity - 1);
        if (count === most && bucket > bucketOfMost) continue;
        most = count;
        bucketOfMost = bucket;
        bestDepth = depth;
        bestStart = left + ((bin + 1) * BIN) / 1000;
      }
      best = most;
    }
    if (best < ROWS * minCoverage * 0.8) return null;
    let back = new Back(bestStart, bestDepth, 0, 0);
    for (let round = 0; round < 3; round++) {
      const inliers = points.filter((i) => Math.abs(xs[i] - back.at(2 * ys[i])) < 0.06);
      const fit = leastSquares(
        inliers.map((i) => {
          const v = 2 * ys[i];
          return [1, 1 - v * v, v, xs[i]];
        }),
        3,
      );
      if (!fit) return null;
      let covered = 0;
      for (const i of inliers) covered |= 1 << rowOf(ys[i]);
      back = new Back(fit[0], fit[1], fit[2], bitCount(covered) / ROWS);
    }
    const isBack =
      back.coverage >= minCoverage && back.depth >= -0.09 && back.depth <= 0.5 && Math.abs(back.slant) < 0.16;
    return isBack ? back : null;
  }

  front(shape, back) {
    // 靠近中線的地方可能有小圓圈與輸出引線，先用上下兩側推出外形，再補上最接近的點。
    let front = fitFront(shape, this.rightmost(back), false);
    if (!front) return null;
    for (let round = 0; round < 3; round++) {
      const near = this.nearest(front);
      const upper = near.filter(([v]) => v < 0).length;
      const lower = near.filter(([v]) => v > 0).length;
      if (upper < 5 || lower < 5) return null;
      front = fitFront(shape, near, shape === 'Or');
      if (!front) return null;
    }
    const start = front.start - back.start;
    const isPossible =
      shape === 'Triangle'
        ? Math.abs(start) < 0.2
        : shape === 'And'
          ? start >= -0.35 && start <= 1.6 && front.reach > 0.2
          : // 每個人的弧度差很多，所以只要求上下兩端不可以跑到背線左邊。
            [-0.85, 0.85].every((v) => front.at(v) > back.at(v));
    return isPossible && Math.abs(front.slant) < MAX_SLANT ? front : null;
  }

  /** 上下兩側每個高度最右邊的點，回傳 [高度, 位置]。 */
  rightmost(back) {
    const { xs, ys } = this;
    const best = Array(2 * FRONT_ROWS).fill(null);
    for (let i = 0; i < xs.length; i++) {
      const v = 2 * ys[i];
      if (Math.abs(v) > 0.88 || Math.abs(v) < 0.42 || xs[i] < back.at(v) + 0.05) continue;
      const row = Math.trunc((v + 1) * FRONT_ROWS);
      if (!best[row] || xs[i] > best[row][1]) best[row] = [v, xs[i]];
    }
    return best.filter(Boolean);
  }

  nearest(front) {
    const { xs, ys } = this;
    const best = Array(2 * FRONT_ROWS).fill(null);
    const distances = Array(2 * FRONT_ROWS).fill(Infinity);
    for (let i = 0; i < xs.length; i++) {
      const v = 2 * ys[i];
      if (Math.abs(v) < 0.08 || Math.abs(v) > 0.88) continue;
      const distance = Math.abs(xs[i] - front.at(v));
      if (distance > 0.18) continue;
      const row = Math.trunc((v + 1) * FRONT_ROWS);
      if (distance < distances[row]) {
        distances[row] = distance;
        best[row] = [v, xs[i]];
      }
    }
    return best.filter(Boolean);
  }

  /** 背線左邊的引線，由上到下。 */
  inputs(back) {
    const touching = this.inputsAway(back, 0);
    // 引線要靠近本體，否則是「=D」之類寫在旁邊的字。
    if (touching.length === 0) return [];
    // 相鄰的引線可能在接到本體的地方靠在一起，離遠一點才分得開。
    const tries = [touching, this.inputsAway(back, 0.13), this.inputsAway(back, 0.26)];
    return maxBy(tries.filter((it) => it.length <= 5), (it) => it.length) ?? [];
  }

  /** 在離背線 away 的地方數有幾條引線。 */
  inputsAway(back, away) {
    const { xs, ys } = this;
    const edge = (y) => back.at(clamp(2 * y, -1, 1)) - 0.05 - away;
    const rows = [];
    for (let i = 0; i < xs.length; i++) {
      if (this.isSteep[i]) continue;
      const at = edge(ys[i]);
      if (xs[i] >= at - 0.16 && xs[i] <= at) rows.push(ys[i]);
    }
    rows.sort((a, b) => a - b);
    const groups = [];
    rows.forEach((y, i) => {
      if (i === 0 || y - rows[i - 1] > 0.045) groups.push([y]);
      else groups.at(-1).push(y);
    });
    const leads = [];
    for (const group of groups) {
      if (group.length < 3) continue;
      const y = average(group);
      const lead = this.follow({ x: edge(y), y }, -1);
      if (lead && edge(y) - lead.tip.x > 0.08) leads.push(lead);
    }
    return leads;
  }

  /** 從 from 往左（side 是 -1）或往右沿著筆跡走，直到斷掉。 */
  follow(from, side, firstReach = REACH) {
    const { xs, ys } = this;
    const path = [];
    let { x, y } = from;
    let missed = 0;
    while (missed < 3 && path.length < 200) {
      let sum = 0;
      let count = 0;
      let farthest = x;
      const reach = path.length === 0 ? firstReach : REACH;
      for (let i = 0; i < xs.length; i++) {
        const along = (xs[i] - x) * side;
        if (along < 0 || along >= STEP || Math.abs(ys[i] - y) > reach) continue;
        sum += ys[i];
        count++;
        if ((xs[i] - farthest) * side > 0) farthest = xs[i];
      }
      if (count === 0) {
        missed++;
      } else {
        missed = 0;
        y = sum / count;
        path.push({ x: farthest, y });
      }
      x += STEP * side;
    }
    return path.length === 0 ? null : new Lead([{ x: from.x, y: path[0].y }, ...path]);
  }

  /** 尖端右側的小圓圈。圓周幾乎都要有筆跡，裡面要是空的。width 與 height 是半徑，閘畫得扁或長時圓圈也會變形。 */
  bubble(front) {
    const { tip } = front;
    const nearX = [];
    const nearY = [];
    let aside = 0;
    for (let i = 0; i < this.xs.length; i++) {
      const x = this.xs[i];
      const y = this.ys[i];
      if (x < tip - 0.3 || x > tip + 0.7 || Math.abs(y) >= 0.4) continue;
      nearX.push(x);
      nearY.push(y);
      if (x > front.at(2 * y) + 0.04 && Math.abs(y) > 0.03) aside++;
    }
    // 只有一條輸出引線時，尖端右邊不會有離開中線的筆跡，不必逐一試圓圈。
    if (aside < 4) return null;
    // 裡面的點超過圓周的四分之一就不是空的，所以最多是全部的五分之一。
    const most = nearX.length * 0.2;
    let best = null;
    let bestScore = 0;
    for (let r = 0; r <= 9; r++) {
      for (const aspect of ASPECTS) {
        const height = 0.06 + r * 0.02;
        const width = height * aspect;
        const band = Math.max(0.3, 0.02 / height);
        const outer = (1 + band) ** 2;
        const inner = (1 - band) ** 2;
        for (let dx = -6; dx <= 5; dx++) {
          const x = tip + width + dx * 0.035;
          // 圓心在尖端以內時，看到的多半是本體的兩條邊。OR 的尖端位置估得比較不準，所以放寬。
          if (x < tip - (front.shape === 'Or' ? width : 0)) continue;
          for (let dy = -4; dy <= 4; dy++) {
            const y = dy * 0.03;
            // 大部分的位置都不合，先只數裡外的點，合的才算角度與誤差。
            let ring = 0;
            let inside = 0;
            for (let i = 0; i < nearX.length && inside <= most; i++) {
              const px = (nearX[i] - x) / width;
              const py = (nearY[i] - y) / height;
              const squared = px * px + py * py;
              if (squared > outer) continue;
              if (squared < inner) inside++;
              else ring++;
            }
            if (ring === 0 || inside > most || inside > ring * 0.25) continue;
            let sectors = 0;
            let error = 0;
            for (let i = 0; i < nearX.length; i++) {
              const px = (nearX[i] - x) / width;
              const py = (nearY[i] - y) / height;
              const squared = px * px + py * py;
              if (squared > outer || squared < inner) continue;
              error += Math.abs(Math.sqrt(squared) - 1);
              sectors |= 1 << clamp(Math.trunc((Math.atan2(py, px) / Math.PI + 1) * 6), 0, 11);
            }
            const coverage = bitCount(sectors) / 12;
            const score = coverage - (0.6 * error) / ring - (0.4 * inside) / ring;
            if (coverage >= 0.8 && score > bestScore) {
              bestScore = score;
              best = { center: { x, y }, width, height };
            }
          }
        }
      }
    }
    return best;
  }

  /** 有多少比例的筆跡落在 lines 上。 */
  explainedPart(lines) {
    const { xs, ys } = this;
    let count = 0;
    for (let i = 0; i < xs.length; i++) {
      const isNear = lines.some((line) => {
        for (let j = 1; j < line.length; j++) {
          const a = line[j - 1];
          const b = line[j];
          if (segmentDistance(a.x, a.y, b.x, b.y, xs[i], ys[i]) <= TOLERANCE) return true;
        }
        return false;
      });
      if (isNear) count++;
    }
    return count / xs.length;
  }

  /** line 有多少比例旁邊真的有筆跡。 */
  drawnPart(line) {
    const { xs, ys } = this;
    const reach = (TOLERANCE * 1.3) ** 2;
    const isDrawn = (x, y) => {
      for (let i = 0; i < xs.length; i++) {
        const dx = xs[i] - x;
        const dy = ys[i] - y;
        if (dx * dx + dy * dy < reach) return true;
      }
      return false;
    };
    let drawn = 0;
    let total = 0;
    for (let j = 1; j < line.length; j++) {
      const a = line[j - 1];
      const d = sub(line[j], a);
      const count = Math.max(Math.trunc(Math.hypot(d.x, d.y) / 0.05), 1);
      for (let step = 0; step < count; step++) {
        const t = (step + 0.5) / count;
        total++;
        if (isDrawn(a.x + d.x * t, a.y + d.y * t)) drawn++;
      }
    }
    return drawn / Math.max(total, 1);
  }
}

/** 輸入引線要大致以中線對稱、間隔相近，偏一邊的多半是漏看了一條或是文字。 */
function spread(leads) {
  const rows = leads.map((it) => it.root.y);
  const offCenter = 1 - ramp(Math.abs(average(rows)), 0.12, 0.27);
  if (rows.length === 1) return offCenter;
  const gaps = rows.slice(1).map((y, i) => y - rows[i]);
  return (
    offCenter *
    ramp(rows.at(-1) - rows[0], 0.15, 0.3) *
    (1 - ramp(Math.max(...gaps) / Math.min(...gaps), 3, 6))
  );
}

function fitFront(shape, points, hasPoint) {
  if (points.length < 8) return null;
  const fit = leastSquares(
    points.map(([v, x]) => {
      const height = Math.abs(v);
      return hasPoint ? [1, profile(shape, height), v, 1 - height, x] : [1, profile(shape, height), v, x];
    }),
    hasPoint ? 4 : 3,
  );
  if (!fit) return null;
  const front = new Front(shape, fit[0], fit[1], fit[2], fit[3] ?? 0);
  front.error = Math.sqrt(average(points.map(([v, x]) => (x - front.at(v)) ** 2)));
  return front;
}

const circle = ({ center, width, height }) =>
  steps(0, 16, (i) => {
    const angle = (2 * Math.PI * i) / 16;
    return add(center, { x: Math.cos(angle) * width, y: Math.sin(angle) * height });
  });

/** y 落在背線的第幾格。 */
const rowOf = (y) => clamp(Math.trunc((y + 0.5) * ROWS), 0, ROWS - 1);

function bitCount(bits) {
  let count = 0;
  for (let rest = bits; rest !== 0; rest &= rest - 1) count++;
  return count;
}

/**
 * 以最小平方法求 n 個係數，rows 的每一項是 n 個基底的值加上目標值。點太集中而無解時是 null。
 */
function leastSquares(rows, n) {
  const m = steps(1, n, () => new Float64Array(n + 1));
  for (const row of rows) {
    for (let r = 0; r < n; r++) for (let c = 0; c <= n; c++) m[r][c] += row[r] * row[c];
  }
  for (let p = 0; p < n; p++) {
    const pivot = maxBy(steps(p, n - 1, (i) => i), (i) => Math.abs(m[i][p]));
    if (Math.abs(m[pivot][p]) < 1e-6) return null;
    [m[p], m[pivot]] = [m[pivot], m[p]];
    for (let r = 0; r < n; r++) {
      if (r === p) continue;
      const factor = m[r][p] / m[p][p];
      for (let c = p; c <= n; c++) m[r][c] -= factor * m[p][c];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
}

// ---- 擺正 ----

function framesOf(xs, ys, starts, turn) {
  const strokeCount = starts.length - 1;
  const points = Array.from(xs, (x, i) => turned({ x, y: ys[i] }, -turn));
  const directions = [];
  for (let stroke = 0; stroke < strokeCount; stroke++) {
    for (let i = starts[stroke]; i < starts[stroke + 1]; i++) {
      const from = Math.max(i - 2, starts[stroke]);
      const to = Math.min(i + 2, starts[stroke + 1] - 1);
      directions.push(sub(points[to], points[from]));
    }
  }
  const leans = directions
    .filter((d) => d.x !== 0 || d.y !== 0)
    .map((d) => {
      const angle = Math.atan2(d.y, d.x);
      return angle > Math.PI / 2 ? angle - Math.PI : angle < -Math.PI / 2 ? angle + Math.PI : angle;
    })
    .filter((it) => Math.abs(it) < MAX_LEAN)
    .sort((a, b) => a - b);
  if (leans.length === 0 || leans.length < points.length * 0.08) return [];
  // 弧線上下對稱，所以中位數多半就是整個符號歪的角度。但三角形的兩條斜邊也可能算進來，
  // 中位數就會偏向其中一邊，這時最多筆跡朝著的方向才是引線。
  const middle = leans[Math.trunc(leans.length / 2)];
  const near = (lean) => {
    // 已經排序，直接取中間那一段。
    let from = 0;
    while (from < leans.length && leans[from] <= lean - 0.05) from++;
    let to = from;
    while (to < leans.length && leans[to] < lean + 0.05) to++;
    return leans.slice(from, to);
  };
  const common = maxBy(steps(-9, 9, (i) => i * 0.04), (lean) => near(lean).length);
  const peak = average(near(common));
  // 平直的背線與左右對稱的弧，走向的中位數都垂直於主軸。
  const uprights = directions
    .filter((d) => Math.abs(d.x) < Math.abs(d.y) * MAX_LEAN)
    .map((d) => Math.atan2(d.y < 0 ? d.x : -d.x, Math.abs(d.y)))
    .sort((a, b) => a - b);
  const angles = [];
  for (const lean of [middle, peak, uprights[Math.trunc(uprights.length / 2)]]) {
    if (lean !== undefined && !angles.some((it) => Math.abs(it - lean) < 0.04)) angles.push(lean);
  }
  const tilted = (angle) => frameAt(points, directions, strokeCount, turn, angle, tilted);
  return angles.map(tilted).filter(Boolean);
}

function frameAt(points, directions, strokeCount, turn, angle, tilted) {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const count = points.length;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  let top = Infinity;
  let bottom = -Infinity;
  for (let i = 0; i < count; i++) {
    const { x, y } = points[i];
    xs[i] = x * cosine + y * sine;
    ys[i] = y * cosine - x * sine;
    if (ys[i] < top) top = ys[i];
    if (ys[i] > bottom) bottom = ys[i];
  }
  const height = bottom - top;
  if (height <= 0) return null;
  const middle = top + height / 2;
  for (let i = 0; i < count; i++) {
    xs[i] /= height;
    ys[i] = (ys[i] - middle) / height;
  }
  return new GateFrame({
    xs,
    ys,
    isSteep: directions.map(
      (d) => Math.abs(d.y * cosine - d.x * sine) > 0.65 * Math.abs(d.x * cosine + d.y * sine),
    ),
    turn,
    strokeCount,
    toPage: (local) => {
      const x = local.x * height;
      const y = local.y * height + middle;
      return turned({ x: x * cosine - y * sine, y: x * sine + y * cosine }, turn);
    },
    unit: height,
    tilt: (lean) => (Math.abs(angle + lean) < MAX_LEAN ? tilted(angle + lean) : null),
  });
}
