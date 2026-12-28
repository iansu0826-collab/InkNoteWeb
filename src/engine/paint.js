// 畫出筆跡與底紋。畫面與縮圖共用，不可另寫一份。
import { A4, paperOf } from '../core/paper.js';
import { cssColor, shownColor, splitLayers } from '../core/pens.js';
import { paintBackground, paintObjects } from './images.js';
import { decodeErasures } from '../format/erasures.js';
import {
  DOT_COLOR, DOT_DIAMETER, LINE_COLOR, LINE_WIDTH, MIN_DOT_PIXELS, MIN_LINE_PIXELS, pagePattern, visibleMarks,
} from './pattern.js';

/** 把輪廓加進 ctx 或 Path2D，用 nonzero 填色。 */
export function traceOutlines(path, outlines) {
  for (const o of outlines) {
    if (!o.length) continue;
    path.moveTo(o[0], o[1]);
    for (let i = 2; i < o.length; i += 2) path.lineTo(o[i], o[i + 1]);
    path.closePath();
  }
}

/** 輪廓的外框，沒有形狀時為 null。 */
export function outlineBounds(outlines) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const o of outlines) {
    for (let i = 0; i < o.length; i += 2) {
      if (o[i] < left) left = o[i];
      if (o[i] > right) right = o[i];
      if (o[i + 1] < top) top = o[i + 1];
      if (o[i + 1] > bottom) bottom = o[i + 1];
    }
  }
  return left <= right ? { left, top, right, bottom } : null;
}

function fill(ctx, outlines, color) {
  ctx.fillStyle = cssColor(color);
  ctx.beginPath();
  traceOutlines(ctx, outlines);
  ctx.fill();
}

/** 形狀是圓頭的粗線。已存檔的擦除靠它重畫，不可修改。 */
function clearPath(ctx, { diameter, points }) {
  const [first] = points;
  ctx.beginPath();
  if (points.every((p) => p.x === first.x && p.y === first.y)) {
    // 長度為 0 的線，各瀏覽器不一定畫得出圓點。
    ctx.arc(first.x, first.y, diameter / 2, 0, 2 * Math.PI);
    ctx.fill();
    return;
  }
  ctx.moveTo(first.x, first.y);
  for (const p of points.slice(1)) ctx.lineTo(p.x, p.y);
  ctx.lineWidth = diameter;
  ctx.stroke();
}

let layer = null; // 重複使用，iPad 的畫布記憶體有限

/** 在獨立圖層擦除，才不會連底下的其他筆跡一起擦掉。 */
function fillErased(ctx, outlines, color, paths) {
  const box = outlineBounds(outlines);
  if (!box) return;
  const m = ctx.getTransform();
  const corners = [[box.left, box.top], [box.right, box.top], [box.left, box.bottom], [box.right, box.bottom]];
  const xs = corners.map(([x, y]) => m.a * x + m.c * y + m.e), ys = corners.map(([x, y]) => m.b * x + m.d * y + m.f);
  // 邊緣平滑化會超出形狀不到 1 像素。對齊整數像素，貼回去才不會模糊。
  const left = Math.max(0, Math.floor(Math.min(...xs)) - 2), top = Math.max(0, Math.floor(Math.min(...ys)) - 2);
  const width = Math.min(ctx.canvas.width, Math.ceil(Math.max(...xs)) + 2) - left;
  const height = Math.min(ctx.canvas.height, Math.ceil(Math.max(...ys)) + 2) - top;
  if (width <= 0 || height <= 0) return;

  layer ??= new OffscreenCanvas(1, 1);
  layer.width = width; layer.height = height; // 同時清空內容與狀態
  const own = layer.getContext('2d');
  own.setTransform(m.a, m.b, m.c, m.d, m.e - left, m.f - top);
  fill(own, outlines, color);
  own.globalCompositeOperation = 'destination-out';
  own.fillStyle = own.strokeStyle = '#000';
  own.lineCap = own.lineJoin = 'round';
  for (const path of paths) clearPath(own, path);

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(layer, left, top);
  ctx.restore();
  layer.width = layer.height = 1;
}

/** 只有一點點超過一塊圖塊的大小就不留著，iPad 的畫布記憶體有限。 */
const MAX_KEPT_LAYER_PIXELS = 1_000_000;
let highlightLayer = null; // 重複使用，與 layer 分開，因為裡面可能還要擦除

/** 螢光筆先彼此混色，再整層以相乘貼上，黑字才不會變淡。背景透明時就是原本的顏色。 */
function paintHighlights(ctx, strokes, engine, omitted) {
  const { width, height } = ctx.canvas, m = ctx.getTransform();
  highlightLayer ??= new OffscreenCanvas(1, 1);
  highlightLayer.width = width; highlightLayer.height = height; // 同時清空內容與狀態
  const own = highlightLayer.getContext('2d');
  own.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
  paintLayer(own, strokes, engine, omitted);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'multiply';
  ctx.drawImage(highlightLayer, 0, 0);
  ctx.restore();
  if (width * height > MAX_KEPT_LAYER_PIXELS) highlightLayer.width = highlightLayer.height = 1;
}

/** 畫出筆跡，螢光筆在最下面，ctx 已設成頁面單位。回傳畫不出來的筆跡，要讓使用者知道，不可默默略過。 */
export function paintStrokes(ctx, strokes, engine) {
  const omitted = [], { highlights, pens } = splitLayers(strokes);
  if (highlights.length) paintHighlights(ctx, highlights, engine, omitted);
  paintLayer(ctx, pens, engine, omitted);
  return omitted;
}

function paintLayer(ctx, strokes, engine, omitted) {
  ctx.save();
  for (const stroke of strokes) {
    const outlines = engine.outlines(stroke);
    if (!outlines) { omitted.push(stroke); continue; }
    const paths = stroke.erasures ? decodeErasures(stroke.erasures).paths : [];
    if (paths.length) fillErased(ctx, outlines, shownColor(stroke), paths);
    else fill(ctx, outlines, shownColor(stroke));
  }
  ctx.restore();
}

/** 畫一張紙的底紋，不含紙張。scale 是一個頁面單位等於幾個實際像素，用來決定最小粗細。只畫 ctx 看得見的部分。 */
export function paintPattern(ctx, style, scale, paper = A4) {
  const pattern = pagePattern(style, paper.width, paper.height);
  if (!pattern.xs.length) return;
  const isDots = style === 'dots';
  const thickness = isDots ? Math.max(DOT_DIAMETER, MIN_DOT_PIXELS / scale) : Math.max(LINE_WIDTH, MIN_LINE_PIXELS / scale);
  const { a, d, e, f } = ctx.getTransform();
  const marks = visibleMarks(pattern, ctx.canvas.width / a, ctx.canvas.height / d, 1, e / a, f / d, thickness);
  if (!marks.length) return;
  ctx.save();
  ctx.translate(-e / a, -f / d);
  ctx.beginPath();
  if (isDots) {
    for (let i = 0; i < marks.length; i += 2) {
      ctx.moveTo(marks[i] + thickness / 2, marks[i + 1]);
      ctx.arc(marks[i], marks[i + 1], thickness / 2, 0, 2 * Math.PI);
    }
    ctx.fillStyle = DOT_COLOR;
    ctx.fill();
  } else {
    for (let i = 0; i < marks.length; i += 4) {
      ctx.moveTo(marks[i], marks[i + 1]);
      ctx.lineTo(marks[i + 2], marks[i + 3]);
    }
    ctx.strokeStyle = LINE_COLOR;
    ctx.lineWidth = thickness;
    ctx.lineCap = 'square';
    ctx.stroke();
  }
  ctx.restore();
}

/** 畫一頁的底圖 PDF、底紋、圖片與筆跡，不含紙張。超出紙張的不會出現。imageOf 見 paintObjects。回傳值與 paintStrokes 相同。 */
export function paintPage(ctx, page, strokes, engine, scale, objects = [], imageOf = null) {
  const paper = paperOf(page);
  if (page.pdf) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, paper.width, paper.height);
    ctx.clip();
    paintBackground(ctx, page, imageOf);
    ctx.restore();
  }
  paintPattern(ctx, page.style, scale, paper);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, paper.width, paper.height);
  ctx.clip();
  paintObjects(ctx, objects, imageOf);
  const omitted = paintStrokes(ctx, strokes, engine);
  ctx.restore();
  return omitted;
}
