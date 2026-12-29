// 電路符號的標準畫法與端點（CircuitSymbol.kt、CircuitDevices.kt、SymbolTerminals.kt），參考 IEC 60617 與 IEEE 315。
//
// 標準畫法的主軸是水平線，本體中心在原點，y 向下。長度以極板、方框高度、圓的直徑或菱形的對角線為 1。
// 符號以英文名稱（字串）表示。引線的位置是 null 代表不畫。

import { defaultInputs, gateDrawing, gateLabel, gateShape, standardPins } from './gates.js';
import { SymbolPlacement, add, isAt, sub, times, turned } from './math.js';

export { SymbolPlacement, defaultInputs };

const NO_LINE = -1;
const p = (x, y) => ({ x, y });

/** 運算放大器三角形的底邊與頂點離中心多遠。 */
export const OP_AMP_HALF_WIDTH = 0.43;

/** MOS 的閘極短棒離通道多遠。 */
const GATE_GAP = 0.2;

/** 電池相鄰兩組極板的距離。 */
const CELL_PITCH = 0.56;

const BUMPS = 4;
const CURVE_STEPS = 48;

/** 顯示的名稱，以及本體在主軸上的起點與終點，引線接到這裡。順序與三星版相同。 */
const SYMBOL_INFO = {
  ZigzagResistor: ['電阻（鋸齒）', -1.5, 1.5],
  BoxResistor: ['電阻（方框）', -1.5, 1.5],
  Capacitor: ['電容', -0.15, 0.15],
  Inductor: ['電感', -2, 2],
  Battery: ['電池', -0.14, 0.14],
  DcSource: ['直流電源', -0.5, 0.5],
  AcSource: ['交流電源', -0.5, 0.5],
  // 只有左側有引線。
  Ground: ['接地', -0.22, 0.22],
  Switch: ['開關', -0.5, 0.5],
  Diode: ['二極體', -0.43, 0.43],
  Led: ['發光二極體（LED）', -0.43, 0.43],
  // 箭頭指向標準座標的右端。
  CurrentSource: ['直流電流源', -0.5, 0.5],
  // 電晶體與運算放大器不只兩支接腳，引線由 TRANSISTOR_PINS 與 OP_AMP_PINS 決定。
  NpnTransistor: ['BJT（NPN）', 0, 0.55],
  PnpTransistor: ['BJT（PNP）', 0, 0.55],
  NmosTransistor: ['MOS（N 通道）', 0, 0.55],
  PmosTransistor: ['MOS（P 通道）', 0, 0.55],
  OpAmp: ['運算放大器', -OP_AMP_HALF_WIDTH, OP_AMP_HALF_WIDTH],
  // 大小隨別處的電壓或電流改變，所以用菱形與獨立電源區分。
  DependentVoltageSource: ['相依電壓源', -0.5, 0.5],
  DependentCurrentSource: ['相依電流源', -0.5, 0.5],
  // 邏輯閘的畫法在 gates.js。
  Buffer: ['緩衝器', -0.45, 0.45],
  NotGate: ['NOT', -0.45, 0.45],
  AndGate: ['AND', -0.5, 0.5],
  NandGate: ['NAND', -0.5, 0.5],
  OrGate: ['OR', -0.56, 0.56],
  NorGate: ['NOR', -0.56, 0.56],
  XorGate: ['XOR', -0.56, 0.56],
  XnorGate: ['XNOR', -0.56, 0.56],
};

export const SYMBOLS = Object.keys(SYMBOL_INFO);

/** 本體在主軸上的起點，左側引線接到這裡。 */
export const bodyStart = (symbol) => SYMBOL_INFO[symbol][1];

export const bodyEnd = (symbol) => SYMBOL_INFO[symbol][2];

/** 不含輸入數的名稱。 */
export const symbolName = (symbol) => SYMBOL_INFO[symbol][0];

/** 顯示給使用者的名稱，邏輯閘會標出輸入數。 */
export const symbolLabel = (symbol, inputs = defaultInputs(symbol)) =>
  gateLabel(symbol, SYMBOL_INFO[symbol][0], inputs);

/** 本體在主軸上的起點與終點。電池的長度隨 cells 組極板增加。 */
function bodyEnds(symbol, cells) {
  const [, start, end] = SYMBOL_INFO[symbol];
  if (symbol !== 'Battery') return [start, end];
  const half = end + ((cells - 1) * CELL_PITCH) / 2;
  return [-half, half];
}

/** 引線與本體連成一筆的符號，轉角才不會多出筆跡的頭尾。 */
const SINGLE_LINES = { ZigzagResistor: zigzag, Inductor: coil };

const BODIES = {
  BoxResistor: () => [[p(-1.5, -0.5), p(1.5, -0.5), p(1.5, 0.5), p(-1.5, 0.5), p(-1.5, -0.5)]],
  Capacitor: (start, end) => [plate(start, 1), plate(end, 1)],
  Battery: (start, _, { cells }) =>
    Array.from({ length: cells }, (_, i) => start + i * CELL_PITCH).flatMap((x) => [
      plate(x, 1),
      plate(x + 2 * SYMBOL_INFO.Battery[2], 0.5),
    ]),
  DcSource: (_, __, { placement }) => [circle(), ...polarity(placement.quarterTurns)],
  AcSource: (_, __, { placement }) => [circle(), sine(placement)],
  Ground: (start, end) => [plate(start, 1), plate(0, 0.6), plate(end, 0.24)],
  Switch: (start) => [[p(start, 0), p(0.4, -0.5)]],
  Diode: triangleAndBar,
  Led: () => [...triangleAndBar(), ...ray(p(-0.12, -0.62)), ...ray(p(0.2, -0.62))],
  CurrentSource: () => [circle(), ...currentArrow()],
  DependentVoltageSource: (_, __, { placement }) => [diamond(), ...polarity(placement.quarterTurns)],
  DependentCurrentSource: () => [diamond(), ...currentArrow()],
};

/** 兩端接腳的符號。本體的比例固定，引線延伸到指定的位置，才能接上原本畫好的電線。 */
function standardLines(symbol, placement, leadStart, leadEnd, cells) {
  const [start, end] = bodyEnds(symbol, cells);
  const before = leadStart !== null && leadStart < start ? [p(leadStart, 0), p(start, 0)] : [];
  const after = leadEnd !== null && leadEnd > end && symbol !== 'Ground' ? [p(end, 0), p(leadEnd, 0)] : [];
  const single = SINGLE_LINES[symbol];
  const lines = single
    ? [[...before, ...single(), ...after].filter((point, i, all) => i === 0 || !isAt(point, all[i - 1]))]
    : [before, ...BODIES[symbol](start, end, { placement, cells }), after].filter((line) => line.length > 0);
  return toPage(lines, placement);
}

const toPage = (lines, placement) => lines.map((line) => line.map((point) => placement.toPage(point)));

function plate(x, length) {
  return [p(x, -length / 2), p(x, length / 2)];
}

function zigzag() {
  const teeth = Array.from({ length: 6 }, (_, i) => p(-1.25 + i * 0.5, i % 2 === 0 ? -0.5 : 0.5));
  return [p(-1.5, 0), ...teeth, p(1.5, 0)];
}

/** 四個相連的半圓，開口朝下。 */
function coil() {
  const half = CURVE_STEPS / 2;
  const points = [];
  for (let bump = 0; bump < BUMPS; bump++) {
    for (let i = 0; i <= half; i++) {
      const angle = (Math.PI * i) / half;
      points.push(p(-1.5 + bump - 0.5 * Math.cos(angle), i === 0 || i === half ? 0 : -0.5 * Math.sin(angle)));
    }
  }
  return points;
}

function circle() {
  const points = Array.from({ length: CURVE_STEPS }, (_, i) => {
    const angle = (2 * Math.PI * i) / CURVE_STEPS;
    return p(0.5 * Math.cos(angle), 0.5 * Math.sin(angle));
  });
  return [...points, points[0]];
}

/** 左右兩個頂點在主軸上，引線才接得到。 */
function diamond() {
  return [p(-0.5, 0), p(0, -0.5), p(0.5, 0), p(0, 0.5), p(-0.5, 0)];
}

const stroke = (center, half) => [sub(center, half), add(center, half)];

/** 正極在左。減號在頁面上永遠是水平的，所以要先轉回來。 */
function polarity(quarterTurns) {
  const plus = p(-0.24, 0);
  const level = turned(p(0.11, 0), -quarterTurns);
  return [stroke(plus, level), stroke(plus, turned(level, 1)), stroke(p(0.24, 0), level)];
}

/** 正弦波在頁面上永遠由左到右，先上後下。 */
function sine({ quarterTurns, mirrored }) {
  return Array.from({ length: CURVE_STEPS + 1 }, (_, i) => {
    const t = i / CURVE_STEPS;
    const local = turned(p(-0.3 + 0.6 * t, -0.17 * Math.sin(2 * Math.PI * t)), -quarterTurns);
    return mirrored ? p(local.x, -local.y) : local;
  });
}

function triangleAndBar() {
  return [[p(-0.43, -0.5), p(0.43, 0), p(-0.43, 0.5), p(-0.43, -0.5)], plate(0.43, 1)];
}

/** 由 from 往右上方射出的光。 */
function ray(from) {
  const tip = add(from, p(0.32, -0.4));
  return [[from, tip], [add(tip, p(-0.19, 0.07)), tip, add(tip, p(-0.03, 0.2))]];
}

/** 圓圈或菱形裡的箭頭，指向主軸的右端。 */
function currentArrow() {
  return [[p(-0.3, 0), p(0.3, 0)], arrowHead(p(0.3, 0), p(1, 0), 0.2)];
}

function arrowHead(tip, direction, length = 0.17) {
  const back = times(direction, -length / Math.hypot(direction.x, direction.y));
  const barb = (turn) => {
    const cosine = Math.cos(turn);
    const sine = Math.sin(turn);
    return add(tip, p(back.x * cosine - back.y * sine, back.x * sine + back.y * cosine));
  };
  return [barb(0.47), tip, barb(-0.47)];
}

// ---- 電晶體與運算放大器 ----

/**
 * 三支接腳的位置，以短棒（通道）的長度為 1，短棒中心是原點，基極（閘極）朝左、射極（源極）在下。
 *
 * control 是基極或閘極引線的起點，upper 是集極或汲極引線的終點，lower 是射極或源極引線的終點，
 * reach 是上下兩條引線離短棒多遠，要對齊使用者畫的引線才接得上。
 */
export const TRANSISTOR_PINS = { control: -1, upper: -1.15, lower: 1.15, reach: 0.55 };

/** 以三角形的底邊為 1，反相輸入在上，輸出在右。spread 是兩個輸入離中線多遠。 */
export const OP_AMP_PINS = { inverting: -0.95, nonInverting: -0.95, output: 0.95, spread: 0.25 };

const isMos = (symbol) => symbol === 'NmosTransistor' || symbol === 'PmosTransistor';

/** 上下兩條引線從離主軸多遠的地方開始與短棒平行。 */
const elbowOf = (symbol, pins) => (isMos(symbol) ? 0.36 : 0.2 + 0.68 * pins.reach);

/** 基極或閘極引線接到本體的位置。 */
const controlEndOf = (symbol) => (isMos(symbol) ? -GATE_GAP : 0);

function transistorLines(symbol, placement, pins) {
  // 箭頭朝外的是 N 型，朝短棒的是 P 型。
  const isOutward = symbol === 'NpnTransistor' || symbol === 'NmosTransistor';
  const inner = isMos(symbol) ? 0.36 : 0.2;
  const elbow = elbowOf(symbol, pins);
  const branch = (side, end) => {
    const line = [p(0, inner * side), p(pins.reach, elbow * side)];
    if (end * side > elbow) line.push(p(pins.reach, end));
    return line;
  };
  const from = p(0, inner);
  const along = sub(p(pins.reach, elbow), from);
  const head = isOutward
    ? arrowHead(add(from, times(along, 0.88)), along)
    : arrowHead(add(from, times(along, 0.22)), times(along, -1));
  const controlEnd = controlEndOf(symbol);
  const lines = [];
  if (pins.control < controlEnd) lines.push([p(pins.control, 0), p(controlEnd, 0)]);
  if (isMos(symbol)) lines.push([p(controlEnd, -0.4), p(controlEnd, 0.4)]);
  lines.push([p(0, -0.5), p(0, 0.5)], branch(-1, pins.upper), branch(1, pins.lower), head);
  return toPage(lines, placement);
}

function opAmpLines(placement, pins) {
  const base = -OP_AMP_HALF_WIDTH;
  const plus = p(base + 0.17, pins.spread);
  // 減號在頁面上永遠是水平的，所以要先轉回來。
  const level = turned(p(0.07, 0), -placement.quarterTurns);
  const input = (end, y) => (end !== null && end < base ? [[p(end, y), p(base, y)]] : []);
  return toPage(
    [
      [p(base, -0.5), p(-base, 0), p(base, 0.5), p(base, -0.5)],
      ...input(pins.inverting, -pins.spread),
      ...input(pins.nonInverting, pins.spread),
      ...(pins.output !== null && pins.output > -base ? [[p(-base, 0), p(pins.output, 0)]] : []),
      stroke(p(base + 0.17, -pins.spread), level),
      stroke(plus, level),
      stroke(plus, turned(level, 1)),
    ],
    placement,
  );
}

// ---- 線條加上端點 ----

/** 標準座標的一支接腳。沒有畫引線時 tip 與 root 相同。 */
const pin = (root, tip, outward) => ({ root, tip, outward });

/** 兩端接腳的符號。cells 是電池有幾組極板。 */
export function symbolDrawing(symbol, placement, { leadStart, leadEnd, cells = 1 }, score) {
  const [start, end] = bodyEnds(symbol, cells);
  const pins = [pin(p(start, 0), p(Math.min(leadStart ?? start, start), 0), p(-1, 0))];
  if (symbol !== 'Ground') pins.push(pin(p(end, 0), p(Math.max(leadEnd ?? end, end), 0), p(1, 0)));
  return withTerminals(standardLines(symbol, placement, leadStart, leadEnd, cells), pins, placement, score);
}

export function transistorDrawing(symbol, placement, pins, score) {
  const controlEnd = controlEndOf(symbol);
  const elbow = elbowOf(symbol, pins);
  const branch = (side, end) =>
    pin(p(pins.reach, elbow * side), p(pins.reach, end * side > elbow ? end : elbow * side), p(0, side));
  return withTerminals(
    transistorLines(symbol, placement, pins),
    [
      pin(p(controlEnd, 0), p(Math.min(pins.control, controlEnd), 0), p(-1, 0)),
      branch(-1, pins.upper),
      branch(1, pins.lower),
    ],
    placement,
    score,
  );
}

export function opAmpDrawing(placement, pins, score) {
  const base = -OP_AMP_HALF_WIDTH;
  const input = (end, y) => pin(p(base, y), p(Math.min(end ?? base, base), y), p(-1, 0));
  return withTerminals(
    opAmpLines(placement, pins),
    [
      input(pins.inverting, -pins.spread),
      input(pins.nonInverting, pins.spread),
      pin(p(-base, 0), p(Math.max(pins.output ?? -base, -base), 0), p(1, 0)),
    ],
    placement,
    score,
  );
}

/** 端點由位置找出屬於哪條折線，所以各種符號畫法的線條順序不必固定。 */
function withTerminals(lines, pins, placement, score) {
  // 圓圈的起點剛好也在主軸上，但它不是引線，不能從那裡延長。
  const isOpen = (line) => !isAt(line[0], line.at(-1));
  const terminals = pins.map(({ root, tip, outward }) => {
    const target = placement.toPage(tip);
    const ending = lines.findIndex((line) => isOpen(line) && isAt(line.at(-1), target));
    const starting = lines.findIndex((line) => isOpen(line) && isAt(line[0], target));
    return {
      line: ending >= 0 ? ending : starting >= 0 ? starting : NO_LINE,
      isEnd: ending >= 0,
      isLead: !isAt(tip, root),
      root: placement.toPage(root),
      outward: placement.directionToPage(outward),
    };
  });
  return { lines, score, terminals };
}

/** 縮圖與選項列使用的標準大小，本體以 100 為 1。 */
export function previewLines(symbol, inputs = defaultInputs(symbol)) {
  const placement = new SymbolPlacement(p(0, 0), 100, 0, symbol === 'PnpTransistor' || symbol === 'PmosTransistor');
  if (gateShape(symbol) !== null) return gateDrawing(symbol, placement, standardPins(inputs), 1).lines;
  if (symbol === 'OpAmp') return opAmpLines(placement, OP_AMP_PINS);
  // P 型習慣把射極、源極畫在上面。
  if (symbol.endsWith('Transistor')) return transistorLines(symbol, placement, TRANSISTOR_PINS);
  const [start, end] = bodyEnds(symbol, 1);
  return standardLines(symbol, placement, start - 0.75, end + 0.75, 1);
}
