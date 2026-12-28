// 筆刷版本。gel-pen 與 gel-pen-shape 的數值與三星版的 PenVersions 相同，不可修改。
// gel-pen-pencil 還在試驗，正式存放筆記前可以調整；開始使用後只能新增版本。
const PENS = new Map([
  ['gel-pen/1', { widthMm: 0.5, variation: 0.1, softness: 0.95, smoothing: 3, taper: 0.6 }],
  ['gel-pen-shape/1', { widthMm: 0.5, variation: 0, softness: 0, smoothing: 0, taper: 1 }],
  // 圓頭而不是扁頭：旋轉與局部擦除都假設筆頭是圓的。兩種只差在不透明度是固定的，還是記在每一筆的顏色。
  ['highlighter/1', { widthMm: 5, variation: 0, softness: 0, smoothing: 20, taper: 1 }],
  ['highlighter-opacity/1', { widthMm: 5, variation: 0, softness: 0, smoothing: 20, taper: 1 }],
  // 虛線與點線都不平滑、收筆不變細，書寫中與擦除後的距離才會完全相同，見 pattern-layout.js。
  // pattern 是 [短線長, 空白, 圓點間隔]，筆寬的倍數。短線長包含兩端的圓頭，1 代表圓點。
  ['gel-pen-dashed/1', { widthMm: 0.5, variation: 0.1, softness: 0.95, smoothing: 0, taper: 1, pattern: [4, 2, 0.25] }],
  ['gel-pen-dotted/1', { widthMm: 0.5, variation: 0.1, softness: 0.95, smoothing: 0, taper: 1, pattern: [1, 1.1, 0.25] }],
  ['gel-pen-shape-dashed/1', { widthMm: 0.5, variation: 0, softness: 0, smoothing: 0, taper: 1, pattern: [4, 2, 0.25] }],
  ['gel-pen-shape-dotted/1', { widthMm: 0.5, variation: 0, softness: 0, smoothing: 0, taper: 1, pattern: [1, 1.1, 0.25] }],
  ['gel-pen-pencil/1', { widthMm: 0.5, variation: 0.1, softness: 0.95, smoothing: 40, taper: 0.6 }],
]);

export const CURRENT_PEN = Object.freeze({ penName: 'gel-pen-pencil', penVersion: 1 });
export const SHAPE_PEN = Object.freeze({ penName: 'gel-pen-shape', penVersion: 1 });
/** 線型由筆刷名稱區分。順序是選單的順序。 */
export const LINES = ['solid', 'dashed', 'dotted'];
const isShape = (penName) => penName === SHAPE_PEN.penName || penName.startsWith(`${SHAPE_PEN.penName}-`);
export const isShapePen = ({ penName }) => isShape(penName);
/** 以這個線型寫下的新筆跡，與停頓後換成的圖形使用的筆刷。 */
export const penFor = (line) => (line === 'dashed' || line === 'dotted' ? { penName: `gel-pen-${line}`, penVersion: 1 } : CURRENT_PEN);
export const shapePenFor = (line) => (line === 'dashed' || line === 'dotted' ? { penName: `${SHAPE_PEN.penName}-${line}`, penVersion: 1 } : SHAPE_PEN);
/** 不認得的筆刷當成實線。 */
export function lineOf({ penName, penVersion }) {
  const pattern = settingsFor(penName, penVersion)?.pattern;
  return !pattern ? 'solid' : pattern[0] === 1 ? 'dotted' : 'dashed';
}
/** 只換線型。線型相同，或是螢光筆與不認得的筆刷時不變。 */
export function withLine(stroke, line) {
  if (isHighlighter(stroke) || !settingsFor(stroke.penName, stroke.penVersion) || lineOf(stroke) === line) return stroke;
  return { ...stroke, ...(isShape(stroke.penName) ? shapePenFor(line) : penFor(line)) };
}
/** 新的螢光筆。顏色最高的 8 個位元是不透明度。 */
export const HIGHLIGHTER_PEN = Object.freeze({ penName: 'highlighter-opacity', penVersion: 1 });
/** highlighter 第 1 版的不透明度，45%。 */
const FIXED_HIGHLIGHTER_ALPHA = 115;
export const DEFAULT_STYLE = Object.freeze({ widthMicrometers: 500, color: 0xff000000 | 0, pressurePercent: null });

/** 不認得時為 null。 */
export const settingsFor = (penName, penVersion) => PENS.get(`${penName}/${penVersion}`) ?? null;

/** 筆跡最粗 100 毫米。損毀或惡意的檔案可能寫得極粗，引擎會算不完而卡住整個 App。 */
const MAX_WIDTH_MICROMETERS = 100_000;

/** 一筆實際使用的筆刷設定。工整圖形的粗細不受壓感影響。不認得筆刷或粗細不合理時為 null，這一筆就不顯示。 */
export function brushSettings({ penName, penVersion, widthMicrometers, pressurePercent }) {
  const base = settingsFor(penName, penVersion);
  if (!base || !(widthMicrometers > 0 && widthMicrometers <= MAX_WIDTH_MICROMETERS)) return null;
  const variation = pressurePercent != null && base.variation > 0 ? pressurePercent / 100 : base.variation;
  return { ...base, widthMm: widthMicrometers / 1000, variation };
}

/** 螢光筆畫在其他筆跡下面，以相乘混色疊在紙上，字才不會變淡。 */
export const isHighlighter = ({ penName }) => penName === 'highlighter' || penName === HIGHLIGHTER_PEN.penName;

/** 分成兩層，各自維持原本的前後順序。 */
export function splitLayers(strokes) {
  return strokes.some(isHighlighter)
    ? { highlights: strokes.filter(isHighlighter), pens: strokes.filter((s) => !isHighlighter(s)) }
    : { highlights: [], pens: strokes };
}

/** 畫面上的顏色，包含不透明度。 */
export function shownColor({ penName, color }) {
  if (penName === 'highlighter') return (color & 0xffffff) | (FIXED_HIGHLIGHTER_ALPHA << 24);
  // 至少要看得出一點，損毀的顏色也不可讓整筆無法顯示。
  return penName === HIGHLIGHTER_PEN.penName && color >>> 24 === 0 ? color | (1 << 24) : color;
}

/** 有號 32 位元 ARGB 轉成 CSS 顏色。 */
export function cssColor(argb) {
  const v = argb >>> 0;
  return `rgba(${(v >>> 16) & 255}, ${(v >>> 8) & 255}, ${v & 255}, ${(v >>> 24) / 255})`;
}
