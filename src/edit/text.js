// 文字框的內容、換行與排版（TextContent.kt、TextFormats.kt、TextLayout.kt）。不碰 DOM，寬度由外部量。
//
// 存檔的是 TextContentCodec 第 1 版的 JSON 字串，發布之後只能新增版本。沒有修改時一律保留原本的字串。
// 讀出來是 { text, align:'left'|'center'|'right', runs:[字數, 大小（0.01 pt）, 1 粗體 + 2 斜體, ARGB][], lines:每一行的結尾[] }，不可變。
// 換行的位置照檔案，只有修改內容或寬度時才重新計算；各裝置的字型不同，重算會讓別人排好的版面跑掉。

export const MAX_TEXT_LENGTH = 10_000;
export const DEFAULT_FORMAT = Object.freeze([1400, 0, -16777216]); // 14 pt、黑色
/** 6 到 144 pt。 */
export const MIN_SIZE = 600, MAX_SIZE = 14_400;
export const BOLD = 1, ITALIC = 2;
/** 0.01 pt 換成頁面單位。 */
export const TEXT_SCALE = 254 / 7200;
/** 三星平板的字型每一行多高，才會落在原本的位置：中日韓文字與其他文字。 */
export const TALL = { ascent: 1.16, descent: 0.288 }, SHORT = { ascent: 0.9277, descent: 0.2441 };
export const IS_TALL = /[\u2e80-\uffef]|[\ud840-\ud8bf]/;
/** 一次放在同一行的最小單位：換行、一個中日韓的字連同後面的標點、其他的字連同後面的空白。 */
const UNITS = /\n|[（《「『【〔〈［｛]*(?:[\ud800-\udbff][\udc00-\udfff]|[\u2e80-\uffef])[，。、；：！？）》」』】〕〉］｝…]*|[^\n\u2e80-\uffef\ud800-\udfff\s]+[^\S\n]*|[^\S\n]+|[^\n]/g;

/** 加減幾點。縮放過的大小可能不是整數，先對齊到整數。 */
export const steppedSize = (size, points) =>
  Math.min(Math.max(((points > 0 ? Math.floor(size / 100) : Math.ceil(size / 100)) + points) * 100, MIN_SIZE), MAX_SIZE);
/** 例如 14 或 17.3。 */
export const formatTextSize = (size) => String(Math.round(size / 10) / 10);

const isInt = Number.isInteger;

/** 損毀或不認得時丟出錯誤。 */
export function decodeText(encoded) {
  const { v, text, align, runs, lines } = JSON.parse(encoded);
  const isValid = v === 1 && typeof text === 'string' && ['left', 'center', 'right'].includes(align)
    && Array.isArray(runs) && runs.every((r) => Array.isArray(r) && r.length >= 4 && r.every(isInt) && r[0] > 0 && r[1] > 0 && r[2] >= 0 && r[2] <= 3)
    && runs.reduce((sum, r) => sum + r[0], 0) === text.length
    && Array.isArray(lines) && lines.length > 0 && lines.every(isInt) && lines.at(-1) === text.length
    // 只有最後一行可以是空的。
    && lines.every((end, i) => { const start = lines[i - 1] ?? 0; return start < end || (i === lines.length - 1 && start === end); });
  if (!isValid) throw new Error('文字的內容不正確');
  return { text, align, runs, lines };
}

export const encodeText = ({ text, align, runs, lines }) => JSON.stringify({ v: 1, text: text.toWellFormed(), align, runs, lines });

/** 相鄰而且格式相同的合在一起。 */
function merged(runs) {
  const result = [];
  for (const run of runs) {
    const last = result.at(-1);
    if (run[0] <= 0) continue;
    if (last && [1, 2, 3].every((i) => last[i] === run[i])) last[0] += run[0];
    else result.push([...run]);
  }
  return result;
}

function sliceRuns(runs, from, to) {
  const result = [];
  let start = 0;
  for (const [length, ...format] of runs) {
    const kept = Math.min(start + length, to) - Math.max(start, from);
    if (kept > 0) result.push([kept, ...format]);
    start += length;
  }
  return result;
}

/** 第 index 個字的格式，沒有字時為 null。 */
export const formatAt = ({ runs }, index) => sliceRuns(runs, index, index + 1)[0]?.slice(1) ?? null;

/** 第 from 到 to 個字的 { size, isBold, isItalic, color }，不一致的那一項是 null。沒有選取時是 format。 */
export function shownFormat({ runs }, from, to, format) {
  const formats = from < to ? sliceRuns(runs, from, to).map((run) => run.slice(1)) : [format];
  const only = (valueOf) => { const values = new Set(formats.map(valueOf)); return values.size === 1 ? [...values][0] : null; };
  return { size: only(([size]) => size), isBold: only(([, style]) => Boolean(style & BOLD)), isItalic: only(([, style]) => Boolean(style & ITALIC)), color: only(([, , color]) => color) };
}

/**
 * 內容改成 next，其他字的格式不變。新的字沿用前一個字，在最前面時沿用後一個，完全沒有字時是 format。
 * 只比較前後的文字，所以輸入法選字途中也不會弄亂。
 */
export function retyped(content, next, format = DEFAULT_FORMAT) {
  const { text, runs } = content;
  if (next === text) return content;
  let start = 0, end = 0;
  const shorter = Math.min(text.length, next.length);
  while (start < shorter && text[start] === next[start]) start++;
  while (end < shorter - start && text.at(-1 - end) === next.at(-1 - end)) end++;
  const added = next.length - start - end, like = formatAt(content, start - 1) ?? formatAt(content, 0) ?? format;
  return { ...content, text: next, runs: merged([...sliceRuns(runs, 0, start), [added, ...like], ...sliceRuns(runs, text.length - end, text.length)]) };
}

/** 改變第 from 到 to 個字的格式。change 收到並回傳 [大小, 樣式, 顏色]。 */
export function reformatted(content, from, to, change) {
  const { runs, text } = content;
  const middle = sliceRuns(runs, from, to).map(([length, ...format]) => [length, ...change(format)]);
  return { ...content, runs: merged([...sliceRuns(runs, 0, from), ...middle, ...sliceRuns(runs, to, text.length)]) };
}

/** 所有的字以相同比例縮放，換行的位置不變。 */
export const scaledText = (encoded, scale) => {
  const content = decodeText(encoded);
  return encodeText({ ...content, runs: merged(content.runs.map(([length, size, ...rest]) => [length, Math.max(1, Math.round(size * scale)), ...rest])) });
};

/** 每個字都留在 6 到 144 pt 的縮放範圍，一定包含 1。 */
export function textScaleLimits(encoded) {
  const sizes = decodeText(encoded).runs.map((r) => r[1]);
  if (!sizes.length) return { min: 1, max: 1 };
  return { min: Math.min(MIN_SIZE / Math.min(...sizes), 1), max: Math.max(MAX_SIZE / Math.max(...sizes), 1) };
}

/** measure(text, size, style) 回傳頁面單位的寬度，size 是 0.01 pt。width 是文字框的寬。 */
export function wrapped(content, width, measure) {
  const { text, runs } = content, lines = [];
  const widthOf = (from, to) => {
    let at = from, sum = 0;
    for (const [length, size, style] of sliceRuns(runs, from, to)) { sum += measure(text.slice(at, at + length), size, style); at += length; }
    return sum;
  };
  let start = 0, used = 0;
  const breakAt = (at) => { lines.push(at); start = at; used = 0; };
  for (const { 0: unit, index } of text.matchAll(UNITS)) {
    const end = index + unit.length;
    if (unit === '\n') { breakAt(end); continue; }
    // 行尾的空白可以超出。
    if (used + widthOf(index, index + unit.trimEnd().length) > width && index > start) breakAt(index);
    const whole = widthOf(index, end);
    if (used + whole <= width || !unit.trim()) { used += whole; continue; }
    // 比一整行還長的字，從中間切開。
    let at = index;
    for (const { length } of unit) {
      const next = widthOf(at, at + length);
      if (used + next > width && at > start && text.slice(at, end).trim()) breakAt(at);
      used += next;
      at += length;
    }
  }
  // 結尾是換行符號時，最後多一個空的行。
  if (start < text.length || !lines.length || text.endsWith('\n')) lines.push(text.length);
  return { ...content, lines };
}

/** 排好的 { width: 最寬的一行, height, lines:{ width, baseline, parts:{ text, x, size, style, argb }[] }[] }，頁面單位，x 從行首算起。 */
export function layOutText(content, measure) {
  const { text, runs, lines } = content, result = [];
  let start = 0, top = 0;
  for (const end of lines) {
    const parts = [];
    let at = start, x = 0, width = 0, ascent = 0, descent = 0;
    const grow = (size, isTall) => {
      const metrics = isTall ? TALL : SHORT;
      ascent = Math.max(ascent, metrics.ascent * size * TEXT_SCALE);
      descent = Math.max(descent, metrics.descent * size * TEXT_SCALE);
    };
    for (const [length, size, style, argb] of sliceRuns(runs, start, end)) {
      const part = text.slice(at, at + length).replace('\n', '');
      at += length;
      grow(size, IS_TALL.test(part));
      const trimmed = part.trimEnd();
      // 行尾的空白不算，靠右與置中才會對齊看得到的字。
      if (trimmed) width = x + measure(trimmed, size, style);
      parts.push({ text: part, x, size, style, argb });
      x += measure(part, size, style);
    }
    // 最後的空行和前一個字一樣高。
    if (start === end) grow((formatAt(content, start - 1) ?? DEFAULT_FORMAT)[0], false);
    result.push({ width, baseline: top + ascent, parts });
    top += ascent + descent;
    start = end;
  }
  return { width: Math.max(...result.map((l) => l.width)), height: Math.ceil(top), lines: result };
}
