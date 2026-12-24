// 筆刷版本。gel-pen 與 gel-pen-shape 的數值與三星版的 PenVersions 相同，不可修改。
// gel-pen-pencil 還在試驗，正式存放筆記前可以調整；開始使用後只能新增版本。
const PENS = new Map([
  ['gel-pen/1', { widthMm: 0.5, variation: 0.1, softness: 0.95, smoothing: 3, taper: 0.6 }],
  ['gel-pen-shape/1', { widthMm: 0.5, variation: 0, softness: 0, smoothing: 0, taper: 1 }],
  ['gel-pen-pencil/1', { widthMm: 0.5, variation: 0.1, softness: 0.95, smoothing: 40, taper: 0.6 }],
]);

export const CURRENT_PEN = Object.freeze({ penName: 'gel-pen-pencil', penVersion: 1 });
export const SHAPE_PEN = Object.freeze({ penName: 'gel-pen-shape', penVersion: 1 });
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

/** 有號 32 位元 ARGB 轉成 CSS 顏色。 */
export function cssColor(argb) {
  const v = argb >>> 0;
  return `rgba(${(v >>> 16) & 255}, ${(v >>> 8) & 255}, ${v & 255}, ${(v >>> 24) / 255})`;
}
