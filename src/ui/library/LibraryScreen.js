/** 所有的筆記與資料夾。判斷都在 model.js。 */
import { hideToast, openDialog, openMenu, toast } from '../dialog.js'
import {
  askColor, askDelete, askName, askNotebook, askTarget, confirmForever, explainInstall, explainReadOnly, explainStorage,
} from './dialogs.js'
import { h, icon } from './dom.js'
import { MOTION, play } from '../motion.js'
import { createBackupFlow, lastBackupLabel } from './backup.js'
import { isBackup } from '../../format/backup.js'
import {
  LibrarySnapshot, canReread, dateLabel, exportState, folderColor, folderSummary, missingLabel, nameOf, newNotebookName, pageLabel, reasonOf,
  shownNotebooks, storageState, topNotice,
} from './model.js'
import { loadPreferences, loadView, savePreferences, saveView } from './preferences.js'
import { attachSwipe } from './swipe.js'
import { Thumbnails } from './thumbnails.js'
import { PageSelection } from '../editor/pageDrag.js'
import { A4 } from '../../core/paper.js'
import { SearchContent } from './search-content.js'
import { mountSearch } from './search-view.js'
import { pageTexts } from '../../pdf/read.js'
import { PdfTexts } from '../../pdf/text-cache.js'
import { isAppleTouch, isStandalone } from '../../app/storage.js'

/** 按了安裝教學的「稍後」。只記在這一次，從筆記回到清單時也不再顯示。 */
let installSnoozedAt

/** 很快完成的不顯示進度，畫面才不會閃爍。 */
const BUSY_DELAY_MILLIS = 300
/** 只限定副檔名的話，iPad 會把不認得的檔案變成不能選。 */
const ARCHIVE_TYPES = '.inknote,.inkbackup,.goodnotes,application/zip,application/octet-stream'
/** 橫向而且夠寬時側邊欄把清單往右推，其他時候蓋在清單上。 */
const WIDE = '(min-width: 840px) and (orientation: landscape)'
/** 換資料夾時從多遠的地方滑入。 */
const ENTER_SHIFT = 48
/** 可以選取的項目，data-key 是 notebook-編號 或 folder-編號。 */
const ITEMS = '.cover, .folder-open'
const SECTION_NAMES = { all: '所有筆記', favorites: '最愛', recent: '最近打開', trash: '最近刪除' }
/** 展開後的側邊欄比一排圖示寬多少，與 library.css 相同。 */
const PUSHED = 330 - 84

/**
 * @param {HTMLElement} host
 * @param {object} options
 * @param options.store
 * @param {(notebookId: number, pageId?: number) => any} options.onOpen 沒有 pageId 時是上次的那一頁。
 * @param {(file: File, folderId: number|null) => Promise<Notebook & {report?: string}>} options.onImport
 * @param {(notebookId: number) => Promise<Notebook|null>} options.onReread 重新讀取原檔。正在別的畫面打開時為 null。
 * @param {(notebookId: number) => Promise<any>} options.onExport
 * @param {object | (() => Promise<object>)} [options.storageStatus] 給函式時，回到畫面會重新查詢。
 * @param [options.engine] 有給才畫第一頁的縮圖，可以是 Promise。
 * @param [options.updates] boot.js 的 inkNoteUpdate。
 * @param [options.backups] createLibraryBackup 的結果，見 ./backup.js。
 * @returns 關閉時的 destroy({ keepsNode })，以及打開與離開筆記的動畫要用的 node、opening、whenReady 與 cardOf，見 ../transition.js。
 */
export function mountLibrary(host, { store, onOpen, onImport, onReread, onExport, storageStatus, engine, updates, backups }) {
  const preferences = loadPreferences()
  const view = loadView()
  const thumbnails = engine ? new Thumbnails(store, engine) : null
  const leaving = new AbortController()
  const { signal } = leaving
  const wide = matchMedia(WIDE)

  let snapshot = null
  let status = typeof storageStatus === 'function' ? null : storageStatus
  let loadFailed = false
  let message = null
  let isOverlayOpen = false
  let isOpening = false
  let isMenuOpen = false
  let busyCount = 0
  let busyTimer = 0
  let queue = Promise.resolve()
  let lastPlace = null
  let wasPushed = null
  let endSidebar = () => {}
  /** 點了縮圖、正要打開的那一本。 */
  let tapped = null
  let isListed = () => {}
  const listed = new Promise((resolve) => { isListed = resolve })
  /** 搜尋途中才有，見 search-view.js。輸入欄位不可重建，否則注音選字會中斷。 */
  let search = null
  const exporting = new Set()
  /** 多選中的項目，內容是 data-key。換到別的地方時結束。 */
  const selection = new PageSelection()
  let isUpdateSnoozed = false

  const sidebar = h('nav', { class: 'library-sidebar', 'aria-label': '側邊欄' })
  const rail = h('nav', { class: 'library-rail', 'aria-label': '區塊' })
  const bar = h('header', { class: 'library-bar' })
  const notice = h('div', { class: 'library-notice' })
  const updateNotice = h('div', { class: 'notice-card is-notice library-update', role: 'status', hidden: true })
  const list = h('div', { class: 'library-list' })
  const scroller = h('div', { class: 'library-scroller', tabindex: '-1' }, notice, list)
  const warnings = h('div', { class: 'library-warnings', role: 'alert' })
  const createButton = h(
    'button',
    { class: 'library-create', type: 'button', 'aria-label': '新增筆記', on: { click: createNotebook } },
    icon('pen'),
  )
  const main = h('main', { class: 'library-main' }, bar, updateNotice, scroller, warnings, createButton)
  const scrim = h('div', { class: 'library-scrim', on: { click: () => showOverlay(false) } })
  const progress = h('div', { class: 'library-busy', role: 'status', hidden: true }, h('span', { text: '處理中…' }))
  const picker = h('input', {
    type: 'file', multiple: true, hidden: true, accept: ARCHIVE_TYPES, 'aria-label': '匯入筆記檔',
    on: { change: importPicked },
  })
  const root = h('div', { class: 'library' }, rail, sidebar, main, scrim, progress, picker)

  const backupFlow = backups && createBackupFlow({ backups, change: (action) => change('清單無法讀取', action), signal })

  // ---- 資料 ----

  const path = () => snapshot?.pathTo(view.folderId) ?? []
  const currentFolderId = () => path().at(-1)?.id ?? null
  /** 不在資料夾裡時，新增與匯入都放在最上層。 */
  const targetFolderId = () => (view.section === 'folders' ? currentFolderId() : null)
  const shownFolders = () => (view.section === 'folders' ? snapshot.foldersIn(currentFolderId()) : [])
  const shown = () => shownNotebooks(snapshot, { ...view, sort: preferences.sort, folderId: currentFolderId() }, Date.now())

  async function reload() {
    const read = new LibrarySnapshot(await store.library())
    if (signal.aborted) return
    snapshot = read
    // 這次剛啟動。
    if (view.folderId === undefined) view.folderId = snapshot.startingFolder(preferences.lastOpened)
  }

  /** 依呼叫順序一次進行一項，完成後重新讀取清單。回傳是否成功。 */
  function change(failure, action) {
    setBusy(1)
    const run = async () => {
      let isDone = true
      try {
        if (signal.aborted) return false
        try {
          await action?.()
          if (action) message = null
        } catch (error) {
          console.error(failure, error)
          message = `${failure}，${reasonOf(error)}`
          isDone = false
        }
        if (signal.aborted) return isDone
        try {
          await reload()
          loadFailed = false
        } catch (error) {
          console.error('清單無法讀取', error)
          loadFailed = true
        }
        return isDone
      } finally {
        setBusy(-1)
        render()
      }
    }
    const result = queue.then(run)
    queue = result.catch(console.error)
    return result
  }

  const refresh = () => change('清單無法讀取')

  function setBusy(step) {
    busyCount += step
    if (busyCount > 0) {
      busyTimer ||= setTimeout(() => { progress.hidden = false }, BUSY_DELAY_MILLIS)
      return
    }
    clearTimeout(busyTimer)
    busyTimer = 0
    progress.hidden = true
    showProgress('處理中…')
  }

  const showProgress = (text) => { progress.firstChild.textContent = text }

  async function refreshStatus() {
    if (typeof storageStatus !== 'function') return
    try {
      status = await storageStatus()
    } catch (error) {
      console.warn('無法取得儲存狀態', error)
      status = null
    }
    render()
  }

  // ---- 操作 ----

  function openNotebook(notebook, isTapped = false, pageId = undefined) {
    if (isOpening) return
    search?.state.pause()
    isOpening = true
    tapped = isTapped ? notebook.id : null
    // 排隊的期間可能已經刪除了。
    change('筆記無法打開', async () => {
      const found = await store.notebook(notebook.id)
      if (!found || found.deletedAt != null) return
      preferences.lastOpened = {
        notebookId: found.id,
        folderIds: (snapshot?.pathTo(found.folderId) ?? []).map(({ id }) => id),
      }
      savePreferences(preferences)
      await onOpen(found.id, pageId)
    }).finally(() => {
      isOpening = false
      // 沒有打開。
      if (!signal.aborted) search?.state.reload()
    })
  }

  async function createNotebook() {
    if (!snapshot) return
    // 以按下的當時所在的資料夾為準。
    const folderId = targetFolderId()
    const initial = newNotebookName(shown().map(({ name }) => name), Date.now())
    const chosen = await askNotebook({ initial, paper: preferences.notebookPaper ?? A4 }, signal)
    if (chosen === undefined) return
    preferences.notebookPaper = chosen.paper
    savePreferences(preferences)
    let created = null
    await change('筆記沒有建立', async () => { created = await store.createNotebook({ ...chosen, folderId }) })
    if (created) openNotebook(created)
  }

  async function createFolder() {
    const parentId = currentFolderId()
    const name = await askName({ title: '新增資料夾', action: '新增' }, signal)
    if (name !== undefined) change('資料夾沒有建立', () => store.createFolder({ name, parentId }))
  }

  async function importPicked() {
    const picked = [...picker.files], files = [], saved = []
    const folderId = targetFolderId()
    // 清空後才能再選同一個檔案。
    picker.value = ''
    // 讀不到的留給匯入說明原因。
    for (const file of picked) (backupFlow && await isBackup(file).catch(() => false) ? saved : files).push(file)
    if (files.length) await importFiles(files, folderId)
    for (const file of saved) await backupFlow.restore(file)
  }

  async function importFiles(files, folderId) {
    const failures = []
    const reports = []
    let viewOnly = 0
    await change('筆記沒有匯入', async () => {
      for (const file of files) {
        try {
          const { name, readOnly, report } = await onImport(file, folderId)
          if (readOnly) viewOnly++
          if (report !== undefined) reports.push([name, report])
        } catch (error) {
          console.error('筆記沒有匯入', error)
          failures.push(`「${file.name}」沒有匯入，${reasonOf(error)}`)
        }
      }
    })
    if (failures.length) message = failures.join('\n')
    render()
    const done = files.length - failures.length
    if (done && !signal.aborted) toast(`已匯入 ${done} 本筆記${viewOnly ? `，其中 ${viewOnly} 本只能看` : ''}`)
    if (reports.length && !signal.aborted) {
      await openDialog({
        title: '已從 Goodnotes 匯入',
        body: h('div', {}, ...reports.map(([name, text]) => h('p', { text: `「${name}」：${text || '全部的內容都已轉換。'}` })),
          h('p', { text: '請逐頁核對，也不要刪除 Goodnotes 裡的原檔。' })),
        actions: [{ label: '知道了', kind: 'primary' }],
        signal,
      })
    }
  }

  /** 不排進佇列：分享畫面可能開很久，而且要在點擊的當下呼叫。 */
  async function exportNotebook(notebook) {
    if (exporting.has(notebook.id)) return
    exporting.add(notebook.id)
    render()
    try {
      await onExport(notebook.id)
      message = null
    } catch (error) {
      console.error('筆記沒有匯出', error)
      message = `「${notebook.name}」沒有匯出，${reasonOf(error)}`
    } finally {
      exporting.delete(notebook.id)
      refresh()
    }
  }

  async function renameNotebook({ id, name: initial }) {
    const name = await askName({ title: '重新命名', initial, action: '更改' }, signal)
    if (name !== undefined && name !== initial) change('名稱沒有更改', () => store.renameNotebook(id, name))
  }

  async function rereadNotebook({ id }) {
    let updated
    if (!(await change('沒有重新讀取', async () => { updated = await onReread(id) })) || signal.aborted) return
    if (!updated) toast('請先關閉這本筆記的其他畫面')
    else toast(updated.readOnly ? `仍然只能看：${missingLabel(updated)}` : '現在可以編輯了')
  }

  /** 資料夾已經不在的，清單上顯示在最上層。 */
  const placeOf = (folderId) => snapshot.pathTo(folderId).at(-1)?.id ?? null
  const idsOf = (items) => items.map(({ id }) => id)

  async function move(notebooks, folders) {
    const current = new Set([...notebooks.map((it) => placeOf(it.folderId)), ...folders.map((it) => placeOf(it.parentId))])
    const folderIds = idsOf(folders)
    const target = await askTarget({ name: nameOf(notebooks, folders), current, targets: snapshot.moveTargets(...folderIds) }, signal)
    if (target === undefined) return
    endSelection()
    change('沒有移動', () => store.moveItems({ notebookIds: idsOf(notebooks), folderIds, folderId: target }))
  }

  function setFavorite(notebooks, isFavorite) {
    endSelection()
    change('最愛沒有更改', () => store.setFavorite(idsOf(notebooks), isFavorite))
  }

  async function remove(notebooks, folders) {
    const answer = await askDelete({ snapshot, notebooks, folders, deletesForever: preferences.deletesForever === true }, signal)
    if (!answer) return
    endSelection()
    const removal = { notebookIds: idsOf(notebooks), folderIds: idsOf(folders), withContents: answer.withContents }
    let failures = [], trashed = []
    const isDone = await change('沒有刪除', async () => {
      trashed = await store.removeItems(removal)
      if (answer.isForever) failures = await deleteEach(trashed)
    })
    showFailures(failures)
    // 資料夾沒有辦法復原，所以只有筆記時才提供。
    if (isDone && !answer.isForever && !folders.length && !signal.aborted) {
      toast('已移到最近刪除', { action: '復原', onAction: () => restore(trashed) })
    }
  }

  function restore(ids) {
    endSelection()
    return change('沒有放回', () => store.restoreNotebooks(ids))
  }

  /** 逐本永久刪除，一本失敗時其他的照樣刪除。回傳失敗的 { id, error }。 */
  async function deleteEach(ids) {
    const failures = []
    for (const [index, id] of ids.entries()) {
      // 離開清單後不再繼續，剩下的還在最近刪除。
      if (signal.aborted) break
      showProgress(ids.length > 1 ? `正在永久刪除，第 ${index + 1} 本，共 ${ids.length} 本…` : '正在永久刪除…')
      try {
        await store.deleteForever(id)
      } catch (error) {
        console.error('筆記沒有永久刪除', error)
        failures.push({ id, error })
      }
    }
    return failures
  }

  function showFailures(failures) {
    if (!failures.length) return
    const names = failures.map(({ id }) => `「${snapshot?.notebooks.find((it) => it.id === id)?.name ?? '未命名'}」`).join('')
    message = `沒有全部刪除，${names}還在最近刪除裡，沒有永久刪除。${reasonOf(failures[0].error)}`
    render()
  }

  async function deleteForever(notebooks, isAll = false) {
    if (!(await confirmForever(notebooks, isAll, signal))) return
    endSelection()
    let failures = []
    await change('沒有全部刪除', async () => { failures = await deleteEach(idsOf(notebooks)) })
    showFailures(failures)
  }

  async function renameFolder({ id, name: initial }) {
    const name = await askName({ title: '重新命名', initial, action: '更改' }, signal)
    if (name !== undefined && name !== initial) change('名稱沒有更改', () => store.renameFolder(id, name))
  }

  async function colorFolder(folder) {
    const color = await askColor(folder, signal)
    if (color !== undefined && color !== folder.color) change('顏色沒有更改', () => store.setFolderColor(folder.id, color))
  }

  // ---- 多選 ----

  /** 可以選取的，順序與畫面相同。 */
  const selectable = () => (snapshot && !search ? [...shownFolders().map(({ id }) => `folder-${id}`), ...shown().map(({ id }) => `notebook-${id}`)] : [])
  const selectedNotebooks = () => shown().filter(({ id }) => selection.ids.has(`notebook-${id}`))
  const selectedFolders = () => shownFolders().filter(({ id }) => selection.ids.has(`folder-${id}`))

  /** 有多選中的就結束，不重畫沒有改變的畫面。 */
  function endSelection() {
    if (!selection.isActive) return
    selection.close()
    render()
  }

  function toggle(key) {
    selection.toggle(key)
    showSelection()
  }

  /** 只更新樣式，不重建清單，滑動的手勢才不會中斷。 */
  function showSelection() {
    root.classList.toggle('is-selecting', selection.isActive)
    createButton.hidden = !snapshot || search !== null || view.section === 'trash' || selection.isActive
    renderBar()
    for (const item of list.querySelectorAll(ITEMS)) {
      if (selection.isActive) item.setAttribute('aria-pressed', String(selection.ids.has(item.dataset.key)))
      else item.removeAttribute('aria-pressed')
    }
  }

  const swipe = attachSwipe(scroller, selection, {
    items: ITEMS,
    canSelect: () => !search,
    onMenu(key) {
      if (selection.isActive) return toggle(key)
      const [kind, id] = key.split('-')
      list.querySelector(`[data-key="${kind === 'folder' ? 'folder-more' : 'more'}-${id}"]`)?.click()
    },
    onChange: showSelection,
    onEnd: render,
    signal,
  })

  // ---- 換地方 ----

  function show(section, { folderId = view.folderId, onlyDue = false } = {}) {
    endSearch()
    selection.close()
    Object.assign(view, { section, folderId, onlyDue })
    isOverlayOpen = false
    // 目前的資料夾在側邊欄一定要看得到。
    for (const folder of path().slice(0, -1)) view.expanded.add(folder.id)
    saveView(view)
    render()
  }

  const openFolder = (folderId) => show('folders', { folderId })

  function toggleSidebar() {
    if (!wide.matches) return showOverlay(!isOverlayOpen)
    view.isSidebarOpen = !view.isSidebarOpen
    saveView(view)
    render()
    focusMenuButton()
  }

  function showOverlay(isOpen) {
    isOverlayOpen = isOpen
    render()
    focusMenuButton()
  }

  /** 三個展開與收起的按鈕，同時只看得到一個。 */
  function focusMenuButton() {
    const buttons = [...root.querySelectorAll('[data-key="menu"], [data-key="bar-menu"]')]
    buttons.find((it) => it.getClientRects().length && !it.closest('[inert]'))?.focus()
  }

  // ---- 選單 ----

  /** @param {([string, () => void, object?] | null)[]} entries null 是分隔線 */
  async function choose(anchor, entries) {
    if (isMenuOpen) return
    isMenuOpen = true
    let run = null
    try {
      const items = entries.map((entry) => entry && { label: entry[0], value: entry[1], ...entry[2] })
      run = await openMenu(anchor, items, { signal })
    } finally {
      isMenuOpen = false
    }
    run?.()
  }

  const DANGER = { kind: 'danger' }

  const selectItem = (key) => (search ? [] : [['選取多個', () => { selection.select(key); render() }]])

  const notebookMenu = (notebook) => [
    [notebook.isFavorite ? '從最愛移除' : '加入最愛', () => setFavorite([notebook], !notebook.isFavorite)],
    ['重新命名…', () => renameNotebook(notebook)],
    ['移動到…', () => move([notebook], [])],
    ['匯出與分享…', () => exportNotebook(notebook), { note: exportState(notebook, Date.now()).label }],
    ...(notebook.readOnly ? [['為什麼只能看？', () => explainReadOnly(notebook, signal)]] : []),
    ...(canReread(notebook) ? [['重新讀取原檔', () => rereadNotebook(notebook)]] : []),
    ...selectItem(`notebook-${notebook.id}`),
    null,
    ['刪除…', () => remove([notebook], []), DANGER],
  ]

  const trashMenu = (notebook) => [
    ['放回', () => restore([notebook.id])],
    ...selectItem(`notebook-${notebook.id}`),
    null,
    ['永久刪除…', () => deleteForever([notebook]), DANGER],
  ]

  const folderMenu = (folder) => [
    ['重新命名…', () => renameFolder(folder)],
    ['顏色…', () => colorFolder(folder)],
    ['移動到…', () => move([], [folder])],
    ...selectItem(`folder-${folder.id}`),
    null,
    ['刪除資料夾…', () => remove([], [folder]), DANGER],
  ]

  function renderUpdate() {
    const isShown = !!updates?.available && !isUpdateSnoozed
    if (updateNotice.hidden === !isShown) return
    updateNotice.hidden = !isShown
    updateNotice.replaceChildren(...(isShown ? [
      icon('notice'),
      h('p', { text: '有新版本可以更新。只會換掉程式，筆記不受影響。' }),
      h('span', { class: 'notice-actions' },
        textButton('稍後', 'update-later', () => { isUpdateSnoozed = true; render() }, 'button is-plain'),
        textButton('立即更新', 'update', update)),
    ] : []))
  }

  async function update() {
    if (busyCount || exporting.size) return toast('請等目前的工作完成後再更新')
    const [button] = [...updateNotice.querySelectorAll('[data-key="update"]')]
    button.disabled = true
    button.textContent = '更新中…'
    // 成功時會重新載入，不會回到這裡。
    if (await updates.applyNow().catch((error) => { console.error(error); return false })) return
    if (signal.aborted) return
    button.disabled = false
    button.textContent = '立即更新'
    openDialog({
      title: '還不能更新',
      body: h('p', { text: 'InkNote 還在另一個畫面或分頁打開，可能停在對話框、還沒存好，或沒有回應。請先把它關掉，再按一次「立即更新」。不需要清除瀏覽器資料，那樣會刪掉筆記。' }),
      actions: [{ label: '知道了', kind: 'primary' }],
      signal,
    })
  }

  async function checkUpdate() {
    toast('正在檢查，有新版本時會先下載…')
    const found = await updates.check()
    if (signal.aborted) return
    if (found === 'ready') {
      hideToast()
      isUpdateSnoozed = false
      render()
    } else toast(found === 'latest' ? '已經是最新版本' : '沒有完成。請確認網路後再試一次')
  }

  function moreMenu() {
    const sort = (key) => () => {
      preferences.sort = key
      savePreferences(preferences)
      render()
    }
    return [
      ...(view.section === 'folders' ? [['新增資料夾…', createFolder]] : []),
      ['匯入筆記檔或 Goodnotes…', () => picker.click()],
      ...(backupFlow ? [
        null,
        ['備份全部筆記…', backupFlow.start, { note: lastBackupLabel() }],
        ['從檔案還原…', () => picker.click()],
      ] : []),
      null,
      ['預設永久刪除', () => {
        preferences.deletesForever = !preferences.deletesForever
        savePreferences(preferences)
      }, { checked: preferences.deletesForever === true, role: 'menuitemcheckbox' }],
      // 最近打開的固定依時間排列。
      ...(view.section === 'recent' ? [] : [
        null,
        ['依最近修改排序', sort('modified'), { checked: preferences.sort === 'modified' }],
        ['依名稱排序', sort('name'), { checked: preferences.sort === 'name' }],
      ]),
      ...(isStandalone() ? [] : [null, ['安裝教學', showInstall]]),
      ...(updates?.check ? [null, ['檢查更新', checkUpdate]] : []),
    ]
  }

  const showInstall = () => explainInstall((snapshot?.notebooks.length ?? 0) > 0, signal)
  const showStorage = () => explainStorage(status, (snapshot?.notebooks.length ?? 0) > 0, signal)

  // ---- 畫面 ----

  const iconButton = (name, label, key, run, props = {}) =>
    h('button', { class: 'icon-button', type: 'button', 'aria-label': label, 'data-key': key, on: { click: run }, ...props }, icon(name))

  /** 打開選單的「⋯」，不必懸停就看得到。 */
  const moreButton = (name, key, entries) =>
    iconButton('more', `「${name}」的選項`, key, (event) => choose(event.currentTarget, entries), { 'aria-haspopup': 'menu' })

  /** 重畫整個畫面，捲動位置與焦點不變。 */
  function render() {
    if (signal.aborted) return
    // 按著選取時不可重建清單，放開後會再畫一次。
    if (swipe.isHolding) return
    // 選取後可能因為別的原因消失，所以只算還在的。
    selection.keepOnly(selectable())
    const hadFocus = root.contains(document.activeElement)
    const key = hadFocus ? document.activeElement.dataset.key : null
    const isPushed = wide.matches && view.isSidebarOpen
    if (wide.matches) isOverlayOpen = false
    const wasCovered = root.classList.contains('is-covered') && !sidebar.inert
    if (wasCovered !== isOverlayOpen || wide.matches) endSidebar()
    root.classList.toggle('is-pushed', isPushed)
    if (isOverlayOpen) root.classList.add('is-covered')
    const place = { section: view.section, folderId: currentFolderId(), depth: path().length, onlyDue: view.onlyDue }
    const isSamePlace = lastPlace && ['section', 'folderId', 'onlyDue'].every((key) => lastPlace[key] === place[key])
    const cards = isSamePlace && !search && wasPushed === isPushed ? cardPlaces() : null

    renderRail()
    renderSidebar()
    renderNotice()
    renderUpdate()
    renderList()
    renderWarnings()
    showSelection()
    sidebar.inert = !isPushed && !isOverlayOpen
    rail.inert = isPushed || isOverlayOpen
    main.inert = isOverlayOpen

    if (snapshot && !isSamePlace) {
      if (lastPlace) {
        scroller.scrollTop = 0
        // 回到上層時從左邊，其他都從右邊。
        const isAbove = lastPlace.section === place.section && place.depth < lastPlace.depth
        play(scroller, [{ opacity: 0, transform: `translateX(${isAbove ? -ENTER_SHIFT : ENTER_SHIFT}px)` }, { opacity: 1, transform: 'none' }], MOTION.MOVE)
      } else if (!search) scroller.scrollTop = view.scrollTop
      lastPlace = place
    }
    if (cards) moveCards(cards)
    if (wasPushed !== null && wasPushed !== isPushed) pushSidebar(isPushed)
    if (wasCovered !== isOverlayOpen) coverSidebar(isOverlayOpen)
    wasPushed = isPushed
    if (hadFocus && !root.contains(document.activeElement)) {
      const same = key && [...root.querySelectorAll('[data-key]')].find((it) => it.dataset.key === key && !it.closest('[inert]'))
      ;(same || scroller).focus({ preventScroll: true })
    }
  }

  // ---- 動畫 ----

  /** 立刻排到新的位置，再從原本的位置滑過去。 */
  function pushSidebar(isPushed) {
    const shift = isPushed ? -PUSHED : PUSHED
    play(isPushed ? sidebar : rail, [{ opacity: 0, transform: `translateX(${Math.min(shift, 0)}px)` }, { opacity: 1, transform: 'none' }], MOTION.MOVE)
    play(main, [{ transform: `translateX(${shift}px)` }, { transform: 'none' }], MOTION.MOVE)
  }

  /** 收起的途中摸不到側邊欄，下面的清單可以立刻操作。 */
  function coverSidebar(isOpen) {
    if (wide.matches) { root.classList.remove('is-covered'); return }
    const away = [{ transform: 'translateX(calc(-100% - 16px))' }, { transform: 'none' }], dark = [{ opacity: 0 }, { opacity: 1 }]
    scrim.inert = !isOpen
    const ends = [
      play(sidebar, isOpen ? away : away.toReversed(), MOTION.MOVE, () => { if (!isOpen) root.classList.remove('is-covered') }),
      play(scrim, isOpen ? dark : dark.toReversed(), MOTION.MOVE),
    ]
    endSidebar = () => ends.forEach((end) => end())
  }

  /** 筆記編號 → 在清單裡的位置，捲動不影響。 */
  function cardPlaces() {
    const box = list.getBoundingClientRect()
    return new Map([...list.querySelectorAll('.notebook-card')].map((card) => {
      const { left, top } = card.getBoundingClientRect()
      return [card.dataset.id, { card, x: left - box.left, y: top - box.top }]
    }))
  }

  /** 排序改變、增加或減少時，留下的項目滑到新的位置。 */
  function moveCards(before) {
    for (const [id, { card, x, y }] of cardPlaces()) {
      const from = before.get(id)
      if (from && Math.hypot(from.x - x, from.y - y) > 1) play(card, [{ transform: `translate(${from.x - x}px, ${from.y - y}px)` }, { transform: 'none' }], MOTION.MOVE)
    }
  }

  function renderRail() {
    const { level, label } = storageState(status)
    const item = (name, text, section, run) =>
      iconButton(name, text, `rail-${section}`, run, {
        class: `rail-button${view.section === section ? ' is-selected' : ''}`,
        'aria-current': view.section === section ? 'page' : null,
      })
    rail.replaceChildren(
      iconButton('menu', '展開側邊欄', 'menu', toggleSidebar),
      item('notes', '所有筆記', 'all', () => show('all')),
      item('star', '最愛', 'favorites', () => show('favorites')),
      item('recent', '最近打開', 'recent', () => show('recent')),
      item('trash', '最近刪除', 'trash', () => show('trash')),
      h('hr', { class: 'dotted' }),
      item('folder', '資料夾', 'folders', () => openFolder(null)),
      h('span', { class: 'spacer' }),
      iconButton('shield', label, 'rail-storage', showStorage, { class: `rail-button storage is-${level}` }),
    )
  }

  function sideRow({ key, name, text, count, isSelected, run, indent = 0, color, toggle }) {
    return h(
      'li',
      { class: `side-row${isSelected ? ' is-selected' : ''}`, style: { '--indent': Math.min(indent, 5) } },
      toggle,
      h(
        'button',
        {
          type: 'button', class: 'side-open', 'data-key': key,
          'aria-current': isSelected ? 'page' : null, on: { click: run },
          style: color ? { '--folder': color } : {},
        },
        icon(name, color ? 'is-filled' : ''),
        h('span', { class: 'side-name', text }),
        count != null && h('span', { class: 'side-count' }, `${count}`, h('span', { class: 'visually-hidden', text: ' 本' })),
      ),
    )
  }

  function toggleButton({ folder, isExpanded }) {
    const run = () => {
      if (isExpanded) view.expanded.delete(folder.id)
      else view.expanded.add(folder.id)
      saveView(view)
      render()
    }
    const label = `「${folder.name}」裡的資料夾`
    return iconButton(isExpanded ? 'expanded' : 'collapsed', label, `toggle-${folder.id}`, run, { 'aria-expanded': String(isExpanded) })
  }

  function renderSidebar() {
    const isInFolders = view.section === 'folders'
    const { level, label } = storageState(status)
    sidebar.replaceChildren(
      iconButton('menu', '收起側邊欄', 'menu', toggleSidebar),
      h(
        'ul',
        {},
        sideRow({ key: 'all', name: 'notes', text: '所有筆記', count: snapshot?.active.length, isSelected: view.section === 'all', run: () => show('all') }),
        sideRow({ key: 'favorites', name: 'star', text: '最愛', count: snapshot?.favorites.length, isSelected: view.section === 'favorites', run: () => show('favorites') }),
        sideRow({ key: 'recent', name: 'recent', text: '最近打開', count: snapshot?.recent().length, isSelected: view.section === 'recent', run: () => show('recent') }),
        sideRow({ key: 'trash', name: 'trash', text: '最近刪除', count: snapshot?.trashed.length, isSelected: view.section === 'trash', run: () => show('trash') }),
      ),
      h('hr', { class: 'dotted' }),
      h(
        'ul',
        {},
        sideRow({
          key: 'folders', name: 'folder', text: '資料夾', count: snapshot?.notebooksIn(null).length,
          isSelected: isInFolders && currentFolderId() === null, run: () => openFolder(null),
        }),
        ...(snapshot?.folderRows(view.expanded) ?? []).map((row) =>
          sideRow({
            key: `side-${row.folder.id}`, name: 'folder', text: row.folder.name, count: row.count,
            indent: row.depth + 1, color: folderColor(row.folder.color),
            isSelected: isInFolders && currentFolderId() === row.folder.id,
            run: () => openFolder(row.folder.id),
            toggle: row.hasChildren ? toggleButton(row) : h('span', { class: 'side-gap' }),
          }),
        ),
      ),
      h('span', { class: 'spacer' }),
      h(
        'button',
        { type: 'button', class: `side-open storage is-${level}`, 'data-key': 'storage', on: { click: showStorage } },
        icon('shield'),
        h('span', { class: 'side-name', text: label }),
      ),
    )
  }

  /** saved 是從筆記回來時，離開前的搜尋。 */
  function openSearch(saved = null) {
    selection.close()
    if (!saved) view.scrollTop = scroller.scrollTop
    search = mountSearch({
      scroller, saved, onFolder: openFolder, onNotebook: (notebook, pageId) => openNotebook(notebook, false, pageId),
      read: async () => {
        const [content, pages] = await Promise.all([store.library(), store.texts()])
        return new SearchContent(new LibrarySnapshot(content), pages)
      },
      texts: new PdfTexts({
        indexedDB,
        async *read(fileId, pages, signal) {
          const file = await store.file(fileId)
          if (file) yield* pageTexts(file.bytes, pages, { signal })
        },
      }),
    })
    render()
    // 從筆記回來時不跳出鍵盤。
    if (!saved) search.input.focus()
  }

  function endSearch() {
    search?.state.pause()
    search = null
  }

  function closeSearch() {
    endSearch()
    render()
    scroller.scrollTop = view.scrollTop
  }

  function renderBar() {
    if (search) {
      if (!bar.contains(search.input)) bar.replaceChildren(iconButton('back', '離開搜尋', 'search-back', closeSearch), ...search.bar)
      return
    }
    if (selection.isActive) return renderSelectionBar()
    const crumbs = h('nav', { class: 'crumbs', 'aria-label': '目前位置' })
    const places =
      view.section === 'folders'
        ? [{ id: null, name: '資料夾' }, ...path()]
        : [{ name: SECTION_NAMES[view.section] }]
    places.forEach(({ id, name }, index) => {
      if (index === places.length - 1) crumbs.append(h('h1', { class: 'crumb', text: name }))
      else {
        crumbs.append(
          h('button', { type: 'button', class: 'crumb', 'data-key': `crumb-${id}`, text: name, on: { click: () => openFolder(id) } }),
          h('span', { class: 'crumb-mark', 'aria-hidden': 'true', text: '›' }),
        )
      }
    })
    bar.replaceChildren(
      h('span', { class: 'bar-menu' }, iconButton('menu', '展開側邊欄', 'bar-menu', toggleSidebar)),
      crumbs,
      ...(snapshot ? [iconButton('search', '搜尋', 'search', () => openSearch())] : []),
      ...(snapshot && view.section !== 'trash'
        ? [iconButton('more', '更多', 'more', (event) => choose(event.currentTarget, moreMenu()), { 'aria-haspopup': 'menu' })]
        : []),
      ...(snapshot?.trashed.length && view.section === 'trash'
        ? [textButton('全部永久刪除…', 'delete-all', () => deleteForever(snapshot.trashed, true), 'button is-plain is-danger-text')]
        : []),
    )
    // 層數很多時要看得到目前這一層。
    crumbs.scrollLeft = crumbs.scrollWidth
  }

  const textButton = (text, key, run, className = 'button', props = {}) =>
    h('button', { type: 'button', class: className, 'data-key': key, text, on: { click: run }, ...props })

  /** 多選時取代清單的頂列。 */
  function renderSelectionBar() {
    const notebooks = selectedNotebooks(), folders = selectedFolders(), all = selectable()
    const count = notebooks.length + folders.length, isAll = count === all.length
    const isFavorite = notebooks.length > 0 && notebooks.every((it) => it.isFavorite)
    const action = (text, key, run, isOn, isDanger) =>
      textButton(text, key, run, `button is-plain${isDanger ? ' is-danger-text' : ''}`, { disabled: !isOn })
    bar.replaceChildren(h('div', { class: 'selection-bar', role: 'group', 'aria-label': '多選' },
      h('div', {},
        textButton('結束選取', 'select-end', endSelection, 'button is-plain'),
        h('span', { class: 'selection-count', role: 'status', text: `已選 ${count} 項` }),
        textButton(isAll ? '取消全選' : '全選', 'select-all', () => {
          selection.replaceWith(isAll ? [] : all)
          render()
        }, 'button is-plain')),
      h('div', {}, ...(view.section === 'trash'
        ? [
          action('放回', 'select-restore', () => restore(idsOf(notebooks)), count > 0),
          action('永久刪除…', 'select-delete', () => deleteForever(notebooks), count > 0, true),
        ]
        : [
          action('移動到…', 'select-move', () => move(notebooks, folders), count > 0),
          // 資料夾沒有最愛。
          action(isFavorite ? '從最愛移除' : '加入最愛', 'select-favorite', () => setFavorite(notebooks, !isFavorite), notebooks.length > 0),
          action('刪除…', 'select-delete', () => remove(notebooks, folders), count > 0, true),
        ]))))
  }

  function renderNotice() {
    notice.replaceChildren()
    if (!snapshot || search || view.section === 'trash') return
    if (view.section === 'all' && view.onlyDue) {
      notice.append(
        h('div', { class: 'notice-card' },
          h('p', { text: '只顯示需要匯出的筆記。' }),
          textButton('顯示全部', 'notice', () => show('all'), 'button is-plain')),
      )
      return
    }
    const top = topNotice({ snapshot, status, snoozed: { ...preferences.snoozed, home: installSnoozedAt }, canInstall: isAppleTouch(), now: Date.now() })
    if (!top) return
    const later = () => {
      if (top.kind === 'home') installSnoozedAt = Date.now()
      else {
        preferences.snoozed[top.kind] = Date.now()
        savePreferences(preferences)
      }
      render()
    }
    notice.append(
      h('div', { class: 'notice-card is-notice' },
        icon('notice'),
        h('p', {}, top.title && h('strong', { text: top.title }), top.text),
        h('span', { class: 'notice-actions' },
          textButton('稍後', 'later', later, 'button is-plain'),
          top.kind === 'home'
            ? textButton('怎麼做', 'notice', showInstall)
            : textButton('查看', 'notice', () => show('all', { onlyDue: true })))),
    )
  }

  function folderCard(folder) {
    const count = snapshot.notebooksIn(folder.id).length
    const summary = folderSummary(snapshot.foldersIn(folder.id).length, count)
    const more = moreButton(folder.name, `folder-more-${folder.id}`, folderMenu(folder))
    const open = h(
      'button',
      {
        type: 'button', class: 'folder-open', 'data-key': `folder-${folder.id}`,
        'aria-label': `資料夾「${folder.name}」，${summary}`,
        on: { click: () => (selection.isActive ? toggle(`folder-${folder.id}`) : openFolder(folder.id)) },
      },
      h('span', { class: 'folder-paper' }),
      h('span', { class: 'folder-front' },
        h('span', { class: 'folder-count', text: `${count}` }),
        h('span', { class: 'folder-name', text: folder.name })),
      h('span', { class: 'select-mark' }),
    )
    return h('li', { class: 'folder-card', style: { '--folder': folderColor(folder.color) } }, open, more)
  }

  function notebookCard(notebook, now) {
    const isTrash = view.section === 'trash'
    const menu = isTrash ? trashMenu(notebook) : notebookMenu(notebook)
    const more = moreButton(notebook.name, `more-${notebook.id}`, menu)
    const { isDue, label } = exportState(notebook, now)
    const detail = isTrash
      ? `${dateLabel(notebook.deletedAt, now)}刪除・${pageLabel(notebook.pageCount)}`
      : `${notebook.isFavorite ? '最愛・' : ''}${dateLabel(notebook.modifiedAt, now)}・${pageLabel(notebook.pageCount)}`
    // 還沒有副本的才說明，其他的在選單裡看得到。
    const notice = exporting.has(notebook.id) ? '正在匯出…' : isDue && !isTrash ? label : null
    const picture = h('span', { class: 'cover-picture' }, icon('notes'))
    // 最近刪除的不能打開，點一下也是打開選單。
    const run = () => {
      if (selection.isActive) toggle(`notebook-${notebook.id}`)
      else if (isTrash) choose(more, menu)
      else openNotebook(notebook, true)
    }
    const cover = h(
      'button',
      {
        type: 'button', class: 'cover', 'data-key': `notebook-${notebook.id}`,
        'aria-label': `${selection.isActive ? '選取' : isTrash ? '選項' : '打開'}「${notebook.name}」${notebook.readOnly ? '，只能看' : ''}`,
        'aria-haspopup': isTrash && !selection.isActive ? 'menu' : null, on: { click: run },
      },
      picture,
      notebook.readOnly && h('span', { class: 'cover-badge', text: '只能看' }),
      h('span', { class: 'select-mark' }),
    )
    thumbnails?.show(picture, notebook)
    return h(
      'li',
      { class: 'notebook-card', 'data-id': notebook.id },
      cover,
      h('div', { class: 'card-row' },
        h('div', { class: 'card-label' }, h('h2', { text: notebook.name }),
          h('p', {}, detail, notice && h('span', { class: 'is-notice', text: `・${notice}` }))),
        more),
      view.onlyDue && isDue && exportButton(notebook, label),
    )
  }

  /** 只列出需要匯出的筆記時，一按就能匯出。 */
  const exportButton = (notebook, label) =>
    h(
      'button',
      {
        type: 'button', class: 'export-line', 'data-key': `export-${notebook.id}`, disabled: exporting.has(notebook.id),
        'aria-label': `匯出「${notebook.name}」，${label}`, on: { click: () => exportNotebook(notebook) },
      },
      icon('export'),
      h('span', { text: '匯出…' }),
    )

  function renderList() {
    thumbnails?.reset()
    if (search) {
      if (search.node.parentNode !== list) list.replaceChildren(search.node)
      return
    }
    if (!snapshot) return
    const now = Date.now(), folders = shownFolders(), notebooks = shown()
    const parts = []
    if (view.section === 'trash' && notebooks.length) {
      parts.push(h('p', { class: 'list-note', text: '這裡的筆記會一直保留，直到永久刪除。' }))
    }
    if (folders.length) parts.push(h('ul', { class: 'folder-grid', 'aria-label': '資料夾' }, ...folders.map(folderCard)))
    if (notebooks.length) {
      parts.push(h('ul', { class: 'notebook-grid', 'aria-label': '筆記' }, ...notebooks.map((it) => notebookCard(it, now))))
    }
    if (!folders.length && !notebooks.length) parts.push(h('p', { class: 'list-empty', text: emptyText() }))
    list.replaceChildren(...parts)
  }

  function emptyText() {
    if (view.section === 'trash') return '沒有刪除的筆記。'
    if (view.section === 'all' && view.onlyDue) return '都匯出好了。'
    if (view.section === 'favorites') return '還沒有最愛。長按筆記，選「加入最愛」。'
    if (view.section === 'recent') return '還沒有打開過筆記。'
    if (view.section === 'folders' && path().length) return '這個資料夾是空的。'
    return '還沒有筆記。按右下角的筆開始。'
  }

  function renderWarnings() {
    const card = (text, action, run) =>
      h('div', { class: 'warning-card' }, h('p', { text }), textButton(action, `warning-${action}`, run, 'button is-plain'))
    const cards = []
    if (loadFailed) cards.push(card('筆記清單無法讀取。筆記仍保留在這台裝置上，沒有刪除。', '再試一次', refresh))
    if (message) {
      cards.push(card(message, '知道了', () => {
        message = null
        render()
      }))
    }
    // 內容相同時不重建，讀螢幕軟體才不會重複唸。
    const text = cards.map((it) => it.textContent).join()
    if (warnings.dataset.text === text) return
    warnings.dataset.text = text
    warnings.replaceChildren(...cards)
  }

  // ---- 開始 ----

  const onKey = (event) => {
    if (event.key !== 'Escape' || event.isComposing || !(isOverlayOpen || search || selection.isActive) || document.querySelector('dialog[open]')) return
    event.preventDefault()
    if (isOverlayOpen) showOverlay(false)
    else if (selection.isActive) endSelection()
    else closeSearch()
  }
  const onVisible = () => {
    if (document.visibilityState !== 'visible') return
    // 「今天」與提醒會隨時間改變，其他分頁也可能改過。
    refresh()
    refreshStatus()
  }
  document.addEventListener('keydown', onKey, { signal })
  document.addEventListener('visibilitychange', onVisible, { signal })
  wide.addEventListener('change', render, { signal })
  window.addEventListener('inknote-update', render, { signal })
  // 自己的操作完成後本來就會重新讀取。
  const unsubscribe = store.onChange(() => {
    if (busyCount === 0) refresh()
  })

  /** 縮圖在視窗裡的位置，看不到時為 null。 */
  function cardOf(id) {
    const card = list.querySelector(`[data-key="notebook-${id}"]`)?.getBoundingClientRect(), seen = scroller.getBoundingClientRect()
    return card && card.bottom > seen.top && card.top < seen.bottom ? card : null
  }

  host.append(root)
  const { search: savedSearch } = view
  delete view.search
  if (savedSearch) openSearch(savedSearch)
  else render()
  refresh().finally(isListed)
  refreshStatus()

  return {
    node: root,
    /** 正從縮圖打開 id 時，它的位置與圖；從搜尋的結果打開時 card 是 null，其他為 null。 */
    opening(id) {
      if (search) return { card: null }
      const card = tapped === id ? cardOf(id) : null
      return card && { card, pictures: thumbnails?.pictures(id) ?? { card: null, page: null } }
    },
    /** 清單與 id 的縮圖都顯示後完成。 */
    async whenReady(id) {
      await listed
      await thumbnails?.whenDrawn(id)
    },
    cardOf,
    destroy({ keepsNode = false } = {}) {
      if (signal.aborted) return
      // 回來時停在原本的位置。
      if (search) view.search = search.position()
      else view.scrollTop = scroller.scrollTop
      search?.state.pause()
      saveView(view)
      leaving.abort()
      unsubscribe()
      clearTimeout(busyTimer)
      thumbnails?.destroy()
      hideToast()
      if (keepsNode) progress.hidden = true
      else root.remove()
    },
  }
}
