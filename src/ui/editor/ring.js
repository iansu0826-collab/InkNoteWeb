/**
 * 環狀選單的畫面（RingMenu.kt、RingCenter.kt）：手指按住頁面，在手指旁邊展開。視窗太小時改用長方形的面板（PenMenu.kt）。
 *
 * 蓋住整個編輯畫面，所以開著時不會寫到紙上。觸碰範圍一律在最終位置，只有看到的樣子（.ring-look）在動，不必等動畫結束。
 */
import { cssColor } from '../../core/pens.js'
import { PALM_CONTACT_MM } from '../../view/gestures.js'
import { h } from '../library/dom.js'
import { MOTION, play } from '../motion.js'
import { icon, svg } from './icons.js'
import { colorPicker, linePreview, penPanel, PIXELS_PER_MM } from './panels.js'
import { formatMm, isEraser, onPaper, slotsOf } from './prefs.js'
import {
  arcContains, HandFilter, penMenuPosition, ringAngle, ringCenter, ringOffset, SLIDER_REACH, sliderAngle, sliderValue, springAt, SPRING_MILLIS,
  turnBetween,
} from './ring-geometry.js'
import { arcOf, LINE_LABELS, pressureOf, ringContent, RingState, SUB } from './ring-items.js'

/** 第一層的外緣，以及兩圈按鈕所在的半徑。 */
const INNER_RADIUS = 120
const INNER_BUTTONS = 93
const OUTER_BUTTONS = 146
/** 外圈的底色有多寬。 */
const BAND = 52
/** 展開外圈之後與邊緣的留白。開啟時就依這個大小往內移，展開時才不會跳動。 */
const REACH = OUTER_BUTTONS + BAND / 2 + 8
/** 按鈕剛開始比圓盤小很多，太早出現會擠成一團。 */
const BUTTONS_FROM = 0.35
const PEN_GAP = 24
const LONG_PRESS_MILLIS = 500
/** 按住途中移動超過這個距離就不算長按；打開選單的手指超過時才算滑到某一格。 */
const SLOP = 10
const PREVIEW = 116

const samples = (count, at) => Array.from({ length: count + 1 }, (_, i) => at(i / count))
const clamp = (value, low, high) => Math.min(Math.max(value, low), high)
const arcPath = (from, to, radius) => {
  const a = ringOffset(from, radius), b = ringOffset(to, radius)
  return `M${a.x},${a.y}A${radius},${radius} 0 ${to - from > 180 ? 1 : 0} 1 ${b.x},${b.y}`
}

/**
 * @param root 整個編輯畫面。main 是下面的內容，開著時不可操作。
 * @param at 手指的位置 { x, y, pointerId }（clientX、clientY）。
 * @param {object} options
 * @param options.prefs 回傳目前的偏好。
 * @param options.run 見 ring-items.js 的 ringContent。
 * @param {() => void} options.onClose 開始關閉，下面已經可以操作。
 * @returns {{ update: () => void, close: () => void }} 工具、顏色或復原改變後呼叫 update。
 */
export function mountRing(root, main, at, { prefs, controller, run, onClose }) {
  const listeners = new AbortController(), { signal } = listeners
  const style = getComputedStyle(root), safe = (side) => parseFloat(style.getPropertyValue(`--safe-${side}`)) || 0
  const box = root.getBoundingClientRect()
  const area = { left: safe('left'), top: safe('top'), right: box.width - safe('right'), bottom: box.height - safe('bottom') }
  const size = { width: area.right - area.left, height: area.bottom - area.top }
  const pressedAt = { x: at.x - box.left, y: at.y - box.top }
  const cover = h('div', { class: 'ring-cover', role: 'dialog', 'aria-label': '筆的設定', tabindex: '-1' })
  const isSmall = Math.min(size.width, size.height) < REACH * 2
  let isClosing = false
  // 這兩項會接著打開別的東西，所以先關閉。
  const actions = { ...run, pickFromPage(key) { close(); run.pickFromPage(key) }, insertPart() { close(); run.insertPart() } }

  const menu = isSmall ? panel() : wheel()

  function close() {
    if (isClosing) return
    isClosing = true
    listeners.abort()
    clearTimeout(press?.timer)
    // 淡出中就能操作下面。
    cover.inert = true
    main.inert = false
    menu.fade(() => cover.remove())
    onClose()
  }

  // ---- 放不下時的面板 ----

  function panel() {
    if (controller.state.tool !== 'pen') actions.tool('pen')
    const node = h('div', { class: 'editor-panel' },
      penPanel(prefs().pen, (part) => actions.useStyle({ pen: { ...prefs().pen, ...part } }, 'pen'), () => actions.pickFromPage('pen')))
    cover.append(node)
    return {
      update() {},
      fade: (onDone) => onDone(),
      isOutside: (_, target) => !node.contains(target),
      place() {
        node.style.maxHeight = `${size.height}px`
        const to = penMenuPosition({ x: pressedAt.x - area.left, y: pressedAt.y - area.top }, { width: node.offsetWidth, height: node.offsetHeight }, size, PEN_GAP)
        Object.assign(node.style, { left: `${area.left + to.x}px`, top: `${area.top + to.y}px` })
      },
    }
  }

  // ---- 環狀選單 ----

  function wheel() {
    const center = ringCenter(pressedAt, area, REACH)
    const state = new RingState()
    let content = null, shownSub = null, openedAt = 0
    const picker = colorPicker((color) => {
      const { key, style: old } = slotsOf(prefs(), controller.state.tool)
      // 螢光筆的不透明度不變。
      actions.useStyle({ [key]: { ...old, color: (color & 0xffffff) | (old.color & (0xff << 24)) } }, key)
      update()
    })
    const [paletteDisc] = picker.nodes
    paletteDisc.classList.add('ring-palette')
    const disc = h('div', { class: 'ring-disc' })
    const drawing = svg('svg', { class: 'ring-drawing', viewBox: `${-REACH} ${-REACH} ${REACH * 2} ${REACH * 2}`, 'aria-hidden': 'true' })
    const hit = svg('path', { class: 'ring-hit', d: arcPath(-SLIDER_REACH - 4, SLIDER_REACH + 4, OUTER_BUTTONS), 'stroke-width': BAND, role: 'slider', tabindex: '0' })
    const slide = svg('svg', { class: 'ring-slide', viewBox: `${-REACH} ${-REACH} ${REACH * 2} ${REACH * 2}` }, hit)
    const picture = h('span', { class: 'ring-look ring-picture' })
    const middle = h('button', { type: 'button', class: 'ring-center', on: { click: () => { if (state.sub === null) close(); else { state.collapse(); update() } } } }, picture)
    const inner = h('div', { class: 'ring-group' }), outer = h('div', { class: 'ring-group' })
    const node = h('div', { class: 'ring' }, drawing, disc, inner, outer, slide, middle, paletteDisc)
    Object.assign(node.style, { left: `${center.x}px`, top: `${center.y}px` })
    cover.append(node)

    // -- 動畫 --

    /** 按鈕途中的樣子，turn 是還要轉幾度。 */
    const place = ({ angle }, radius, turn, scale, opacity) => {
      const from = ringOffset(angle + turn, radius * scale), to = ringOffset(angle, radius)
      return { transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(${scale})`, opacity: clamp(opacity, 0, 1) }
    }
    /** progress 是途中各展開了多少。 */
    function animate(progress, duration, onDone) {
      const scales = progress.map((it) => ({ transform: `scale(${it})` }))
      for (const it of [disc, picture, drawing, slide]) play(it, scales, duration, undefined, 'linear')
      if (isClosing) play(paletteDisc, scales, duration, undefined, 'linear')
      for (const it of inner.children) play(it.firstChild, progress.map((p) => place(it.item, INNER_BUTTONS, -90 * (1 - p), p, (p - BUTTONS_FROM) * 2.5)), duration, undefined, 'linear')
      if (isClosing) for (const it of outer.children) play(it.firstChild, progress.map((p) => place(it.item, OUTER_BUTTONS, 0, p, 1)), duration, undefined, 'linear')
      if (onDone) play(node, [{ opacity: 1 }, { opacity: 0 }], duration, onDone, 'linear')
    }
    /** 外圈由點的那一格往兩側展開。 */
    function expand() {
      const frames = samples(8, (p) => p)
      play(drawing, frames.map((p) => ({ transform: `scale(${0.72 + 0.28 * p})`, opacity: p })), MOTION.RING_EXPAND)
      play(slide, frames.map((p) => ({ transform: `scale(${p})` })), MOTION.RING_EXPAND)
      for (const it of outer.children) {
        const turn = turnBetween(it.item.angle, state.origin)
        play(it.firstChild, frames.map((p) => place(it.item, OUTER_BUTTONS, turn * (1 - p), p, p)), MOTION.RING_EXPAND)
      }
    }

    // -- 內容 --

    function update() {
      const { tool, canUndo, canRedo } = controller.state
      const current = prefs(), { style: pen } = slotsOf(current, tool)
      picker.update(pen.color | (0xff << 24))
      content = ringContent({ prefs: current, tool, canUndo, canRedo, state, picked: picker.picked, pick: picker.pick, run: actions })
      showButtons(inner, content.inner, INNER_BUTTONS, 48, '')
      // 常用顏色有十幾個，要小一點才排得下。
      showButtons(outer, content.outer, OUTER_BUTTONS, content.outer.length > 9 ? 36 : 48, state.sub)
      showOuter()
      const isPalette = state.sub === SUB.PALETTE
      paletteDisc.hidden = !isPalette
      middle.hidden = isPalette
      middle.setAttribute('aria-label', state.sub === null ? '關閉選單' : '收起選項')
      picture.replaceChildren(...centerPicture(current, tool, state.sub, content.slider))
      if (shownSub !== state.sub) {
        shownSub = state.sub
        if (shownSub !== null) expand()
      }
      // 換頁後按過的按鈕已經不在了。
      if (!cover.contains(document.activeElement)) cover.focus({ preventScroll: true })
    }

    /** 沿用還在的按鈕，焦點與按住的動作才不會中斷。 */
    function showButtons(group, items, radius, diameter, page) {
      const old = new Map([...group.children].map((it) => [it.dataset.key, it]))
      let next = group.firstChild
      for (const item of items) {
        const key = `${page}/${item.angle}`
        const node = old.get(key) ?? makeButton(key, item.angle, radius)
        old.delete(key)
        showItem(node, item, diameter)
        if (node === next) next = next.nextSibling
        else group.insertBefore(node, next)
      }
      for (const node of old.values()) node.remove()
    }
    function makeButton(key, angle, radius) {
      const node = h('button', { type: 'button', class: 'ring-button', 'data-key': key }, h('span', { class: 'ring-look' }, h('span', { class: 'ring-face' })))
      const to = ringOffset(angle, radius)
      Object.assign(node.style, { left: `${to.x}px`, top: `${to.y}px` })
      node.addEventListener('click', () => { node.item.run(); if (!isClosing) update() })
      // 鍵盤的選單鍵或滑鼠右鍵，與長按相同。
      node.addEventListener('contextmenu', () => longRun(node))
      return node
    }
    function showItem(node, item, diameter) {
      const face = node.firstChild.firstChild, drawn = JSON.stringify(item.icon)
      if (node.drawn !== drawn) { node.drawn = drawn; face.replaceChildren(iconOf(item.icon)) }
      node.item = item
      node.style.width = node.style.height = `${diameter}px`
      node.disabled = !item.isEnabled
      node.setAttribute('aria-label', item.label)
      if (item.opens) node.setAttribute('aria-expanded', String(item.isOn))
      if (item.role === 'choice') node.setAttribute('aria-pressed', String(item.isOn))
      if (item.role === 'switch') { node.setAttribute('role', 'switch'); node.setAttribute('aria-checked', String(item.isOn)) }
      if (item.longRun) node.setAttribute('aria-description', '長按可以更換或刪除')
      face.classList.toggle('is-on', item.isOn && !('swatch' in item.icon))
      face.classList.toggle('is-chosen', item.isOn && item.role !== 'button')
    }
    function longRun(node) {
      if (!node.item?.longRun) return false
      node.item.longRun()
      update()
      return true
    }

    function showOuter() {
      const arc = arcOf(content.outer), { slider } = content
      const line = (width, color) => svg('path', { d: arcPath(arc.from, arc.to, OUTER_BUTTONS), fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linecap': 'round' })
      drawing.replaceChildren(...(arc ? [line(BAND + 2, '#515153'), line(BAND, '#252527')] : []))
      slide.toggleAttribute('hidden', !slider)
      if (!slider) return slide.replaceChildren(hit)
      const [low, high] = slider.range
      const dot = (value, radius, attributes) => {
        const p = ringOffset(sliderAngle(clamp(value, low, high), slider.range), OUTER_BUTTONS)
        return svg('circle', { cx: p.x, cy: p.y, r: radius, ...attributes })
      }
      const shades = slider.colors && svg('linearGradient', { id: 'ring-shades', gradientUnits: 'userSpaceOnUse', x1: -OUTER_BUTTONS, x2: OUTER_BUTTONS, y1: 0, y2: 0 },
        ...slider.colors.map((color, i, all) => svg('stop', { offset: i / (all.length - 1), 'stop-color': cssColor(color) })))
      const track = svg('path', {
        d: arcPath(-SLIDER_REACH, SLIDER_REACH, OUTER_BUTTONS), fill: 'none', stroke: shades ? 'url(#ring-shades)' : '#777', 'stroke-width': shades ? 16 : 6, 'stroke-linecap': 'round',
      })
      const drawn = [...(shades ? [shades] : []), track, ...slider.ticks.map((it) => dot(it, 5, { fill: '#ddd' })),
        dot(slider.value, 12, { fill: '#87cff9', stroke: '#fff', 'stroke-width': 2 })]
      // hit 一直留在原處，拖動與焦點才不會中斷。
      for (const it of [...slide.children]) if (it !== hit) it.remove()
      hit.before(...drawn)
      for (const [name, value] of Object.entries({ label: slider.name, valuemin: low, valuemax: high, valuenow: slider.value, valuetext: slider.text })) hit.setAttribute(`aria-${name}`, value)
    }

    let dragging = null
    const slideTo = (event) => {
      const bounds = root.getBoundingClientRect()
      const degrees = ringAngle({ x: event.clientX - bounds.left - center.x, y: event.clientY - bounds.top - center.y })
      content.slider?.change(sliderValue(degrees, content.slider.range, content.slider.ticks))
      update()
    }
    hit.addEventListener('pointerdown', (event) => {
      if (dragging !== null) return
      dragging = event.pointerId
      hit.setPointerCapture(event.pointerId)
      slideTo(event)
    })
    hit.addEventListener('pointermove', (event) => { if (event.pointerId === dragging) slideTo(event) })
    hit.addEventListener('lostpointercapture', () => { dragging = null })
    hit.addEventListener('keydown', (event) => {
      const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key], { slider } = content
      if (!by || !slider) return
      event.preventDefault()
      slider.change(clamp(slider.value + by * slider.step, ...slider.range))
      update()
    })

    return {
      update, longRun,
      fade(onDone) {
        // 展開途中關閉時，從當時的大小接著縮小。
        const from = springAt(performance.now() - openedAt)
        animate(samples(6, (f) => from * (1 - 0.4 * f * f)), MOTION.RING_CLOSE, onDone)
      },
      isOutside({ x, y }) {
        const offset = { x: x - center.x, y: y - center.y }, distance = Math.hypot(offset.x, offset.y), arc = arcOf(content.outer)
        // 按鈕之間的空隙也算在選單上。
        return distance > INNER_RADIUS && !(distance <= OUTER_BUTTONS + BAND / 2 && arc && arcContains(arc, ringAngle(offset), 10))
      },
      place() {
        update()
        openedAt = performance.now()
        animate(samples(24, (f) => springAt(f * SPRING_MILLIS)), SPRING_MILLIS)
      },
    }
  }

  // ---- 觸碰 ----

  const hands = new HandFilter()
  hands.ignores({ type: 'pointerdown', pointerType: 'touch', pointerId: at.pointerId }, Infinity)
  /** 打開選單的手指還沒離開，可以直接滑到一格再放開。 */
  let opener = { id: at.pointerId, hasMoved: false }
  /** 按住的地方。{ id, x, y, isBackdrop, timer } */
  let press = null
  let ignoresClick = false
  let lit = null

  const buttonAt = (event) => document.elementFromPoint(event.clientX, event.clientY)?.closest('.ring-button:not(:disabled)') ?? null
  const isOutside = (event) => menu.isOutside({ x: event.clientX - box.left, y: event.clientY - box.top }, event.target)
  function light(button) {
    if (button === lit) return
    lit?.classList.remove('is-lit')
    lit = button
    lit?.classList.add('is-lit')
  }

  function onPointer(event) {
    const { type, pointerId: id } = event
    if (hands.ignores(event, PALM_CONTACT_MM * PIXELS_PER_MM)) {
      event.stopPropagation()
      ignoresClick = true
      if (opener?.id === id) { opener = null; light(null) }
      if (press?.id === id) { clearTimeout(press.timer); press = null }
      return
    }
    if (type === 'pointerdown') return onDown(event)
    if (type === 'pointermove') {
      if (press?.id === id && Math.hypot(event.clientX - press.x, event.clientY - press.y) > SLOP) clearTimeout(press.timer)
      if (opener?.id === id) opener.hasMoved ||= Math.hypot(event.clientX - at.x, event.clientY - at.y) > SLOP
      // 手指滑過與筆懸停時，那一格變亮。
      if (opener?.id === id ? opener.hasMoved : event.pointerType !== 'touch') light(buttonAt(event))
      return
    }
    if (type === 'pointerleave') { if (event.pointerType !== 'touch') light(null); return }
    const wasOpener = opener?.id === id ? opener : null, wasPress = press?.id === id ? press : null
    if (wasOpener) { opener = null; light(null) }
    if (wasPress) { clearTimeout(press.timer); press = null }
    if (type === 'pointercancel') return
    if (wasOpener?.hasMoved) {
      const button = buttonAt(event)
      if (button) button.click()
      else if (isOutside(event)) close()
    } else if (wasPress?.isBackdrop && isOutside(event)) close()
  }

  function onDown(event) {
    ignoresClick = false
    if (!cover.contains(event.target) || press) return
    const button = event.target.closest('.ring-button')
    const isBackdrop = !event.target.closest('button, input, .ring-hit, .disc, .editor-panel')
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, isBackdrop, timer: 0 }
    // 常用顏色長按是更換或刪除；中央與空白的地方再長按就關閉。
    if (!button?.item.longRun && !isBackdrop && !event.target.closest('.ring-center')) return
    press.timer = setTimeout(() => {
      ignoresClick = true
      press = null
      if (button) menu.longRun(button)
      else close()
    }, LONG_PRESS_MILLIS)
  }

  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) document.addEventListener(type, onPointer, { capture: true, signal })
  cover.addEventListener('pointerleave', onPointer, { signal })
  cover.addEventListener('click', (event) => {
    // 鍵盤與螢幕閱讀器的點擊沒有次數。
    if (ignoresClick && event.detail > 0) { event.preventDefault(); event.stopPropagation() }
  }, { capture: true })
  // 點外面關閉後，瀏覽器補上的點擊不可落到下面的工具列。
  cover.addEventListener('touchstart', (event) => { if (event.cancelable && !event.target.closest('button, input')) event.preventDefault() }, { passive: false })
  cover.addEventListener('contextmenu', (event) => event.preventDefault())
  // 旋轉或改變視窗大小後，位置已經不對了。
  window.addEventListener('resize', close, { signal })

  main.inert = true
  root.append(cover)
  // 改由選單接收這根手指，畫布不會再收到它的移動。
  try { cover.setPointerCapture(at.pointerId) } catch { /* 手指剛好離開 */ }
  menu.place()
  cover.focus({ preventScroll: true })
  return { update: () => { if (!isClosing) menu.update() }, close }
}

// ---- 圖示與中央 ----

const LINE_DASHES = { solid: null, dashed: '4 5.5', dotted: '0.1 6' }

function iconOf({ picture, line, swatch, dot, color, number }) {
  if (picture) return icon(picture)
  if (line) {
    return svg('svg', { class: 'icon', viewBox: '0 0 24 24', 'aria-hidden': 'true' },
      svg('path', { d: 'M3,12H21', stroke: 'currentColor', 'stroke-width': 3, 'stroke-linecap': 'round', ...(LINE_DASHES[line] && { 'stroke-dasharray': LINE_DASHES[line] }) }))
  }
  if (number) return h('span', { class: 'ring-number', text: number })
  const node = h('span', { class: dot ? 'ring-dot' : 'color-dot' })
  if (!dot) { node.style.background = cssColor(swatch); return node }
  const inside = h('span')
  inside.style.width = inside.style.height = `${dot}px`
  if (color === null) inside.className = 'is-empty'
  else inside.style.background = cssColor(color)
  node.append(inside)
  return node
}

/** 中央：平常是目前的工具，調整時是白紙上實際尺寸的預覽。 */
function centerPicture(prefs, tool, sub, slider) {
  const { key, style } = slotsOf(prefs, tool), isMarker = key === 'highlighter'
  const width = `${formatMm(style.widthMicrometers / 1000)} 毫米`
  const text = slider?.text ?? { [SUB.LINE]: LINE_LABELS[prefs.pen.line], [SUB.WIDTH_SLOTS]: width }[sub]
  if (text) return [h('span', { class: 'ring-preview' }, preview(prefs, tool, style, isMarker), h('span', { class: 'ring-text', text }))]
  if (tool !== 'pen' && !isMarker) return [icon(isEraser(tool) ? 'eraser' : tool)]
  return [penPicture(cssColor(onPaper(style.color)), isMarker), h('span', { class: 'ring-text', text: formatMm(style.widthMicrometers / 1000) })]
}

/** 太粗的部分會超出圓外。 */
function preview(prefs, tool, style, isMarker) {
  const y = PREVIEW * 0.42
  if (!isEraser(tool) && !isMarker) {
    const line = linePreview(y * 2, PREVIEW)
    line.update(style, pressureOf(style))
    return line.node.firstChild
  }
  return svg('svg', { width: PREVIEW, height: PREVIEW, viewBox: `0 0 ${PREVIEW} ${PREVIEW}` }, isMarker
    ? svg('path', { d: `M32,${y}H${PREVIEW - 32}`, stroke: cssColor(onPaper(style.color)), 'stroke-width': (style.widthMicrometers / 1000) * PIXELS_PER_MM, 'stroke-linecap': 'round' })
    : svg('circle', { cx: PREVIEW / 2, cy: y, r: (prefs.eraserMm * PIXELS_PER_MM) / 2, fill: '#ccc', stroke: '#444', 'stroke-width': 1 }))
}

/** 筆尖朝上的筆，筆尖與色環是目前的顏色。 */
function penPicture(color, isMarker) {
  const half = isMarker ? 20 : 15, neck = isMarker ? 10 : 5
  const shape = (d, fill) => svg('path', { d, fill })
  return svg('svg', { class: 'ring-pen', viewBox: '-66 -66 132 132', 'aria-hidden': 'true' },
    shape(`M${-half},-4H${half}V76H${-half}z`, '#8f9499'), shape(`M${-half},-4h6V76h-6z`, '#6d7277'),
    shape(`M${-half},-4L${-neck},-38H${neck}L${half},-4z`, '#8f9499'),
    shape(isMarker ? 'M-9,-38V-48L9,-55V-38z' : 'M-5,-38L0,-54L5,-38z', color),
    shape(`M${-half},8H${half}V21H${-half}z`, color))
}
