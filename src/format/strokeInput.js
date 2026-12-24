// 一筆原始輸入點的二進位格式，與三星版的 StrokeInputCodec 相同。已存檔的資料依賴它，不可修改，只能新增版本。
//
// big endian：版本 1、欄位旗標 1、輸入工具 1、亂數種子 4、[單位長度 4]、點數 4 位元組，
// 接著依序是所有點的 x、y、時間（8 位元組整數）、[筆壓]、[傾斜]、[方向]，其餘都是 4 位元組浮點數。

const VERSION = 1;
const HAS_PRESSURE = 1;
const HAS_TILT = 2;
const HAS_ORIENTATION = 4;
const HAS_UNIT_LENGTH = 8;
const KNOWN_FLAGS = 15;

const headerBytes = (flags) => 11 + (flags & HAS_UNIT_LENGTH ? 4 : 0);

function bytesPerPoint(flags) {
  let bytes = 16;
  for (const flag of [HAS_PRESSURE, HAS_TILT, HAS_ORIENTATION]) if (flags & flag) bytes += 4;
  return bytes;
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

export function encodeInputs(raw) {
  const size = raw.x.length;
  check(size > 0, '筆跡沒有輸入點');
  const { pressure, tilt, orientation, strokeUnitLengthCm: unitLength } = raw;
  const columns = [raw.x, raw.y, pressure, tilt, orientation].filter((it) => it != null);
  check(columns.every((it) => it instanceof Float32Array), '輸入點欄位的型別不正確');
  check(raw.t.length === size && columns.every((it) => it.length === size), '輸入點欄位長度不一致');

  const flags =
    (pressure != null ? HAS_PRESSURE : 0) |
    (tilt != null ? HAS_TILT : 0) |
    (orientation != null ? HAS_ORIENTATION : 0) |
    (unitLength != null ? HAS_UNIT_LENGTH : 0);
  const bytes = new Uint8Array(headerBytes(flags) + size * bytesPerPoint(flags));
  const view = new DataView(bytes.buffer);
  view.setUint8(0, VERSION);
  view.setUint8(1, flags);
  view.setInt8(2, raw.toolType);
  view.setInt32(3, raw.noiseSeed);
  let at = 7;
  if (unitLength != null) {
    view.setFloat32(at, unitLength);
    at += 4;
  }
  view.setInt32(at, size);
  at += 4;
  // 當成整數搬移，每個位元才會完全相同。
  const putFloats = (values) => {
    const bits = new Uint32Array(values.buffer, values.byteOffset, size);
    for (let i = 0; i < size; i++, at += 4) view.setUint32(at, bits[i]);
  };
  putFloats(raw.x);
  putFloats(raw.y);
  for (let i = 0; i < size; i++, at += 8) {
    check(Number.isSafeInteger(raw.t[i]), '輸入點的時間不是整數');
    view.setBigInt64(at, BigInt(raw.t[i]));
  }
  for (const column of columns.slice(2)) putFloats(column);
  return bytes;
}

/** 資料損毀，或由更新的版本寫入時丟出錯誤。 */
export function decodeInputs(bytes) {
  check(bytes.length >= 2, '筆跡資料不完整');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  check(view.getUint8(0) === VERSION, `不支援的筆跡格式版本：${view.getUint8(0)}`);
  const flags = view.getUint8(1);
  check((flags & ~KNOWN_FLAGS) === 0, `不支援的筆跡欄位：${flags}`);
  check(bytes.length >= headerBytes(flags), '筆跡資料不完整');

  const toolType = view.getInt8(2);
  const noiseSeed = view.getInt32(3);
  let at = 7;
  let strokeUnitLengthCm = null;
  if (flags & HAS_UNIT_LENGTH) {
    strokeUnitLengthCm = view.getFloat32(at);
    at += 4;
  }
  const size = view.getInt32(at);
  at += 4;
  // 配置陣列前先確認長度完全吻合。
  check(size > 0 && bytes.length - at === size * bytesPerPoint(flags), '筆跡資料長度不符');

  const floats = () => {
    const bits = new Uint32Array(size);
    for (let i = 0; i < size; i++, at += 4) bits[i] = view.getUint32(at);
    return new Float32Array(bits.buffer);
  };
  const x = floats();
  const y = floats();
  const t = new Float64Array(size);
  for (let i = 0; i < size; i++, at += 8) {
    t[i] = Number(view.getBigInt64(at));
    check(Number.isSafeInteger(t[i]), '輸入點的時間不正確');
  }
  return {
    toolType,
    noiseSeed,
    strokeUnitLengthCm,
    x,
    y,
    t,
    pressure: flags & HAS_PRESSURE ? floats() : null,
    tilt: flags & HAS_TILT ? floats() : null,
    orientation: flags & HAS_ORIENTATION ? floats() : null,
  };
}
