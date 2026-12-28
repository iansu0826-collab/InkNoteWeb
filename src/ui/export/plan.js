/**
 * 匯出面板的選擇與結果（ExportChoice.kt、ExportRequest.kt、PageRanges.kt、ExportPreference.kt）。純計算，不碰 DOM。
 *
 * source {
 *   name, pageIds（依顯示順序）, currentId?（清單沒有）, chosenIds?（已經選好頁面，不能再改範圍）,
 *   selection?: { pageId, ids, area }（只輸出圈選的筆跡）, pdfPageIds?（有底圖 PDF 的）, papers?: Map(頁面 → 紙張，沒有的是 A4)
 * }
 * choice { format, scope: null|'current'|'all'|'custom', ranges, background, dpi: number|null（自動）, customDpi: string|null, isZipped, paper }
 *   paper 是 null（維持頁面大小）或 { width, height, fit, turns }，只用在 PDF，換成別的格式時仍然保留。
 */
import { A4, isPaper } from '../../core/paper.js'
import { MAX_CANVAS_PIXELS, imageRegion } from '../../engine/pageImage.js'

export const FORMATS = {
  pdf: { label: 'PDF', extension: 'pdf' },
  png: { label: 'PNG', extension: 'png', image: 'image/png' },
  jpg: { label: 'JPG', extension: 'jpg', image: 'image/jpeg' },
  avif: { label: 'AVIF', extension: 'avif', image: 'image/avif' },
  inknote: { label: 'InkNote 檔', extension: 'inknote' },
}
export const DPI_PRESETS = [200, 300, 600, 1200]
export const DPI_RANGE = [72, 1200]
export const PDF_IMAGE_DPI = 300
const DEFAULT_IMAGE_DPI = 200
const AUTOMATIC_LONG_SIDE = 1600

const isDpi = (value) => Number.isInteger(value) && value >= DPI_RANGE[0] && value <= DPI_RANGE[1]
const isImage = (format) => FORMATS[format].image !== undefined

export function formatsOf({ selection, chosenIds }) {
  const all = Object.keys(FORMATS)
  return selection ? all.filter(isImage) : chosenIds?.length ? all.filter((it) => it !== 'inknote') : all
}

// ---- 頁碼 ----

/**
 * 解讀「1-3, 5, 8-」這種寫法。全形的數字與標點也可以，前後省略代表第一頁與最後一頁。回傳 { numbers }（由小到大，不重複）或 { error }。
 * 看不懂或超出範圍時不猜測，否則使用者會拿到不是自己要的頁面。
 */
export function parsePageRanges(text, pageCount) {
  const parts = text.normalize('NFKC').replace(/\s*[-~～–—－至到]\s*/g, '-').split(/[,、;，；\s]+/).filter(Boolean)
  if (parts.length === 0) return { error: '請輸入頁碼，例如 1-3, 5, 8-' }
  const numbers = new Set()
  for (const part of parts) {
    const found = /^(\d*)(-?)(\d*)$/.exec(part)
    if (!found || (!found[1] && !found[3])) return { error: `看不懂「${part}」` }
    const first = found[1] ? Number(found[1]) : 1, last = !found[2] ? first : found[3] ? Number(found[3]) : pageCount
    if (first < 1 || last < 1 || first > pageCount || last > pageCount) return { error: `只有第 1 到 ${pageCount} 頁` }
    if (first > last) return { error: `「${part}」的順序相反` }
    for (let n = first; n <= last; n++) numbers.add(n)
  }
  return { numbers: [...numbers].sort((a, b) => a - b) }
}

/** 例如「1–3、5」。頁數很多時才不會列成一長串。 */
export function describePages(numbers) {
  const ranges = []
  for (const n of numbers) {
    if (ranges.at(-1)?.[1] === n - 1) ranges.at(-1)[1] = n
    else ranges.push([n, n])
  }
  return ranges.map(([from, to]) => (from === to ? `${from}` : `${from}–${to}`)).join('、')
}

// ---- 面板的選擇 ----

/** 圈選的範圍小時提高解析度，傳到手機上才看得清楚。 */
export function automaticDpi({ selection, papers }) {
  const { left, top, right, bottom } = imageRegion(selection.area, 100, papers?.get(selection.pageId) ?? A4)
  return Math.min(Math.max(Math.round((AUTOMATIC_LONG_SIDE * 100) / Math.max(right - left, bottom - top, 1)), DEFAULT_IMAGE_DPI), 600)
}

/** AVIF 只能一次交出整張圖，所以每一張都要放得進一張畫布。 */
export function maxAvifDpi({ selection, papers, pageIds }) {
  const sizes = selection ? [[selection.area, papers?.get(selection.pageId) ?? A4]] : pageIds.map((id) => [null, papers?.get(id) ?? A4])
  const fits = (dpi) => sizes.every(([area, paper]) => { const r = imageRegion(area, dpi, paper); return (r.right - r.left) * (r.bottom - r.top) <= MAX_CANVAS_PIXELS })
  let dpi = DPI_RANGE[1]
  while (dpi > DPI_RANGE[0] && !fits(dpi)) dpi--
  return DPI_PRESETS.findLast((it) => it <= dpi) ?? dpi
}

/** 目前的選擇會得到什麼。request 是 null 時還不能進行，原因在對應的欄位。 */
export function planFor(source, choice) {
  const { format } = choice, { pageIds, currentId = null, chosenIds = [], selection = null, pdfPageIds = new Set(), papers = new Map() } = source, asImage = isImage(format)
  const scope = format === 'inknote' ? 'all' : choice.scope ?? (asImage && currentId !== null ? 'current' : 'all')
  const ranges = scope === 'custom' && !chosenIds.length ? parsePageRanges(choice.ranges, pageIds.length) : null
  const pages = selection ? [selection.pageId]
    : chosenIds.length ? pageIds.filter((id) => chosenIds.includes(id))
    : ranges ? (ranges.numbers ?? []).map((n) => pageIds[n - 1])
    : scope === 'current' ? [currentId] : pageIds
  const usesDpi = asImage || (format === 'pdf' && pages.some((id) => pdfPageIds.has(id)))
  const maxDpi = format === 'avif' ? maxAvifDpi({ ...source, pageIds: pages }) : DPI_RANGE[1]
  const typed = choice.customDpi === null ? null : choice.customDpi.normalize('NFKC').trim()
  const wanted = typed !== null ? (/^\d+$/.test(typed) ? Number(typed) : NaN) : choice.dpi ?? (selection ? automaticDpi(source) : DEFAULT_IMAGE_DPI)
  const dpi = isDpi(wanted) && wanted <= maxDpi ? wanted : null
  const imageSizes = !asImage || dpi === null ? [] : pages.map((id) => {
    const { left, top, right, bottom } = imageRegion(selection?.area, dpi, papers.get(id) ?? A4)
    return { width: right - left, height: bottom - top }
  })
  const isReady = pages.length > 0 && (dpi !== null || !usesDpi)
  return {
    scope, usesDpi, maxDpi, dpi, imageSizes, pageNumbers: pages.map((id) => pageIds.indexOf(id) + 1), rangeError: ranges?.error ?? null,
    dpiError: usesDpi && dpi === null ? `可以輸入 ${DPI_RANGE[0]} 到 ${maxDpi}` : null,
    bytes: imageSizes.reduce((sum, size) => sum + estimatedBytes(format, size), 0),
    request: !isReady ? null : {
      format, pageIds: pages, dpi: usesDpi ? dpi : PDF_IMAGE_DPI, background: asImage ? choice.background : 'page',
      isZipped: choice.isZipped && pages.length > 1 && asImage, selection, paper: format === 'pdf' ? choice.paper : null,
    },
  }
}

/** 換成另一種格式時，把它不支援的選擇改成最接近的。 */
export function withFormat(choice, format, source, preference) {
  const changed = isImage(choice.format) === isImage(format) ? choice : { ...choice, dpi: isImage(format) ? preference.imageDpi : preference.pdfDpi, customDpi: null }
  const maxDpi = format === 'avif' ? maxAvifDpi(source) : DPI_RANGE[1]
  return {
    ...changed, format, dpi: changed.dpi === null ? null : Math.min(changed.dpi, maxDpi),
    background: choice.background === 'clear' && format !== 'png' ? (source.selection ? 'plain' : 'page') : choice.background,
  }
}

/** 第一次打開面板時的選擇。prefer 是這次優先使用的格式，不影響記住的。 */
export function initialChoice(source, preference, prefer = null) {
  const base = { format: 'png', scope: null, ranges: '', background: 'page', dpi: preference.imageDpi, customDpi: null, isZipped: false, paper: preference.paper }
  // 黑字配透明背景，在深色的聊天畫面會看不見，所以預設白底。
  if (source.selection) return withFormat({ ...base, background: 'plain', dpi: preference.selectionDpi }, preference.selectionFormat, source, preference)
  const wanted = prefer ?? preference.format, format = formatsOf(source).includes(wanted) ? wanted : 'pdf'
  return withFormat({ ...base, format, dpi: isImage(format) ? preference.imageDpi : preference.pdfDpi }, format, source, preference)
}

// ---- 檔名與大小 ----

/** 日期用這台裝置的時區。檔名太長時從筆記名稱截短，檔案系統的上限是 255 個位元組。 */
export function exportNames(name, now = new Date()) {
  const notebook = [...name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim()].slice(0, 60).join('').toWellFormed().trim() || '筆記'
  const two = (n) => String(n).padStart(2, '0'), date = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`, whole = `${notebook} ${date}`
  return {
    whole,
    /** 位數與頁數相同，檔案才會照順序排列。 */
    page: (number, pageCount) => `${whole} 第${String(number).padStart(Math.max(2, String(pageCount).length), '0')}頁`,
    zip: (count) => `${whole}（${count} 頁）`,
    selection: `${notebook} 圈選 ${date}`,
  }
}

/** 一張圖片大約幾個位元組，由寫滿字的一頁量得。有照片時會大好幾倍，只能當作參考。 */
export function estimatedBytes(format, { width, height }) {
  const at1200 = { png: 7.6e6, avif: 1.4e6 }[format] ?? 5.2e6
  // 線條的邊緣隨寬高增加，不是隨面積增加。
  return Math.round(at1200 * ((width * height) / (9921 * 14031)) ** 0.75)
}

export const formatBytes = (bytes) => `${bytes < 1e7 ? Math.max(bytes / 1e6, 0.1).toFixed(1) : Math.round(bytes / 1e6)} MB`

// ---- 記住上次的選擇。頁碼與背景不記，因為每一本不同 ----

const KEY = 'inknote.export'

export function loadPreference(storage) {
  let saved = null
  try { saved = JSON.parse(storage().getItem(KEY)) } catch { /* 用預設值 */ }
  const known = (value, isValid, fallback) => (isValid(value) ? value : fallback), paper = saved?.paper
  return {
    format: known(saved?.format, (it) => Object.hasOwn(FORMATS, it), 'pdf'),
    selectionFormat: known(saved?.selectionFormat, (it) => Object.hasOwn(FORMATS, it) && isImage(it), 'png'),
    imageDpi: known(saved?.imageDpi, isDpi, DEFAULT_IMAGE_DPI),
    pdfDpi: known(saved?.pdfDpi, isDpi, PDF_IMAGE_DPI),
    selectionDpi: known(saved?.selectionDpi, isDpi, null),
    paper: isPaper(paper) && ['whole', 'fill', 'actual'].includes(paper.fit) ? { width: paper.width, height: paper.height, fit: paper.fit, turns: paper.turns !== false } : null,
  }
}

/** 記住這次匯出的選擇。 */
export function savePreference(storage, preference, { selection }, choice, request) {
  const next = selection ? { ...preference, selectionFormat: choice.format, selectionDpi: choice.customDpi === null ? choice.dpi : request.dpi }
    : { ...preference, format: choice.format, paper: choice.paper, ...(isImage(choice.format) ? { imageDpi: request.dpi } : choice.format === 'pdf' && { pdfDpi: request.dpi }) }
  try { storage().setItem(KEY, JSON.stringify(next)) } catch { /* 只是下次打開不記得 */ }
}
