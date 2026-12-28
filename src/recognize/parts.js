// 插入電路符號的目錄（CircuitPart.kt）。畫法在 edit/placed-part.js。
import { defaultInputs, gateShape } from './gates.js';

/** 依顯示順序。每一種符號都剛好屬於一類。 */
export const PART_CATEGORIES = [
  ['電源', ['DcSource', 'AcSource', 'Battery', 'CurrentSource', 'DependentVoltageSource', 'DependentCurrentSource']],
  ['電阻、電容與電感', ['ZigzagResistor', 'BoxResistor', 'Capacitor', 'Inductor']],
  ['二極體與電晶體', ['Diode', 'Led', 'NpnTransistor', 'PnpTransistor', 'NmosTransistor', 'PmosTransistor']],
  ['運算放大器、接地與開關', ['OpAmp', 'Ground', 'Switch']],
  ['邏輯閘', ['Buffer', 'NotGate', 'AndGate', 'NandGate', 'OrGate', 'NorGate', 'XorGate', 'XnorGate']],
];

/** 可以選擇 2 到 5 個輸入。 */
export const hasInputChoice = (symbol) => gateShape(symbol) !== null && defaultInputs(symbol) > 1;
