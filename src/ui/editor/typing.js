/**
 * 直接在頁面上打字：輸入欄位、右側調整寬度的把手與設定列。內容、復原與存檔見 app/text-typing.js。
 *
 * 用一般的 textarea，注音選字與螢幕鍵盤才不會出錯，不要改成 contenteditable。它以頁面單位排版再整個縮放，任何比例下換行都相同。
 * shortcut: 一個欄位只有一種格式，同一框有多種時途中只顯示游標處的，完成後才顯示正確的樣子。要途中就正確，需要自己畫字與游標。
 */
import { cssColor } from '../../core/pens.js'
import { BOLD, IS_TALL, ITALIC, MAX_SIZE, MAX_TEXT_LENGTH, MIN_SIZE, SHORT, TALL, TEXT_SCALE, formatAt, formatTextSize, steppedSize } from '../../edit/text.js'
import { FAMILY } from '../../engine/text.js'
import { h } from '../library/dom.js'
import { fadeIn } from '../motion.js'
import { hexOf } from './color.js'
import { icon } from './icons.js'

/** 常用的字體大小，單位是 pt。 */
const COMMON_SIZES = [10, 12, 14, 18, 24, 36]
const ALIGNS = [['left', '靠左'], ['center', '置中'], ['right', '靠右']]

/**
 * 打字途中設定列暫時取代 title（上排的內容），高度相同，畫布才不會移動。colors() 是可以選的顏色。
 * onStyle({ format, align }) 在使用者改變格式後呼叫，供下次使用。回傳 { update(state), destroy() }，狀態改變時要立刻呼叫 update。
 */
export function mountTyping(stage, title, { controller, colors, onStyle }) {
  const listeners = new AbortController()
  const { signal } = listeners
  let shown = null // { key, input, box }

  // ---- 設定列 ----

  /** 不可搶走輸入欄位的焦點，否則鍵盤會收起來。 */
  const keepsFocus = { pointerdown: (event) => event.preventDefault(), mousedown: (event) => event.preventDefault() }
  const button = (label, run, className, ...content) => h('button', { type: 'button', class: className, 'aria-label': label, title: label, on: { ...keepsFocus, click: run } }, ...content)
  const iconButton = (name, label, run) => button(label, run, 'icon-button', icon(name))
  const selected = () => (shown ? [shown.input.selectionStart, shown.input.selectionEnd] : [])
  function change(next) {
    controller.setTextFormat(next, ...selected())
    onStyle(controller.state.textStyle)
  }
  const resize = (sizeOf) => change(([points, style, argb]) => [sizeOf(points), style, argb])
  const smaller = button('縮小一點', () => resize((now) => steppedSize(now, -1)), 'icon-button text-step', '−')
  const larger = button('放大一點', () => resize((now) => steppedSize(now, 1)), 'icon-button text-step', '＋')
  const size = button('文字大小', () => { sizes.hidden = !sizes.hidden; sizes.style.left = `${size.getBoundingClientRect().left - bar.getBoundingClientRect().left}px` }, 'button is-plain text-size')
  const sizeChips = COMMON_SIZES.map((points) => button(`${points} pt`, () => { sizes.hidden = true; resize(() => points * 100) }, 'chip', String(points)))
  const sizes = h('div', { class: 'text-sizes chips', role: 'group', 'aria-label': '常用大小' }, ...sizeChips)
  sizes.hidden = true
  document.addEventListener('pointerdown', ({ target }) => { if (!sizes.contains(target) && !size.contains(target)) sizes.hidden = true }, { capture: true, signal })
  const toggle = (name, label, bit) => iconButton(name, label, () => {
    const isOn = controller.state.textStyle.format[1] & bit
    change(([points, style, argb]) => [points, isOn ? style & ~bit : style | bit, argb])
  })
  const bold = toggle('bold', '粗體', BOLD), italic = toggle('italic', '斜體', ITALIC)
  const colorButtons = h('div', { class: 'editor-slots', role: 'group', 'aria-label': '文字顏色' })
  let shownColors = ''
  function showColors(current) {
    // 黑色一直都有，常用顏色可能全部換掉了。
    const all = [...new Set([...colors(), 0xff000000 | 0])]
    if (shownColors !== String(all)) {
      shownColors = String(all)
      colorButtons.replaceChildren(...all.map((argb) => {
        const dot = h('span', { class: 'color-dot' })
        dot.style.background = cssColor(argb)
        return button(`顏色 ${hexOf(argb)}`, () => change(([points, style]) => [points, style, argb]), 'color-slot', dot)
      }))
    }
    all.forEach((argb, i) => colorButtons.children[i].setAttribute('aria-pressed', String(argb === current)))
  }
  const aligns = ALIGNS.map(([value, label]) => [value, iconButton(`align-${value}`, label, () => { controller.setTextAlign(value); onStyle(controller.state.textStyle) })])
  const divider = () => h('span', { class: 'text-divider', 'aria-hidden': 'true' })
  const bar = h('div', { class: 'editor-typing-bar', role: 'toolbar', 'aria-label': '文字格式' },
    h('div', { class: 'typing-items' }, smaller, size, larger, divider(), bold, italic, divider(), colorButtons, divider(), ...aligns.map(([, it]) => it)),
    h('button', { type: 'button', class: 'button is-plain', text: '完成', on: { click: () => controller.finishTyping() } }), sizes)
  bar.hidden = true
  title.after(bar)

  // ---- 文字框 ----

  function open({ key, width, caret, content }) {
    const input = h('textarea', { class: 'typing-input', maxlength: MAX_TEXT_LENGTH, rows: 1, 'aria-label': '文字框的內容', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' })
    const handle = h('div', { class: 'typing-handle', role: 'presentation' })
    const box = h('div', { class: 'typing-box' }, input, handle)
    shown = { key, input, box }
    input.value = content.text
    input.addEventListener('input', (event) => { controller.typeText(input.value, input.selectionEnd, event.isComposing); reveal() })
    input.addEventListener('compositionend', () => controller.typeText(input.value, input.selectionEnd, false))
    for (const name of ['select', 'keyup', 'click']) {
      input.addEventListener(name, () => {
        const { selectionStart: from, selectionEnd: to } = input
        controller.showTextFormat(formatAt(controller.state.typing?.content ?? { runs: [] }, from < to ? from : Math.max(0, from - 1)))
      })
    }
    // 工具的快捷鍵在打字時不可作用。
    input.addEventListener('keydown', (event) => {
      event.stopPropagation()
      if (event.isComposing) return
      const letter = event.key.toLowerCase(), isCommand = event.metaKey || event.ctrlKey
      const run = event.key === 'Escape' ? () => controller.finishTyping()
        : isCommand && letter === 'z' ? () => (event.shiftKey ? controller.redo() : controller.undo())
        : isCommand && letter === 'y' ? () => controller.redo() : null
      if (run) { event.preventDefault(); run() }
    })
    let drag = null
    handle.addEventListener('pointerdown', (event) => {
      event.preventDefault()
      handle.setPointerCapture(event.pointerId)
      drag = { x: event.clientX, width: controller.state.typing.width, isStep: true }
    })
    handle.addEventListener('pointermove', (event) => {
      if (!drag) return
      controller.setTextWidth(drag.width + (event.clientX - drag.x) / controller.state.typingAt.scale, drag.isStep)
      drag.isStep = false
    })
    for (const name of ['pointerup', 'pointercancel']) handle.addEventListener(name, () => { drag = null })
    stage.append(box)
    box.style.width = `${width}px`
    // 要在同一次觸碰裡，iPad 才會跳出鍵盤。
    input.focus({ preventScroll: true })
    input.setSelectionRange(caret, caret)
  }

  function update({ typing, typingAt, textStyle }) {
    if (bar.hidden === Boolean(typing)) {
      bar.hidden = !typing
      title.hidden = !bar.hidden
      sizes.hidden = true
      fadeIn(typing ? bar : title)
    }
    if (shown && shown.key !== typing?.key) { shown.box.remove(); shown = null }
    if (!typing) return
    const [points, style, argb] = textStyle.format
    size.textContent = `${formatTextSize(points)} pt`
    COMMON_SIZES.forEach((it, i) => sizeChips[i].setAttribute('aria-pressed', String(it * 100 === points)))
    smaller.disabled = points <= MIN_SIZE
    larger.disabled = points >= MAX_SIZE
    bold.setAttribute('aria-pressed', String(Boolean(style & BOLD)))
    italic.setAttribute('aria-pressed', String(Boolean(style & ITALIC)))
    showColors(argb)
    for (const [value, it] of aligns) it.setAttribute('aria-pressed', String(value === textStyle.align))
    const isNew = !shown
    if (isNew) open(typing)
    const { input, box } = shown, { content, width, caret } = typing
    // 復原時才會不同，選字途中不可改動。
    if (input.value !== content.text) { input.value = content.text; input.setSelectionRange(caret, caret) }
    const metrics = IS_TALL.test(content.text) ? TALL : SHORT
    Object.assign(input.style, {
      fontFamily: FAMILY, fontSize: `${points * TEXT_SCALE}px`, fontWeight: style & BOLD ? 'bold' : 'normal', fontStyle: style & ITALIC ? 'italic' : 'normal',
      lineHeight: String(metrics.ascent + metrics.descent), color: cssColor(argb), textAlign: content.align, height: '0',
    })
    box.style.width = `${width}px`
    input.style.height = `${input.scrollHeight}px`
    if (typingAt) box.style.transform = `translate(${typingAt.left}px, ${typingAt.top}px) scale(${typingAt.scale})`
    // 把手在畫面上的大小固定。
    if (typingAt) box.style.setProperty('--unit', `${1 / typingAt.scale}px`)
    if (isNew) reveal()
  }

  // ---- 螢幕鍵盤 ----

  /** 鍵盤蓋住畫布下方多少。Safari 會把整頁往上推，所以推回來，改由畫布捲動。 */
  function reveal() {
    if (!shown) return
    const { height = innerHeight, offsetTop = 0 } = window.visualViewport ?? {}
    if (offsetTop > 0 || scrollY > 0) window.scrollTo(0, 0)
    const covered = Math.max(0, stage.getBoundingClientRect().bottom - height)
    controller.revealTyping(shown.input.selectionEnd, covered)
  }
  window.visualViewport?.addEventListener('resize', reveal, { signal })

  return { update, destroy() { listeners.abort(); shown?.box.remove(); bar.remove() } }
}
