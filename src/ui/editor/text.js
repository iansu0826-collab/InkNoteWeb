/** 打字的對話框。用一般的輸入欄位，注音選字與螢幕鍵盤才不會出錯；格式在離開後顯示於頁面上。 */
import { BOLD, DEFAULT_FORMAT, ITALIC, MAX_TEXT_LENGTH, formatAt, reformatted, retyped } from '../../edit/text.js'
import { openDialog } from '../dialog.js'
import { h } from '../library/dom.js'
import { hexOf } from './color.js'

const SIZES = [10, 12, 14, 18, 24, 36, 48, 72]
const ALIGNS = [['left', '靠左'], ['center', '置中'], ['right', '靠右']]
const EMPTY = { text: '', align: 'left', runs: [], lines: [0] }

/** content 省略時是新的文字框，width 是文字框的寬（頁面單位）。回傳 { content, width }，取消時為 null。 */
export async function askText({ content = EMPTY, width = null } = {}) {
  let format = content.runs[0]?.slice(1) ?? [...DEFAULT_FORMAT]
  const input = h('textarea', { class: 'text-input', rows: 6, maxlength: MAX_TEXT_LENGTH, 'aria-label': '文字', autofocus: true })
  input.value = content.text
  const size = h('select', { 'aria-label': '大小' })
  const color = h('input', { type: 'color', 'aria-label': '顏色' })
  const align = h('select', { 'aria-label': '對齊' }, ...ALIGNS.map(([value, text]) => h('option', { value, text })))
  align.value = content.align
  const toggle = (text, bit) => h('button', { type: 'button', class: 'button', text, on: { click: () => change(([s, style, c]) => [s, format[1] & bit ? style & ~bit : style | bit, c]) } })
  const bold = toggle('粗體', BOLD), italic = toggle('斜體', ITALIC)
  const wide = width === null ? null : h('input', { type: 'text', inputmode: 'numeric', maxlength: 3, autocomplete: 'off', value: String(Math.round(width / 10)) })

  /** 有選取時只改選取的字，否則全部。 */
  function change(next) {
    const { selectionStart: from, selectionEnd: to } = input
    content = from < to ? reformatted(content, from, to, next) : reformatted(content, 0, content.text.length, next)
    format = next(format)
    show()
  }
  function show() {
    const points = format[0] / 100
    size.replaceChildren(...[...new Set([...SIZES, points])].sort((a, b) => a - b).map((value) => h('option', { value: String(value), text: `${value} pt` })))
    size.value = String(points)
    color.value = hexOf(format[2])
    bold.setAttribute('aria-pressed', String(Boolean(format[1] & BOLD)))
    italic.setAttribute('aria-pressed', String(Boolean(format[1] & ITALIC)))
  }
  input.addEventListener('input', () => { content = retyped(content, input.value, format) })
  // 選取改變時，顯示那裡的格式。
  for (const name of ['select', 'keyup', 'click']) {
    input.addEventListener(name, () => {
      const { selectionStart: from, selectionEnd: to } = input
      format = formatAt(content, from < to ? from : from - 1) ?? format
      show()
    })
  }
  size.addEventListener('change', () => change(([, style, argb]) => [Math.round(Number(size.value) * 100), style, argb]))
  color.addEventListener('change', () => change(([points, style]) => [points, style, Number(`0xff${color.value.slice(1)}`) | 0]))
  align.addEventListener('change', () => { content = { ...content, align: align.value } })
  wide?.addEventListener('input', () => wide.setCustomValidity(/^\d{1,3}$/.test(wide.value) && Number(wide.value) >= 5 ? '' : '請輸入 5 到 999'))
  show()
  const answer = await openDialog({
    title: width === null ? '插入文字' : '編輯文字',
    body: h('div', { class: 'text-dialog' }, input, h('div', { class: 'text-row' }, size, color, bold, italic, align),
      wide && h('label', { class: 'field' }, h('span', { text: '文字框的寬（毫米）' }), wide),
      h('p', { class: 'dialog-note', text: '先選取文字，就只改選取的部分；沒有選取時改全部。' })),
    actions: [{ label: '取消' }, { label: '完成', kind: 'primary', value: true }],
  })
  if (!answer) return null
  // 沒有改寬度時保留原本的值，不受毫米的四捨五入影響。
  const isSameWidth = wide && Number(wide.value) === Math.round(width / 10)
  return { content, width: wide && !isSameWidth ? Number(wide.value) * 10 : width }
}
