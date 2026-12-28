// 放在頁面上、還可以調整的電路元件（PlacedPart.kt），單位是頁面單位。
//
// 本體的比例永遠不變。端點與本體之間由引線相連：端點在引線的方向上時是直線，偏離時轉一個直角。
// 線條的數量與順序只由元件決定，調整後才能沿用原本的筆跡編號，所以引線不可短到消失。
import { defaultInputs, gateDrawing, gateShape, standardPins } from '../recognize/gates.js';
import { coerceIn, distanceBetween, dot, getDistance, minus, plus, times, unit } from '../recognize/geometry.js';
import { hasInputChoice } from '../recognize/parts.js';
import { OP_AMP_PINS, SymbolPlacement, TRANSISTOR_PINS, bodyEnd, bodyStart, opAmpDrawing, symbolDrawing, transistorDrawing } from '../recognize/symbols.js';

/** 引線最短 1 毫米。 */
export const MIN_LEAD = 10;
/** 端點接上之後，螢幕上要拉開幾毫米才會脫離。 */
export const DETACH_MM = 4.5;
/** 縮放的節點離本體多遠，才不會和端點疊在一起。螢幕上的毫米。 */
const SIZE_GRIP_GAP_MM = 2;
/** 剛插入時的引線長度，6 毫米。 */
const STANDARD_LEAD = 60;
/** 本體的高度（標準座標的 1）最小 2 毫米、最大 60 毫米。 */
const MIN_SCALE = 20, MAX_SCALE = 600;
/** 偏離這麼少看不出來，當成完全筆直。 */
const STRAIGHT = 0.1;
/** 標準座標的 1 是幾個頁面單位。各種元件放在一起時，大小要相稱。 */
const SCALES = {
  ZigzagResistor: 45, BoxResistor: 45, Inductor: 38, Capacitor: 80, Battery: 80, Ground: 80, Diode: 80, Led: 80, OpAmp: 140,
};

export function boundsOfPoints(points) {
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}
export const centerOfBox = ({ left, top, right, bottom }) => ({ x: (left + right) / 2, y: (top + bottom) / 2 });

/** 引線都是標準長度的畫法。只使用它的本體，以及引線接在哪裡。 */
function standardDrawing({ symbol, inputs = 2, quarterTurns = 0, isMirrored = false }, center, scale) {
  // P 型習慣把射極、源極畫在上面。
  const isUpsideDown = symbol === 'PnpTransistor' || symbol === 'PmosTransistor';
  const placement = new SymbolPlacement(center, scale, quarterTurns, isMirrored !== isUpsideDown);
  if (symbol.endsWith('Transistor')) return transistorDrawing(symbol, placement, TRANSISTOR_PINS, 1);
  if (symbol === 'OpAmp') return opAmpDrawing(placement, OP_AMP_PINS, 1);
  if (gateShape(symbol) !== null) return gateDrawing(symbol, placement, standardPins(hasInputChoice(symbol) ? inputs : defaultInputs(symbol)), 1);
  return symbolDrawing(symbol, placement, { leadStart: bodyStart(symbol) - 1, leadEnd: bodyEnd(symbol) + 1 }, 1);
}

/** 引線經過的點，從本體到端點。 */
function route({ root, outward }, tip) {
  const along = dot(minus(tip, root), outward);
  if (getDistance(minus(minus(tip, root), times(outward, along))) <= STRAIGHT) return [root, tip];
  // 直接使用端點的座標，線條才會完全水平或垂直。
  const isHorizontal = outward.y === 0;
  if (along >= MIN_LEAD) return [root, isHorizontal ? { x: tip.x, y: root.y } : { x: root.x, y: tip.y }, tip];
  // 端點在本體旁邊或後面時，先伸出一小段再繞過去。
  const out = plus(root, times(outward, MIN_LEAD));
  return [root, out, isHorizontal ? { x: out.x, y: tip.y } : { x: tip.x, y: out.y }, tip];
}

/**
 * 不可變。part 是 { symbol, inputs?, quarterTurns?, isMirrored? }，quarterTurns 是順時針轉幾個 90 度。
 * center 是標準座標的原點在頁面上的位置，scale 是標準座標的 1 有多長，tips 是每個端點的位置，順序與接腳相同。
 */
export class PlacedPart {
  #body; #bodyBounds; #drawing;

  constructor(part, center, scale, tips) {
    Object.assign(this, { part, center, scale, tips });
  }

  /** 剛插入時的大小，center 是整個元件範圍的中心。 */
  static standard(part, center) {
    const scale = SCALES[part.symbol] ?? 100, origin = { x: 0, y: 0 };
    const tips = standardDrawing(part, origin, scale).terminals.map((it) => plus(it.root, times(it.outward, STANDARD_LEAD)));
    const placed = new PlacedPart(part, origin, scale, tips);
    return placed.#shiftedBy(minus(center, centerOfBox(placed.bounds)));
  }

  #with(changes) {
    const { part, center, scale, tips } = { ...this, ...changes };
    return new PlacedPart(part, center, scale, tips);
  }

  get #standard() { return (this.#body ??= standardDrawing(this.part, this.center, this.scale)); }

  /** 引線接在本體的哪裡，以及往哪個方向伸出。 */
  get leads() { return this.#standard.terminals; }

  /** 本體的範圍，不含引線。 */
  get bodyBounds() {
    const isTip = (i, isEnd) => this.leads.some((it) => it.line === i && it.isEnd === isEnd);
    return (this.#bodyBounds ??= boundsOfPoints(this.#standard.lines.flatMap((line, i) => line.filter(
      (_, j) => !(j === 0 && isTip(i, false)) && !(j === line.length - 1 && isTip(i, true))))));
  }

  /** 包含引線的範圍。 */
  get bounds() { return boundsOfPoints(this.lines.flat()); }

  /** 要存成筆畫的線條。 */
  get lines() {
    if (!this.#drawing) {
      this.#drawing = [...this.#standard.lines];
      this.leads.forEach((lead, i) => {
        const line = this.#drawing[lead.line], way = route(lead, this.tips[i]).slice(1);
        this.#drawing[lead.line] = lead.isEnd ? [...line.slice(0, -1), ...way] : [...way.reverse(), ...line.slice(1)];
      });
    }
    return this.#drawing;
  }

  equals({ center, scale, tips }) {
    const isSame = (a, b) => a.x === b.x && a.y === b.y;
    return isSame(center, this.center) && scale === this.scale && tips.every((tip, i) => isSame(tip, this.tips[i]));
  }

  /** 引線在這個端點往哪個方向結束。 */
  directionAt(index) {
    const way = route(this.leads[index], this.tips[index]);
    return unit(minus(way.at(-1), way.at(-2)));
  }

  /** 整個平移，但本體不離開頁面。 */
  movedBy(delta, paper) {
    const area = this.bodyBounds;
    return this.#shiftedBy({
      x: coerceIn(delta.x, Math.min(-area.left, 0), Math.max(paper.width - area.right, 0)),
      y: coerceIn(delta.y, Math.min(-area.top, 0), Math.max(paper.height - area.bottom, 0)),
    });
  }

  #shiftedBy(by) { return this.#with({ center: plus(this.center, by), tips: this.tips.map((it) => plus(it, by)) }); }

  /** 平移到這個端點剛好在 target。 */
  attached(index, target) { return this.#shiftedBy(minus(target, this.tips[index])).#withTip(index, target); }

  /**
   * 把一個端點拉到 to。往外拉只加長引線，往旁邊拉則轉一個直角，本體都不動。引線已經最短還往內推時，本體等比縮小，另一側留在原處。
   * 偏離引線的方向不超過 straighten 時維持直線。kept 是已經接上其他元件的端點，本體縮放時留在原處。
   */
  withTipAt(index, to, paper, { straighten = 0, kept = new Set() } = {}) {
    const { root, outward } = this.leads[index];
    const goal = { x: coerceIn(to.x, 0, paper.width), y: coerceIn(to.y, 0, paper.height) };
    const along = dot(minus(goal, root), outward), aside = minus(minus(goal, root), times(outward, along)), offset = getDistance(aside);
    if (offset > Math.max(straighten, STRAIGHT)) return this.#withTip(index, goal);
    const straight = offset <= STRAIGHT ? goal : minus(goal, aside);
    if (along >= MIN_LEAD) return this.#withTip(index, straight);
    // 本體在端點對面的那一側，縮放時不動。
    const area = this.bodyBounds;
    const depth = outward.x > 0 ? root.x - area.left : outward.x < 0 ? area.right - root.x : outward.y > 0 ? root.y - area.top : area.bottom - root.y;
    if (depth <= 0) return this.#withTip(index, plus(root, times(outward, MIN_LEAD)));
    const others = new Set([...kept].filter((it) => it !== index));
    const shrunk = this.#scaledTo((this.scale * (depth + along - MIN_LEAD)) / depth, minus(root, times(outward, depth)), others);
    const next = shrunk.leads[index].root;
    // 已經縮到最小時，端點跟不上筆尖。
    const isReached = dot(minus(straight, next), outward) >= MIN_LEAD - STRAIGHT;
    return shrunk.#withTip(index, isReached ? straight : plus(next, times(outward, MIN_LEAD)));
  }

  /** 以本體的中心縮放，引線的長度不變。kept 的端點留在原處。 */
  scaledBy(factor, kept = new Set()) { return this.#scaledTo(this.scale * factor, centerOfBox(this.bodyBounds), kept); }

  #scaledTo(wanted, anchor, kept) {
    const scale = coerceIn(wanted, MIN_SCALE, MAX_SCALE);
    const scaled = this.#with({ center: plus(anchor, times(minus(this.center, anchor), scale / this.scale)), scale });
    return scaled.#with({
      tips: this.tips.map((tip, i) => {
        const before = this.leads[i], after = scaled.leads[i], along = dot(minus(tip, after.root), after.outward);
        const aside = distanceBetween(tip, plus(after.root, times(after.outward, along)));
        // 本體蓋過原本的端點時，只能推開它。
        return kept.has(i) && (along >= MIN_LEAD || aside > STRAIGHT) ? tip : plus(after.root, minus(tip, before.root));
      }),
    });
  }

  #withTip(index, tip) { return this.#with({ tips: this.tips.with(index, tip) }); }
}

/** 縮放本體的節點。unitsPerMm 是螢幕上 1 毫米等於幾個頁面單位。 */
export function sizeGripOf(part, unitsPerMm) {
  const { right, bottom } = part.bodyBounds, gap = SIZE_GRIP_GAP_MM * unitsPerMm;
  return { x: right + gap, y: bottom + gap };
}
