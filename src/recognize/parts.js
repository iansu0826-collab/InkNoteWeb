// 插入電路符號的目錄與畫法（CircuitPart.kt、PlacedPart.kt 的標準樣子）。畫法一律沿用辨識後的，兩者才會一樣。
import { defaultInputs, gateDrawing, gateShape, standardPins } from './gates.js';
import { OP_AMP_PINS, SymbolPlacement, TRANSISTOR_PINS, bodyEnd, bodyStart, opAmpDrawing, symbolDrawing, transistorDrawing } from './symbols.js';

/** 依顯示順序。每一種符號都剛好屬於一類。 */
export const PART_CATEGORIES = [
  ['電源', ['DcSource', 'AcSource', 'Battery', 'CurrentSource', 'DependentVoltageSource', 'DependentCurrentSource']],
  ['電阻、電容與電感', ['ZigzagResistor', 'BoxResistor', 'Capacitor', 'Inductor']],
  ['二極體與電晶體', ['Diode', 'Led', 'NpnTransistor', 'PnpTransistor', 'NmosTransistor', 'PmosTransistor']],
  ['運算放大器、接地與開關', ['OpAmp', 'Ground', 'Switch']],
  ['邏輯閘', ['Buffer', 'NotGate', 'AndGate', 'NandGate', 'OrGate', 'NorGate', 'XorGate', 'XnorGate']],
];

/** 標準座標的 1 是幾個頁面單位。各種元件放在一起時，大小要相稱。 */
const SCALES = {
  ZigzagResistor: 45, BoxResistor: 45, Inductor: 38, Capacitor: 80, Battery: 80, Ground: 80, Diode: 80, Led: 80, OpAmp: 140,
};
/** 引線的長度，6 毫米。 */
const LEAD = 60;

/** 可以選擇 2 到 5 個輸入。 */
export const hasInputChoice = (symbol) => gateShape(symbol) !== null && defaultInputs(symbol) > 1;

/** 以原點為中心的線條，頁面單位。quarterTurns 是順時針轉幾個 90 度。 */
export function partLines(symbol, { inputs = 2, quarterTurns = 0, isMirrored = false } = {}) {
  const scale = SCALES[symbol] ?? 100, lead = LEAD / scale;
  // P 型習慣把射極、源極畫在上面。
  const isUpsideDown = symbol === 'PnpTransistor' || symbol === 'PmosTransistor';
  const placement = new SymbolPlacement({ x: 0, y: 0 }, scale, quarterTurns, isMirrored !== isUpsideDown);
  const { lines } = symbol.endsWith('Transistor') ? transistorDrawing(symbol, placement, TRANSISTOR_PINS, 1)
    : symbol === 'OpAmp' ? opAmpDrawing(placement, OP_AMP_PINS, 1)
    : gateShape(symbol) !== null ? gateDrawing(symbol, placement, standardPins(hasInputChoice(symbol) ? inputs : 1), 1)
    : symbolDrawing(symbol, placement, { leadStart: bodyStart(symbol) - lead, leadEnd: bodyEnd(symbol) + lead }, 1);
  const xs = lines.flatMap((line) => line.map((p) => p.x)), ys = lines.flatMap((line) => line.map((p) => p.y));
  const x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2;
  return lines.map((line) => line.map((p) => ({ x: p.x - x, y: p.y - y })));
}
