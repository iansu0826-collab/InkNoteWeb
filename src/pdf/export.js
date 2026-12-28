// 把筆記寫成向量 PDF，每頁用自己的紙張大小。一次只處理一頁，做完就壓縮成 Blob。
//
// onProgress 收到 { finishedPages, pageCount, omittedStrokes }：每頁開始前一次，全部完成後再一次。
// omittedStrokes 是到目前為止沒有放進 PDF 的筆數（不認得筆刷或資料損毀）。
// omittedImages 是讀不出來而沒有放進去的圖片與匯入的 PDF。最後一次任何一個不是 0 時，呼叫端必須告訴使用者。
//
// 取消時丟出 signal.reason（預設是 AbortError）。
import { A4, changedPaper, paperOf, paperRect, pdfAreaOf, samePaper } from '../core/paper.js';
import { UNITS_PER_MM } from '../core/units.js';
import { shownColor, splitLayers } from '../core/pens.js';
import { FULL_CROP } from '../edit/objects.js';
import { decodeErasures } from '../format/erasures.js';
import { imageContent, writeImage, writePdfPart, writeText } from './images.js';
import { DOT_COLOR, DOT_DIAMETER, LINE_COLOR, LINE_WIDTH, pagePattern, visibleMarks } from '../engine/pattern.js';

/** 一個頁面單位等於幾 pt（1/72 吋）。 */
const SCALE = 72 / 25.4 / UNITS_PER_MM;
const CHUNK_LENGTH = 1 << 16;
/** 連續計算這麼久就讓出一次，畫面才不會卡住，也才收得到取消。 */
const SLICE_MILLIS = 12;

const encoder = new TextEncoder();
const pause = () => new Promise((resolve) => setTimeout(resolve));

const HUNDREDTHS = Array.from({ length: 100 }, (_, i) => String(i / 100).slice(1));

/** 兩位小數（1 微米）。PDF 不接受指數寫法；一頁有幾十萬個數字，所以用整數組成，比轉換小數快。 */
function num(value) {
  const scaled = Math.round(Math.abs(value) * 100);
  const text = Math.floor(scaled / 100) + HUNDREDTHS[scaled % 100];
  return value < 0 && scaled > 0 ? `-${text}` : text;
}

/**
 * objectsOf(pageId) 與 fileOf(fileId) 省略時沒有圖片。匯入的 PDF 是 dpi 的圖片，與三星版相同。
 * paper 是改用的紙張，見 core/paper.js 的 changedPaper，null 時維持每一頁的大小。renderPart 只在測試時換掉。
 */
export async function exportPdf({ name, pages, strokesOf, objectsOf = async () => [], fileOf, engine, onProgress, signal, paper: chosenPaper = null, dpi = 300, renderPart = writePdfPart }) {
  if (pages.length === 0) throw new Error('沒有可以匯出的頁面');
  const file = new PdfFile(), pixelsPerUnit = dpi / 254;
  const [catalog, tree, info] = [file.reserve(), file.reserve(), file.reserve()];
  const pageIds = [];
  let omittedStrokes = 0, omittedImages = 0;
  const imageIds = new Map(); // 檔案的編號 → 物件的編號，好幾頁共用
  const imageOf = async (fileId) => {
    if (!imageIds.has(fileId)) {
      imageIds.set(fileId, await writeImage(await fileOf(fileId), file).catch((error) => {
        console.error('圖片無法放進 PDF', error);
        return null;
      }));
    }
    return imageIds.get(fileId);
  };
  /** 匯入的 PDF 只放看得到的部分，檔案才不會太大，也不會藏著看不到的內容。shown 見 writePdfPart。 */
  const partOf = (source, shown) => {
    signal?.throwIfAborted();
    return renderPart(source, fileOf, file, shown).catch((error) => {
      console.error('匯入的 PDF 無法放進去', error);
      omittedImages++;
      return null;
    });
  };
  const report = (finishedPages) => onProgress?.({ finishedPages, pageCount: pages.length, omittedStrokes, omittedImages });

  for (const page of pages) {
    signal?.throwIfAborted();
    report(pageIds.length);
    const strokes = await strokesOf(page.id);
    const states = new Map(); // ExtGState 的名稱與內容
    const pictures = [], used = new Set();
    let background = '';
    if (page.pdf) {
      const part = await partOf(page.pdf, (points) => {
        const whole = pdfAreaOf(page, points), shown = shownPart(whole, paperOf(page));
        return shown && { area: shown, scale: ((whole.right - whole.left) / points.width) * pixelsPerUnit };
      });
      if (part?.id) {
        const whole = pdfAreaOf(page, part.points), [width, height] = [whole.right - whole.left, whole.bottom - whole.top], { area } = part;
        const [left, top, right, bottom] = [whole.left + area.left * width, whole.top + area.top * height, whole.left + area.right * width, whole.top + area.bottom * height];
        background = imageContent({ x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top, radians: 0, crop: FULL_CROP }, `I${part.id}`);
        used.add(part.id);
      }
    }
    for (const object of await objectsOf(page.id)) {
      signal?.throwIfAborted();
      if (object.kind === 'pdf') {
        const { crop } = object;
        const part = await partOf(object, (points) => ({ area: crop, scale: (object.width / (crop.right - crop.left) / points.width) * pixelsPerUnit }));
        if (!part?.id) continue;
        pictures.push(imageContent({ ...object, crop: FULL_CROP }, `I${part.id}`));
        used.add(part.id);
        continue;
      }
      const imageId = object.text === undefined ? await imageOf(object.fileId) : await writeText(object, file);
      if (imageId === null) { omittedImages++; continue; }
      pictures.push(imageContent(object, `I${imageId}`));
      used.add(imageId);
    }
    const { highlights, pens } = splitLayers(strokes);
    const layerId = highlights.length ? await writeHighlights({ strokes: highlights, paper: paperOf(page), engine, signal, file, omit: (count) => { omittedStrokes += count; } }) : null;
    if (layerId) states.set('HM', '<< /BM /Multiply >>');
    const target = chosenPaper && changedPaper(paperOf(page), chosenPaper);
    const content = await deflate(async (write) => {
      omittedStrokes += await writePage({ page, target, strokes: pens, pictures: pictures.join(''), background, layerId, engine, signal, write, states, file });
    });
    const contentId = file.reserve();
    file.stream(contentId, '/Filter /FlateDecode', content);
    const resources = resourceList(states);
    const id = file.reserve();
    const paper = target?.paper ?? paperOf(page), xObjects = [...(layerId ? [`/HL ${layerId} 0 R`] : []), ...[...used].map((it) => `/I${it} ${it} 0 R`)];
    file.object(id, `<< /Type /Page /Parent ${tree} 0 R${samePaper(paper, A4) ? '' : ` /MediaBox [0 0 ${sizeText(paper)}]`} /Contents ${contentId} 0 R`
      + ' /Group << /S /Transparency /CS /DeviceRGB >>'
      + ` /Resources << /ExtGState << ${resources} >>${xObjects.length ? ` /XObject << ${xObjects.join(' ')} >>` : ''} >> >>`);
    pageIds.push(id);
  }
  signal?.throwIfAborted();

  file.object(tree, `<< /Type /Pages /Count ${pageIds.length} /MediaBox [0 0 ${sizeText(A4)}]`
    + ` /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`);
  file.object(info, `<< /Title ${textString(name)} /Producer (InkNote) >>`);
  file.object(catalog, `<< /Type /Catalog /Pages ${tree} 0 R /ViewerPreferences << /DisplayDocTitle true >> >>`);
  const blob = file.finish(catalog, info);
  report(pages.length);
  return blob;
}

/** whole 在紙張內的部分，佔 whole 的比例。完全在外面時為 null。 */
function shownPart(whole, paper) {
  const { right, bottom } = paperRect(paper), [width, height] = [whole.right - whole.left, whole.bottom - whole.top];
  const area = {
    left: Math.max(0, -whole.left / width), top: Math.max(0, -whole.top / height),
    right: Math.min(1, (right - whole.left) / width), bottom: Math.min(1, (bottom - whole.top) / height),
  };
  return area.right > area.left && area.bottom > area.top ? area : null;
}

const sizeText = ({ width, height }) => [width, height].map((length) => (length * SCALE).toFixed(4)).join(' ');

/** 回傳沒有畫出來的筆數。 */
async function writePage({ page, target, strokes, pictures, background, layerId, ...tools }) {
  const paper = paperOf(page);
  let text = `${SCALE.toFixed(8)} 0 0 ${(-SCALE).toFixed(8)} 0 ${((target?.paper ?? paper).height * SCALE).toFixed(4)} cm\n`;
  if (target) {
    const { scale, dx, dy } = target.by, n = (value) => value.toFixed(6);
    // 紙張變大時，原本在頁面外的內容仍然看不到。
    text += `${n(scale)} 0 0 ${n(scale)} ${n(dx)} ${n(dy)} cm\n0 0 ${paper.width} ${paper.height} re W n\n`;
  }
  text += background + patternContent(page.style, paper) + pictures;
  if (layerId) text += 'q\n/HM gs\n/HL Do\nQ\n';
  return writeStrokes(strokes, text, { ...tools, paper });
}

/** 所有螢光筆合成一層，先彼此混色，再整層以相乘貼上，與畫面相同。回傳物件編號。 */
async function writeHighlights({ strokes, paper, engine, signal, file, omit }) {
  const states = new Map();
  const content = await deflate(async (write) => omit(await writeStrokes(strokes, '', { paper, engine, signal, write, states, file })));
  const id = file.reserve();
  file.stream(id, `/Type /XObject /Subtype /Form /BBox [0 0 ${paper.width} ${paper.height}]`
    + ` /Group << /S /Transparency /CS /DeviceRGB /I true >> /Resources << /ExtGState << ${resourceList(states)} >> >> /Filter /FlateDecode`, content);
  return id;
}

const resourceList = (states) => [...states].map(([key, value]) => `/${key} ${value}`).join(' ');

/** 座標已經是頁面單位。回傳沒有畫出來的筆數。 */
async function writeStrokes(strokes, start, { paper, engine, signal, write, states, file }) {
  let text = start;
  let omitted = 0;
  let resumedAt = performance.now();
  for (const stroke of strokes) {
    const shape = shapeOf(stroke, engine);
    if (!shape) omitted++;
    else if (shape.outlines.length > 0) {
      const color = shownColor(stroke) >>> 0;
      const alpha = color >>> 24;
      states.set(`A${alpha}`, `<< /ca ${(alpha / 255).toFixed(4)} >>`);
      text += 'q\n';
      if (shape.paths.length > 0) {
        const mask = file.reserve();
        file.stream(mask, `/Type /XObject /Subtype /Form /BBox [0 0 ${paper.width} ${paper.height}]`
          + ' /Group << /S /Transparency /CS /DeviceGray /I true >>', maskContent(shape.paths, paper));
        states.set(`M${mask}`, `<< /SMask << /S /Luminosity /BC [1] /G ${mask} 0 R >> >>`);
        text += `/M${mask} gs\n`;
      }
      text += `/A${alpha} gs\n${rgb(color)} rg\n`;
      for (const outline of shape.outlines) {
        text += outlineContent(outline);
        if (text.length > CHUNK_LENGTH) {
          await write(text);
          text = '';
        }
      }
      text += 'f\nQ\n';
    }
    if (performance.now() - resumedAt > SLICE_MILLIS) {
      await pause();
      signal?.throwIfAborted();
      resumedAt = performance.now();
    }
  }
  await write(text);
  return omitted;
}

/** 畫不出來時為 null。 */
function shapeOf(stroke, engine) {
  try {
    const paths = stroke.erasures ? decodeErasures(stroke.erasures).paths : [];
    const outlines = engine.outlines(stroke)?.filter((outline) => outline.length >= 6);
    // 座標不是數字會讓整份 PDF 打不開，寧可少一筆。
    const isUsable = outlines?.every((outline) => outline.every(Number.isFinite))
      && paths.every(({ points }) => points.every(({ x, y }) => Number.isFinite(x + y)));
    return isUsable ? { outlines, paths } : null;
  } catch (error) {
    console.error('這一筆無法放進 PDF', error);
    return null;
  }
}

/** 畫在所有筆跡下面。點是長度為 0 的圓頭線。 */
function patternContent(style, { width, height }) {
  const marks = visibleMarks(pagePattern(style, width, height), width, height);
  if (marks.length === 0) return '';
  const isDots = style === 'dots';
  const color = parseInt((isDots ? DOT_COLOR : LINE_COLOR).slice(1), 16);
  let text = `q\n${rgb(color)} RG\n${isDots ? 1 : 2} J\n${num(isDots ? DOT_DIAMETER : LINE_WIDTH)} w\n`;
  for (let i = 0; i < marks.length; i += isDots ? 2 : 4) {
    const [x1, y1, x2, y2] = isDots ? [marks[i], marks[i + 1], marks[i], marks[i + 1]] : marks.slice(i, i + 4);
    text += `${num(x1)} ${num(y1)} m\n${num(x2)} ${num(y2)} l\n`;
  }
  return `${text}S\nQ\n`;
}

function outlineContent(values) {
  let text = `${num(values[0])} ${num(values[1])} m\n`;
  for (let i = 2; i < values.length; i += 2) text += `${num(values[i])} ${num(values[i + 1])} l\n`;
  return `${text}h\n`;
}

/**
 * 舊格式的擦除：圓頭粗線。白色保留、黑色擦掉，當成這一筆自己的遮罩，不會影響其他筆跡。
 * 只有一個點時畫長度為 0 的線，圓頭會變成一個圓點。
 */
function maskContent(paths, { width, height }) {
  let text = `1 g 0 0 ${width} ${height} re f\n0 G 1 J 1 j\n`;
  for (const { diameter, points } of paths) {
    text += `${num(diameter)} w\n${num(points[0].x)} ${num(points[0].y)} m\n`;
    for (const p of points.length > 1 ? points.slice(1) : points) text += `${num(p.x)} ${num(p.y)} l\n`;
    text += 'S\n';
  }
  return text;
}

/** 0xAARRGGBB 的顏色部分，每個值是 0 到 1。 */
const rgb = (color) => [16, 8, 0].map((shift) => (((color >>> shift) & 255) / 255).toFixed(4)).join(' ');

/** 有中文，所以用 UTF-16BE 的十六進位字串。 */
function textString(text) {
  let hex = 'FEFF';
  for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, '0');
  return `<${hex}>`;
}

/** @param produce 收到 write(text)，寫入的內容邊寫邊壓縮。 */
async function deflate(produce) {
  const stream = new CompressionStream('deflate');
  const result = new Response(stream.readable).blob();
  result.catch(() => {}); // 失敗時由下面丟出
  const writer = stream.writable.getWriter();
  try {
    await produce((text) => writer.write(encoder.encode(text)));
    await writer.close();
  } catch (error) {
    writer.abort(error).catch(() => {});
    throw error;
  }
  return result;
}

/** 依序寫出物件並記住位置。內容除了壓縮資料以外都是 ASCII，字串長度就是位元組數。 */
class PdfFile {
  // 第二行的位元組讓傳輸工具知道這是二進位檔。
  parts = ['%PDF-1.4\n%', Uint8Array.of(0xe2, 0xe3, 0xcf, 0xd3), '\n'];
  length = 15;
  offsets = [0];

  reserve() {
    return this.offsets.push(0) - 1;
  }

  add(part) {
    this.parts.push(part);
    this.length += part.size ?? part.length;
  }

  object(id, body) {
    this.offsets[id] = this.length;
    this.add(`${id} 0 obj\n${body}\nendobj\n`);
  }

  stream(id, entries, data) {
    this.offsets[id] = this.length;
    this.add(`${id} 0 obj\n<< ${entries} /Length ${data.size ?? data.length} >>\nstream\n`);
    this.add(data);
    this.add('\nendstream\nendobj\n');
  }

  finish(root, info) {
    const start = this.length;
    const entries = this.offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`);
    this.add(`xref\n0 ${this.offsets.length}\n0000000000 65535 f \n${entries.join('')}`
      + `trailer\n<< /Size ${this.offsets.length} /Root ${root} 0 R /Info ${info} 0 R >>\nstartxref\n${start}\n%%EOF\n`);
    return new Blob(this.parts, { type: 'application/pdf' });
  }
}
