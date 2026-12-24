// 一筆筆跡擦過的地方，與三星版的 ErasureCodec 相同。已存檔的資料依賴它，不可修改，只能新增版本。
//
// big endian：版本 1、路徑數 4 位元組，每段路徑是直徑 4、點數 4，以及每個點的 x、y 各 4 位元組。
// 第 2 版在後面加上區間數 4 位元組，以及每個區間的起點、終點各 4 位元組。沒有區間時仍寫成第 1 版。

const PATHS_ONLY = 1;
const WITH_RANGES = 2;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

/** 寫入與讀取的條件相同，寫得出來就讀得回來。 */
function validate({ paths, ranges }) {
  for (const { diameter, points } of paths) {
    check(diameter > 0 && Number.isFinite(diameter), `擦除範圍不正確：${diameter}`);
    check(points.length > 0, '擦除路徑沒有點');
  }
  let last = 0;
  for (const { start, end } of ranges) {
    check(start >= 0 && end >= start && Number.isFinite(end), `擦除範圍不正確：${start} 到 ${end}`);
    check(start >= last, '擦除範圍沒有依序排列');
    last = end;
  }
}

export function encodeErasures({ paths = [], ranges = [] }) {
  const f = Math.fround;
  validate({
    paths: paths.map((it) => ({ diameter: f(it.diameter), points: it.points })),
    ranges: ranges.map((it) => ({ start: f(it.start), end: f(it.end) })),
  });
  const pathBytes = paths.reduce((sum, it) => sum + 8 + it.points.length * 8, 0);
  const bytes = new Uint8Array(5 + pathBytes + (ranges.length ? 4 + ranges.length * 8 : 0));
  const view = new DataView(bytes.buffer);
  let at = 1;
  const putInt = (value) => (view.setInt32(at, value), (at += 4));
  const putFloat = (value) => (view.setFloat32(at, value), (at += 4));
  view.setUint8(0, ranges.length ? WITH_RANGES : PATHS_ONLY);
  putInt(paths.length);
  for (const { diameter, points } of paths) {
    putFloat(diameter);
    putInt(points.length);
    for (const { x, y } of points) putFloat(x), putFloat(y);
  }
  if (ranges.length) {
    putInt(ranges.length);
    for (const { start, end } of ranges) putFloat(start), putFloat(end);
  }
  return bytes;
}

/** 資料損毀，或由更新的版本寫入時丟出錯誤。 */
export function decodeErasures(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let at = 1;
  const remaining = () => bytes.length - at;
  const int = () => (at += 4, view.getInt32(at - 4));
  const float = () => (at += 4, view.getFloat32(at - 4));
  // 先確認長度，損毀的數量才不會造成過大的配置。
  const count = (min, itemBytes) => {
    check(remaining() >= 4, '擦除資料不完整');
    const value = int();
    check(value >= min && value <= Math.floor(remaining() / itemBytes), '擦除資料長度不符');
    return value;
  };

  check(bytes.length >= 5, '擦除資料不完整');
  const version = view.getUint8(0);
  check(version === PATHS_ONLY || version === WITH_RANGES, `不支援的擦除格式版本：${version}`);
  const paths = Array.from({ length: count(0, 8) }, () => {
    check(remaining() >= 8, '擦除資料不完整');
    const diameter = float();
    return { diameter, points: Array.from({ length: count(1, 8) }, () => ({ x: float(), y: float() })) };
  });
  const ranges =
    version === WITH_RANGES
      ? Array.from({ length: count(1, 8) }, () => ({ start: float(), end: float() }))
      : [];
  check(remaining() === 0, '擦除資料長度不符');
  validate({ paths, ranges });
  return { paths, ranges };
}
