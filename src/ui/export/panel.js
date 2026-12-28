/** 選擇格式、範圍、畫質、背景與紙張的面板（ExportPanel.kt）。選項的計算在 plan.js。 */
import { PAPER_PRESETS, samePaper } from '../../core/paper.js'
import { MAX_CANVAS_PIXELS } from '../../engine/pageImage.js'
import { openDialog } from '../dialog.js'
import { h } from '../library/dom.js'
import { DPI_PRESETS, FORMATS, describePages, formatBytes, formatsOf, planFor, withFormat } from './plan.js'

const FORMAT_NOTES = {
  pdf: '適合列印與長筆記，筆跡放大仍清晰。要列印時，存檔或分享時選「列印」。',
  png: '線條最清楚，可以透明。檔案較大。',
  jpg: '幾乎所有軟體都能開，適合傳訊息。',
  avif: '檔案最小，但有些軟體打不開，對方打不開時請改用 JPG。',
  inknote: '完整的備份，可以在另一台 InkNote 繼續編輯。含有局部擦掉的筆跡、裁切前的圖片與整份匯入的 PDF，分享前請留意。',
}
const FITS = [['whole', '縮放', '整頁都看得到，比例不同時留白。'], ['fill', '填滿', '蓋滿紙張，超出的部分會裁掉。'], ['actual', '實際大小', '內容大小不變並置中，紙張較小時超出的部分會裁掉。']]
/** 超過時提醒改用一個檔案。 */
const MANY_IMAGES = 50

/** 一排選項。show 收到 { label, isOn, isDisabled, run }[]，數量相同時只更新，才不會失去焦點。 */
function choices(label) {
  const row = h('div', { class: 'export-choices', role: 'group', 'aria-label': label }), node = h('div', { class: 'export-section' }, h('h3', { class: 'panel-heading', text: label }), row)
  let items = []
  return {
    node,
    show(next) {
      node.hidden = next.length === 0
      items = next
      if (row.children.length !== next.length) {
        row.replaceChildren(...next.map((_, i) => h('button', { type: 'button', class: 'button export-choice', on: { click: () => items[i].run() } })))
      }
      next.forEach(({ label: text, isOn, isDisabled = false }, i) => {
        const button = row.children[i]
        if (button.textContent !== text) button.textContent = text
        button.disabled = isDisabled
        button.setAttribute('aria-pressed', String(isOn))
      })
    },
  }
}
const note = () => {
  const node = h('p', { class: 'dialog-note' })
  return { node, show(text) { node.hidden = !text; node.textContent = text ?? '' } }
}
/** 錯誤顯示在下面，還沒輸入時不顯示成錯誤。 */
function field(label, attributes, onInput) {
  const input = h('input', { type: 'text', autocomplete: 'off', ...attributes }), message = h('span', { role: 'status' })
  input.addEventListener('input', () => onInput(input.value))
  const node = h('label', { class: 'field' }, h('span', { text: label }), input, message)
  return {
    node,
    show(value, error, text = '') {
      node.hidden = value === null
      if (value !== null && input.value !== value) input.value = value
      input.setCustomValidity(value === null ? '' : error ?? '')
      message.textContent = error ?? text
      message.classList.toggle('is-danger-text', Boolean(error) && Boolean(value))
    },
  }
}

/**
 * 回傳 { choice, request }（見 plan.js），取消時為 null。按「從縮圖選」時是 { pick: 目前選的頁面 }。
 * canPick 是不是能從縮圖選，canWriteAvif 是這個瀏覽器能不能產生 AVIF。
 */
export async function askExport(source, first, { preference, canPick = false, canWriteAvif = false }) {
  let choice = first, plan = null
  const { selection, chosenIds = [], currentId = null, pageIds } = source, picked = new AbortController()
  const format = choices('格式'), formatNote = note(), scope = choices('範圍'), scopeNote = note()
  const ranges = field('頁碼，例如 1-3, 5, 8-', { inputmode: 'text', maxlength: 200 }, (value) => change({ ranges: value }))
  let pick = null
  const pickButton = h('button', { type: 'button', class: 'button is-plain', text: '從縮圖選…', on: { click: () => { pick = plan.pageNumbers.map((n) => pageIds[n - 1]); picked.abort() } } })
  const background = choices('背景'), backgroundNote = note(), dpi = choices('畫質（dpi）')
  const customDpi = field('dpi', { inputmode: 'numeric', maxlength: 4 }, (value) => change({ customDpi: value })), dpiNote = note()
  const several = choices('多頁'), severalNote = note(), paper = choices('紙張'), fit = choices('調整方式'), turns = choices('方向'), paperNote = note()

  function change(part) { choice = { ...choice, ...part }; show() }
  const option = (label, isOn, part, isDisabled) => ({ label, isOn, isDisabled, run: () => change(typeof part === 'function' ? part() : part) })

  function show() {
    plan = planFor(source, choice)
    const image = FORMATS[choice.format].image !== undefined, isPdf = choice.format === 'pdf'
    format.show(formatsOf(source).map((it) => option(FORMATS[it].label, choice.format === it, () => withFormat(choice, it, source, preference), it === 'avif' && !canWriteAvif)))
    formatNote.show(FORMAT_NOTES[choice.format] + (canWriteAvif ? '' : '這個瀏覽器無法產生 AVIF。'))

    const isFixed = chosenIds.length > 0 || choice.format === 'inknote', { pageNumbers } = plan
    scope.show(selection || isFixed ? [] : [
      ...(currentId !== null ? [option('這一頁', plan.scope === 'current', { scope: 'current' })] : []),
      option(`整本（${pageIds.length} 頁）`, plan.scope === 'all', { scope: 'all' }), option('自訂', plan.scope === 'custom', { scope: 'custom' }),
    ])
    scopeNote.show(selection || !isFixed ? '' : pageNumbers.length === pageIds.length ? `範圍：整本（${pageIds.length} 頁）` : `範圍：已選的 ${pageNumbers.length} 頁（第 ${describePages(pageNumbers)} 頁）`)
    const isCustom = !selection && !isFixed && plan.scope === 'custom'
    ranges.show(isCustom ? choice.ranges : null, plan.rangeError, `共 ${pageNumbers.length} 頁：第 ${describePages(pageNumbers)} 頁`)
    pickButton.hidden = !isCustom || !canPick

    showPaper(isPdf)
    background.show(!image ? [] : [
      ...(selection ? [] : [option('原頁面', choice.background === 'page', { background: 'page' })]),
      option(selection ? '白底' : '不印底紋', choice.background === 'plain', { background: 'plain' }),
      option('透明', choice.background === 'clear', { background: 'clear' }, choice.format !== 'png'),
      ...(selection ? [option('含頁面內容', choice.background === 'page', { background: 'page' })] : []),
    ])
    backgroundNote.show(image && !selection && choice.background === 'clear' && source.pdfPageIds?.size ? '匯入的 PDF 頁面本身不透明，會照樣保留。' : '')
    showDpi(image)
    several.show(image && plan.pageNumbers.length > 1 ? [option('分開的圖片', !choice.isZipped, { isZipped: false }), option('一個 ZIP', choice.isZipped, { isZipped: true })] : [])
    severalNote.show(image && !choice.isZipped && plan.pageNumbers.length > MANY_IMAGES ? '圖片很多，有些軟體一次收不下。建議改用 ZIP 或 PDF。' : '')
    // 對話框依欄位是否合格決定按鈕能不能按。
    body.dispatchEvent(new Event('change', { bubbles: true }))
  }

  function showPaper(isPdf) {
    const chosen = choice.paper, isPreset = (it) => chosen !== null && samePaper(it, chosen)
    paper.show(!isPdf ? [] : [
      option('維持頁面大小', chosen === null, { paper: null }),
      ...PAPER_PRESETS.map(({ label, width, height }) => option(label, isPreset({ width, height }), { paper: { fit: 'whole', turns: true, ...chosen, width, height } })),
    ])
    const isChanged = isPdf && chosen !== null
    fit.show(!isChanged ? [] : FITS.map(([value, label]) => option(label, chosen.fit === value, { paper: { ...chosen, fit: value } })))
    turns.show(!isChanged ? [] : [option('自動轉成直向或橫向', chosen.turns, { paper: { ...chosen, turns: !chosen.turns } })])
    paperNote.show(!isChanged ? '' : `${FITS.find(([value]) => value === chosen.fit)[2]}只影響匯出的檔案，筆記不變。${chosen.fit === 'whole' ? '' : '裁掉的部分只是看不到，仍可能留在 PDF 檔案裡。'}`)
  }

  function showDpi(image) {
    const isTyped = choice.customDpi !== null, isOther = !isTyped && choice.dpi !== null && !DPI_PRESETS.includes(choice.dpi)
    dpi.show(!plan.usesDpi ? [] : [
      ...(selection ? [option('自動', !isTyped && choice.dpi === null, { dpi: null, customDpi: null })] : []),
      ...DPI_PRESETS.filter((it) => image || it >= 300).map((it) => option(String(it), !isTyped && choice.dpi === it, { dpi: it, customDpi: null }, it > plan.maxDpi)),
      // 上次自己輸入的數字不在選項裡，要看得出目前是多少。
      option(isOther ? `自訂 ${choice.dpi}` : '自訂', isTyped || isOther, () => ({ customDpi: choice.customDpi ?? String(plan.dpi ?? 300) })),
    ])
    customDpi.show(plan.usesDpi ? choice.customDpi : null, plan.dpiError)
    if (!plan.usesDpi) { dpiNote.show(''); return }
    if (!image) { dpiNote.show('只影響匯入的 PDF；筆跡是向量，一律清晰。'); return }
    const { imageSizes } = plan, largest = imageSizes.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a), { width: 0, height: 0 })
    const isMixed = imageSizes.some((it) => it.width !== largest.width || it.height !== largest.height)
    dpiNote.show(imageSizes.length === 0 ? '' : [
      `${isMixed ? '最大 ' : ''}${largest.width}×${largest.height} 像素，${imageSizes.length > 1 ? '共約' : '約'} ${formatBytes(plan.bytes)}，有照片時會更大。`,
      largest.width * largest.height > 4 * MAX_CANVAS_PIXELS ? '檔案很大，需要一段時間，有些軟體打不開或會自動縮小。' : '',
      plan.maxDpi < DPI_PRESETS.at(-1) ? `AVIF 最高 ${plan.maxDpi} dpi，需要更高請用 PNG 或 JPG。` : '',
    ].join(''))
  }

  const body = h('div', { class: 'export-panel' }, ...[format, formatNote, scope, scopeNote, ranges].map((it) => it.node), pickButton,
    ...[background, backgroundNote, dpi, customDpi, dpiNote, several, severalNote, paper, fit, turns, paperNote].map((it) => it.node))
  show()
  const answer = await openDialog({
    title: selection ? '匯出圈選的筆跡' : '匯出', body, signal: picked.signal,
    actions: [{ label: '取消' }, { label: '匯出', kind: 'primary', value: true }],
  })
  if (pick) return { pick }
  return answer && plan.request ? { choice, request: plan.request } : null
}
