/**
 * 快捷筆與橡皮擦的偏好。不碰 DOM，內容不可變，改了就換成新物件。
 *
 * Prefs { pens: Style[3], active, highlighter: Style, eraserMode: 'stroke'|'partial', eraserMm, shapes, circuits }
 * 快捷筆以位置辨認：調整途中可以與別格相同，不可合併。
 */
import { DEFAULT_STYLE, LINES } from '../../core/pens.js'

const KEY = 'inknote.editor'

export const PEN_COUNT = 3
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

export const HIGHLIGHTER_WIDTH_RANGE_MM = [1, 10]
export const HIGHLIGHTER_WIDTHS_MM = [3, 5, 8]
/** 百分比。再低就幾乎看不見。 */
export const OPACITY_RANGE = [10, 100]
export const withOpacity = (color, percent) => (color & 0xffffff) | (Math.round((percent / 100) * 255) << 24)
export const opacityOf = (color) => Math.round(((color >>> 24) * 100) / 255)
/** 黃、綠、粉紅、藍。 */
export const HIGHLIGHTER_COLORS = [0xffdc00, 0x3cdc3c, 0xff46a0, 0x28a0ff].map((color) => withOpacity(color, 45))

const DEFAULTS = Object.freeze({
  highlighter: { widthMicrometers: 5000, color: HIGHLIGHTER_COLORS[0], pressurePercent: null },
  pens: COMMON_COLORS.slice(0, PEN_COUNT).map((color) => ({ ...DEFAULT_STYLE, color, line: 'solid' })),
  active: 0,
  eraserMode: 'stroke',
  eraserMm: DEFAULT_ERASER_MM,
  shapes: true,
  circuits: true,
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

/** 讀不出來的部分用預設值。storage 可能不能用（無痕模式、空間不足）。 */
export function loadPrefs(storage) {
  let saved = null
  try {
    saved = JSON.parse(storage().getItem(KEY))
  } catch {
    // 用預設值。
  }
  return {
    pens: DEFAULTS.pens.map((pen, index) => validPen(saved?.pens?.[index], pen)),
    active: Number.isInteger(saved?.active) && isBetween(saved.active, [0, PEN_COUNT - 1]) ? saved.active : 0,
    highlighter: validHighlighter(saved?.highlighter),
    eraserMode: saved?.eraserMode === 'partial' ? 'partial' : 'stroke',
    eraserMm: Number.isFinite(saved?.eraserMm) ? snapEraser(saved.eraserMm) : DEFAULT_ERASER_MM,
    shapes: saved?.shapes !== false,
    circuits: saved?.circuits !== false,
  }
}

export function savePrefs(storage, prefs) {
  try {
    storage().setItem(KEY, JSON.stringify(prefs))
  } catch {
    // 只是下次打開不記得。
  }
}

export const activePen = (prefs) => prefs.pens[prefs.active]

/** 只改目前這一格，其他格不變。 */
export const adjustPen = (prefs, change) => ({
  ...prefs,
  pens: prefs.pens.map((pen, index) => (index === prefs.active ? { ...pen, ...change } : pen)),
})

/** 橡皮擦目前的工具名稱。 */
export const eraserTool = (prefs) => (prefs.eraserMode === 'partial' ? 'eraser-partial' : 'eraser-stroke')

export const isEraser = (tool) => tool === 'eraser-stroke' || tool === 'eraser-partial'

/**
 * 按下工具列的結果：第一下選用（'select'），已經在使用時第二下才調整（'adjust'）。
 *
 * @param {'pen'|'highlighter'|'eraser'|'lasso'|number} button 數字是第幾支快捷筆。
 */
export function pressResult(button, tool, active) {
  if (button === 'eraser') return isEraser(tool) ? 'adjust' : 'select'
  if (button === 'highlighter') return tool === 'highlighter' ? 'adjust' : 'select'
  // 圈選沒有可以調整的。
  if (button === 'lasso') return 'select'
  return tool === 'pen' && (button === 'pen' || button === active) ? 'adjust' : 'select'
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
export const micrometers = (mm) => Math.round(mm * 1000)

/** 最多兩位小數，不留尾端的零。 */
export const formatMm = (mm) => String(Math.round(mm * 100) / 100)
export const formatPressure = (percent) => (percent === 0 ? '關閉' : `${percent}%`)

/** 預覽線在 fraction（0 是起點，1 是終點）的粗細倍率：兩端最輕，中間最重。 */
export const previewScale = (fraction, pressurePercent) =>
  1 - (Math.cos(2 * Math.PI * fraction) * pressurePercent) / 100
