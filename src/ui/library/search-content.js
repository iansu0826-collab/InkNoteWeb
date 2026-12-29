/** 清單的搜尋：可以搜尋的內容與比對（LibrarySearch.kt）。不碰 DOM。範圍都是 { start, end }，end 不含。 */
import { decodeText } from '../../edit/text.js'
import { byName } from './model.js'

/** 每一組最多顯示幾項。一次列出太多，使用者也看不完。 */
export const MAX_SHOWN_MATCHES = 200
/** 摘要裡，關鍵字的前後各留幾個字。 */
const EXCERPT_BEFORE = 12
const EXCERPT_AFTER = 40

/** 正規化時會與前一個字合在一起的：附加符號、半形的濁點與半濁點、韓文字母的中聲與終聲。 */
const JOINED = /[\p{M}\uFF9E\uFF9F\u1160-\u11FF]/u

function fold(piece) {
  if (piece.length === 1 && piece >= '一' && piece <= '\u9FFF') return piece
  // 先轉成大寫，ß 與 ss、字尾的 ς 與 σ 才會相同。
  return piece.normalize('NFKC').toUpperCase().toLowerCase()
}

/**
 * 可以搜尋的文字。比對時不分大小寫與全形半形，找到的位置再對回 original。
 *
 * 正規化會改變長度，例如半形的「ｶﾞ」變成一個字，「㎝」變成兩個字，所以要逐段記下來自原文的哪裡。
 */
export class SearchableText {
  #starts = []
  #ends = []

  constructor(original) {
    this.original = original
    this.folded = ''
    for (let start = 0, end; start < original.length; start = end) {
      end = start + (original.codePointAt(start) > 0xFFFF ? 2 : 1)
      // 在 U+0300 之前沒有附加符號，大部分的字都不必再查。
      for (let next; end < original.length && (next = original.codePointAt(end)) >= 0x300 && JOINED.test(String.fromCodePoint(next));) end += next > 0xFFFF ? 2 : 1
      const piece = fold(original.slice(start, end))
      this.folded += piece
      for (let i = 0; i < piece.length; i++) { this.#starts.push(start); this.#ends.push(end) }
    }
  }

  /** term 每一次出現在 original 的範圍，由前往後。 */
  rangesOf(term) {
    const ranges = []
    if (!term) return ranges
    for (let at = this.folded.indexOf(term); at >= 0; at = this.folded.indexOf(term, at + term.length)) {
      ranges.push({ start: this.#starts[at], end: this.#ends[at + term.length - 1] })
    }
    return ranges
  }
}

/** 以空白分開的每個詞，已經正規化。只有空白時是空的。 */
export const termsOf = (query) => [...new Set(new SearchableText(query).folded.split(/\s+/).filter(Boolean))]

/** 由前往後排好，重疊的合成一個。 */
function merged(ranges) {
  const all = []
  for (const { start, end } of ranges.toSorted((a, b) => a.start - b.start)) {
    const last = all.at(-1)
    if (last && start < last.end) last.end = Math.max(last.end, end)
    else all.push({ start, end })
  }
  return all
}

/** 不可把表情符號切成兩半。 */
function boundary(text, index) {
  const inside = Math.min(Math.max(index, 0), text.length)
  return text.codePointAt(inside - 1) > 0xFFFF ? inside - 1 : inside
}

/** 每個詞第一次出現的地方，相距太遠時分成幾段，中間用「…」連接。texts 是 SearchableText。回傳 { text, marks }。 */
export function excerptOf(texts, terms) {
  let missing = terms, excerpt = '', isCut = false
  const marks = []
  for (const text of texts) {
    const { original } = text
    const all = merged(terms.flatMap((term) => text.rangesOf(term)))
    const firsts = missing.map((term) => text.rangesOf(term)[0]).filter(Boolean)
    missing = missing.filter((term) => !text.folded.includes(term))
    // 同一個文字框裡接近的合成一段，才不會重複。
    const windows = merged(firsts.map(({ start, end }) => ({ start: boundary(original, start - EXCERPT_BEFORE), end: boundary(original, end + EXCERPT_AFTER) })))
    for (const { start, end } of windows) {
      if (start > 0 || excerpt) excerpt += '…'
      const shift = excerpt.length - start
      // 換行換成空白，字數不變。
      excerpt += original.slice(start, end).replaceAll('\n', ' ')
      for (const mark of all) {
        if (mark.start < end && mark.end > start) marks.push({ start: Math.max(mark.start, start) + shift, end: Math.min(mark.end, end) + shift })
      }
    }
    if (windows.length) isCut = windows.at(-1).end < original.length
    if (!missing.length) break
  }
  return { text: isCut ? `${excerpt}…` : excerpt, marks }
}

const marked = (text, terms) => ({ text: text.original, marks: merged(terms.flatMap((term) => text.rangesOf(term))) })

/** 每個詞都要出現在其中一個 texts 裡。超過 limit 的只計算數量，不必產生摘要。回傳 { shown, total }。 */
function matching(items, terms, limit, textsOf, convert) {
  const matches = items.filter((item) => { const texts = textsOf(item); return terms.every((term) => texts.some(({ folded }) => folded.includes(term))) })
  return { shown: matches.slice(0, limit).map(convert), total: matches.length }
}

const refKey = ({ fileId, pdfPage }) => `${fileId}/${pdfPage}`

function readable(encoded) {
  // 讀不懂的不能搜尋。
  try { return [new SearchableText(decodeText(encoded).text)] } catch { return [] }
}

/** 進入搜尋時讀取一次的內容，之後重複比對。最近修改的筆記在前面，不含最近刪除的。 */
export class SearchContent {
  #folders
  #notebooks
  #pages
  /** refKey → { plain, folded }。同一頁可能用在好幾個地方，所以只存一份；位置等到要顯示時才計算，才不會佔用太多記憶體。 */
  #documents = new Map()

  /** pages 是 store.texts() 的結果。 */
  constructor(snapshot, pages) {
    const named = (item, folderId) => ({ item, name: new SearchableText(item.name), path: snapshot.pathTo(folderId) })
    this.#folders = snapshot.folders.toSorted(byName).map((folder) => named(folder, folder.parentId))
    this.#notebooks = snapshot.active.sort((a, b) => b.modifiedAt - a.modifiedAt).map((notebook) => named(notebook, notebook.folderId))
    const byNotebook = Map.groupBy(pages, ({ notebookId }) => notebookId)
    this.#pages = this.#notebooks.flatMap(({ item: notebook, path }) => (byNotebook.get(notebook.id) ?? []).map(
      ({ pageId, number, texts, pdfs }) => ({ notebook, path, pageId, number, texts: texts.flatMap(readable), pdfs: [...new Map(pdfs.map((ref) => [refKey(ref), ref])).values()] })))
    /** 最近刪除的可能放回來，所以它的快取也要留著。 */
    this.usedFiles = new Set(pages.flatMap(({ pdfs }) => pdfs.map(({ fileId }) => fileId)))
  }

  /** 要讀取的 PDF：fileId → 頁數的 Set。 */
  neededDocuments() {
    const needed = new Map()
    for (const { fileId, pdfPage } of this.#pages.flatMap(({ pdfs }) => pdfs)) {
      if (!needed.has(fileId)) needed.set(fileId, new Set())
      needed.get(fileId).add(pdfPage)
    }
    return needed
  }

  /** texts 是頁數 → 整理過的文字。 */
  addDocument(fileId, texts) {
    for (const [pdfPage, plain] of texts) this.#documents.set(refKey({ fileId, pdfPage }), { plain, folded: new SearchableText(plain).folded })
  }

  /**
   * query 只有空白時不搜尋，回傳 null。否則每一組都是 { shown, total }：
   * folders 與 notebooks 的項目是 { item, name, path }，pages（打字）與 documents（講義）的是 { notebook, pageId, number, excerpt, path }。
   */
  search(query, limit = MAX_SHOWN_MATCHES) {
    const terms = termsOf(query)
    if (!terms.length) return null
    const named = (items) => matching(items, terms, limit, ({ name }) => [name], ({ item, name, path }) => ({ item, path, name: marked(name, terms) }))
    const onPage = (textsOf, searchable) => matching(this.#pages, terms, limit, textsOf, (page) => {
      const { notebook, pageId, number, path } = page
      return { notebook, pageId, number, path, excerpt: excerptOf(textsOf(page).map(searchable), terms) }
    })
    return {
      query: query.trim(),
      folders: named(this.#folders),
      notebooks: named(this.#notebooks),
      pages: onPage(({ texts }) => texts, (text) => text),
      documents: onPage(({ pdfs }) => pdfs.map((ref) => this.#documents.get(refKey(ref))).filter(Boolean), ({ plain }) => new SearchableText(plain)),
    }
  }
}

export const isEmpty = ({ folders, notebooks, pages, documents }) => folders.total + notebooks.total + pages.total + documents.total === 0
