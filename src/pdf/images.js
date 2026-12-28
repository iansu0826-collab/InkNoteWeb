// 圖片放進 PDF：JPEG 直接放原檔，其他的換成像素，透明的部分另外放一張遮罩。

/** JPEG 有幾個顏色，讀不出來時為 0。 */
export function jpegComponents(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return 0;
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return 0;
    const marker = bytes[at + 1];
    if (marker === 0xff) { at++; continue; }
    // SOF0 到 SOF15，扣掉 DHT、JPG 與 DAC。
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return bytes[at + 9];
    at += 2 + bytes[at + 2] * 256 + bytes[at + 3];
  }
  return 0;
}

async function readPixels({ bytes, mimeType, width, height }) {
  const image = await createImageBitmap(new Blob([bytes], { type: mimeType }));
  const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, width, height);
  image.close();
  const { data } = ctx.getImageData(0, 0, width, height);
  canvas.width = canvas.height = 1; // 系統才會立刻收回
  return data;
}

const compress = (bytes) => new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).blob();

/** 寫進 file（PdfFile），回傳物件編號。讀不出來時丟出錯誤。 */
export async function writeImage(image, file, pixelsOf = readPixels) {
  const { bytes, width, height } = image, components = jpegComponents(bytes);
  const entries = `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /BitsPerComponent 8`;
  if (components === 1 || components === 3) {
    const id = file.reserve();
    file.stream(id, `${entries} /ColorSpace /${components === 1 ? 'DeviceGray' : 'DeviceRGB'} /Filter /DCTDecode`, new Blob([bytes]));
    return id;
  }
  const data = await pixelsOf(image), count = width * height;
  const colors = new Uint8Array(count * 3), alphas = new Uint8Array(count);
  let isOpaque = true;
  for (let i = 0; i < count; i++) {
    colors[i * 3] = data[i * 4]; colors[i * 3 + 1] = data[i * 4 + 1]; colors[i * 3 + 2] = data[i * 4 + 2];
    alphas[i] = data[i * 4 + 3];
    if (alphas[i] !== 255) isOpaque = false;
  }
  const [color, alpha] = await Promise.all([compress(colors), isOpaque ? null : compress(alphas)]);
  const id = file.reserve(), mask = alpha && file.reserve();
  if (mask) file.stream(mask, `${entries} /ColorSpace /DeviceGray /Filter /FlateDecode`, alpha);
  file.stream(id, `${entries} /ColorSpace /DeviceRGB /Filter /FlateDecode${mask ? ` /SMask ${mask} 0 R` : ''}`, color);
  return id;
}

/** 文字框轉成 300 dpi 的透明圖片，因為 PDF 裡要另外放字型才能顯示中文。 */
export async function writeText(object, file) {
  const scale = Math.min(300 / 254, Math.sqrt(8_000_000 / (object.width * object.height)));
  const width = Math.max(1, Math.round(object.width * scale)), height = Math.max(1, Math.round(object.height * scale));
  const { paintText } = await import('../engine/text.js');
  return writeImage({ bytes: new Uint8Array(0), width, height }, file, async () => {
    const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.scale(width / object.width, height / object.height);
    paintText(ctx, object);
    const { data } = ctx.getImageData(0, 0, width, height);
    canvas.width = canvas.height = 1;
    return data;
  });
}

/** iPad 一張畫布的上限。更大的分段畫，合成同一張 JPEG。 */
const MAX_PART_PIXELS = 16_000_000;
/** JPEG 每一邊的上限。 */
const MAX_JPEG_SIDE = 65_535;
const PART_QUALITY = 0.9;

/**
 * 把匯入的 PDF 的一頁畫成 JPEG。shown(points) 回傳 { area, scale }（見 pdf/read.js 的 renderPdf），完全看不到時為 null。
 * 回傳 { id, points, area }，看不到時 id 是 null。讀不出來時丟出錯誤。
 */
export async function writePdfPart(source, fileOf, file, shown) {
  const { pdfPageSize, renderPdf } = await import('./read.js');
  const points = await pdfPageSize(source, fileOf), part = shown(points);
  if (!part) return { id: null, points };
  const { area } = part, scale = Math.min(part.scale, MAX_JPEG_SIDE / points.width, MAX_JPEG_SIDE / points.height);
  const wide = Math.round((area.right - area.left) * points.width * scale), high = Math.round((area.bottom - area.top) * points.height * scale);
  if (wide * high > MAX_PART_PIXELS) {
    const bytes = await writeInBands(wide, high, (from, to) => renderPdf(source, fileOf, {
      area: { ...area, top: area.top + ((area.bottom - area.top) * from) / high, bottom: area.top + ((area.bottom - area.top) * to) / high }, scale, maxPixels: MAX_PART_PIXELS,
    }));
    return { id: await writeImage({ bytes, width: wide, height: high, mimeType: 'image/jpeg' }, file), points, area };
  }
  const canvas = await renderPdf(source, fileOf, { ...part, maxPixels: MAX_PART_PIXELS });
  try {
    const { width, height } = canvas, blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', PART_QUALITY));
    if (!blob) throw new Error('圖片沒有產生');
    return { id: await writeImage({ bytes: new Uint8Array(await blob.arrayBuffer()), width, height, mimeType: 'image/jpeg' }, file), points, area: part.area };
  } finally {
    canvas.close();
  }
}

/** render(from, to) 回傳第 from 到 to 列的畫布，大小可能差一個像素。 */
async function writeInBands(width, height, render) {
  const { JpegRowEncoder } = await import('../format/jpeg.js');
  const encoder = new JpegRowEncoder(width, height, { quality: PART_QUALITY * 100, dpi: 300 }), rows = Math.max(8, Math.floor(MAX_PART_PIXELS / 2 / width));
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = rows;
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  try {
    for (let top = 0; top < height; top += rows) {
      const count = Math.min(rows, height - top), part = await render(top, top + count);
      ctx.drawImage(part, 0, 0, width, count);
      part.close();
      encoder.write(ctx.getImageData(0, 0, width, count).data, count);
      await new Promise((resolve) => setTimeout(resolve));
    }
    return new Uint8Array(await encoder.finish().arrayBuffer());
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/** 把名稱是 name 的圖片畫在 object 的位置，座標是頁面單位（y 向下）。 */
export function imageContent({ x, y, width, height, radians, crop }, name) {
  const n = (value) => value.toFixed(6), c = Math.cos(radians), s = Math.sin(radians);
  const wholeWidth = width / (crop.right - crop.left), wholeHeight = height / (crop.bottom - crop.top);
  const left = -width / 2 - crop.left * wholeWidth, bottom = -height / 2 - crop.top * wholeHeight + wholeHeight;
  return `q\n${[c, s, -s, c, x, y].map(n).join(' ')} cm\n${[-width / 2, -height / 2, width, height].map(n).join(' ')} re W n\n`
    + `${[wholeWidth, 0, 0, -wholeHeight, left, bottom].map(n).join(' ')} cm\n/${name} Do\nQ\n`;
}
