// Goodnotes 檔案的底層格式：Protobuf、Apple LZ4 與 tpl。不認得或不完整時一律丟出錯誤，不猜。

function check(ok, message) { if (!ok) throw new Error(message); }

function varint(bytes, at) {
  let value = 0n;
  for (let shift = 0n; shift < 70n; shift += 7n) {
    check(at < bytes.length, '數字不完整');
    const b = bytes[at++];
    value |= BigInt(b & 127) << shift;
    if (b < 128) return [value <= 0x1fffffffffffffn ? Number(value) : value, at];
  }
  throw new Error('數字太長');
}

const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.length);

/** 欄位編號 → 依序的值。wire 5 與 1 是浮點數，wire 2 是位元組，wire 0 是整數。 */
export function message(bytes) {
  const fields = new Map();
  const view = viewOf(bytes);
  for (let at = 0; at < bytes.length;) {
    let key, value;
    [key, at] = varint(bytes, at);
    key = Number(key);
    const number = Math.floor(key / 8), wire = key % 8;
    check(number > 0, '欄位編號不正確');
    if (wire === 0) [value, at] = varint(bytes, at);
    else {
      let size = wire === 5 ? 4 : 8;
      if (wire === 2) { [size, at] = varint(bytes, at); size = Number(size); }
      else check(wire === 5 || wire === 1, `不認得的欄位型別 ${wire}`);
      check(size <= bytes.length - at, '欄位不完整');
      value = wire === 2 ? bytes.subarray(at, at + size) : wire === 5 ? view.getFloat32(at, true) : view.getFloat64(at, true);
      at += size;
    }
    if (!fields.has(number)) fields.set(number, []);
    fields.get(number).push(value);
  }
  return {
    fields,
    has: (n) => fields.has(n),
    get: (n) => fields.get(n)?.at(-1),
    all: (n) => fields.get(n) ?? [],
    text: (n) => (fields.get(n)?.at(-1) instanceof Uint8Array ? new TextDecoder().decode(fields.get(n).at(-1)) : null),
    /** 沒有這個欄位時為 null。 */
    sub: (n) => (fields.get(n)?.at(-1) instanceof Uint8Array ? message(fields.get(n).at(-1)) : null),
  };
}

/** 一連串的「長度＋Protobuf」。 */
export function records(bytes) {
  const all = [];
  for (let at = 0; at < bytes.length;) {
    let size;
    [size, at] = varint(bytes, at);
    check(size <= bytes.length - at, '紀錄不完整');
    all.push(message(bytes.subarray(at, at + size)));
    at += size;
  }
  return all;
}

const magicAt = (bytes, at) => String.fromCharCode(...bytes.subarray(at, at + 4));

/** 解開 bv41 … bv4$。limit 避免損毀的檔案用光記憶體。 */
export function unpack(bytes, limit = 64 * 1024 * 1024) {
  const view = viewOf(bytes);
  const blocks = [];
  let total = 0, at = 0;
  for (;;) {
    check(at + 4 <= bytes.length, '壓縮資料沒有結尾');
    const magic = magicAt(bytes, at);
    if (magic === 'bv4$') { check(at + 4 === bytes.length, '壓縮資料後面有多餘的內容'); break; }
    check(magic === 'bv41' || magic === 'bv4-', '不認得的壓縮資料');
    check(at + 8 <= bytes.length, '壓縮資料不完整');
    const size = view.getUint32(at + 4, true);
    check(size <= limit - total, '解開後太大');
    const start = at + (magic === 'bv41' ? 12 : 8);
    const packed = magic === 'bv41' ? view.getUint32(at + 8, true) : size;
    check(packed <= bytes.length - start, '壓縮資料不完整');
    blocks.push({ start, packed, size, raw: magic === 'bv4-' });
    total += size;
    at = start + packed;
  }
  const out = new Uint8Array(total);
  let to = 0;
  for (const { start, packed, size, raw } of blocks) {
    if (raw) { out.set(bytes.subarray(start, start + size), to); to += size; continue; }
    const end = start + packed, stop = to + size;
    let from = start;
    const length = (n) => {
      if (n < 15) return n;
      for (;;) { check(from < end, '壓縮資料不完整'); const b = bytes[from++]; n += b; if (b < 255) return n; }
    };
    while (from < end) {
      const token = bytes[from++], literal = length(token >> 4);
      check(literal <= end - from && literal <= stop - to, '壓縮資料不正確');
      out.set(bytes.subarray(from, from + literal), to);
      from += literal; to += literal;
      if (from === end) break;
      check(from + 2 <= end, '壓縮資料不完整');
      const back = view.getUint16(from, true);
      from += 2;
      const copy = length(token & 15) + 4;
      check(back > 0 && back <= to && copy <= stop - to, '壓縮資料不正確');
      for (let i = 0; i < copy; i++, to++) out[to] = out[to - back];
    }
    check(to === stop, '解開後的長度不符');
  }
  return out;
}

/** tpl 的內容。v 是 16 位元整數，u 讀成浮點數，f 是 8 位元組，A() 是陣列，S() 是固定的一組。必須剛好讀完。 */
export function readTpl(bytes) {
  check(bytes.length > 9 && magicAt(bytes, 0) === 'tpl\0', '不是 tpl');
  const view = viewOf(bytes);
  check(view.getUint32(4, true) === bytes.length, 'tpl 的長度不符');
  const stop = bytes.indexOf(0, 8);
  check(stop > 0, 'tpl 沒有格式');
  const format = new TextDecoder().decode(bytes.subarray(8, stop));
  let i = 0;
  const parse = () => {
    const items = [];
    while (i < format.length && format[i] !== ')') {
      const c = format[i++];
      if (c === 'A' || c === 'S') {
        check(format[i++] === '(', 'tpl 的格式不正確');
        items.push({ c, items: parse() });
        check(format[i++] === ')', 'tpl 的格式不正確');
      } else { check('vuf'.includes(c), `不認得的 tpl 型別 ${c}`); items.push({ c }); }
    }
    return items;
  };
  const shape = parse();
  check(i === format.length, 'tpl 的格式不正確');
  let at = stop + 1;
  const need = (n) => { check(n <= bytes.length - at, 'tpl 不完整'); at += n; return at - n; };
  const smallest = (items) => items.reduce((n, it) => n + (it.c === 'v' ? 2 : it.c === 'f' ? 8 : it.c === 'S' ? smallest(it.items) : 4), 0);
  const read = (it) => {
    if (it.c === 'v') return view.getUint16(need(2), true);
    if (it.c === 'u') return view.getFloat32(need(4), true);
    if (it.c === 'f') return view.getFloat64(need(8), true);
    if (it.c === 'S') return it.items.map(read);
    const count = view.getUint32(need(4), true);
    check(count * smallest(it.items) <= bytes.length - at, 'tpl 的數量不正確');
    return Array.from({ length: count }, () => (it.items.length === 1 ? read(it.items[0]) : it.items.map(read)));
  };
  const values = shape.map(read);
  check(at === bytes.length, 'tpl 有多餘的內容');
  return { format, values };
}
