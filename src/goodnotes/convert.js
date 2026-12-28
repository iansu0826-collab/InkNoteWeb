// Goodnotes 的 .goodnotes → InkNote 的筆記。讀完整份並檢查，不認得的內容丟出錯誤或記在 lost，不可默默少掉。
//
// 格式沒有公開說明，依公開的研究自己寫，不可複製 GPL 的 goodparse。檔案是 ZIP：index.events.pb 是頁面的順序、紙張與刪除，
// index.notes.pb 是每一頁的檔名，index.attachments.pb 是底圖 PDF。每一頁是成對的「開頭、內容」。
import { A4, isPaper, samePaper } from '../core/paper.js';
import { FULL_CROP } from '../edit/objects.js';
import { decodeInputs, encodeInputs } from '../format/strokeInput.js';
import { openZip } from '../format/zip.js';
import { shapeInputs } from '../recognize/shapeInputs.js';
import { message, readTpl, records, unpack } from './wire.js';

/** Goodnotes 每吋 132 單位，InkNote 是每單位 0.1 毫米。 */
export const SCALE = 254 / 132;
/** 筆跡沒有時間，固定間隔。間隔要大於筆壓的阻尼，粗細才不會落後。 */
const STEP_MILLIS = 16;
const MAX_VARIATION = 0.5;
/** InkNote 的單位，10 公尺。頁面最大 1 公尺。 */
const MAX_POSITION = 100_000;
const UNIFORM = 'vuA(v)A(S(uu))A(S(uuuu))vA(f)';
const UNIFORM_SHORT = 'vuA(v)A(S(uu))A(S(uuuu))';
const PRESSED = 'vA(v)A(u)A(u)A(v)A(v)A(u)A(u)A(u)A(u)A(v)';
const PRESSED_2 = 'vuA(v)A(u)A(u)A(v)A(v)A(u)A(u)A(u)A(u)A(v)';
const PENCIL = 'vuA(v)A(S(uuuuu))A(S(uuuuuuuuuuu))A(S(uu))A(v)A(S(uu))A(S(uuuu))A(u)';
const LOST = { 8: '文字', 9: '填色', 11: '數學', 12: '文字', 13: '文字', 20: '便利貼', 21: '文字方塊或形狀', 22: '連接線' };
export const PENCIL_NOTE = 'pencil', WIDTH_NOTE = 'width', ORDER_NOTE = 'order';
/** 看過的圖片欄位。其他的可能是旋轉或裁切。 */
const IMAGE_FIELDS = new Set([1, 2, 3, 4, 5, 6, 15, 18]);
/** 看過或公開說明提過的筆跡欄位。其他欄位可能改變外觀，不可忽略。 */
const KNOWN_FIELDS = new Set([1, 2, 3, 4, 5, 6, 7, 9, 14, 15, 20, 21]);

const f = Math.fround;
function check(ok, message) { if (!ok) throw new Error(message); }
const point = (m) => ({ x: (m?.get(1) ?? 0), y: (m?.get(2) ?? 0) });
const nextUuid = (uuid) => {
  const hex = (BigInt(`0x${uuid.replaceAll('-', '')}`) + 1n).toString(16).toUpperCase().padStart(32, '0');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
};

/** 同一個值會寫很多次，版本是 { 1: 次數, 2: 裝置 }，取最新的。 */
class Register {
  #version = [-1, -1];
  value = null;
  set(value, version) {
    const v = [Number(version?.get(1) ?? 0), Number(version?.get(2) ?? 0)];
    if (v[0] > this.#version[0] || (v[0] === this.#version[0] && v[1] > this.#version[1])) { this.#version = v; this.value = value; }
  }
}

function readEvents(bytes) {
  const pages = new Map(), papers = new Map();
  const pageOf = (id) => {
    if (!pages.has(id)) pages.set(id, { paper: new Register(), order: new Register(), gone: new Register(), isCreated: false });
    return pages.get(id);
  };
  for (const event of records(bytes)) {
    const paper = event.sub(2);
    if (paper) papers.set(paper.text(2), { attachment: paper.text(4), pdfPage: Number(paper.get(5) ?? 1) - 1, width: paper.sub(8)?.get(1), height: paper.sub(8)?.get(2) });
    for (const type of [3, 54, 55, 56]) {
      const e = event.sub(type);
      if (!e) continue;
      const page = pageOf(e.text(2)), first = e.sub(3);
      if (type === 54) {
        page.isCreated = true;
        page.order.set(e.sub(4).get(1), e.sub(4).sub(2));
      }
      if (type === 54 || type === 3) page.paper.set(first.text(1), first.sub(2));
      if (type === 55) page.order.set(first.get(1), first.sub(2));
      if (type === 56) page.gone.set(first.get(1), first.sub(2));
    }
  }
  return { pages, papers };
}

const compareBytes = (a, b) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
};

/**
 * 二次曲線切成短線，每一段成為一筆。w 是每一點的半寬。
 *
 * 局部擦除後，沒有斷開的地方也會切成小段，而且接縫存的粗細不準。空隙小於兩端圓頭時本來就會填滿，所以接回同一筆並沿用
 * 前一段的粗細，否則每段都有圓頭與收筆，接縫會鼓起來。
 */
function flatten(segments) {
  const parts = [];
  let last = null;
  for (const s of segments) {
    check([s.end, s.control ?? s.end].every((p) => [p.x, p.y, p.w].every(Number.isFinite)), '筆跡的位置不正確');
    if (!s.control) {
      if (last && Math.hypot(s.end.x - last.x, s.end.y - last.y) <= s.end.w + last.w) last = { ...s.end, w: last.w };
      else { last = s.end; parts.push([]); }
      parts.at(-1).push(last);
      continue;
    }
    check(last, '筆跡沒有起點');
    const length = Math.hypot(s.control.x - last.x, s.control.y - last.y) + Math.hypot(s.end.x - s.control.x, s.end.y - s.control.y);
    const steps = Math.min(64, Math.max(1, Math.ceil(length * SCALE / 5))); // 約 0.5 毫米
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, a = (1 - t) ** 2, b = 2 * t * (1 - t), c = t * t;
      parts.at(-1).push({ x: a * last.x + b * s.control.x + c * s.end.x, y: a * last.y + b * s.control.y + c * s.end.y, w: a * last.w + b * s.control.w + c * s.end.w });
    }
    last = s.end;
  }
  return parts;
}

/**
 * 依指令取出每一段，並確認數量剛好。0 與 1 是粗細固定的起點與曲線，2 與 3 是粗細有變化的，局部擦除後同一筆可能兩種都有。
 * shapes 是「指令 → [用掉幾個數字, 讀法]」。
 */
function segmentsOf(commands, starts, quads, shapes) {
  let m = 0, q = 0;
  const all = commands.map((c) => {
    check(Object.hasOwn(shapes, c), `不認得的筆跡指令 ${c}`);
    const [size, read] = shapes[c];
    const values = c % 2 ? quads.slice(q, q += size) : starts.slice(m, m += size);
    check(values.length === size, '筆跡的點數不符');
    return read(values);
  });
  check(m === starts.length && q === quads.length, '筆跡的點數不符');
  return all;
}

const fixedShapes = (w) => ({
  0: [2, ([x, y]) => ({ end: { x, y, w } })],
  1: [4, ([cx, cy, x, y]) => ({ control: { x: cx, y: cy, w }, end: { x, y, w } })],
});

/** 圓角以外的形狀。 */
function shapeLine(shape) {
  const turn = (center, dx, dy, r) => ({ x: center.x + dx * Math.cos(r) - dy * Math.sin(r), y: center.y + dx * Math.sin(r) + dy * Math.cos(r) });
  if (shape.has(1)) return shape.sub(1).all(1).length ? shape.sub(1).fields.get(1).map((_, i) => point(polygonPoint(shape, i))) : null;
  if (shape.has(2)) {
    const [from, control, to] = [1, 2, 3].map((n) => point(shape.sub(2).sub(n)));
    return Array.from({ length: 49 }, (_, i) => { const t = i / 48, a = (1 - t) ** 2, b = 2 * t * (1 - t), c = t * t; return { x: a * from.x + b * control.x + c * to.x, y: a * from.y + b * control.y + c * to.y }; });
  }
  if (shape.has(4)) {
    const e = shape.sub(4), center = point(e.sub(1)), size = point(e.sub(2)), r = e.get(3) ?? 0;
    return Array.from({ length: 73 }, (_, i) => turn(center, size.x * Math.cos(i * Math.PI / 36), size.y * Math.sin(i * Math.PI / 36), r));
  }
  if (shape.has(3)) {
    const e = shape.sub(3), center = point(e.sub(1)), size = point(e.sub(2)), r = e.get(3) ?? 0;
    return [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([a, b]) => turn(center, a * size.x / 2, b * size.y / 2, r));
  }
  return null;
}
const polygonPoint = (shape, i) => message(shape.sub(1).fields.get(1)[i]);

/** gel-pen 的筆壓反應曲線（0.95, 0, 1, 1）反過來算：想要的比例要多少筆壓。 */
function pressureFor(y) {
  let low = 0, high = 1;
  for (let i = 0; i < 40; i++) { const t = (low + high) / 2; if (3 * t * t - 2 * t ** 3 < y) low = t; else high = t; }
  const t = (low + high) / 2, u = 1 - t;
  return 3 * u * u * t * 0.95 + 3 * u * t * t + t ** 3;
}

const argb = (color, alpha) => ((Math.round(alpha * 255) << 24) | (Math.round((color.get(1) ?? 0) * 255) << 16)
  | (Math.round((color.get(2) ?? 0) * 255) << 8) | Math.round((color.get(3) ?? 0) * 255)) | 0;

function strokesOf(body, lost, notes) {
  const unknown = [...body.fields.keys()].filter((n) => !KNOWN_FIELDS.has(n));
  check(!unknown.length, `筆跡有不認得的欄位 ${unknown}`);
  const { format, values } = readTpl(unpack(body.get(2)));
  const color = body.sub(4), move = point(body.sub(6)), alpha = color.get(4) ?? 0;
  const place = (p) => {
    const at = { x: (p.x + move.x) * SCALE, y: (p.y + move.y) * SCALE };
    // 損壞的檔案可能有極大的座標，補點時會用光記憶體。
    check(Math.abs(at.x) <= MAX_POSITION && Math.abs(at.y) <= MAX_POSITION, '筆跡的位置不正確');
    return at;
  };
  const stroke = (penName, inputs, width, pressurePercent, opacity = 1) => {
    const widthMicrometers = Math.round(width * SCALE * 100);
    check(widthMicrometers > 0 && widthMicrometers <= 100_000, '筆跡的粗細不正確');
    return { penName, penVersion: 1, inputs, createdAt: 0, erasures: null, radians: 0, widthMicrometers, color: argb(color, opacity), pressurePercent };
  };
  const isUniform = format === UNIFORM || format === UNIFORM_SHORT;
  const isHighlighter = isUniform && alpha < 0.95;
  const shape = body.sub(9);
  if (shape?.fields.size) {
    const line = shapeLine(shape);
    if (!line) { add(lost, '不認得的形狀'); return []; }
    return [stroke(isHighlighter ? 'highlighter-opacity' : 'gel-pen-shape', encodeInputs(shapeInputs(line.map(place))), values[1], null, isHighlighter ? alpha : 1)];
  }
  if (isUniform || format === PENCIL) {
    const [, width, commands, starts, quads] = values;
    const shapes = fixedShapes(width / 2);
    if (format === PENCIL) {
      const [start, curve] = [shapes[0][1], shapes[1][1]];
      shapes[0] = [5, start];
      shapes[1] = [11, (s) => curve([s[1], s[2], s[6], s[7]])];
    }
    const parts = flatten(segmentsOf(commands, starts.flat(), quads.flat(), shapes));
    if (format === PENCIL) add(notes, PENCIL_NOTE);
    return parts.map((part) => stroke(isHighlighter ? 'highlighter-opacity' : 'gel-pen-shape', encodeInputs(shapeInputs(part.map(place))), width, null, isHighlighter ? alpha : 1));
  }
  check(format === PRESSED || format === PRESSED_2, `不認得的筆跡格式 ${format}`);
  // 兩種格式的點與粗細排列不同：一種是「點、粗細、點、粗細」，另一種是「點、點、粗細、粗細」。
  const [commands, starts, quads] = format === PRESSED ? values.slice(1) : values.slice(2);
  const at = format === PRESSED ? [0, 1, 2, 3, 4, 5] : [0, 1, 4, 2, 3, 5];
  const pick = (s, k) => ({ x: s[at[k]], y: s[at[k + 1]], w: s[at[k + 2]] });
  const parts = flatten(segmentsOf(commands, starts, quads, {
    ...(format === PRESSED_2 && fixedShapes(values[1] / 2)),
    2: [3, ([x, y, w]) => ({ end: { x, y, w } })],
    3: [6, (s) => ({ control: pick(s, 0), end: pick(s, 3) })],
  }));
  return parts.map((whole) => {
    // 筆刷引擎不接受重複的點。
    const part = whole.filter((p, i) => i === 0 || f(place(p).x) !== f(place(whole[i - 1]).x) || f(place(p).y) !== f(place(whole[i - 1]).y));
    const widths = part.map((p) => p.w), low = Math.min(...widths), high = Math.max(...widths);
    check(low >= 0 && high > 0 && Number.isFinite(high), '筆跡的粗細不正確');
    // 儲存的是半寬。最多只能變化 ±50%，超出時以較粗的一邊為準。
    const variation = Math.min(MAX_VARIATION, Math.ceil(100 * (high - low) / (high + low)) / 100);
    if ((high - low) / (high + low) > MAX_VARIATION) add(notes, WIDTH_NOTE);
    const middle = high / (1 + variation);
    const points = part.map(place);
    const raw = {
      toolType: 3, noiseSeed: 0, strokeUnitLengthCm: Math.fround(0.01),
      x: Float32Array.from(points, (p) => p.x), y: Float32Array.from(points, (p) => p.y),
      t: Float64Array.from(points, (_, i) => i * STEP_MILLIS),
      pressure: Float32Array.from(widths, (w) => (variation ? pressureFor(Math.min(1, Math.max(0, (w / middle - 1 + variation) / (2 * variation)))) : 0.5)),
      tilt: null, orientation: null,
    };
    return stroke('gel-pen', encodeInputs(raw), middle * 2, Math.round(variation * 100));
  });
}

/** 前後順序。負數存成 64 位元的補數。 */
const zOf = (m) => [1, 2, 3].map((n) => Number(BigInt.asIntN(64, BigInt(m?.get(n) ?? 0))));
const byZ = (a, b) => a.z[0] - b.z[0] || a.z[1] - b.z[1] || a.z[2] - b.z[2];

/** 圖片的位置，頁面單位。旋轉、裁切或不認得時為 null。 */
function imagePlace(body) {
  const corner = body.sub(2), middle = body.sub(3);
  if ([...body.fields.keys()].some((n) => !IMAGE_FIELDS.has(n)) || [corner, middle].some((m) => !m || [...m.fields.keys()].some((n) => n > 2))) return null;
  const [from, size, center, size2] = [corner.sub(1), corner.sub(2), middle.sub(1), middle.sub(2)].map(point);
  const isClose = (a, b) => Math.abs(a - b) < 0.5;
  if (!(size.x > 0 && size.y > 0 && isClose(size.x, size2.x) && isClose(size.y, size2.y)
    && isClose(from.x + size.x / 2, center.x) && isClose(from.y + size.y / 2, center.y))) return null;
  const place = { x: center.x * SCALE, y: center.y * SCALE, width: size.x * SCALE, height: size.y * SCALE };
  return Object.values(place).every((v) => Math.abs(v) <= MAX_POSITION) ? place : null;
}

/** 原本在圖片下面、而且碰到圖片的筆跡有幾筆。InkNote 的圖片一律在筆跡下面，這些會變成看得到。 */
const strokesUnder = (image, items) => items.filter((it) => byZ(it, image) < 0).flatMap((it) => it.strokes).filter(({ inputs }) => {
  const { x, y } = decodeInputs(inputs), { object } = image;
  return x.some((_, i) => Math.abs(x[i] - object.x) <= object.width / 2 && Math.abs(y[i] - object.y) <= object.height / 2);
}).length;

const isPdf = (bytes) => bytes.length > 4 && [0x25, 0x50, 0x44, 0x46].every((it, i) => bytes[i] === it);
const add = (counts, what, count = 1) => { counts[what] = (counts[what] ?? 0) + count; };

export class GoodnotesError extends Error {
  code = 'goodnotes';
  name = 'GoodnotesError';
}

/**
 * 讀完並檢查整個檔案，回傳 { parsed, lost, notes }。parsed 與 readArchive 的結果相同，可以直接匯入。
 * lost 是沒有轉換的內容，notes 是看起來會不同的，都是「名稱 → 數量」，必須告訴使用者。
 * 有任何會讓筆跡缺漏或錯位的內容時丟出 GoodnotesError。讀不到檔案本身時原樣丟出，與 readArchive 相同。
 *
 * @param countPages 回傳一份 PDF 有幾頁，讀不出來時丟出錯誤。
 * @param prepareImage 把圖片檔的內容轉成要存的樣子 { mimeType, width, height, bytes }，讀不出來時丟出錯誤。
 */
export async function convertGoodnotes(blob, { name, now = Date.now(), countPages, prepareImage }) {
  try {
    return await convert(blob, { name, now, countPages, prepareImage });
  } catch (e) {
    if (e.name === 'NotReadableError' || e.name === 'NotFoundError') throw e;
    throw new GoodnotesError(e.message, { cause: e });
  }
}

async function convert(blob, { name: title, now, countPages, prepareImage }) {
  const zip = await openZip(blob);
  const read = async (name, isRequired = true) => {
    const i = zip.names.indexOf(name);
    if (i < 0 && !isRequired) return new Uint8Array();
    check(i >= 0, `缺少 ${name}`);
    return zip.read(i, 256 * 1024 * 1024);
  };
  const { pages, papers } = readEvents(await read('index.events.pb'));
  const files = new Map(records(await read('index.attachments.pb', false)).map((m) => [m.text(1), m.text(2)]));
  const noteNames = new Map(records(await read('index.notes.pb')).map((m) => [m.text(1), m.text(2)]));
  const live = [...pages].filter(([, p]) => p.isCreated && !p.gone.value).sort(([, a], [, b]) => compareBytes(a.order.value, b.order.value));
  check(live.length > 0, '沒有頁面');
  const result = [], used = new Set(), lost = {}, notes = {};
  const pdfs = [], pdfOf = new Map(); // 附件 → pdfs 的順序，不能使用時為 null。很多頁通常共用同一份
  const pdfFor = async (attachment) => {
    if (pdfOf.has(attachment)) return pdfOf.get(attachment);
    const file = files.get(attachment), bytes = file ? await read(file) : null;
    let index = null;
    if (bytes && isPdf(bytes)) {
      try {
        const pageCount = await countPages(bytes);
        index = pdfs.push({ name: `${title}.pdf`, pageCount, createdAt: now, bytes }) - 1;
      } catch (error) {
        console.error('底圖讀不出來', error);
      }
    }
    pdfOf.set(attachment, index);
    return index;
  };
  const images = [], imageOf = new Map(); // 附件 → images 的順序，不能使用時為 null
  const imageFor = async (attachment) => {
    if (imageOf.has(attachment)) return imageOf.get(attachment);
    const file = files.get(attachment), bytes = file ? await read(file) : null;
    let index = null;
    if (bytes) {
      try {
        index = images.push({ ...await prepareImage(bytes), createdAt: now }) - 1;
      } catch (error) {
        console.error('圖片讀不出來', error);
      }
    }
    imageOf.set(attachment, index);
    return index;
  };
  for (const [uuid, info] of live) {
    const name = noteNames.get(nextUuid(uuid)) ?? noteNames.get(uuid);
    check(name, '找不到頁面的內容');
    used.add(name);
    const paper = papers.get(info.paper.value);
    check(paper?.width > 0 && paper.height > 0, '找不到頁面的紙張');
    const size = { width: Math.round(paper.width * SCALE), height: Math.round(paper.height * SCALE) };
    check(isPaper(size), `不支援的頁面大小 ${size.width}×${size.height}`);
    const items = [], pictures = [];
    const all = records(await read(name));
    check(all.length % 2 === 0, '頁面的內容不成對');
    for (let i = 0; i < all.length; i += 2) {
      const head = all[i], kinds = [...all[i + 1].fields.keys()];
      check(kinds.length === 1, '頁面的內容不成對');
      const body = all[i + 1].sub(kinds[0]);
      check(head.text(1) === body.text(1) || kinds[0] >= 12, '頁面的內容不成對');
      if (head.get(3)) continue; // 已刪除，但仍留在檔案裡
      if (kinds[0] === 1) {
        const place = imagePlace(body), image = place && await imageFor(body.text(4));
        if (image === null) { add(lost, place ? '讀不出來的圖片' : '旋轉或裁切過的圖片'); continue; }
        const { width, height } = images[image];
        // 比例和檔案不同，代表只顯示一部分。
        if (Math.abs((place.width / place.height) / (width / height) - 1) > 0.02) { add(lost, '旋轉或裁切過的圖片'); continue; }
        pictures.push({ z: zOf(body.sub(5)?.sub(1)), object: { kind: 'image', image, ...place, radians: 0, crop: FULL_CROP, createdAt: now } });
        continue;
      }
      if (kinds[0] !== 7) { add(lost, LOST[kinds[0]] ?? `不認得的內容（${kinds[0]}）`); continue; }
      items.push({ z: zOf(body.sub(7)?.sub(1)), strokes: strokesOf(body, lost, notes) });
    }
    items.sort(byZ);
    pictures.sort(byZ);
    const covered = pictures.reduce((sum, it) => sum + strokesUnder(it, items), 0);
    if (covered) add(notes, ORDER_NOTE, covered);
    const pdf = paper.attachment ? await pdfFor(paper.attachment) : null, hasPage = pdf !== null && paper.pdfPage >= 0 && paper.pdfPage < pdfs[pdf].pageCount;
    if (paper.attachment && !hasPage) add(lost, '頁面底圖');
    result.push({
      style: 'blank', createdAt: now, ...(samePaper(size, A4) ? {} : { paper: size }), ...(hasPage && { pdf: { pdf, pdfPage: paper.pdfPage } }),
      strokes: items.flatMap((it) => it.strokes).map((it) => ({ ...it, createdAt: now })), unsupported: [],
      ...(pictures.length > 0 && { objects: pictures.map(({ object }, order) => ({ ...object, order })) }),
    });
  }
  // 事件沒有提到、也不是已刪除的頁面，不可默默略過。
  const gone = new Set([...pages].filter(([, p]) => p.gone.value).map(([id]) => noteNames.get(nextUuid(id)) ?? noteNames.get(id)));
  check([...noteNames.values()].every((it) => used.has(it) || gone.has(it)), '有頁面不在目錄裡');
  return {
    parsed: { formatVersion: 1, uid: crypto.randomUUID(), name: title, revision: 1, createdAt: now, modifiedAt: now, pages: result, unsupported: [], ...(pdfs.length > 0 && { pdfs }), ...(images.length > 0 && { images }) },
    lost, notes,
  };
}
