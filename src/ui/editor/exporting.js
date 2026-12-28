/** 匯出 PDF 與 .inknote 的流程：顯示進度，完成後再按一次才存檔。 */
import { saveFile } from '../../app/storage.js'
import { h } from '../library/dom.js'
import { openDialog, toast } from '../dialog.js'
import { fileName } from './logic.js'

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
      body: h('p', { text: '匯出失敗，筆記沒有受到影響。請確認儲存空間足夠後再試一次。' }),
      actions: [{ label: '關閉' }],
    })
    return null
  } finally {
    finished.abort()
    await dialog
  }
}

/** 產生檔案需要時間，iPad 只允許在按下按鈕後立刻打開分享畫面，所以要再按一次。回傳是否存了。 */
async function hand(title, message, blob, name) {
  const answer = await openDialog({
    title,
    body: h('p', { text: message }),
    actions: [{ label: '取消' }, { label: '存檔或分享', kind: 'primary', value: 'save' }],
  })
  if (answer !== 'save') return false
  let result
  try {
    result = await saveFile(blob, name)
  } catch (error) {
    console.error(error)
    return hand(title, '分享畫面沒有打開，檔案還沒有存好。請再按一次。', blob, name)
  }
  if (result !== 'downloaded') return result !== null
  // 下載無法得知結果。誤記成已匯出的話，就不會再提醒備份。
  return (await openDialog({
    title: '檔案存好了嗎？',
    body: h('p', { text: '請確認下載已經完成。沒有存好的話，之後會繼續提醒匯出。' }),
    actions: [{ label: '沒有' }, { label: '已經存好', kind: 'primary', value: 'yes' }],
  })) === 'yes'
}

/** pageIds 省略時匯出整本。 */
export async function exportPdf(controller, pageIds = null) {
  const { notebook, readOnly } = controller.state
  let omitted = 0
  let omittedImages = 0
  let pageCount = 0
  const blob = await make('匯出 PDF', true, (show, signal) =>
    controller.exportPdf((progress) => {
      omitted = progress.omittedStrokes
      omittedImages = progress.omittedImages
      pageCount = progress.pageCount
      show(progress.finishedPages < pageCount ? `正在處理第 ${progress.finishedPages + 1}／${pageCount} 頁…` : '正在產生檔案…')
    }, signal, pageIds))
  if (!blob) return
  const messages = [`PDF 已準備好，共 ${pageCount} 頁。`]
  if (omitted > 0) messages.push(`注意：有 ${omitted} 筆筆跡無法處理，沒有放進這份 PDF。筆記裡的筆跡仍然保留。`)
  if (omittedImages > 0) messages.push(`注意：有 ${omittedImages} 張圖片讀不出來，沒有放進這份 PDF。`)
  if (readOnly && notebook.readOnly) messages.push('這本筆記裡無法顯示的內容不會出現在 PDF。')
  await hand('匯出 PDF', messages.join(''), blob, fileName(notebook.name, 'pdf'))
}

/** 目前這一頁的圖片。type 是 'image/png' 或 'image/jpeg'。 */
export async function exportImage(controller, type) {
  const { notebook, pages, currentPageId } = controller.state
  const extension = type === 'image/png' ? 'png' : 'jpg', title = `匯出 ${extension.toUpperCase()}`
  const result = await make(title, false, () => controller.exportImage(currentPageId, type))
  if (!result) return
  const number = pages.findIndex((page) => page.id === currentPageId) + 1
  const warning = result.omitted > 0 ? `注意：有 ${result.omitted} 筆筆跡無法處理，沒有放進圖片。` : ''
  await hand(title, `第 ${number} 頁的圖片已準備好。${warning}`, result.blob, fileName(`${notebook.name} 第 ${number} 頁`, extension))
}

/** produce 產生 Blob。使用者真的存了檔案，才呼叫 markExported。 */
export async function exportNotebookFile({ name, produce, markExported, warning = () => '' }) {
  const blob = await make('匯出筆記檔', false, produce)
  if (!blob) return
  const message = `筆記檔（.inknote）已準備好。${warning()}請存到「檔案」或傳到其他裝置，作為備份。`
  if (!(await hand('匯出筆記檔', message, blob, fileName(name, 'inknote')))) return
  await markExported().catch((error) => console.warn('無法記錄匯出時間', error))
}

export const exportArchive = (controller) => exportNotebookFile({
  name: controller.state.notebook.name,
  produce: () => controller.exportArchive(),
  markExported: () => controller.markExported(),
  warning: () => (controller.state.saveState === 'error' ? '裡面包含還沒存進 App 的內容。' : '') + (controller.exportWarning ?? ''),
})
