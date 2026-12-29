/**
 * 筆、螢光筆、橡皮擦與工具列的偏好。不碰 DOM，內容不可變，改了就換成新物件。
 *
 * Prefs { pen: Style, highlighter: Style, colors: number[12], widths: number[5]（0.001 毫米）, highlighterColors: number[12],
 *   highlighterWidths: number[3], colorCount, widthCount, highlighterColorCount, eraserMode: 'stroke'|'partial', eraserMm, shapes, circuits,
 *   scribble（來回塗掉筆跡）, ring（手指按住頁面打開環狀選單）,   text: { format, align }（新的文字框，見 edit/text.js） }
 * 工具列只顯示前幾格，其餘的保留，加回來時仍是原本的設定。格子以位置辨認：調整途中可以與別格相同，不可合併。
 */
import { DEFAULT_STYLE, LINES } from '../../core/pens.js'
import { DEFAULT_FORMAT, MAX_SIZE, MIN_SIZE } from '../../edit/text.js'

const KEY = 'inknote.editor'

export const COLOR_COUNT_RANGE = [1, 12]
export const WIDTH_COUNT_RANGE = [1, 5]
const DEFAULT_COUNT = 3
export const WIDTH_RANGE_MM = [0.1, 3]
export const PRESSURE_RANGE = [0, 50]
export const ERASER_RANGE_MM = [1, 20]
export const DEFAULT_ERASER_MM = 2
export const COMMON_WIDTHS_MM = [0.3, 0.5, 0.7, 1, 2]

/** 黑、藍、紅、綠、橘、紫、青、桃紅、棕、灰、天藍、黃。 */
export const COMMON_COLORS = [
  0xff000000, 0xff1a3fb0, 0xffc62828, 0xff2e7d32, 0xffe65100, 0xff6a1b9a, 0xff00838f, 0xffad1457, 0xff5d4037,
  0xff616161, 0xff0288d1, 0xfff9a825,
].map((color) => color | 0)

export const micrometers = (mm) => Math.round(mm * 1000)

export const HIGHLIGHTER_WIDTH_RANGE_MM = [1, 10]
export const HIGHLIGHTER_WIDTHS_MM = [3, 5, 8]
/** 百分比。再低就幾乎看不見。 */
export const OPACITY_RANGE = [10, 100]
export const withOpacity = (color, percent) => (color & 0xffffff) | (Math.round((percent / 100) * 255) << 24)
export const opacityOf = (color) => Math.round(((color >>> 24) * 100) / 255)
/** 畫在白紙上看起來的顏色，不透明。不透明的顏色不變。 */
export function onPaper(color) {
  const alpha = (color >>> 24) / 255
  const mixed = [16, 8, 0].map((shift) => Math.round(255 - (255 - ((color >> shift) & 0xff)) * alpha) << shift)
  return (0xff << 24) | mixed[0] | mixed[1] | mixed[2]
}
const HIGHLIGHTER_SLOT_COLORS = [
  0xffdc00, 0x3cdc3c, 0xff46a0, 0x28a0ff, 0xff8c00, 0xa050ff, 0x00d2d2, 0xff3c3c, 0xb4e600, 0xb4783c, 0x5a6eff, 0x969696,
].map((color) => withOpacity(color, 45))
/** 黃、綠、粉紅、藍。 */
export const HIGHLIGHTER_COLORS = HIGHLIGHTER_SLOT_COLORS.slice(0, 4)

const DEFAULTS = Object.freeze({
  highlighter: { widthMicrometers: 5000, color: HIGHLIGHTER_COLORS[0], pressurePercent: null },
  pen: { ...DEFAULT_STYLE, color: COMMON_COLORS[0], line: 'solid' },
  colors: COMMON_COLORS,
  widths: COMMON_WIDTHS_MM.map(micrometers),
  highlighterColors: HIGHLIGHTER_SLOT_COLORS,
  highlighterWidths: HIGHLIGHTER_WIDTHS_MM.map(micrometers),
  colorCount: DEFAULT_COUNT,
  widthCount: DEFAULT_COUNT,
  highlighterColorCount: DEFAULT_COUNT,
  eraserMode: 'stroke',
  eraserMm: DEFAULT_ERASER_MM,
  shapes: true,
  circuits: true,
  scribble: true,
  ring: true,
  text: { format: [...DEFAULT_FORMAT], align: 'left' },
})

const isBetween = (value, [low, high]) => value >= low && value <= high

function validPen(saved, fallback) {
  const { widthMicrometers, color, pressurePercent, line } = saved ?? {}
  const isValid =
    Number.isInteger(widthMicrometers) &&
    isBetween(widthMicrometers / 1000, WIDTH_RANGE_MM) &&
    // 只接受不透明的顏色。
    Number.isInteger(color) &&
    color === (color | 0) &&
    color >>> 24 === 0xff
  if (!isValid) return fallback
  // 沒有選過壓感時維持 null，之後改良筆刷的預設壓感才會生效。
  const hasPressure = Number.isInteger(pressurePercent) && isBetween(pressurePercent, PRESSURE_RANGE)
  return { widthMicrometers, color, pressurePercent: hasPressure ? pressurePercent : null, line: LINES.includes(line) ? line : 'solid' }
}

function validHighlighter(saved) {
  const { widthMicrometers, color } = saved ?? {}
  const isValid = Number.isInteger(widthMicrometers) && isBetween(widthMicrometers / 1000, HIGHLIGHTER_WIDTH_RANGE_MM)
    && Number.isInteger(color) && color === (color | 0) && isBetween(opacityOf(color), OPACITY_RANGE)
  return isValid ? { widthMicrometers, color, pressurePercent: null } : DEFAULTS.highlighter
}

function validText(saved) {
  const { format, align } = saved ?? {}
  const isValid = Array.isArray(format) && format.length === 3 && format.every(Number.isInteger) && isBetween(format[0], [MIN_SIZE, MAX_SIZE])
    && isBetween(format[1], [0, 3]) && isOpaque(format[2]) && ['left', 'center', 'right'].includes(align)
  return isValid ? { format, align } : DEFAULTS.text
}

const isOpaque = (color) => Number.isInteger(color) && color === (color | 0) && color >>> 24 === 0xff
const isMarker = (color) => Number.isInteger(color) && color === (color | 0) && isBetween(opacityOf(color), OPACITY_RANGE)
const isWidth = (range) => (width) => Number.isInteger(width) && isBetween(width / 1000, range)

/** 壞掉的格子換成同一格的預設值，格數固定。 */
const validSlots = (saved, isValid, defaults) => defaults.map((fallback, i) => (isValid(saved?.[i]) ? saved[i] : fallback))
const validCount = (count, range) => (Number.isInteger(count) && isBetween(count, range) ? count : DEFAULT_COUNT)

/** 以前是三支各有顏色與粗細的快捷筆。它們的顏色與粗細排在前面，其餘依序補上。 */
function fromPens(saved) {
  if (!Array.isArray(saved?.pens)) return saved
  const pens = COMMON_COLORS.slice(0, 3).map((color, i) => validPen(saved.pens[i], { ...DEFAULTS.pen, color }))
  const filled = (values, defaults) => [...new Set([...values, ...defaults])].slice(0, defaults.length)
  const widths = filled(pens.map((pen) => pen.widthMicrometers), DEFAULTS.widths)
  return {
    ...saved,
    pen: pens[saved.active] ?? pens[0],
    colors: filled(pens.map((pen) => pen.color), COMMON_COLORS),
    widths: [...widths.slice(0, DEFAULT_COUNT).sort((a, b) => a - b), ...widths.slice(DEFAULT_COUNT)],
  }
}

/** 讀不出來的部分用預設值。storage 可能不能用（無痕模式、空間不足）。 */
export function loadPrefs(storage) {
  let saved = null
  try {
    saved = fromPens(JSON.parse(storage().getItem(KEY)))
  } catch {
    // 用預設值。
  }
  return {
    pen: validPen(saved?.pen, DEFAULTS.pen),
    colors: validSlots(saved?.colors, isOpaque, DEFAULTS.colors),
    widths: validSlots(saved?.widths, isWidth(WIDTH_RANGE_MM), DEFAULTS.widths),
    highlighterColors: validSlots(saved?.highlighterColors, isMarker, DEFAULTS.highlighterColors),
    highlighterWidths: validSlots(saved?.highlighterWidths, isWidth(HIGHLIGHTER_WIDTH_RANGE_MM), DEFAULTS.highlighterWidths),
    colorCount: validCount(saved?.colorCount, COLOR_COUNT_RANGE),
    widthCount: validCount(saved?.widthCount, WIDTH_COUNT_RANGE),
    highlighterColorCount: validCount(saved?.highlighterColorCount, COLOR_COUNT_RANGE),
    highlighter: validHighlighter(saved?.highlighter),
    eraserMode: saved?.eraserMode === 'partial' ? 'partial' : 'stroke',
    eraserMm: Number.isFinite(saved?.eraserMm) ? snapEraser(saved.eraserMm) : DEFAULT_ERASER_MM,
    shapes: saved?.shapes !== false,
    circuits: saved?.circuits !== false,
    scribble: saved?.scribble !== false,
    ring: saved?.ring !== false,
    text: validText(saved?.text),
  }
}

export function savePrefs(storage, prefs) {
  try {
    storage().setItem(KEY, JSON.stringify(prefs))
  } catch {
    // 只是下次打開不記得。
  }
}

/**
 * 工具列上的格子。使用螢光筆時換成它自己的，其他工具都顯示筆的。
 * 回傳 { style, colors, widths }，style 是這支筆目前的樣式，key 是它在 Prefs 的名稱。
 */
export const slotsOf = (prefs, tool) => (tool === 'highlighter'
  ? { key: 'highlighter', style: prefs.highlighter, colors: prefs.highlighterColors.slice(0, prefs.highlighterColorCount), widths: prefs.highlighterWidths }
  : { key: 'pen', style: prefs.pen, colors: prefs.colors.slice(0, prefs.colorCount), widths: prefs.widths.slice(0, prefs.widthCount) })

/** 調整一格，並改用它。part 是 { color } 或 { widthMicrometers }，其他設定不變。 */
export function adjustSlot(prefs, key, index, part) {
  const name = `${key === 'pen' ? '' : 'highlighter'}${'color' in part ? 'Colors' : 'Widths'}`.replace(/^./, (letter) => letter.toLowerCase())
  const [value] = Object.values(part)
  return { ...prefs, [key]: { ...prefs[key], ...part }, [name]: prefs[name].map((it, i) => (i === index ? value : it)) }
}

const favoriteNames = (key) => (key === 'highlighter' ? ['highlighterColors', 'highlighterColorCount'] : ['colors', 'colorCount'])

/** 這支筆目前的顏色能不能加入工具列：'can'、'has'（已經有了）或 'full'。 */
export function favoriteState(prefs, key) {
  const [colors, count] = favoriteNames(key)
  if (prefs[colors].slice(0, prefs[count]).includes(prefs[key].color)) return 'has'
  return prefs[count] < COLOR_COUNT_RANGE[1] ? 'can' : 'full'
}

/** 加在顯示的格子後面並多顯示一格。隱藏的往後移，本來就在隱藏的格子裡時移過來，否則最後一格讓出位置。 */
export function addFavorite(prefs, key) {
  if (favoriteState(prefs, key) !== 'can') return prefs
  const [colors, count] = favoriteNames(key), { color } = prefs[key], shown = prefs[count]
  const hidden = prefs[colors].slice(shown), found = hidden.indexOf(color)
  return { ...prefs, [colors]: [...prefs[colors].slice(0, shown), color, ...hidden.toSpliced(found, 1)], [count]: shown + 1 }
}

/** 橡皮擦目前的工具名稱。 */
export const eraserTool = (prefs) => (prefs.eraserMode === 'partial' ? 'eraser-partial' : 'eraser-stroke')

export const isEraser = (tool) => tool === 'eraser-stroke' || tool === 'eraser-partial'

/**
 * 按下工具的結果：第一下選用（'select'），已經在使用時第二下才調整（'adjust'）。
 *
 * @param {'text'|'pen'|'highlighter'|'eraser'|'lasso'} button
 */
export function pressResult(button, tool) {
  // 圈選沒有可以調整的，打字的設定一直顯示。
  if (button === 'lasso' || button === 'text') return 'select'
  return (button === 'eraser' ? isEraser(tool) : tool === button) ? 'adjust' : 'select'
}

const snap = (value, stepsPerUnit, [low, high]) =>
  Math.min(Math.max(Math.round(value * stepsPerUnit) / stepsPerUnit, low), high)

/** 每一格 0.05 毫米。 */
export const snapWidth = (mm) => snap(mm, 20, WIDTH_RANGE_MM)
/** 每一格 0.5 毫米。 */
export const snapEraser = (mm) => snap(mm, 2, ERASER_RANGE_MM)
/** 每一格 0.5 毫米。 */
export const snapHighlighterWidth = (mm) => snap(mm, 2, HIGHLIGHTER_WIDTH_RANGE_MM)
export const snapOpacity = (percent) => snap(percent, 0.2, OPACITY_RANGE)
/** 每一格 5%。 */
export const snapPressure = (percent) => Math.min(Math.max(Math.round(percent / 5) * 5, PRESSURE_RANGE[0]), PRESSURE_RANGE[1])

/** 最多兩位小數，不留尾端的零。 */
export const formatMm = (mm) => String(Math.round(mm * 100) / 100)
export const formatPressure = (percent) => (percent === 0 ? '關閉' : `${percent}%`)

/** 預覽線在 fraction（0 是起點，1 是終點）的粗細倍率：兩端最輕，中間最重。 */
export const previewScale = (fraction, pressurePercent) =>
  1 - (Math.cos(2 * Math.PI * fraction) * pressurePercent) / 100
