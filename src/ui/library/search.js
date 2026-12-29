/** 從進入搜尋到離開的狀態（ui/library/LibrarySearch.kt）。畫面在 search-view.js。不碰 DOM。 */

/** 停止輸入多久後才搜尋。讀好的講義也等這麼久才一起更新，一次讀到很多份時才不會一直重算。 */
export const SEARCH_DELAY_MILLIS = 200

export class LibrarySearch {
  query = ''
  /** 還沒有輸入，或第一次的結果還沒出來時為 null。重新搜尋的途中仍是上一次的，畫面才不會閃爍。 */
  results = null
  /** 內容讀不出來，這時不能說沒有結果。 */
  failed = false
  /** 還在讀取講義，之後可能還有結果。 */
  isReadingDocuments = false
  #content = null
  #timer = null
  #reading = null
  #read
  #texts
  #onChange

  /**
   * @param {() => Promise<SearchContent>} options.read 只在 reload 時讀取，輸入時重複比對同一份。
   * @param {PdfTexts} options.texts 見 pdf/text-cache.js。
   * @param {() => void} options.onChange
   */
  constructor({ read, texts, onChange }) {
    this.#read = read
    this.#texts = texts
    this.#onChange = onChange
  }

  type(text) {
    if (text === this.query) return
    this.query = text
    clearTimeout(this.#timer)
    this.#timer = null
    if (text.trim()) this.#searchSoon()
    else this.results = null
    this.#onChange()
  }

  /** 重新讀取內容，再用同樣的關鍵字搜尋，並繼續讀講義。已經讀好的不必再讀。 */
  async reload() {
    this.pause()
    const { signal } = this.#reading = new AbortController()
    this.failed = false
    this.isReadingDocuments = true
    this.#onChange()
    let content = null
    try {
      content = await this.#read()
    } catch (error) {
      console.error('搜尋的內容無法讀取', error)
    }
    if (signal.aborted) return
    this.#content = content
    this.failed = content === null
    // 正在輸入時由計時器搜尋。
    if (this.#timer === null) this.#search()
    if (content) await this.#readDocuments(content, signal)
    if (signal.aborted) return
    this.isReadingDocuments = false
    this.#onChange()
  }

  async #readDocuments(content, signal) {
    await this.#texts.keepOnly(content.usedFiles)
    for (const [fileId, pages] of content.neededDocuments()) {
      if (signal.aborted) return
      try {
        const texts = await this.#texts.load(fileId, pages, signal)
        if (signal.aborted) return
        if (texts.size === 0) continue
        content.addDocument(fileId, texts)
        if (this.query.trim()) this.#searchSoon()
      } catch (error) {
        if (!signal.aborted) console.warn('匯入的 PDF 無法搜尋', error)
      }
    }
    // 說「找不到」之前要先比對完。
    if (this.#timer !== null) this.#search()
  }

  /** 打開筆記時停止讀取，才不會影響書寫。回來時由 reload 繼續。離開搜尋時也要呼叫。 */
  pause() {
    this.#reading?.abort()
    this.#reading = null
    this.isReadingDocuments = false
    clearTimeout(this.#timer)
    this.#timer = null
  }

  #searchSoon() {
    this.#timer ??= setTimeout(() => this.#search(), SEARCH_DELAY_MILLIS)
  }

  #search() {
    clearTimeout(this.#timer)
    this.#timer = null
    // 還沒讀好時，讀好後會再搜尋。
    if (!this.#content) return this.#onChange()
    this.results = this.#content.search(this.query)
    return this.#onChange()
  }
}
