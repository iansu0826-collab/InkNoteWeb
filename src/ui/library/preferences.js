/** 記住清單的顯示方式。隱私模式下讀寫會失敗，那時只是不記住。 */
import { isPaper } from '../../core/paper.js'

const LOCAL_KEY = 'inknote.library'
const SESSION_KEY = 'inknote.library.view'

const SECTIONS = ['all', 'favorites', 'recent', 'folders', 'trash']
const isId = (value) => Number.isSafeInteger(value)
const idsIn = (value) => (Array.isArray(value) ? value.filter(isId) : [])

function read(getStorage, key) {
  try {
    const value = JSON.parse(getStorage().getItem(key))
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

function write(getStorage, key, value) {
  try {
    getStorage().setItem(key, JSON.stringify(value))
  } catch {
    // 只影響下次打開時的樣子。
  }
}

const local = () => globalThis.localStorage
const session = () => globalThis.sessionStorage

/** 長期保存的：排序、上次打開的筆記、按過「稍後」的時間、刪除時預設永久刪除（deletesForever）、新筆記的紙張（notebookPaper）。 */
export function loadPreferences(storage = local) {
  const saved = read(storage, LOCAL_KEY)
  const last = saved.lastOpened
  const snoozed = {}
  for (const kind of ['home', 'export']) {
    if (Number.isFinite(saved.snoozed?.[kind])) snoozed[kind] = saved.snoozed[kind]
  }
  return {
    sort: saved.sort === 'name' ? 'name' : 'modified',
    lastOpened: isId(last?.notebookId) ? { notebookId: last.notebookId, folderIds: idsIn(last.folderIds) } : null,
    snoozed,
    ...(saved.deletesForever === true && { deletesForever: true }),
    ...(isPaper(saved.notebookPaper) && { notebookPaper: saved.notebookPaper }),
  }
}

export const savePreferences = (preferences, storage = local) => write(storage, LOCAL_KEY, preferences)

/**
 * 這次使用期間的畫面，打開筆記再回來時不變。
 *
 * folderId 是 undefined 代表剛啟動，要用上次打開的筆記決定。
 */
export function loadView(storage = session) {
  const saved = read(storage, SESSION_KEY)
  return {
    section: SECTIONS.includes(saved.section) ? saved.section : 'folders',
    folderId: isId(saved.folderId) || saved.folderId === null ? saved.folderId : undefined,
    isSidebarOpen: saved.isSidebarOpen === true,
    expanded: new Set(idsIn(saved.expanded)),
    onlyDue: saved.onlyDue === true,
    /** 離開清單時捲到哪裡。 */
    scrollTop: Number.isFinite(saved.scrollTop) ? saved.scrollTop : 0,
    /** 從搜尋的結果打開筆記時的搜尋。 */
    ...(typeof saved.search?.query === 'string' && { search: { query: saved.search.query, scrollTop: Number(saved.search.scrollTop) || 0 } }),
  }
}

export const saveView = (view, storage = session) =>
  write(storage, SESSION_KEY, { ...view, expanded: [...view.expanded] })
