/**
 * 環狀選單每一格的內容（RingItems.kt）。不碰 DOM。
 * 第一層每 30 度一格，位置永遠不變，用不到的就空著，手才記得住方向。
 *
 * Item { angle, label, icon, role:'button'|'choice'|'switch', isOn, isEnabled, opens（按下會展開外圈）, run, longRun? }
 *   icon 是 { picture } | { line } | { swatch } | { dot: 直徑, color|null } | { number }
 *   isOn：已選取、已打開，或外圈正在顯示它的內容
 * Slider { name, value, text, range, step, ticks, colors|null, change(還沒對齊格子的數值) }
 */
import { brushSettings, CURRENT_PEN, LINES } from '../../core/pens.js'
import { argbOf, hexOf, MAX_LIGHTNESS } from './color.js'
import {
  addFavorite, adjustSlot, COMMON_WIDTHS_MM, ERASER_RANGE_MM, favoriteState, formatMm, formatPressure, HIGHLIGHTER_WIDTH_RANGE_MM, isEraser,
  micrometers, onPaper, OPACITY_RANGE, opacityOf, PRESSURE_RANGE, slotsOf, snapEraser, snapHighlighterWidth, snapOpacity, snapPressure,
  snapWidth, WIDTH_RANGE_MM, withOpacity,
} from './prefs.js'
import { spreadAngles } from './ring-geometry.js'

/** 外圈的內容。 */
export const SUB = Object.freeze({
  HOLD: 'hold', COLORS: 'colors',
  /** 更換或刪除一個常用顏色。 */
  EDIT_COLOR: 'edit-color',
  /** 中央是色盤，外圈是濃淡。 */
  PALETTE: 'palette',
  WIDTH: 'width',
  /** 選擇要把目前的粗細存到哪一個快捷位。 */
  WIDTH_SLOTS: 'width-slots',
  PRESSURE: 'pressure', OPACITY: 'opacity', LINE: 'line', ERASER_MODE: 'eraser-mode',
})

export class RingState {
  /** null 代表外圈收起來了。 */
  sub = null
  /** 外圈從第一層的哪個角度展開。 */
  origin = 0
  /** SUB.EDIT_COLOR 正在調整第幾個常用顏色。 */
  editedColor = 0

  open(sub, origin) { this.sub = sub; this.origin = origin }
  /** 在同一格的外圈裡換一頁。 */
  show(sub) { this.sub = sub }
  editColor(index) { this.editedColor = index; this.sub = SUB.EDIT_COLOR }
  collapse() { this.sub = null }
}

const OUTER_STEP = 22
/** 拉桿兩端的按鈕。 */
const SLIDER_END = 86
/** 1 毫米畫成幾 px，與實際大小接近。 */
const DOT_PER_MM = 6.3
const MAX_DOT = 24

export const LINE_LABELS = { solid: '實線', dashed: '虛線', dotted: '點線' }
const ERASER_LABELS = { stroke: '擦除整筆', partial: '只擦除碰到的部分' }
const ERASER_ICONS = { stroke: { picture: 'erase-whole' }, partial: { picture: 'erase-part' } }

/** 沒有選過壓感時，用的是筆刷本來的設定。 */
export const pressureOf = (pen) => Math.round(brushSettings({ ...CURRENT_PEN, ...pen }).variation * 100)

/** 移除一個常用顏色：移到隱藏的最後面，工具列也少一格，至少留一格。 */
export function removeFavorite(prefs, key, index) {
  const [colors, count] = key === 'highlighter' ? ['highlighterColors', 'highlighterColorCount'] : ['colors', 'colorCount']
  if (prefs[count] <= 1) return prefs
  return { ...prefs, [colors]: [...prefs[colors].toSpliced(index, 1), prefs[colors][index]], [count]: prefs[count] - 1 }
}

/**
 * 目前每一格的內容 { inner, outer, slider|null }。
 *
 * @param {object} context
 * @param context.prefs 見 prefs.js。 context.tool 是 controller 的工具名稱。
 * @param {RingState} context.state
 * @param context.picked 色盤目前的顏色 { hue, saturation, lightness }。 context.pick 改用色盤上的顏色。
 * @param context.run 執行的函式，都由編輯畫面提供：
 *   tool('pen'|'highlighter'|'eraser'|'lasso'|'text')、useStyle(prefs 的一部分, key)、setPrefs(part)、eraser(part)、recognition(part)、
 *   undo()、redo()、pickFromPage(key)、insertPart()
 */
export function ringContent({ prefs, tool, canUndo, canRedo, state, picked, pick, run }) {
  const { key, style, colors, widths } = slotsOf(prefs, tool)
  const isHighlighting = key === 'highlighter', isErasing = isEraser(tool)
  const shown = isHighlighting ? onPaper : (color) => color
  const mm = style.widthMicrometers / 1000
  const range = isHighlighting ? HIGHLIGHTER_WIDTH_RANGE_MM : WIDTH_RANGE_MM

  /** 改變筆的設定就代表接下來要用它寫。 */
  const change = (part) => run.useStyle({ [key]: { ...style, ...part } }, key)
  const button = (angle, label, icon, action, more = {}) =>
    ({ angle, label, icon: typeof icon === 'string' ? { picture: icon } : icon, role: 'button', isOn: false, isEnabled: true, opens: false, run: action, ...more })
  /** pages 是從這一格展開的內容，第一個是點下去時顯示的。再按一次同一格就收起來。 */
  const opener = (angle, label, icon, ...pages) => {
    const isOn = pages.includes(state.sub)
    return button(angle, label, icon, () => (isOn ? state.collapse() : state.open(pages[0], angle)), { isOn, opens: true })
  }
  const toolButton = (angle, label, name) => {
    const isOn = name === 'eraser' ? isErasing : tool === name
    return button(angle, label, name, () => {
      // 每個工具的外圈不同。
      state.collapse()
      if (!isOn) run.tool(name)
    }, { role: 'choice', isOn })
  }
  const back = (angle, label, page) => button(angle, label, 'back', () => state.show(page))
  const dot = (width, color) => ({ dot: Math.min(Math.max(width * DOT_PER_MM, 3), MAX_DOT), color })
  const addButton = (angle) => button(angle, '把目前的顏色加入常用', 'plus', () => run.setPrefs(addFavorite(prefs, key)), { isEnabled: favoriteState(prefs, key) === 'can' })

  const inner = [
    opener(0, '停頓辨識', 'hold', SUB.HOLD),
    button(30, '重做', 'redo', run.redo, { isEnabled: canRedo }),
  ]
  if (isHighlighting) inner.push(opener(60, `不透明度 ${opacityOf(style.color)}%`, 'opacity', SUB.OPACITY))
  else if (!isErasing) inner.push(opener(60, `壓感 ${formatPressure(pressureOf(style))}`, 'pressure', SUB.PRESSURE))
  inner.push(
    opener(90, '選擇顏色', { swatch: shown(style.color) }, SUB.COLORS, SUB.EDIT_COLOR, SUB.PALETTE),
    toolButton(120, '圈選', 'lasso'), toolButton(150, '橡皮擦', 'eraser'), toolButton(180, '螢光筆', 'highlighter'),
    toolButton(210, '筆', 'pen'), toolButton(240, '文字', 'text'),
  )
  if (!isErasing) inner.push(opener(270, `粗細 ${formatMm(mm)} 毫米`, dot(mm, shown(style.color)), SUB.WIDTH, SUB.WIDTH_SLOTS))
  // 擦除整筆時沒有大小。
  else if (prefs.eraserMode === 'partial') inner.push(opener(270, `橡皮擦大小 ${formatMm(prefs.eraserMm)} 毫米`, dot(prefs.eraserMm, null), SUB.WIDTH))
  if (isErasing) inner.push(opener(300, `擦除方式：${ERASER_LABELS[prefs.eraserMode]}`, ERASER_ICONS[prefs.eraserMode], SUB.ERASER_MODE))
  else if (!isHighlighting) inner.push(opener(300, `線型：${LINE_LABELS[style.line]}`, { line: style.line }, SUB.LINE))
  inner.push(button(330, '復原', 'undo', run.undo, { isEnabled: canUndo }))

  /** 拉桿與兩端一次調整一格的按鈕。 */
  const withSteps = (slider, ...others) => {
    const [low, high] = slider.range
    const step = (angle, label, icon, by) => {
      const next = Math.min(Math.max(slider.value + by, low), high)
      return button(angle, `${label}${slider.name}`, icon, () => slider.change(next), { isEnabled: next !== slider.value })
    }
    return { outer: [step(-SLIDER_END, '減少', 'minus', -slider.step), step(SLIDER_END, '增加', 'plus', slider.step), ...others], slider: { ticks: [], colors: null, ...slider } }
  }

  const pages = {
    [SUB.HOLD]() {
      const [shapes, circuits, insert] = spreadAngles(3, 0, OUTER_STEP)
      return { outer: [
        button(shapes, '停頓變圖形', 'shape', () => run.recognition({ shapes: !prefs.shapes }), { role: 'switch', isOn: prefs.shapes }),
        button(circuits, '停頓時辨識電路符號', 'circuit', () => run.recognition({ circuits: !prefs.circuits }), { role: 'switch', isOn: prefs.circuits }),
        button(insert, '插入電路符號', 'part', run.insertPart),
      ] }
    },
    [SUB.COLORS]() {
      const count = colors.length + 3
      // 放滿時要靠近一點，才不會轉到手的下面。
      const angles = spreadAngles(count, 0, count > 12 ? 14.6 : 16)
      return { outer: [
        button(angles[0], '從筆記取色', 'dropper', () => run.pickFromPage(key)),
        ...colors.map((color, i) => button(angles[i + 1], `顏色 ${hexOf(color)}`, { swatch: shown(color) }, () => change({ color }),
          { role: 'choice', isOn: color === style.color, longRun: () => state.editColor(i) })),
        addButton(angles[count - 2]),
        button(angles[count - 1], '色盤', 'palette', () => state.show(SUB.PALETTE)),
      ] }
    },
    [SUB.EDIT_COLOR]() {
      const [first, replace, remove] = spreadAngles(3, 0, OUTER_STEP)
      return { outer: [
        back(first, '回到常用顏色', SUB.COLORS),
        button(replace, '換成目前的顏色', 'swap', () => { run.setPrefs(adjustSlot(prefs, key, state.editedColor, { color: style.color })); state.show(SUB.COLORS) },
          { isEnabled: favoriteState(prefs, key) !== 'has' }),
        // 工具列至少留一格。
        button(remove, '刪除', 'trash', () => { run.setPrefs(removeFavorite(prefs, key, state.editedColor)); state.show(SUB.COLORS) }, { isEnabled: colors.length > 1 }),
      ] }
    },
    [SUB.PALETTE]: () => ({
      outer: [back(-SLIDER_END, '回到常用顏色', SUB.COLORS), addButton(SLIDER_END)],
      slider: {
        name: '濃淡', value: 1 - picked.lightness, text: `${Math.floor((1 - picked.lightness) * 100 + 1e-9)}%`, range: [1 - MAX_LIGHTNESS, 1], step: 0.05, ticks: [],
        colors: [MAX_LIGHTNESS, 0.5, 0].map((lightness) => argbOf({ ...picked, lightness })),
        change: (value) => pick({ ...picked, lightness: 1 - value }),
      },
    }),
    [SUB.WIDTH]() {
      if (isErasing) {
        return withSteps({
          name: '橡皮擦大小', value: prefs.eraserMm, text: `${formatMm(prefs.eraserMm)} 毫米`, range: ERASER_RANGE_MM, step: 0.5,
          change: (value) => run.eraser({ eraserMm: snapEraser(value) }),
        })
      }
      const common = [...new Set([...widths.map((it) => it / 1000), ...(isHighlighting ? [] : COMMON_WIDTHS_MM)])]
      return withSteps({
        name: '粗細', value: mm, text: `${formatMm(mm)} 毫米`, range, step: isHighlighting ? 0.5 : 0.05, ticks: common,
        // 常用的粗細不一定在格子上。
        change: (value) => change({ widthMicrometers: micrometers(common.includes(value) ? value : (isHighlighting ? snapHighlighterWidth : snapWidth)(value)) }),
      }, button(SLIDER_END + 21, '存到工具列的常用粗細', 'star', () => state.show(SUB.WIDTH_SLOTS)))
    },
    [SUB.WIDTH_SLOTS]() {
      const angles = spreadAngles(widths.length + 1, 0, OUTER_STEP)
      return { outer: [
        back(angles[0], '回到粗細', SUB.WIDTH),
        ...widths.map((width, i) => button(angles[i + 1], `把常用的 ${formatMm(width / 1000)} 換成 ${formatMm(mm)} 毫米`, { number: formatMm(width / 1000) }, () => {
          run.useStyle(adjustSlot(prefs, key, i, { widthMicrometers: style.widthMicrometers }), key)
          state.show(SUB.WIDTH)
        })),
      ] }
    },
    [SUB.PRESSURE]: () => withSteps({
      name: '壓感', value: pressureOf(style), text: formatPressure(pressureOf(style)), range: PRESSURE_RANGE, step: 5,
      change: (value) => change({ pressurePercent: snapPressure(value) }),
    }),
    [SUB.OPACITY]: () => withSteps({
      name: '不透明度', value: opacityOf(style.color), text: `${opacityOf(style.color)}%`, range: OPACITY_RANGE, step: 5,
      colors: OPACITY_RANGE.map((percent) => onPaper(withOpacity(style.color, percent))),
      change: (value) => change({ color: withOpacity(style.color, snapOpacity(value)) }),
    }),
    [SUB.LINE]: () => ({
      outer: spreadAngles(LINES.length, 300, OUTER_STEP).map((angle, i) =>
        button(angle, LINE_LABELS[LINES[i]], { line: LINES[i] }, () => change({ line: LINES[i] }), { role: 'choice', isOn: LINES[i] === style.line })),
    }),
    [SUB.ERASER_MODE]() {
      const modes = Object.keys(ERASER_LABELS)
      return { outer: spreadAngles(modes.length, 300, OUTER_STEP).map((angle, i) =>
        button(angle, ERASER_LABELS[modes[i]], ERASER_ICONS[modes[i]], () => run.eraser({ eraserMode: modes[i] }), { role: 'choice', isOn: modes[i] === prefs.eraserMode })) }
    },
  }
  return { inner, outer: [], slider: null, ...pages[state.sub]?.() }
}

/** 外圈底色的範圍，沒有外圈時為 null。 */
export const arcOf = (outer) => (outer.length ? { from: Math.min(...outer.map((it) => it.angle)), to: Math.max(...outer.map((it) => it.angle)) } : null)
