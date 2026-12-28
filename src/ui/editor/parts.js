/** 插入電路符號的對話框。 */
import { PART_CATEGORIES, hasInputChoice, partLines } from '../../recognize/parts.js'
import { symbolLabel } from '../../recognize/symbols.js'
import { openDialog } from '../dialog.js'
import { h } from '../library/dom.js'
import { linesThumbnail } from './icons.js'

/** 回傳線條（以原點為中心，頁面單位），取消時為 null。 */
export async function askPart() {
  let quarterTurns = 0
  let isMirrored = false
  const inputs = h('select', { 'aria-label': '邏輯閘的輸入數' }, ...[2, 3, 4, 5].map((n) => h('option', { value: String(n), text: `${n} 個輸入` })))
  const linesOf = (symbol) => partLines(symbol, { inputs: Number(inputs.value), quarterTurns, isMirrored })
  const chosen = new AbortController()
  let lines = null
  const list = h('div', { class: 'part-list' })
  function show() {
    list.replaceChildren(...PART_CATEGORIES.flatMap(([label, symbols]) => [
      h('h3', { class: 'panel-heading', text: label }),
      h('div', { class: 'part-grid' }, ...symbols.map((symbol) => h('button', {
        type: 'button', class: 'suggestion', on: { click: () => { lines = linesOf(symbol); chosen.abort() } },
      }, linesThumbnail(linesOf(symbol), 64, 48), h('span', { text: symbolLabel(symbol, hasInputChoice(symbol) ? Number(inputs.value) : undefined) })))),
    ]))
  }
  inputs.addEventListener('change', show)
  const mirror = h('button', { type: 'button', class: 'button', text: '鏡射', 'aria-pressed': 'false', on: { click: () => {
    isMirrored = !isMirrored
    mirror.setAttribute('aria-pressed', String(isMirrored))
    show()
  } } })
  show()
  await openDialog({
    title: '插入電路符號',
    body: h('div', { class: 'text-dialog' },
      h('div', { class: 'text-row' },
        h('button', { type: 'button', class: 'button', text: '轉 90 度', on: { click: () => { quarterTurns = (quarterTurns + 1) % 4; show() } } }), mirror, inputs),
      list),
    actions: [{ label: '取消' }],
    signal: chosen.signal,
  })
  return lines
}
