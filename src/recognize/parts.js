// 插入電路符號的目錄與方向（CircuitPart.kt）。畫法在 edit/placed-part.js。
import { defaultInputs, gateShape } from './gates.js';

/** 依顯示順序。每一種符號都剛好屬於一類。 */
export const PART_CATEGORIES = [
  ['獨立電壓源', ['DcSource', 'AcSource', 'Battery']],
  ['獨立電流源', ['CurrentSource']],
  ['相依電壓源', ['DependentVoltageSource']],
  ['相依電流源', ['DependentCurrentSource']],
  ['電阻', ['ZigzagResistor', 'BoxResistor']],
  ['電容', ['Capacitor']],
  ['電感', ['Inductor']],
  ['二極體', ['Diode', 'Led']],
  ['BJT', ['NpnTransistor', 'PnpTransistor']],
  ['MOS', ['NmosTransistor', 'PmosTransistor']],
  ['運算放大器', ['OpAmp']],
  ['邏輯閘', ['Buffer', 'NotGate', 'AndGate', 'NandGate', 'OrGate', 'NorGate', 'XorGate', 'XnorGate']],
  ['接地與開關', ['Ground', 'Switch']],
];

/** 兩個輸入以上的邏輯閘可以選擇的輸入數。 */
export const INPUT_CHOICES = [2, 3, 4, 5];
export const hasInputChoice = (symbol) => gateShape(symbol) !== null && defaultInputs(symbol) > 1;

/** 轉 180 度後相同。 */
const SAME_UPSIDE_DOWN = ['ZigzagResistor', 'BoxResistor', 'Capacitor', 'AcSource'];
/** 鏡射之後，不論怎麼旋轉都和原本不同，而且接腳的意義也跟著改變。 */
const MIRRORED = ['Led', 'Switch', 'NpnTransistor', 'PnpTransistor', 'NmosTransistor', 'PmosTransistor', 'OpAmp'];

/** 看起來不同的每一種方向，第一個是標準方向。回傳 edit/placed-part.js 的 part，inputs 只有邏輯閘會使用。 */
export function directions(symbol, inputs = INPUT_CHOICES[0]) {
  const turns = SAME_UPSIDE_DOWN.includes(symbol) ? [0, 1] : [0, 1, 2, 3];
  const count = hasInputChoice(symbol) ? inputs : defaultInputs(symbol);
  return (MIRRORED.includes(symbol) ? [false, true] : [false])
    .flatMap((isMirrored) => turns.map((quarterTurns) => ({ symbol, inputs: count, quarterTurns, isMirrored })));
}

/** 顯示給使用者的方向。 */
export const directionLabel = ({ quarterTurns, isMirrored }) =>
  ['標準', '順時針轉 90 度', '轉 180 度', '逆時針轉 90 度'][quarterTurns] + (isMirrored ? '，鏡射' : '');
