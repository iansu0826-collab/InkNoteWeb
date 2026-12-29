/** 匯出的流程：選擇、顯示進度，完成後再按一次才存檔。編輯畫面、頁面預覽、圈選與清單共用。 */
import { saveFiles } from '../../app/storage.js'
import { writeZip } from '../../format/zip.js'
import { strokesBounds } from '../../edit/selection.js'
import { canWriteAvif } from '../../engine/pageImage.js'
import { h } from '../library/dom.js'
import { openDialog } from '../dialog.js'
import { askExport } from './panel.js'
import { FORMATS, exportNames, initialChoice, loadPreference, savePreference } from './plan.js'

const storage = () => window.localStorage
/** 瀏覽器有空時才會產生圖片，所以先問好，打開面板時才不必等。 */
const avif = canWriteAvif()

/**
 * 產生檔案途中顯示進度，回傳檔案，取消或失敗時為 null。
 * make 收到 (show, signal)，show 用來更新文字。
 */
async function make(title, isCancellable, action) {
  const text = h('p', { role: 'status', text: '正在準備…' })
  const finished = new AbortController()
  const cancelled = new AbortController()
  const dialog = openDialog({
    title,
    body: h('div', {}, text, h('progress', { class: 'export-progress', 'aria-label': '進度' })),
    actions: isCancellable ? [{ label: '取消', value: 'cancel' }] : [],
    dismissible: false,
    signal: finished.signal,
  }).then((answer) => { if (answer === 'cancel') cancelled.abort() })
  try {
    return await action((message) => { text.textContent = message }, cancelled.signal)
  } catch (error) {
    if (cancelled.signal.aborted) return null
    console.error(error)
    finished.abort()
    await dialog
    await openDialog({
      title: '沒有匯出',
      body: h('p', { text: '匯出失敗，筆記沒有受到影響。請確認儲存空間足夠，或降低畫質後再試一次。' }),
      actions: [{ label: '關閉' }],
    })
    return null
  } finally {
    finished.abort()
    await dialog
  }
}

/** 產生檔案需要時間，iPad 只允許在按下按鈕後立刻打開分享畫面，所以要再按一次。回傳是否存了。 */
export async function hand(title, message, files) {
  const answer = await openDialog({
    title,
    body: h('p', { style: { 'white-space': 'pre-line' }, text: message }),
    actions: [{ label: '取消' }, { label: '存檔或分享', kind: 'primary', value: 'save' }],
  })
  if (answer !== 'save') return false
  let result
  try {
    result = await saveFiles(files)
  } catch (error) {
    console.error(error)
    return hand(title, '分享畫面沒有打開，檔案還沒有存好。請再按一次。', files)
  }
  if (result !== 'downloaded') return result !== null
  // 下載無法得知結果。誤記成已匯出的話，就不會再提醒備份。
  return (await openDialog({
    title: '檔案存好了嗎？',
    body: h('p', { text: '請確認下載已經完成。沒有存好的話，之後會繼續提醒匯出。' }),
    actions: [{ label: '沒有' }, { label: '已經存好', kind: 'primary', value: 'yes' }],
  })) === 'yes'
}

/**
 * target 是 controller，或清單上的筆記（見 app/main.js），要有 state、exportPdf、exportImage、exportArchive 與 markExported。
 *
 * @param {number[]} [options.chosenIds] 已經選好的頁面。
 * @param {{pageId: number, ids: number[]}} [options.selection] 圈選的筆跡。
 * @param {string} [options.prefer] 這次優先使用的格式。
 * @param {(pageIds: number[]) => void} [options.onPick] 改從縮圖選頁面。
 */
export async function exportNotebook(target, { chosenIds = [], selection = null, prefer = null, onPick = null } = {}) {
  const { notebook, pages, currentPageId } = target.state, preference = loadPreference(storage)
  if (selection) {
    const ids = new Set(selection.ids), strokes = (await target.strokesOf(selection.pageId)).filter((s) => ids.has(s.id))
    if (strokes.length === 0) return
    selection = { ...selection, area: strokesBounds(strokes) }
  }
  const source = {
    name: notebook.name, pageIds: pages.map((page) => page.id), currentId: currentPageId, chosenIds, selection,
    pdfPageIds: new Set(pages.filter((page) => page.pdf).map((page) => page.id)), papers: new Map(pages.filter((page) => page.paper).map((page) => [page.id, page.paper])),
  }
  const answer = await askExport(source, initialChoice(source, preference, prefer), { preference, canPick: onPick !== null, canWriteAvif: await avif })
  if (!answer) return
  if (answer.pick) { onPick(answer.pick); return }
  const { choice, request } = answer
  savePreference(storage, preference, source, choice, request)
  if (request.format === 'inknote') await exportArchive(target)
  else if (request.format === 'pdf') await exportPdf(target, request)
  else await exportImages(target, request)
}

const omissions = ({ omittedStrokes = 0, omittedImages = 0 }) => [
  omittedStrokes > 0 ? `注意：有 ${omittedStrokes} 筆筆跡無法處理，沒有放進去。筆記裡的筆跡仍然保留。` : '',
  omittedImages > 0 ? `注意：有 ${omittedImages} 張圖片或 PDF 讀不出來，沒有放進去。` : '',
].join('')
const hiddenNote = ({ notebook }) => (notebook.readOnly ? '這本筆記裡無法顯示的內容不會出現。' : '')

async function exportPdf(target, { pageIds, paper, dpi }) {
  let last = null
  const blob = await make('匯出 PDF', true, (show, signal) => target.exportPdf((progress) => {
    last = progress
    const { finishedPages, pageCount } = progress
    show(finishedPages < pageCount ? `正在處理第 ${finishedPages + 1}／${pageCount} 頁…` : '正在產生檔案…')
  }, signal, { pageIds, paper, dpi }))
  if (!blob) return
  const { name } = target.state.notebook
  await hand('匯出 PDF', `PDF 已準備好，共 ${last.pageCount} 頁。${omissions(last)}${hiddenNote(target.state)}`, [{ blob, name: `${exportNames(name).whole}.pdf` }])
}

async function exportImages(target, { format, pageIds, dpi, background, selection, isZipped }) {
  const { image: type, extension, label } = FORMATS[format], { notebook, pages } = target.state, names = exportNames(notebook.name), title = `匯出 ${label}`
  const lost = { omittedStrokes: 0, omittedImages: 0 }
  const files = await make(title, true, async (show, signal) => {
    const images = []
    for (const [i, pageId] of pageIds.entries()) {
      const result = await target.exportImage(pageId, {
        type, dpi, background, selection, signal,
        onProgress: (part) => show(`正在處理第 ${i + 1}／${pageIds.length} 頁…${part > 0 ? `${Math.round(part * 100)}%` : ''}`),
      })
      lost.omittedStrokes += result.omittedStrokes
      lost.omittedImages += result.omittedImages
      const number = pages.findIndex((page) => page.id === pageId) + 1
      images.push({ blob: result.blob, name: `${selection ? names.selection : names.page(number, pages.length)}.${extension}` })
    }
    if (!isZipped) return images
    show('正在產生 ZIP…')
    const entries = (async function* () {
      for (const { blob, name } of images) { signal.throwIfAborted(); yield { name, bytes: new Uint8Array(await blob.arrayBuffer()) } }
    })()
    return [{ blob: await writeZip(entries, 'application/zip'), name: `${names.zip(images.length)}.zip` }]
  })
  if (!files) return
  const what = selection ? '圈選的筆跡' : `${pageIds.length} 頁的圖片`
  await hand(title, `${what}已準備好。${omissions(lost)}${hiddenNote(target.state)}`, files)
}

/** 使用者真的存了檔案，才記錄為已匯出。 */
async function exportArchive(target) {
  const blob = await make('匯出筆記檔', false, () => target.exportArchive())
  if (!blob) return
  const warning = (target.state.saveState === 'error' ? '裡面包含還沒存進 App 的內容。' : '') + (target.exportWarning ?? '')
  const message = `筆記檔（.inknote）已準備好。${warning}請存到「檔案」或傳到其他裝置，作為備份。`
  if (!(await hand('匯出筆記檔', message, [{ blob, name: `${exportNames(target.state.notebook.name).whole}.inknote` }]))) return
  await target.markExported().catch((error) => console.warn('無法記錄匯出時間', error))
}
