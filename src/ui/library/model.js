/** 筆記清單的排序、篩選與狀態判斷。不碰 DOM。 */
import { needsExport } from '../../app/storage.js'

/** key 存在資料庫與檔案裡，只能新增。顏色在深淺背景上都看得清楚。 */
export const FOLDER_COLORS = [
  { key: 'red', label: '紅色', css: '#e5484d' },
  { key: 'orange', label: '橙色', css: '#d9730d' },
  { key: 'yellow', label: '黃色', css: '#a88700' },
  { key: 'green', label: '綠色', css: '#3e9b4f' },
  { key: 'teal', label: '青色', css: '#0e9aa0' },
  { key: 'blue', label: '藍色', css: '#3b82f6' },
  { key: 'purple', label: '紫色', css: '#8b6ceb' },
  { key: 'pink', label: '粉紅色', css: '#db5a9a' },
  { key: 'brown', label: '棕色', css: '#a5764f' },
]
const DEFAULT_FOLDER_COLOR = '#9a9a9f'

const CONTENT_LABELS = {
  pdf: 'PDF', image: '圖片', text: '文字框', highlighter: '螢光筆', line: '虛線或點線', paper: 'A4 以外的紙張', other: '其他內容',
}

/** 只能看的筆記有哪些還不支援的內容。以前匯入的沒有記錄，這時是空字串。 */
export const missingLabel = ({ unsupported = [] }) => [...new Set(unsupported.map((it) => CONTENT_LABELS[it] ?? CONTENT_LABELS.other))].join('、')

/** 匯入之後 App 已經支援全部的內容，或當時沒有記下原因，值得重新讀取原檔。 */
export const canReread = ({ readOnly, unsupported = [] }) => Boolean(readOnly) && !unsupported.some((it) => it === 'other')

/** 只能看的原因，清單與編輯畫面共用。 */
export function readOnlyReason(notebook) {
  const missing = missingLabel(notebook)
  return `這本筆記有網頁版還不支援的內容${missing ? `：${missing}` : '，例如 PDF、圖片或文字框'}。`
}

/** 沒有設定或不認得時是灰色。 */
export const folderColor = (key) => FOLDER_COLORS.find((color) => color.key === key)?.css ?? DEFAULT_FOLDER_COLOR

const collator = new Intl.Collator('zh-TW')
/** 依中文的習慣排序。 */
export const byName = (a, b) => collator.compare(a.name, b.name)

/** 清單在某一刻的內容。notebooks 包含最近刪除的。 */
export class LibrarySnapshot {
  constructor({ folders, notebooks }) {
    this.folders = folders
    this.notebooks = notebooks
    this.byId = new Map(folders.map((folder) => [folder.id, folder]))
  }

  /** 由最上層到 folderId 本身。null 或找不到時是空的，也就是最上層。 */
  pathTo(folderId) {
    const path = []
    let next = this.byId.get(folderId)
    while (next && !path.includes(next)) {
      path.unshift(next)
      next = this.byId.get(next.parentId)
    }
    return path
  }

  /** 所在的資料夾已經不存在時，當作在最上層，才不會從清單中消失。 */
  #known(folderId) {
    return this.byId.has(folderId) ? folderId : null
  }

  notebooksIn(folderId) {
    return this.active.filter((notebook) => this.#known(notebook.folderId) === folderId)
  }

  foldersIn(folderId) {
    return this.folders.filter((folder) => this.#known(folder.parentId) === folderId).sort(byName)
  }

  get active() {
    return this.notebooks.filter((notebook) => notebook.deletedAt == null)
  }

  get favorites() {
    return this.active.filter((notebook) => notebook.isFavorite)
  }

  /** 最近打開的，最近的在前。還沒有打開過的不在裡面，例如剛匯入的。 */
  recent(limit = 20) {
    return this.active.filter((notebook) => notebook.lastOpenedAt > 0).sort((a, b) => b.lastOpenedAt - a.lastOpenedAt).slice(0, limit)
  }

  /** folders 與子資料夾裡，連同資料夾刪除時會一起刪除的筆記。 */
  contentsOf(folders) {
    return this.active.filter(({ folderId }) => this.pathTo(folderId).some((it) => folders.some(({ id }) => id === it.id)))
  }

  get trashed() {
    return this.notebooks.filter((notebook) => notebook.deletedAt != null).sort((a, b) => b.deletedAt - a.deletedAt)
  }

  /**
   * 啟動時要顯示的資料夾：上次打開的那一本現在所在的位置。
   * 那一本已經刪除時用當時的資料夾，資料夾也不在了就用還在的最近一層。null 是最上層。
   *
   * @param {{notebookId: number, folderIds: number[]} | null} last folderIds 由最上層往內。
   */
  startingFolder(last) {
    if (!last) return null
    const notebook = this.active.find(({ id }) => id === last.notebookId)
    if (notebook) return this.#known(notebook.folderId)
    return last.folderIds.findLast((id) => this.byId.has(id)) ?? null
  }

  /** 側邊欄的資料夾，只列出展開的那幾層。depth 從 0 開始。 */
  folderRows(expanded, parent = null, depth = 0) {
    return this.foldersIn(parent).flatMap((folder) => {
      const hasChildren = this.foldersIn(folder.id).length > 0
      const isExpanded = hasChildren && expanded.has(folder.id)
      const row = { folder, depth, hasChildren, isExpanded, count: this.notebooksIn(folder.id).length }
      return [row, ...(isExpanded ? this.folderRows(expanded, folder.id, depth + 1) : [])]
    })
  }

  /** 可以移動到的地方。moving 是正在移動的資料夾，它們自己與底下的都不能選。 */
  moveTargets(...moving) {
    const below = (parent, depth) =>
      this.foldersIn(parent)
        .filter(({ id }) => !moving.includes(id))
        .flatMap(({ id, name }) => [{ folderId: id, name, depth }, ...below(id, depth + 1)])
    return [{ folderId: null, name: '資料夾（最上層）', depth: 0 }, ...below(null, 1)]
  }
}

/**
 * 目前要列出的筆記。
 *
 * @param {{section: 'all'|'favorites'|'recent'|'folders'|'trash', folderId: number|null, sort: 'modified'|'name', onlyDue: boolean}} view
 */
export function shownNotebooks(snapshot, { section, folderId, sort, onlyDue }, now) {
  // 分別依刪除與打開的時間排列。
  if (section === 'trash') return snapshot.trashed
  if (section === 'recent') return snapshot.recent()
  let shown = section === 'all' ? snapshot.active : section === 'favorites' ? snapshot.favorites : snapshot.notebooksIn(folderId)
  if (section === 'all' && onlyDue) shown = shown.filter((notebook) => exportState(notebook, now).isDue)
  return shown.sort(sort === 'name' ? byName : (a, b) => b.modifiedAt - a.modifiedAt)
}

const startOfDay = (millis) => new Date(millis).setHours(0, 0, 0, 0)
/** 以日期計算，昨晚到今早也算一天。 */
export const daysBetween = (from, to) => Math.max(0, Math.round((startOfDay(to) - startOfDay(from)) / 86_400_000))

function agoLabel(millis, now) {
  const days = daysBetween(millis, now)
  return days === 0 ? '今天' : days === 1 ? '昨天' : `${days} 天前`
}

/**
 * 一本筆記的匯出狀態。isDue 代表應該提醒。
 *
 * @returns {{kind: 'original'|'empty'|'never'|'changed'|'current', isDue: boolean, label: string}}
 */
export function exportState(notebook, now) {
  // 匯出後沒有再改過，多久以前都不必提醒。
  if (notebook.exportedAt != null && notebook.exportedRevision === notebook.revision) {
    return { kind: 'current', isDue: false, label: `已匯出・${agoLabel(notebook.exportedAt, now)}` }
  }
  if (notebook.readOnly) return { kind: 'original', isDue: false, label: '匯入的原檔' }
  const isDue = needsExport(notebook, now)
  if (notebook.exportedAt != null) {
    return { kind: 'changed', isDue, label: `上次匯出：${agoLabel(notebook.exportedAt, now)}` }
  }
  return isDue
    ? { kind: 'never', isDue, label: '尚未匯出' }
    : { kind: 'empty', isDue, label: '還沒有內容' }
}

/** 所有需要匯出的筆記合成一句話，沒有時為 null。 */
export function exportSummary(snapshot, now) {
  const due = snapshot.active.filter((notebook) => exportState(notebook, now).isDue)
  if (due.length === 0) return null
  const never = due.filter((notebook) => notebook.exportedAt == null).length
  const oldest = Math.max(0, ...due.filter((n) => n.exportedAt != null).map((n) => daysBetween(n.exportedAt, now)))
  const text =
    never === due.length
      ? `${due.length} 本筆記還沒有匯出過。`
      : never > 0
        ? `${due.length} 本筆記該匯出了，其中 ${never} 本從未匯出。`
        : `${due.length} 本筆記該匯出了，最久的已經 ${oldest} 天。`
  return { count: due.length, text }
}

/**
 * 資料會不會被系統清掉。
 *
 * @param {{persisted: boolean|null, standalone: boolean, usage?: number, quota?: number} | null} status
 * @returns {{level: 'ok'|'notice'|'unknown', label: string}}
 */
export function storageState(status) {
  if (!status) return { level: 'unknown', label: '無法確認資料保護' }
  if (!status.standalone) return { level: 'notice', label: '還沒從主畫面開啟' }
  if (isNearlyFull(status)) return { level: 'notice', label: '儲存空間快滿了' }
  if (status.persisted == null) return { level: 'unknown', label: '無法確認資料保護' }
  if (!status.persisted) return { level: 'notice', label: '資料還沒受系統保護' }
  return { level: 'ok', label: '資料受系統保護' }
}

export const isNearlyFull = ({ usage, quota }) => quota > 0 && usage / quota > 0.9

/** 按「稍後」之後多久再提醒。安裝教學的不存起來，下次打開 App 就會再顯示。 */
export const SNOOZE_MILLIS = { home: Infinity, export: 86_400_000 }

/**
 * 頂端最多只顯示一條提醒。
 *
 * 沒有從主畫面開啟的優先，因為 Safari 與主畫面的資料是分開的，愈早知道愈好。
 *
 * @param {{home?: number, export?: number}} snoozed 各自在什麼時候按了「稍後」。
 * @param {boolean} canInstall 是 iPad 或 iPhone，可以加到主畫面。
 */
export function topNotice({ snapshot, status, snoozed, canInstall, now }) {
  const isQuiet = (kind) => {
    const elapsed = now - (snoozed[kind] ?? -Infinity)
    // 時鐘往回調時仍要提醒。
    return elapsed >= 0 && elapsed < SNOOZE_MILLIS[kind]
  }
  if (canInstall && status && !status.standalone && !isQuiet('home')) {
    return { kind: 'home', title: '把 InkNote 加到主畫面', text: '這樣可以全螢幕書寫、沒有網路也能用，系統也比較不會清掉筆記。請先加到主畫面再開始寫：在瀏覽器裡寫的筆記，不會出現在主畫面的 InkNote。' }
  }
  const summary = exportSummary(snapshot, now)
  if (summary && !isQuiet('export')) return { kind: 'export', text: `${summary.text}筆記只存在這台裝置上。` }
  return null
}

const REASONS = {
  damaged: '檔案不完整或已經損毀。現有的筆記沒有受到影響。',
  newer: '檔案由較新版本的 InkNote 產生，請先更新。',
  quota: '儲存空間不足。',
  goodnotes: '不是 Goodnotes 的檔案，或裡面有不認得的內容。可以改在 Goodnotes 匯出 PDF，再到筆記的「＋」選「PDF…」。',
}

/** 匯入 Goodnotes 之後要告訴使用者的話，見 goodnotes/convert.js。沒有差別時是空字串。 */
export function goodnotesReport(lost, { pencil = 0, width = 0, order = 0 }) {
  const missing = Object.entries(lost).map(([what, count]) => `${what} ${count} 個`)
  return [
    ...(missing.length > 0 ? [`沒有轉換：${missing.join('、')}。`] : []),
    ...(pencil > 0 ? [`${pencil} 筆鉛筆變成實心的線。`] : []),
    ...(width > 0 ? [`${width} 筆的粗細變化比較平緩。`] : []),
    ...(order > 0 ? [`${order} 筆原本被圖片蓋住的筆跡會顯示在圖片上面。`] : []),
  ].join('')
}

/** 失敗的原因，寫給使用者看。 */
export function reasonOf(error) {
  if (error?.name === 'QuotaExceededError' || error?.cause?.name === 'QuotaExceededError') return REASONS.quota
  if (REASONS[error?.code]) return REASONS[error.code]
  // 檔案還在 iCloud、沒有下載時讀不到，不是檔案損毀。
  if (['NotReadableError', 'NotFoundError'].includes(error?.name)) return '讀不到這個檔案。請先在「檔案」App 下載完成，再匯入一次。'
  // 說明是寫給使用者看的，見 store/errors.js。
  return error?.name === 'StoreError' ? `${error.message}。` : '請再試一次。'
}

/** 只有一項時是它的名稱，否則是數量。放在句子中間用。 */
export function nameOf(notebooks, folders) {
  if (notebooks.length + folders.length === 1) return notebooks.length ? `「${notebooks[0].name}」` : `資料夾「${folders[0].name}」`
  return ` ${[
    ...(notebooks.length ? [`${notebooks.length} 本筆記`] : []), ...(folders.length ? [`${folders.length} 個資料夾`] : []),
  ].join('與 ')} `
}

export const foreverNotice = (notebooks) =>
  `${notebooks.length} 本筆記、共 ${notebooks.reduce((sum, it) => sum + it.pageCount, 0)} 頁與上面的所有內容都會刪除，無法救回。`

/** 刪除筆記與資料夾的說明，一項一段。withContents 是資料夾裡的筆記一起刪除。 */
export function deleteNotice(snapshot, { notebooks, folders, withContents, isForever }) {
  const inside = withContents ? snapshot.contentsOf(folders) : [], removed = [...notebooks, ...inside]
  return [
    ...(removed.length ? [isForever ? foreverNotice(removed) : `${removed.length} 本筆記會移到最近刪除，之後可以放回。`] : []),
    ...(inside.length && !isForever ? ['資料夾刪除後不會保留，之後放回的筆記會在上一層。'] : []),
    ...(folders.length && !withContents ? ['資料夾裡的筆記與子資料夾不會刪除，會移到上一層。'] : []),
  ]
}

/** 永久刪除之前要提醒的話：最新的內容在這台裝置以外有沒有副本。 */
export function copyNotice(notebooks) {
  const count = notebooks.filter((it) => it.exportedAt == null || it.exportedRevision !== it.revision).length
  if (count === 0) return { isMissing: false, text: '匯出過的檔案不受影響。' }
  return { isMissing: true, text: `${count === notebooks.length ? '' : `其中 ${count} 本`}最新的內容還沒有匯出，刪除後就沒有任何副本。` }
}

export const pageLabel = (count) => (count > 0 ? `${count} 頁` : '空白')

export function folderSummary(folders, notebooks) {
  const parts = []
  if (folders > 0) parts.push(`${folders} 個資料夾`)
  if (notebooks > 0 || folders === 0) parts.push(`${notebooks} 本筆記`)
  return parts.join('、')
}

export function dateLabel(millis, now) {
  const time = new Date(millis)
  if (startOfDay(millis) === startOfDay(now)) {
    const two = (value) => String(value).padStart(2, '0')
    return `今天 ${two(time.getHours())}:${two(time.getMinutes())}`
  }
  const day = `${time.getMonth() + 1}月${time.getDate()}日`
  return time.getFullYear() === new Date(now).getFullYear() ? day : `${time.getFullYear()}年${day}`
}

/** 同一天的第二本加上編號。 */
export function newNotebookName(existing, now) {
  const today = new Date(now)
  const base = `筆記 ${today.getMonth() + 1}月${today.getDate()}日`
  let name = base
  for (let i = 2; existing.includes(name); i++) name = `${base} (${i})`
  return name
}

export function byteLabel(bytes) {
  if (bytes < 1_000_000) return `${Math.ceil(bytes / 1000)} KB`
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`
}
