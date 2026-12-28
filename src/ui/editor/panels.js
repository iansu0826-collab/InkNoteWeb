/** 工具列與操作列打開的面板：筆、橡皮擦、常用色與常用粗細、選取筆跡的樣式。 */
import { brushSettings, CURRENT_PEN, cssColor, LINES, penFor, settingsFor } from '../../core/pens.js'
import { h } from '../library/dom.js'
import { argbOf, discPosition, hexOf, MAX_LIGHTNESS, pickAt, pickedOf } from './color.js'
import { svg } from './icons.js'
import {
  COLOR_COUNT_RANGE, COMMON_COLORS, COMMON_WIDTHS_MM, ERASER_RANGE_MM, formatMm, formatPressure, HIGHLIGHTER_COLORS, HIGHLIGHTER_WIDTH_RANGE_MM,
  HIGHLIGHTER_WIDTHS_MM, micrometers, opacityOf, OPACITY_RANGE, PRESSURE_RANGE, previewScale, snapEraser, snapHighlighterWidth,
  snapOpacity, snapPressure, snapWidth, WIDTH_COUNT_RANGE, WIDTH_RANGE_MM, withOpacity,
} from './prefs.js'

/** 瀏覽器不提供實際尺寸，以 iPad 的 132 ppi 估計。iPad mini 上會小約兩成。 */
export const PIXELS_PER_MM = 132 / 25.4
const PREVIEW_WIDTH = 240
const PREVIEW_STEPS = 48

/**
 * 在 anchor 旁邊打開面板。不擋住下面的畫布：在外面按下就關閉，而且那一下仍然有效，可以直接繼續寫。
 * 回傳 { anchor, close }。onClose 只呼叫一次。
 */
export function openPanel(root, anchor, label, content, onClose) {
  const node = h('div', { class: 'editor-panel', role: 'dialog', 'aria-label': label, tabindex: '-1' }, content)
  const listeners = new AbortController()
  const { signal } = listeners
  let isOpen = true
  function close({ restoresFocus = false } = {}) {
    if (!isOpen) return
    isOpen = false
    listeners.abort()
    node.remove()
    anchor.removeAttribute('aria-expanded')
    if (restoresFocus) anchor.focus({ preventScroll: true })
    onClose()
  }
  const isInside = (target) => node.contains(target) || anchor.contains(target)
  document.addEventListener('pointerdown', (event) => { if (!isInside(event.target)) close() }, { capture: true, signal })
  node.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    close({ restoresFocus: true })
  }, { signal })
  // 轉向或調整分割畫面後位置就不對了。
  window.addEventListener('resize', () => close(), { signal })
  root.append(node)
  anchor.setAttribute('aria-expanded', 'true')
  place(node, anchor.getBoundingClientRect(), root.getBoundingClientRect())
  node.focus({ preventScroll: true })
  return { anchor, close }
}

/** 空間大的那一邊，放不下時可以捲動。 */
function place(node, anchor, root) {
  const margin = 8
  const below = root.bottom - anchor.bottom - 2 * margin
  const above = anchor.top - root.top - 2 * margin
  const isBelow = node.offsetHeight <= below || below >= above
  node.style.maxHeight = `${Math.max(isBelow ? below : above, 160)}px`
  const x = (anchor.left + anchor.right - node.offsetWidth) / 2 - root.left
  node.style.left = `${Math.max(margin, Math.min(x, root.width - node.offsetWidth - margin))}px`
  const y = isBelow ? anchor.bottom + margin : anchor.top - margin - node.offsetHeight
  node.style.top = `${Math.max(margin, y - root.top)}px`
}

const heading = (text) => h('h3', { class: 'panel-heading', text })

function slider(label, [min, max], step, onInput) {
  const input = h('input', { type: 'range', class: 'panel-slider', min, max, step, 'aria-label': label })
  input.addEventListener('input', () => onInput(Number(input.value)))
  return input
}

/** 一排常用粗細。onPick 收到毫米。回傳 { node, update(widthMicrometers|null) }。 */
function widthChips(onPick, widths = COMMON_WIDTHS_MM) {
  const chips = widths.map((mm) =>
    h('button', {
      type: 'button', class: 'chip', text: formatMm(mm), 'aria-label': `粗細 ${formatMm(mm)} 毫米`,
      on: { click: () => onPick(mm) },
    }))
  return {
    node: h('div', { class: 'chips' }, ...chips),
    update: (width) => chips.forEach((chip, i) =>
      chip.setAttribute('aria-pressed', String(micrometers(widths[i]) === width))),
  }
}

function swatches(colors, onPick) {
  const buttons = colors.map((color) => {
    const dot = h('span', { class: 'swatch' })
    dot.style.background = cssColor(color)
    return h('button', {
      type: 'button', class: 'swatch-button', 'aria-label': `顏色 ${hexOf(color)}`, on: { click: () => onPick(color) },
    }, dot)
  })
  return {
    node: h('div', { class: 'swatches' }, ...buttons),
    update: (color) => buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(colors[i] === color))),
  }
}

/** 色盤與濃淡拉桿。選色途中記住色相，經過黑、白、灰時才不會跑掉。 */
function colorPicker(onColor) {
  let picked = pickedOf(0)
  const marker = h('span', { class: 'disc-marker' })
  const disc = h('div', {
    class: 'disc', role: 'group', tabindex: '0', 'aria-label': '色盤，左右鍵調整色相，上下鍵調整鮮豔度',
  }, marker)
  const shade = slider('濃淡', [1 - MAX_LIGHTNESS, 1], 0.01, (value) => pick({ ...picked, lightness: 1 - value }))
  shade.classList.add('is-shade')

  function draw() {
    const angle = (picked.hue * Math.PI) / 180
    marker.style.left = `${50 + 50 * picked.saturation * Math.cos(angle)}%`
    marker.style.top = `${50 + 50 * picked.saturation * Math.sin(angle)}%`
    marker.style.background = cssColor(argbOf(picked))
    // 中間是最鮮明的顏色，只用兩端漸層會變得混濁。
    const shades = [MAX_LIGHTNESS, 0.5, 0].map((lightness) => cssColor(argbOf({ ...picked, lightness })))
    shade.style.setProperty('--shades', shades.join(','))
    shade.value = 1 - picked.lightness
  }
  function pick(color) {
    picked = color
    draw()
    onColor(argbOf(color))
  }

  let dragging = null
  const pickFrom = (event) => {
    const box = disc.getBoundingClientRect()
    const radius = box.width / 2
    const at = discPosition(event.clientX - box.left - radius, event.clientY - box.top - radius, radius)
    pick(pickAt(picked, at.hue, at.saturation))
  }
  disc.addEventListener('pointerdown', (event) => {
    if (dragging !== null) return
    dragging = event.pointerId
    disc.setPointerCapture(event.pointerId)
    pickFrom(event)
  })
  disc.addEventListener('pointermove', (event) => { if (event.pointerId === dragging) pickFrom(event) })
  disc.addEventListener('lostpointercapture', () => { dragging = null })
  disc.addEventListener('keydown', (event) => {
    const [hue, saturation] = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, 0.1], ArrowDown: [0, -0.1] }[event.key] ?? []
    if (hue === undefined) return
    event.preventDefault()
    pick(pickAt(picked, (picked.hue + hue + 360) % 360, Math.min(Math.max(picked.saturation + saturation, 0), 1)))
  })
  return {
    nodes: [disc, h('div', { class: 'shade-row' }, h('span', { text: '淡' }), shade, h('span', { text: '濃' }))],
    /** 顏色從別處改變時，例如選了常用顏色，色盤要跟著移動。 */
    update(color) {
      if (argbOf(picked) !== color) picked = pickedOf(color)
      draw()
    },
  }
}

const LINE_LABELS = { solid: '實線', dashed: '虛線', dotted: '點線' }

function lineChips(onPick) {
  const chips = LINES.map((line) =>
    h('button', { type: 'button', class: 'chip', text: LINE_LABELS[line], on: { click: () => onPick(line) } }))
  return {
    node: h('div', { class: 'chips', role: 'group', 'aria-label': '線型' }, ...chips),
    update: (line) => chips.forEach((chip, i) => chip.setAttribute('aria-pressed', String(LINES[i] === line))),
  }
}

/** 畫在白紙上的線，兩端是最輕、中間是最重時的粗細。 */
function linePreview(height = 36) {
  const path = svg('path', {})
  const node = h('div', { class: 'paper-preview', role: 'img', 'aria-label': '粗細、顏色與壓感的預覽' },
    svg('svg', { width: PREVIEW_WIDTH, height, viewBox: `0 0 ${PREVIEW_WIDTH} ${height}` }, path))
  return {
    node,
    update(pen, pressure) {
      const edge = Array.from({ length: PREVIEW_STEPS + 1 }, (_, i) => {
        const fraction = i / PREVIEW_STEPS
        return [16 + (PREVIEW_WIDTH - 32) * fraction, (pen.widthMicrometers / 2000) * PIXELS_PER_MM * previewScale(fraction, pressure)]
      })
      const side = (points, sign) => points.map(([x, half]) => `${x.toFixed(1)},${(height / 2 + sign * half).toFixed(2)}`)
      path.setAttribute('d', `M${[...side(edge, -1), ...side(edge.toReversed(), 1)].join('L')}Z`)
      path.setAttribute('fill', cssColor(pen.color))
      const { penName, penVersion } = penFor(pen.line), { pattern } = settingsFor(penName, penVersion)
      path.setAttribute('stroke', pattern ? cssColor(pen.color) : 'none')
      if (!pattern) return
      // 虛線不顯示壓感。圓頭會讓短線兩端各多出半個筆寬。
      const wide = (pen.widthMicrometers / 1000) * PIXELS_PER_MM, [dash, gap] = pattern
      path.setAttribute('d', `M16,${height / 2}H${PREVIEW_WIDTH - 16}`)
      path.setAttribute('stroke-width', wide)
      path.setAttribute('stroke-linecap', 'round')
      path.setAttribute('stroke-dasharray', `${(dash - 1) * wide} ${(gap + 1) * wide}`)
    },
  }
}

/** 調整筆，改了立刻生效。onChange 收到要改的項目。 */
export function penPanel(pen, onChange, onDropper) {
  let current = pen
  const change = (part) => {
    current = { ...current, ...part }
    update()
    onChange(part)
  }
  const preview = linePreview()
  const widthLabel = heading('')
  const width = slider('粗細', WIDTH_RANGE_MM, 0.05, (mm) => change({ widthMicrometers: micrometers(snapWidth(mm)) }))
  const widths = widthChips((mm) => change({ widthMicrometers: micrometers(mm) }))
  const pressureLabel = heading('')
  const pressure = slider('壓感', PRESSURE_RANGE, 5, (percent) => change({ pressurePercent: snapPressure(percent) }))
  const lines = lineChips((line) => change({ line }))
  const colors = swatches(COMMON_COLORS, (color) => change({ color }))
  const picker = colorPicker((color) => change({ color }))

  function update() {
    // 沒有選過壓感時，用的是筆刷本來的設定。
    const percent = Math.round(brushSettings({ ...CURRENT_PEN, ...current }).variation * 100)
    preview.update(current, percent)
    const mm = current.widthMicrometers / 1000
    widthLabel.textContent = `粗細 ${formatMm(mm)} 毫米`
    width.value = mm
    widths.update(current.widthMicrometers)
    pressureLabel.textContent = `壓感 ${formatPressure(percent)}`
    pressure.value = percent
    lines.update(current.line ?? 'solid')
    colors.update(current.color)
    picker.update(current.color)
  }
  update()
  return h('div', { class: 'panel-content' },
    preview.node, widthLabel, width, widths.node, pressureLabel, pressure, heading('線型'), lines.node, heading('顏色'), colors.node, ...picker.nodes,
    h('button', { type: 'button', class: 'button', text: '從筆記取色', on: { click: onDropper } }))
}

/** 調整工具列的一個顏色。螢光筆的顏色包含不透明度，換顏色時不變。 */
export function colorSlotPanel(style, isHighlighter, onChange, onDropper) {
  let current = style.color
  const opaque = (color) => color | (0xff << 24)
  const change = (color) => {
    current = color
    update()
    onChange({ color })
  }
  const pick = (color) => change(isHighlighter ? withOpacity(color, opacityOf(current)) : color)
  const preview = linePreview(isHighlighter ? 60 : undefined)
  const opacityLabel = heading('')
  const opacity = slider('不透明度', OPACITY_RANGE, 5, (percent) => change(withOpacity(current, snapOpacity(percent))))
  const colors = swatches(isHighlighter ? HIGHLIGHTER_COLORS.map(opaque) : COMMON_COLORS, pick)
  const picker = colorPicker(pick)
  function update() {
    preview.update({ ...style, color: current }, 0)
    opacityLabel.textContent = `不透明度 ${opacityOf(current)}%`
    opacity.value = opacityOf(current)
    colors.update(opaque(current))
    picker.update(opaque(current))
  }
  update()
  return h('div', { class: 'panel-content' },
    preview.node, ...(isHighlighter ? [opacityLabel, opacity] : []), heading('顏色'), colors.node, ...picker.nodes,
    h('button', { type: 'button', class: 'button', text: '從筆記取色', on: { click: onDropper } }))
}

/** 調整工具列的一個粗細。 */
export function widthSlotPanel(style, isHighlighter, onChange) {
  const [range, step, snapTo, common] = isHighlighter
    ? [HIGHLIGHTER_WIDTH_RANGE_MM, 0.5, snapHighlighterWidth, HIGHLIGHTER_WIDTHS_MM] : [WIDTH_RANGE_MM, 0.05, snapWidth, COMMON_WIDTHS_MM]
  const change = (mm) => {
    show(micrometers(mm))
    onChange({ widthMicrometers: micrometers(mm) })
  }
  const preview = linePreview(isHighlighter ? 60 : undefined)
  const label = heading('')
  const width = slider('粗細', range, step, (mm) => change(snapTo(mm)))
  const widths = widthChips(change, common)
  function show(widthMicrometers) {
    preview.update({ ...style, widthMicrometers }, 0)
    label.textContent = `粗細 ${formatMm(widthMicrometers / 1000)} 毫米`
    width.value = widthMicrometers / 1000
    widths.update(widthMicrometers)
  }
  show(style.widthMicrometers)
  return h('div', { class: 'panel-content' }, preview.node, label, width, widths.node)
}

/** 工具列顯示幾格。改了立刻生效。 */
export function toolbarSettings(prefs, onChange) {
  const row = (label, key, [min, max]) => {
    let count = prefs[key]
    const shown = h('output', { text: String(count) })
    const step = (symbol, name, by) => h('button', { type: 'button', class: 'button', 'aria-label': `${name}${label}`, text: symbol, on: { click: () => set(count + by) } })
    const less = step('−', '減少', -1), more = step('+', '增加', 1)
    function set(next) {
      count = next
      shown.textContent = String(count)
      less.disabled = count <= min
      more.disabled = count >= max
    }
    for (const button of [less, more]) button.addEventListener('click', () => onChange({ [key]: count }))
    set(count)
    return h('div', { class: 'count-row', role: 'group', 'aria-label': label }, h('span', { text: label }), less, shown, more)
  }
  const scribble = h('input', { type: 'checkbox' })
  scribble.checked = prefs.scribble
  scribble.addEventListener('change', () => onChange({ scribble: scribble.checked }))
  return h('div', { class: 'text-dialog' },
    row('常用色', 'colorCount', COLOR_COUNT_RANGE), row('螢光筆常用色', 'highlighterColorCount', COLOR_COUNT_RANGE),
    row('常用粗細', 'widthCount', WIDTH_COUNT_RANGE),
    h('p', { text: '減少時只會隱藏，加回來仍是原本的設定。放不下時，工具列可以左右滑動。' }),
    h('label', { class: 'choice' }, scribble, h('span', { text: '來回塗掉筆跡：用筆在字上來回畫幾次，提筆後就刪除' })),
    h('p', { class: 'dialog-note', text: '塗錯時按一次「復原」，原本的字和剛畫的線都會回來。' }))
}

/** 調整螢光筆。顏色包含不透明度，換顏色時不透明度不變。 */
export function highlighterPanel(style, onChange, onDropper) {
  let current = style
  const change = (part) => {
    current = { ...current, ...part }
    update()
    onChange(part)
  }
  const keepOpacity = (color) => change({ color: withOpacity(color, opacityOf(current.color)) })
  const preview = linePreview(60)
  const widthLabel = heading('')
  const width = slider('粗細', HIGHLIGHTER_WIDTH_RANGE_MM, 0.5, (mm) => change({ widthMicrometers: micrometers(snapHighlighterWidth(mm)) }))
  const widths = widthChips((mm) => change({ widthMicrometers: micrometers(mm) }), HIGHLIGHTER_WIDTHS_MM)
  const opacityLabel = heading('')
  const opacity = slider('不透明度', OPACITY_RANGE, 5, (percent) => change({ color: withOpacity(current.color, snapOpacity(percent)) }))
  const opaque = (color) => color | (0xff << 24)
  const colors = swatches(HIGHLIGHTER_COLORS.map(opaque), keepOpacity)
  const picker = colorPicker(keepOpacity)
  function update() {
    preview.update(current, 0)
    const mm = current.widthMicrometers / 1000
    widthLabel.textContent = `粗細 ${formatMm(mm)} 毫米`
    width.value = mm
    widths.update(current.widthMicrometers)
    opacityLabel.textContent = `不透明度 ${opacityOf(current.color)}%`
    opacity.value = opacityOf(current.color)
    colors.update(opaque(current.color))
    picker.update(opaque(current.color))
  }
  update()
  return h('div', { class: 'panel-content' },
    preview.node, widthLabel, width, widths.node, opacityLabel, opacity, heading('顏色'), colors.node, ...picker.nodes,
    h('button', { type: 'button', class: 'button', text: '從筆記取色', on: { click: onDropper } }))
}

/** 橡皮擦的模式。只擦除碰到的部分時，還可以調整大小。 */
export function eraserPanel({ eraserMode, eraserMm }, onChange) {
  const choice = (mode, label) => {
    const input = h('input', { type: 'radio', name: 'eraser-mode', value: mode })
    input.checked = eraserMode === mode
    input.addEventListener('change', () => {
      size.hidden = mode !== 'partial'
      onChange({ eraserMode: mode })
    })
    return h('label', { class: 'choice' }, input, h('span', { text: label }))
  }
  const label = heading('')
  const circle = h('span', { class: 'eraser-circle' })
  const show = (mm) => {
    label.textContent = `大小 ${formatMm(mm)} 毫米`
    circle.style.width = circle.style.height = `${mm * PIXELS_PER_MM}px`
  }
  const input = slider('橡皮擦大小', ERASER_RANGE_MM, 0.5, (mm) => {
    show(snapEraser(mm))
    onChange({ eraserMm: snapEraser(mm) })
  })
  input.value = eraserMm
  show(eraserMm)
  const size = h('div', { class: 'panel-content' }, label, input,
    h('div', { class: 'paper-preview is-eraser', role: 'img', 'aria-label': '橡皮擦的大小' }, circle))
  size.hidden = eraserMode !== 'partial'
  return h('div', { class: 'panel-content' },
    h('div', { role: 'radiogroup', 'aria-label': '橡皮擦' }, choice('stroke', '擦除整筆'), choice('partial', '只擦除碰到的部分')),
    size)
}

/** 選取的筆跡的顏色與粗細。不一致時 style 的項目是 null。penColors 是工具列的常用色。選取的全部是螢光筆時，只換成螢光筆的顏色與粗細。 */
export function stylePanel(style, penColors, onChange, isHighlighter = false) {
  let current = style
  const change = (part) => {
    current = { ...current, ...part }
    update()
    onChange(part)
  }
  const colorLabel = heading('')
  const colors = swatches([...new Set([...(isHighlighter ? HIGHLIGHTER_COLORS : COMMON_COLORS), ...penColors])], (color) => change({ color }))
  const widthLabel = heading('')
  const widths = widthChips((mm) => change({ widthMicrometers: micrometers(mm) }), isHighlighter ? HIGHLIGHTER_WIDTHS_MM : undefined)
  const lines = lineChips((line) => change({ line }))
  function update() {
    colorLabel.textContent = current.color === null ? '顏色（目前不一致）' : '顏色'
    colors.update(current.color)
    // 縮放過的筆跡，粗細可能不是下面的任何一個。
    widthLabel.textContent = current.widthMicrometers === null
      ? '粗細（目前不一致）'
      : `粗細 ${formatMm(current.widthMicrometers / 1000)} 毫米`
    widths.update(current.widthMicrometers)
    lines.update(current.line)
  }
  update()
  return h('div', { class: 'panel-content' }, colorLabel, colors.node, widthLabel, widths.node, ...(isHighlighter ? [] : [heading('線型'), lines.node]))
}
