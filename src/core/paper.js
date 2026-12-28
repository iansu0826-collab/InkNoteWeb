// 每一頁的紙張大小與上下排列的位置（PageLayout.kt、PageStack.kt）。單位是 0.1 毫米。
import { PAGE_GAP, PAGE_HEIGHT, PAGE_WIDTH } from './units.js';

export const A4 = Object.freeze({ width: PAGE_WIDTH, height: PAGE_HEIGHT });
/** 每一邊 50 到 1000 毫米。 */
export const MIN_SIDE = 500;
export const MAX_SIDE = 10_000;
export const isPaper = (paper) => [paper?.width, paper?.height].every((it) => Number.isInteger(it) && it >= MIN_SIDE && it <= MAX_SIDE);
export const samePaper = (a, b) => a.width === b.width && a.height === b.height;
/** 頁面的紙張。沒有指定時是直向的 A4。 */
export const paperOf = (page) => page?.paper ?? A4;
export const paperRect = ({ width, height }) => ({ left: 0, top: 0, right: width, bottom: height });

/** 紙張大小不同時，內容怎麼放：whole 整頁都看得到、fill 蓋滿、actual 大小不變。一律置中，不會變形。 */
export function placeOn(from, to, fit) {
  const byWidth = to.width / from.width, byHeight = to.height / from.height;
  const scale = fit === 'fill' ? Math.max(byWidth, byHeight) : fit === 'actual' ? 1 : Math.min(byWidth, byHeight);
  return { scale, radians: 0, dx: (to.width - from.width * scale) / 2, dy: (to.height - from.height * scale) / 2 };
}

/** 改用 target { width, height, fit, turns } 輸出時的 { paper, by }。turns 是紙張轉成和頁面相同的方向，by 見 placeOn。 */
export function changedPaper(page, { width, height, fit, turns }) {
  const isTurned = turns && (page.width > page.height) !== (width > height), paper = isTurned ? { width: height, height: width } : { width, height };
  return { paper, by: placeOn(page, paper, fit) };
}

// ---- 底圖 PDF ----
//
// page.pdf { fileId, pdfPage, place?:{ scale, left, top } }：第幾頁由 0 開始；scale 是 PDF 的 1 pt（1/72 吋）等於幾個頁面單位，
// left、top 是左上角。沒有 place 時等比例放到最大並置中。points 是那一頁看到的寬高（已經旋轉），單位是 pt。

/** 底圖實際的位置 { scale, left, top }。 */
export function pdfPlaceOf(page, points) {
  if (page.pdf.place) return page.pdf.place;
  const { scale, dx, dy } = placeOn(points, paperOf(page), 'whole');
  return { scale, left: dx, top: dy };
}

/** 底圖佔用的範圍，頁面單位，可能超出紙張。 */
export function pdfAreaOf(page, points) {
  const { scale, left, top } = pdfPlaceOf(page, points);
  return { left, top, right: left + points.width * scale, bottom: top + points.height * scale };
}

/** 換成 paper 並套用 by（見 placeOn）之後的 page.pdf。與沒有指定時幾乎相同就不記錄。 */
export function movedPdf(page, points, by, paper) {
  const { place: _, ...pdf } = page.pdf, old = pdfPlaceOf(page, points);
  const place = { scale: old.scale * by.scale, left: old.left * by.scale + by.dx, top: old.top * by.scale + by.dy };
  const [a, b] = [pdfAreaOf({ pdf: { place } }, points), pdfAreaOf({ pdf, paper }, points)];
  return Object.keys(a).every((side) => Math.abs(a[side] - b[side]) < SAME_PLACE) ? pdf : { ...pdf, place };
}

/** 位置相差這麼少就視為相同，0.05 毫米。 */
const SAME_PLACE = 0.5;
/** 0.5 毫米。 */
const NEARLY = 5;

/**
 * 與 PDF 的一頁相同大小的紙張。太大或太小時等比例調整。PDF 的寬高常取整數，A4 會變成 209.9 毫米，
 * 與常見的紙張幾乎相同時就用那一種。
 */
export function paperOfPdf(points) {
  const width = (points.width * 254) / 72, height = (points.height * 254) / 72, longest = Math.max(width, height), shortest = Math.min(width, height);
  const scale = longest > MAX_SIDE ? MAX_SIDE / longest : shortest < MIN_SIDE ? MIN_SIDE / shortest : 1;
  const side = (length) => Math.min(Math.max(Math.round(length * scale), MIN_SIDE), MAX_SIDE);
  const exact = { width: side(width), height: side(height) };
  return COMMON.flatMap((it) => [it, { width: it.height, height: it.width }])
    .find((it) => Math.abs(it.width - exact.width) <= NEARLY && Math.abs(it.height - exact.height) <= NEARLY) ?? exact;
}

/** 可以選擇的常見紙張，都是直向。簡報本來就是橫向。 */
export const PAPER_PRESETS = [
  ['A3', 2970, 4200], ['A4', 2100, 2970], ['A5', 1480, 2100], ['A6', 1050, 1480], ['B4 (JIS)', 2570, 3640], ['B5 (JIS)', 1820, 2570],
  ['Letter', 2159, 2794], ['Legal', 2159, 3556], ['簡報 16:9', 3387, 1905], ['簡報 4:3', 2540, 1905],
].map(([label, width, height]) => ({ label, width, height }));

/** A3 到 B5，與三星版的 PaperSize.COMMON 相同。 */
const COMMON = PAPER_PRESETS.slice(0, 6).map(({ width, height }) => ({ width, height }));

/** 例如「A5 橫向」或「200 × 150 毫米」。 */
export function paperName({ width, height }) {
  const preset = PAPER_PRESETS.find((it) => samePaper(it, { width, height }));
  if (preset) return preset.label;
  const turned = PAPER_PRESETS.find((it) => it.width === height && it.height === width);
  return turned ? `${turned.label} ${width > height ? '橫向' : '直向'}` : `${width / 10} × ${height / 10} 毫米`;
}

/** 頁面上下排列，左右置中。不存在的頁面視為 A4，頁面還沒讀取時使用。 */
export class PaperLayout {
  #tops = [0];

  constructor(papers = []) {
    this.papers = papers;
    for (const { height } of papers) this.#tops.push(this.#tops.at(-1) + height + PAGE_GAP);
    /** 最寬與最高的頁面，不一定是同一頁。 */
    this.largest = papers.length ? { width: Math.max(...papers.map((it) => it.width)), height: Math.max(...papers.map((it) => it.height)) } : A4;
  }

  get count() { return this.papers.length; }
  /** 整疊的高度，沒有頁面時是 0。 */
  get height() { return Math.max(0, this.#tops.at(-1) - PAGE_GAP); }

  sizeOf(index) { return this.papers[index] ?? A4; }

  /** 第 index 頁左上角在整疊裡的位置。 */
  originOf(index) {
    const last = this.#tops.length - 1, inside = Math.min(Math.max(index, 0), last);
    return { x: (this.largest.width - this.sizeOf(index).width) / 2, y: this.#tops[inside] + (index - inside) * (A4.height + PAGE_GAP) };
  }
}
