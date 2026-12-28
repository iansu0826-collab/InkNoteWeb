/**
 * 直接在頁面上打字：輸入欄位、右側調整寬度的把手與設定列。內容、復原與存檔見 app/text-typing.js。
 *
 * 用一般的 textarea，注音選字與螢幕鍵盤才不會出錯，不要改成 contenteditable。它以頁面單位排版再整個縮放，任何比例下換行都相同。
 * shortcut: 一個欄位只有一種格式，同一框有多種時途中只顯示游標處的，完成後才顯示正確的樣子。要途中就正確，需要自己畫字與游標。
 */
import { cssColor } from '../../core/pens.js'
import { BOLD, IS_TALL, ITALIC, MAX_SIZE, MAX_TEXT_LENGTH, MIN_SIZE, SHORT, TALL, TEXT_SCALE, formatAt } from '../../edit/text.js'
import { FAMILY } from '../../engine/text.js'
import { h } from '../library/dom.js'
import { hexOf } from './color.js'
import { icon } from './icons.js'

const SIZES = [MIN_SIZE, 800, 1000, 1200, 1400, 1800, 2400, 3600, 4800, 7200, MAX_SIZE]
const ALIGNS = [['left', '靠左'], ['center', '置中'], ['right', '靠右']]

/** onStyle({ format, align }) 在使用者改變格式後呼叫，供下次使用。回傳 { update(state), setColor(argb), destroy() }，狀態改變時要立刻呼叫 update。 */
export function mountTyping(stage, { controller, onStyle }) {
  const listeners = new AbortController()
  const { signal } = listeners
  let shown = null // { key, input, box }

  // ---- 設定列 ----

  /** 不可搶走輸入欄位的焦點，否則鍵盤會收起來。 */
  const button = (name, label, run) => h('button', {
    type: 'button', class: 'icon-button', 'aria-label': label, title: label, on: { pointerdown: (event) => event.preventDefault(), mousedown: (event) => event.preventDefault(), click: run },
  }, icon(name))
  const selected = () => (shown ? [shown.input.selectionStart, shown.input.selectionEnd] : [])
  function change(next) {
    controller.setTextFormat(next, ...selected())
    onStyle(controller.state.textStyle)
  }
  const setColor = (argb) => change(([points, style]) => [points, style, argb])
  const resize = (find) => { const size = find(controller.state.textStyle.format[0]); if (size) change(([, style, argb]) => [size, style, argb]) }
  const smaller = button('minus', '縮小文字', () => resize((now) => SIZES.findLast((it) => it < now)))
  const larger = button('plus', '放大文字', () => resize((now) => SIZES.find((it) => it > now)))
  const size = h('output', { class: 'text-size', 'aria-label': '文字大小' })
  const toggle = (name, label, bit) => button(name, label, () => {
    const isOn = controller.state.textStyle.format[1] & bit
    change(([points, style, argb]) => [points, isOn ? style & ~bit : style | bit, argb])
  })
  const bold = toggle('bold', '粗體', BOLD), italic = toggle('italic', '斜體', ITALIC)
  const color = h('input', { type: 'color', class: 'text-color', 'aria-label': '文字顏色' })
  color.addEventListener('change', () => { setColor(Number(`0xff${color.value.slice(1)}`) | 0); shown?.input.focus({ preventScroll: true }) })
  const aligns = ALIGNS.map(([value, label]) => [value, button(`align-${value}`, label, () => { controller.setTextAlign(value); onStyle(controller.state.textStyle) })])
  const done = h('button', { type: 'button', class: 'button is-plain', text: '完成', on: { click: () => controller.finishTyping() } })
  const bar = h('div', { class: 'floating-bar editor-typing-bar', role: 'toolbar', 'aria-label': '文字格式' },
    h('div', { class: 'floating-items' }, smaller, size, larger, color, bold, italic, ...aligns.map(([, it]) => it)), done)
  bar.hidden = true
  stage.append(bar)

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

  function update({ tool, typing, typingAt, textStyle, readOnly }) {
    bar.hidden = readOnly || tool !== 'text'
    const [points, style, argb] = textStyle.format
    size.textContent = `${points / 100}`
    smaller.disabled = points <= MIN_SIZE
    larger.disabled = points >= MAX_SIZE
    bold.setAttribute('aria-pressed', String(Boolean(style & BOLD)))
    italic.setAttribute('aria-pressed', String(Boolean(style & ITALIC)))
    if (color.value !== hexOf(argb)) color.value = hexOf(argb)
    for (const [value, it] of aligns) it.setAttribute('aria-pressed', String(value === textStyle.align))
    done.hidden = !typing
    if (shown && shown.key !== typing?.key) { shown.box.remove(); shown = null }
    if (!typing) return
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

  return { update, setColor, destroy() { listeners.abort(); shown?.box.remove(); bar.remove() } }
}
