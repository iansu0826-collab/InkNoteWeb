// 擷取筆跡的一段。移植自 StrokeSlice.kt，結果必須逐位元相同：已存檔的擦除區間靠它重畫，算法不可修改。
// Kotlin 的 Float 運算每一步都捨入成單精度，所以每一步都要用 f。
const f = Math.fround;
const FULL_TURN = f(2 * Math.PI);
const HALF_TURN = FULL_TURN / 2;
const TURN_AND_HALF = f(1.5 * FULL_TURN);

/**
 * 擷取第 start 點到第 end 點，可以落在兩點之間，那一點的數值由前後兩點內插。時間重新從 0 開始。
 * 結果保證時間不倒退，也沒有位置與時間都相同的相鄰兩點。
 */
export function sliceRaw(raw, start, end) {
  start = f(start);
  end = f(end);
  const { x, y, t } = raw;
  const last = x.length - 1;
  if (!(start >= 0 && end >= start && end <= last)) throw new RangeError(`擷取範圍不正確：${start} 到 ${end}`);
  const firstWhole = Math.ceil(start);
  const lastWhole = Math.floor(end);
  const at = [];
  const time = [];

  const add = (position, millis) => {
    const n = at.length - 1;
    const isRepeated = n >= 0 && time[n] === millis &&
      lerpAt(x, at[n]) === lerpAt(x, position) && lerpAt(y, at[n]) === lerpAt(y, position);
    if (isRepeated) return;
    at.push(position);
    time.push(millis);
  };

  // 盡量與前後兩點相差 1 毫秒以上，速度才不會變成無限大。
  if (start < firstWhole) {
    add(start, Math.min(timeAt(t, start), Math.max(t[firstWhole] - 1, t[firstWhole - 1])));
  }
  for (let i = firstWhole; i <= lastWhole; i++) add(i, t[i]);
  if (end > lastWhole && end > start) {
    const previous = time.length > 0 ? time[time.length - 1] : t[lastWhole];
    add(end, Math.min(Math.max(timeAt(t, end), previous + 1), t[lastWhole + 1]));
  }

  const pick = (values, read) => values && Float32Array.from(at, (position) => read(values, position));
  return {
    toolType: raw.toolType,
    noiseSeed: raw.noiseSeed,
    strokeUnitLengthCm: raw.strokeUnitLengthCm,
    x: pick(x, lerpAt),
    y: pick(y, lerpAt),
    t: Float64Array.from(time, (millis) => millis - time[0]),
    pressure: pick(raw.pressure, lerpAt),
    tilt: pick(raw.tilt, lerpAt),
    orientation: pick(raw.orientation, lerpAngle),
  };
}

function timeAt(t, position) {
  const i = Math.floor(position);
  if (i === t.length - 1) return t[i];
  // Math.round 與 roundToLong 相同，剛好一半時都往正的方向。
  return t[i] + Math.round(f(f(t[i + 1] - t[i]) * f(position - i)));
}

/** 第 position 點的數值，不會超出前後兩點的範圍。values 是 Float32Array。 */
export function lerpAt(values, position) {
  position = f(position);
  const i = Math.floor(position);
  const from = values[i];
  if (position === i) return from;
  const to = values[i + 1];
  const value = f(from + f(f(to - from) * f(position - i)));
  const low = Math.min(from, to);
  const high = Math.max(from, to);
  return value < low ? low : value > high ? high : value;
}

/** 走較短的一邊，方向從 359 度轉到 1 度時才不會經過 180 度。 */
function lerpAngle(values, position) {
  const i = Math.floor(position);
  const from = values[i];
  if (position === i) return from;
  const turn = f(mod(f(f(values[i + 1] - from) + TURN_AND_HALF)) - HALF_TURN);
  const angle = mod(f(from + f(turn * f(position - i))));
  // 捨入後可能剛好等於一整圈，只接受小於一整圈的角度。
  return angle >= FULL_TURN ? 0 : angle;
}

/** Kotlin 的 Float.mod(FULL_TURN)：負數的餘數加上一整圈。 */
function mod(value) {
  const rest = value % FULL_TURN;
  return rest < 0 ? f(rest + FULL_TURN) : rest;
}
