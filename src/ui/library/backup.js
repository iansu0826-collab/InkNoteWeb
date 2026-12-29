/** 備份與還原全部筆記的畫面（BackupFlow.kt）。備份的內容見 app/library-backup.js。 */
import { BACKUP_EXTENSION } from '../../format/backup.js'
import { openDialog } from '../dialog.js'
import { h } from './dom.js'

const LAST_BACKUP_KEY = 'inknote.last-backup'
/** 下載時瀏覽器還在讀暫存檔，見 app/storage.js 的 download。 */
const KEPT_MILLIS = 5 * 60 * 1000
const SAMSUNG_NOTE = 'iPad 上寫的字用網頁版自己的筆刷，三星版還不認得，所以這份備份目前不能拿到三星平板還原。'

const two = (value) => String(value).padStart(2, '0')
const dayOf = (time) => `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())}`

export const backupFileName = (now) => `InkNote 備份 ${dayOf(new Date(now))}.${BACKUP_EXTENSION}`

const countOf = (notebooks, templates) => `${notebooks} 本筆記${templates > 0 ? `與 ${templates} 個範本` : ''}`

/** 備份做好、還沒儲存時的說明。 */
export const backupSummary = ({ notebookCount, templateCount, skipped }) => [
  `已備份 ${countOf(notebookCount, templateCount)}，並重新讀出核對過。`,
  ...(skipped.length > 0 ? [`以下讀不出來，沒有放進備份：\n${skipped.map((it) => `・${it}`).join('\n')}`] : []),
].join('\n\n')

const REASONS = {
  damaged: '檔案裡沒有，或已經損毀',
  newer: '由較新版本的 InkNote 產生，請先更新 App',
  quota: 'iPad 的儲存空間不足',
}
const codeOf = (error) => (error?.name === 'QuotaExceededError' ? 'quota' : error?.code)

export function restoreSummary({ notebookCount, templateCount, sameNotebooks, sameTemplates, failed }) {
  const same = sameNotebooks + sameTemplates > 0 ? `略過 ${countOf(sameNotebooks, sameTemplates)}，因為 App 裡已經有相同的內容。` : ''
  const missing = failed.length > 0 ? `${failed.length} 項沒有還原。` : ''
  return [
    `已還原 ${countOf(notebookCount, templateCount)}。${same}${missing}原有的筆記沒有改變。`,
    ...(failed.length > 0 ? [`以下沒有還原：\n${failed.map(({ name, error }) => `・${name}：${REASONS[codeOf(error)] ?? '無法讀取或存檔'}`).join('\n')}`] : []),
  ].join('\n\n')
}

export const backupFailure = (error) => `${{
  quota: '儲存空間不足。備份時 iPad 要有大約等於所有筆記大小的空間。',
  outdated: 'App 已在其他分頁更新，請重新開啟再備份。',
}[codeOf(error)] ?? (error?.name === 'ZipTooLargeError' ? '全部筆記超過 4 GB，放不進一個備份檔。請改為逐本匯出。' : '沒有完成。請再試一次。')}\n\n筆記沒有受到影響。`

export const restoreFailure = (error) => `${{
  damaged: '這不是 InkNote 的備份檔（.inkbackup）或筆記檔（.inknote），或是檔案已經損毀。',
  newer: '檔案由較新版本的 InkNote 產生，請先更新 App。',
  quota: 'iPad 的儲存空間不足。',
}[codeOf(error)] ?? '讀不到檔案。檔案若在雲端，請先在「檔案」App 下載完成，再試一次。'}\n\n原有的筆記沒有改變。`

const storage = () => globalThis.localStorage

/** 選單上「備份全部筆記」下方的說明。 */
export function lastBackupLabel(getStorage = storage) {
  let time = null
  try { time = Number(getStorage().getItem(LAST_BACKUP_KEY)) } catch { /* 隱私模式 */ }
  return time > 0 ? `上次：${dayOf(new Date(time))}` : '還沒有備份過'
}

const paragraphs = (text) => h('p', { style: { 'white-space': 'pre-line' }, text })

/**
 * 對話框會擋住清單，所以途中不會有其他操作。
 *
 * @param options.backups createLibraryBackup 的結果。
 * @param {(action: () => Promise<void>) => Promise<any>} options.change 與清單的其他操作依序執行，結束後重新讀取清單。
 * @param {AbortSignal} options.signal 清單關閉時中止。
 */
export function createBackupFlow({ backups, change, signal }) {
  const tell = (title, text) => openDialog({ title, body: paragraphs(text), actions: [{ label: '完成', kind: 'primary' }], dismissible: false, signal })

  /** 顯示進度並執行。失敗時丟出原因；取消時 onCancelled(完成了幾項) 之後回傳 null。 */
  async function work(title, action, onCancelled) {
    const text = h('p', { role: 'status', text: '正在準備…' }), bar = h('progress', { class: 'export-progress', 'aria-label': '進度' })
    const body = h('div', {}, text, bar), finished = new AbortController(), cancelled = new AbortController()
    let done = 0
    const dialog = (async () => {
      const options = { title, body, dismissible: false, signal: finished.signal }
      if (await openDialog({ ...options, actions: [{ label: '取消', value: 'cancel' }] }) !== 'cancel') return
      cancelled.abort()
      text.textContent = '正在取消…'
      bar.removeAttribute('value')
      // 目前這一本做完才會停下來。
      await openDialog(options)
    })()
    const show = ({ done: count, total, isChecking }) => {
      done = count
      if (cancelled.signal.aborted) return
      text.textContent = isChecking ? '正在重新讀出核對…請不要關閉 App。' : `第 ${count + 1} 項，共 ${total} 項。請不要關閉 App。`
      bar.max = Math.max(total, 1)
      bar.value = count
    }
    try {
      return await action(show, AbortSignal.any([cancelled.signal, signal]))
    } catch (error) {
      if (!cancelled.signal.aborted && !signal.aborted) throw error
      finished.abort()
      await dialog
      await onCancelled?.(done)
      return null
    } finally {
      finished.abort()
      await dialog
    }
  }

  /** 做好的備份要再按一次才能存。沒有存好就關掉的話要重做，所以先問。 */
  async function save(result) {
    const { hand } = await import('../export/flow.js')
    const file = { blob: result.blob, name: backupFileName(Date.now()) }
    const message = `${backupSummary(result)}\n\n請存到「檔案」、電腦或雲端。`
    while (!(await hand('備份全部筆記', message, [file]))) {
      if (signal.aborted) return false
      if (await openDialog({
        title: '備份還沒有儲存', body: h('p', { text: '現在離開的話，要重新做一次備份。' }), dismissible: false, signal,
        actions: [{ label: '不儲存', kind: 'danger', value: 'leave' }, { label: '回去儲存', kind: 'primary', value: 'back' }],
      }) !== 'back') return false
    }
    return true
  }

  async function start() {
    const answer = await openDialog({
      title: '備份全部筆記',
      body: paragraphs(`所有筆記、資料夾與頁面範本會存成一個檔案，之後可以在這台或另一台 iPad 的 InkNote 全部還原。\n\n不包含最近刪除的筆記與 App 的設定。\n\n${SAMSUNG_NOTE}`),
      actions: [{ label: '取消' }, { label: '開始備份', kind: 'primary', value: 'start' }],
      signal,
    })
    if (answer !== 'start') return
    let result = null, isSaved = false, failure = null
    await change(async () => {
      try {
        result = await work('備份全部筆記', backups.backUp)
      } catch (error) {
        console.error('備份失敗', error)
        failure = error
      }
    })
    if (signal.aborted) return void result?.discard()
    if (failure) return tell('沒有備份', backupFailure(failure))
    if (!result) return
    try {
      isSaved = await save(result)
    } finally {
      if (isSaved) setTimeout(result.discard, KEPT_MILLIS)
      else await result.discard()
    }
    if (!isSaved) return
    try { storage().setItem(LAST_BACKUP_KEY, String(Date.now())) } catch { /* 只影響選單上的日期 */ }
    await change(() => backups.markSaved(result.saved))
    await tell('備份完成', '檔案若存在這台 iPad 上，請再複製到電腦或雲端，iPad 遺失時才救得回來。')
  }

  async function restore(file) {
    let told = null
    await change(async () => {
      try {
        const result = await work('還原筆記', (show, stop) => backups.restore(file, show, stop), (done) => {
          if (done > 0) told = ['已取消還原', '取消前已經還原的筆記會留下，可以在清單中查看。']
        })
        if (result) told = ['還原完成', restoreSummary(result)]
      } catch (error) {
        console.error('還原失敗', error)
        told = ['沒有還原', restoreFailure(error)]
      }
    })
    if (told && !signal.aborted) await tell(...told)
  }

  return { start, restore }
}
