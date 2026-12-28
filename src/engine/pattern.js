// 底紋的位置與外觀（PagePattern.kt、PagePatternPainter.kt）。單位是頁面單位，畫面與 PDF 共用。
import { mm } from '../core/units.js';

const RULED_SPACING = mm(8);
const GRID_SPACING = mm(5);
/** 三星的一個單位是幾個頁面單位。 */
const SAMSUNG_UNIT = 2100 / 1600;
// 三星底紋的位置，單位是三星的單位，由 Samsung Notes 匯出的 PDF 量得。已存檔的頁面依賴這些數值，不可修改。
const SAMSUNG_LINE_SPACING = 72;
const SAMSUNG_FIRST_LINE = 44.87;
const SAMSUNG_COLUMN_SPACING = 73;
const SAMSUNG_FIRST_COLUMN = 1;
/** 與紙張邊緣的最小距離。剩餘的空間平均分給兩側。 */
const MIN_MARGIN = mm(5);

export const LINE_WIDTH = mm(0.15);
export const DOT_DIAMETER = mm(0.4);
/** 縮小時的最小像素，再細就會時有時無。 */
export const MIN_LINE_PIXELS = 1;
export const MIN_DOT_PIXELS = 2;
export const LINE_COLOR = '#d6d6d6';
/** 點的面積小，用同樣的灰會幾乎看不見。 */
export const DOT_COLOR = '#b8b8b8';

function centred(length, spacing) {
  const gaps = Math.floor((length - 2 * MIN_MARGIN) / spacing);
  const first = (length - gaps * spacing) / 2;
  return Array.from({ length: Math.max(0, gaps + 1) }, (_, i) => first + i * spacing);
}

function positionsFrom(first, spacing, length) {
  const positions = [];
  for (let at = first * SAMSUNG_UNIT; at <= length - MIN_MARGIN; at = (first + positions.length * spacing) * SAMSUNG_UNIT) positions.push(at);
  return positions;
}

/** 橫線從紙張的左緣畫到右緣，直線從第一條橫線畫到紙張的下緣。 */
function samsungPattern(style, width, height) {
  // 線的兩端會多出半個線寬，先縮進去才不會畫到紙張外面。
  const inset = LINE_WIDTH / 2;
  const ys = positionsFrom(SAMSUNG_FIRST_LINE, SAMSUNG_LINE_SPACING, height);
  const xs = style === 'samsung-grid' ? positionsFrom(SAMSUNG_FIRST_COLUMN, SAMSUNG_COLUMN_SPACING, width) : [inset, width - inset];
  return { style, xs, ys, left: inset, right: width - inset, bottom: height - inset };
}

/**
 * 不認得的樣式當成空白。橫線的 xs 只有左右兩個端點。
 * left、right、bottom 是線的盡頭，沒有時就是第一條與最後一條線。
 */
export function pagePattern(style, width, height) {
  switch (style) {
    case 'samsung-ruled':
    case 'samsung-grid': return samsungPattern(style, width, height);
    case 'ruled': return { style, xs: [MIN_MARGIN, width - MIN_MARGIN], ys: centred(height, RULED_SPACING) };
    case 'grid':
    case 'dots': return { style, xs: centred(width, GRID_SPACING), ys: centred(height, GRID_SPACING) };
    default: return { style: 'blank', xs: [], ys: [] };
  }
}

/**
 * 看得見的部分，座標＝頁面座標 × scale ＋ 位移。點是 [x, y, …]，線是 [x1, y1, x2, y2, …]。
 * overdraw 是超出畫面多少以內仍要畫，至少要有線寬或點的一半。
 */
export function visibleMarks({ style, xs, ys, left: from = xs[0], right: to = xs.at(-1), bottom: end = ys.at(-1) }, viewWidth, viewHeight, scale = 1, offsetX = 0, offsetY = 0, overdraw = 0) {
  if (!xs.length || !ys.length) return [];
  const min = 0 - overdraw, maxX = viewWidth + overdraw, maxY = viewHeight + overdraw;
  const allX = xs.map((x) => x * scale + offsetX), allY = ys.map((y) => y * scale + offsetY);
  const seenX = allX.filter((x) => x >= min && x <= maxX);
  const seenY = allY.filter((y) => y >= min && y <= maxY);
  if (style === 'dots') return seenY.flatMap((y) => seenX.flatMap((x) => [x, y]));

  const left = Math.max(from * scale + offsetX, min), right = Math.min(to * scale + offsetX, maxX);
  const top = Math.max(allY[0], min), bottom = Math.min(end * scale + offsetY, maxY);
  const marks = left < right ? seenY.flatMap((y) => [left, y, right, y]) : [];
  if (style.endsWith('grid') && top < bottom) for (const x of seenX) marks.push(x, top, x, bottom);
  return marks;
}
