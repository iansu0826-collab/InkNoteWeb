// 把一張 JPEG 包成只有一頁的 PDF（ImagePdf.kt），大小在直向 A4 以內。範本的底圖用。
const A4_WIDTH = 595, A4_HEIGHT = 842;

/** image 是 { width, height, bytes }，bytes 是彩色的 JPEG。 */
export function imagePdf({ width: pixelsWide, height: pixelsHigh, bytes }) {
  if (!(pixelsWide > 0 && pixelsHigh > 0)) throw new RangeError('圖片大小不正確');
  const scale = Math.min(A4_WIDTH / pixelsWide, A4_HEIGHT / pixelsHigh);
  const width = Math.max(1, Math.round(pixelsWide * scale)), height = Math.max(1, Math.round(pixelsHigh * scale));
  const drawing = `q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`;
  const encoder = new TextEncoder(), parts = [], offsets = [];
  let size = 0;
  const write = (data) => {
    const part = typeof data === 'string' ? encoder.encode(data) : data;
    parts.push(part);
    size += part.length;
  };
  const add = (content, stream = null) => {
    offsets.push(size);
    write(`${offsets.length} 0 obj\n${content}\n`);
    if (stream !== null) { write('stream\n'); write(stream); write('\nendstream\n'); }
    write('endobj\n');
  };
  write('%PDF-1.4\n%');
  // 開頭有大於 127 的位元組，其他程式才不會把它當成文字檔。
  write(Uint8Array.of(0xe2, 0xe3, 0xcf, 0xd3, 0x0a));
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  add(`<< /Type /XObject /Subtype /Image /Width ${pixelsWide} /Height ${pixelsHigh} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>`, bytes);
  add(`<< /Length ${drawing.length} >>`, drawing);
  const table = size;
  // 交叉參照表的每一列固定是 20 個位元組。
  write(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
  offsets.forEach((offset) => write(`${String(offset).padStart(10, '0')} 00000 n \n`));
  write(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`);
  const result = new Uint8Array(size);
  parts.reduce((at, part) => { result.set(part, at); return at + part.length; }, 0);
  return result;
}
