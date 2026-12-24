// 把工整圖形的折線變成可以存檔的輸入點（ShapeInputs.kt）。要存檔，所以每一步都用單精度。

/** 輸入點的間隔，1 毫米。 */
const SHAPE_POINT_SPACING = 10;

const MILLIS_PER_POINT = 5;

/** 一個頁面單位（0.1 毫米）等於幾公分。 */
const PAGE_UNIT_CM = Math.fround(0.01);

/** InputToolType.STYLUS。 */
const STYLUS_TOOL_TYPE = 3;

const f = Math.fround;

/**
 * 搭配 SHAPE_PEN 使用。轉角的點都會保留。
 *
 * 筆刷引擎不接受重複的點，所以相鄰的重複點只留一個，時間固定遞增。沒有筆壓與傾斜，粗細才會一致。
 * line 沒有任何點時丟出錯誤。
 */
export function shapeInputs(line) {
  if (line.length === 0) throw new RangeError('圖形沒有任何點');
  const x = [f(line[0].x)];
  const y = [f(line[0].y)];
  for (let k = 1; k < line.length; k++) {
    const fromX = f(line[k - 1].x);
    const fromY = f(line[k - 1].y);
    const toX = f(line[k].x);
    const toY = f(line[k].y);
    const dx = f(toX - fromX);
    const dy = f(toY - fromY);
    const distance = f(Math.sqrt(f(f(dx * dx) + f(dy * dy))));
    const steps = Math.ceil(f(distance / SHAPE_POINT_SPACING));
    for (let i = 1; i < steps; i++) {
      const t = f(i / steps);
      x.push(f(fromX + f(dx * t)));
      y.push(f(fromY + f(dy * t)));
    }
    // 最後一點直接使用終點，封閉圖形的起點與終點才會完全相同。
    if (steps > 0) {
      x.push(toX);
      y.push(toY);
    }
  }
  return {
    toolType: STYLUS_TOOL_TYPE,
    noiseSeed: 0,
    strokeUnitLengthCm: PAGE_UNIT_CM,
    x: Float32Array.from(x),
    y: Float32Array.from(y),
    t: Float64Array.from(x, (_, i) => i * MILLIS_PER_POINT),
    pressure: null,
    tilt: null,
    orientation: null,
  };
}
