/** 插入 PDF 的流程：選檔案、讀取，再決定加成新頁面或放在這一頁。 */
import { PAPER_PRESETS, paperName, paperOf } from '../../core/paper.js'
import { inspectPdf, renderPdf } from '../../pdf/read.js'
import { h } from '../library/dom.js'
import { openDialog, toast } from '../dialog.js'
import { pickFile } from './images.js'

const PREVIEW_PIXELS = 100_000

const FAILURES = {
  password: '這份 PDF 有密碼或受到保護。請先另存一份沒有密碼的檔案，再插入一次。',
  damaged: '這份檔案已經損壞，或不是 PDF。',
}

export async function importPdf(host, controller, quiet) {
  const file = await pickFile(host, 'application/pdf,.pdf')
  const pdf = await readPdf(file)
  if (!pdf) return
  const { pages, currentPageId } = controller.state
  const use = await askUse(pdf, paperOf(pages.find((it) => it.id === currentPageId)))
  if (use?.isNewPages) {
    const added = await quiet(controller.importPdf(pdf, use.paper))
    if (added?.length > 0) toast(`已加入 ${added.length} 頁，按「復原」可以一次移除`)
  } else if (use) {
    const page = pdf.sizes.length === 1 ? 0 : await askPage(pdf)
    if (page !== null) await quiet(controller.insertPdfPage(pdf, page))
  }
}

/** 回傳 { name, bytes, sizes }，取消或失敗時為 null，並已告訴使用者。 */
export async function readPdf(file, { title = '插入 PDF', failed = '沒有插入 PDF' } = {}) {
  const text = h('p', { role: 'status', text: '正在讀取檔案…' })
  const finished = new AbortController(), cancelled = new AbortController()
  const dialog = openDialog({
    title,
    body: h('div', {}, text, h('progress', { class: 'export-progress', 'aria-label': '進度' })),
    actions: [{ label: '取消', value: 'cancel' }],
    dismissible: false,
    signal: finished.signal,
  }).then((answer) => { if (answer === 'cancel') cancelled.abort() })
  let failure = null
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const sizes = await inspectPdf(bytes, {
      signal: cancelled.signal, onProgress: (done, count) => { text.textContent = `正在讀取第 ${done + 1}／${count} 頁…` },
    })
    cancelled.signal.throwIfAborted()
    return { name: file.name, bytes, sizes }
  } catch (error) {
    if (cancelled.signal.aborted) return null
    console.error(error)
    failure = FAILURES[error.code] ?? '讀不到選擇的檔案。檔案若在 iCloud，請先下載到 iPad 再試一次。'
    return null
  } finally {
    finished.abort()
    await dialog
    if (failure) await openDialog({ title: failed, body: h('p', { text: `${failure}筆記沒有受到影響。` }), actions: [{ label: '關閉' }] })
  }
}

/** 回傳 { isNewPages, paper }，paper 是 null 時與 PDF 的每一頁相同。取消時為 null。 */
function askUse({ name, sizes }, current) {
  const papers = [null, current, ...PAPER_PRESETS.filter(({ width, height }) => width !== current.width || height !== current.height)]
  const select = h('select', {}, ...papers.map((paper, i) => h('option', {
    value: String(i), text: i === 0 ? '與 PDF 的每一頁相同' : `${paperName(paper)}${i === 1 ? '（目前這一頁）' : ''}`,
  })))
  return openDialog({
    title: '插入 PDF',
    body: h('div', { class: 'text-dialog' },
      h('p', { text: `${name}，共 ${sizes.length} 頁。` }),
      h('label', { class: 'field' }, h('span', { text: '新頁面的紙張' }), select),
      h('p', { class: 'dialog-note', text: '「加成新頁面」：每一頁各加一張筆記頁，放在目前這一頁後面，可以在上面寫字。' }),
      h('p', { class: 'dialog-note', text: '「放在這一頁」：挑一頁，像圖片一樣可以移動、縮放與裁切。' })),
    actions: [
      { label: '取消' }, { label: '放在這一頁', value: () => ({ isNewPages: false }) },
      { label: '加成新頁面', kind: 'primary', value: () => ({ isNewPages: true, paper: papers[Number(select.value)] }) },
    ],
  }).then((make) => make?.() ?? null)
}

/** 挑一頁，由 0 開始。取消時為 null。 */
export async function askPage({ name, bytes, sizes }, title = '選擇要放入的頁面') {
  const chosen = new AbortController()
  let page = null
  // 還沒有存進 App，所以用這次專用的編號。
  const fileId = Symbol(name), readFile = async () => ({ bytes: bytes.slice() })
  const buttons = sizes.map((size, i) => h('button', {
    type: 'button', class: 'suggestion pdf-page', disabled: !size, 'aria-label': `第 ${i + 1} 頁`, on: { click: () => { page = i; chosen.abort() } },
  }, h('span', { text: size ? `${i + 1}` : `${i + 1}（讀不出來）` })))
  // 看得到的才畫。
  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue
      observer.unobserve(target)
      renderPdf({ fileId, pdfPage: buttons.indexOf(target) }, readFile, { maxPixels: PREVIEW_PIXELS })
        .then((canvas) => target.prepend(canvas), (error) => console.error('預覽沒有畫出來', error))
    }
  })
  buttons.forEach((button, i) => { if (sizes[i]) observer.observe(button) })
  await openDialog({
    title,
    body: h('div', { class: 'part-list' }, h('div', { class: 'part-grid pdf-grid' }, ...buttons)),
    actions: [{ label: '取消' }],
    signal: chosen.signal,
  })
  observer.disconnect()
  buttons.forEach((button) => button.querySelector('canvas')?.close())
  return page
}
