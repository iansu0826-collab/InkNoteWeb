// 量寬度與畫出文字框。畫面、縮圖與 PDF 共用。
import { cssColor } from '../core/pens.js';
import { BOLD, ITALIC, TEXT_SCALE, decodeText, layOutText } from '../edit/text.js';

export const FAMILY = 'Roboto, system-ui, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif';
const fontOf = (pixels, style) => `${style & ITALIC ? 'italic ' : ''}${style & BOLD ? 'bold ' : ''}${pixels}px ${FAMILY}`;
/** 量的時候用固定的大小再換算，任何比例下換行都相同。 */
const MEASURED = 100;
const MAX_KEPT = 200;
let ctx = null;

/** 見 edit/text.js 的 wrapped。 */
export function measureText(text, size, style) {
  ctx ??= new OffscreenCanvas(1, 1).getContext('2d');
  ctx.font = fontOf(MEASURED, style);
  return (ctx.measureText(text).width * size * TEXT_SCALE) / MEASURED;
}

const kept = new Map(); // 存檔的字串 → { align, layout }
function layoutOf(encoded) {
  let found = kept.get(encoded);
  if (!found) {
    const content = decodeText(encoded);
    if (kept.size >= MAX_KEPT) kept.clear();
    kept.set(encoded, found = { align: content.align, layout: layOutText(content, measureText) });
  }
  return found;
}

/** 左上角畫在原點，ctx 是頁面單位。 */
export function paintText(target, { text, width }) {
  const { align, layout } = layoutOf(text);
  target.textAlign = 'left';
  target.textBaseline = 'alphabetic';
  for (const line of layout.lines) {
    // 字型比原本的寬時壓窄一點，不超出文字框。
    const fit = Math.min(1, width / (line.width || 1)), spare = Math.max(0, width - line.width);
    target.save();
    target.translate(align === 'center' ? spare / 2 : align === 'right' ? spare : 0, line.baseline);
    target.scale(fit, 1);
    for (const { text: part, x, size, style, argb } of line.parts) {
      target.font = fontOf(size * TEXT_SCALE, style);
      target.fillStyle = cssColor(argb);
      target.fillText(part, x, 0);
    }
    target.restore();
  }
}
