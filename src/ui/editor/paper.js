/** 換紙張大小的對話框。 */
import { MAX_SIDE, MIN_SIDE, PAPER_PRESETS, isPaper, paperName, samePaper } from '../../core/paper.js'
import { h } from '../library/dom.js'
import { openDialog } from '../dialog.js'

const FITS = [
  ['whole', '縮放', '整頁都看得到，比例不同時留白。'],
  ['fill', '填滿', '蓋滿紙張，比例不同時會超出。'],
  ['actual', '實際大小', '大小不變，放在紙張中央。'],
]

/** 毫米，小數最多一位。不正確時為 null。 */
export function parseSide(text) {
  const units = /^\d{1,4}(\.\d)?$/.test(text.trim()) ? Math.round(Number(text) * 10) : NaN
  return units >= MIN_SIDE && units <= MAX_SIDE ? units : null
}

const radio = (name, value, label, isOn) => {
  const input = h('input', { type: 'radio', name, value })
  input.checked = isOn
  return h('label', { class: 'choice' }, input, h('span', { text: label }))
}
const picked = (node) => node.querySelector('input:checked').value

/** 選擇紙張的欄位，一開始是 current。nodes 放進對話框裡，paper() 是目前的選擇，輸入不正確時對話框的按鈕不能按。 */
export function paperPicker(current) {
  const preset = PAPER_PRESETS.find((it) => samePaper(it, current) || samePaper({ width: it.height, height: it.width }, current))
  const select = h('select', {}, ...PAPER_PRESETS.map((it) => h('option', { value: it.label, text: `${it.label}　${Math.round(it.width / 10)}×${Math.round(it.height / 10)}` })),
    h('option', { value: '', text: '自訂…' }))
  select.value = preset?.label ?? ''
  const side = (label, value) => {
    const input = h('input', { type: 'text', inputmode: 'decimal', maxlength: 6, autocomplete: 'off', value: String(value / 10) })
    return { input, node: h('label', { class: 'field' }, h('span', { text: `${label}（毫米）` }), input) }
  }
  const [width, height] = [side('寬', current.width), side('高', current.height)]
  const custom = h('div', { class: 'paper-sides' }, width.node, height.node)
  const turned = h('div', { class: 'paper-row', role: 'radiogroup', 'aria-label': '方向' },
    radio('paper-turn', 'tall', '直向', current.height >= current.width), radio('paper-turn', 'wide', '橫向', current.width > current.height))

  function paper() {
    const found = PAPER_PRESETS.find((it) => it.label === select.value)
    if (!found) return { width: parseSide(width.input.value), height: parseSide(height.input.value) }
    const [short, long] = [Math.min(found.width, found.height), Math.max(found.width, found.height)]
    return picked(turned) === 'wide' ? { width: long, height: short } : { width: short, height: long }
  }
  function update() {
    const isCustom = select.value === ''
    custom.hidden = !isCustom
    turned.hidden = isCustom
    for (const { input } of [width, height]) {
      input.setCustomValidity(isCustom && parseSide(input.value) === null ? `請輸入 ${MIN_SIDE / 10} 到 ${MAX_SIDE / 10}，小數最多一位` : '')
    }
  }
  select.addEventListener('change', () => {
    const found = PAPER_PRESETS.find((it) => it.label === select.value)
    if (found) turned.querySelector(`[value=${found.width > found.height ? 'wide' : 'tall'}]`).checked = true
    update()
  })
  custom.addEventListener('input', update)
  update()
  return { nodes: [h('label', { class: 'field' }, h('span', { text: '紙張' }), select), custom, turned], paper }
}

/** papers 是選取的頁面目前的紙張。回傳 { paper, fit }，取消時為 undefined。 */
export async function askPaper(papers) {
  const isMixed = papers.some((it) => !samePaper(it, papers[0])), current = papers[0], picker = paperPicker(current)
  const fits = h('div', { role: 'radiogroup', 'aria-label': '內容怎麼放' },
    ...FITS.map(([value, label, text], i) => radio('paper-fit', value, `${label}：${text}`, i === 0)))
  const answer = await openDialog({
    title: '紙張大小',
    body: h('div', { class: 'paper-dialog' },
      h('p', { text: `目前：${isMixed ? '大小不同' : paperName(current)}` }),
      ...picker.nodes,
      h('h3', { class: 'panel-heading', text: '內容怎麼放' }), fits,
      h('p', { class: 'dialog-note', text: '超出紙張的部分看不到，但不會刪除。可以復原。' })),
    actions: [{ label: '取消' }, { label: '套用', kind: 'primary', value: true }],
  })
  const chosen = picker.paper()
  return answer && isPaper(chosen) ? { paper: chosen, fit: picked(fits) } : undefined
}
