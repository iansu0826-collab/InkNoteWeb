/** 「插入電路符號」的面板（PartPanel.kt）。 */
import { PlacedPart } from '../../edit/placed-part.js'
import { INPUT_CHOICES, PART_CATEGORIES, directionLabel, directions, hasInputChoice } from '../../recognize/parts.js'
import { symbolName } from '../../recognize/symbols.js'
import { h } from '../library/dom.js'
import { extentOf, linesThumbnail } from './icons.js'

/** 旋轉的四個方向排在一起，放得下時鏡射的接在同一列。 */
const DIRECTIONS_PER_GROUP = 4

/** 各本筆記共用，才會記得上次選的分類；重開 App 後從頭開始。 */
let category = 0
let inputs = INPUT_CHOICES[0]

/** onInsert 收到選的元件與方向（見 edit/placed-part.js 的 part）。 */
export function partPanel(onInsert) {
  const content = h('div', { class: 'part-panel' })
  const chip = (text, isOn, run) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(isOn), text, on: { click: run } })
  /** 換了之後整個重建，焦點要留在同一個按鈕。 */
  function choose(change) {
    const index = [...content.querySelectorAll('.chip')].indexOf(document.activeElement)
    change()
    show()
    content.querySelectorAll('.chip')[index]?.focus({ preventScroll: true })
  }
  function show() {
    const [, symbols] = PART_CATEGORIES[category]
    content.replaceChildren(
      h('div', { class: 'part-chips', role: 'group', 'aria-label': '分類' },
        ...PART_CATEGORIES.map(([label], i) => chip(label, i === category, () => choose(() => { category = i })))),
      ...(symbols.some(hasInputChoice) ? [h('div', { class: 'part-chips', role: 'group', 'aria-label': '輸入數' },
        h('span', { class: 'panel-heading', text: '輸入數' }), ...INPUT_CHOICES.map((n) => chip(String(n), n === inputs, () => choose(() => { inputs = n }))))] : []),
      ...symbols.map((symbol) => symbolParts(symbol, onInsert)))
  }
  show()
  return content
}

/** 一種元件的名稱與每一個方向。 */
function symbolParts(symbol, onInsert) {
  const parts = directions(symbol, inputs).map((part) => ({ part, lines: PlacedPart.standard(part, { x: 0, y: 0 }).lines }))
  // 各方向用相同的比例，直的才不會比橫的大。
  const extent = Math.max(...parts.map(({ lines }) => extentOf(lines)))
  const groups = Array.from({ length: Math.ceil(parts.length / DIRECTIONS_PER_GROUP) }, (_, i) => parts.slice(i * DIRECTIONS_PER_GROUP, (i + 1) * DIRECTIONS_PER_GROUP))
  return h('div', {},
    h('h3', { class: 'panel-heading', text: symbolName(symbol) }),
    h('div', { class: 'part-directions' }, ...groups.map((group) => h('div', { class: 'part-group' }, ...group.map(({ part, lines }) =>
      h('button', { type: 'button', class: 'part-button', 'aria-label': `${symbolName(symbol)} ${directionLabel(part)}`, on: { click: () => onInsert(part) } },
        linesThumbnail(lines, 50, 50, extent)))))))
}
