/** 搜尋的輸入欄位與結果（LibrarySearchScreen.kt）。 */
import { h, icon } from './dom.js'
import { folderColor } from './model.js'
import { LibrarySearch } from './search.js'
import { isEmpty } from './search-content.js'

const NOT_INCLUDED = '不包含手寫的字，以及掃描成圖片的 PDF。'

const marked = ({ text, marks }) => {
  let from = 0
  const parts = marks.flatMap(({ start, end }) => {
    const parts = [text.slice(from, start), h('mark', { text: text.slice(start, end) })]
    from = end
    return parts
  })
  return [...parts, text.slice(from)]
}

/**
 * @param options.scroller 捲動結果的元素。
 * @param options.saved 上次離開時的 position()，沒有時跳出鍵盤重新開始。
 * @param options.onFolder (folderId) => void
 * @param options.onNotebook (notebook, pageId?) => void
 * @returns bar 是工具列上的元素，node 是結果。
 */
export function mountSearch({ read, texts, scroller, saved = null, onFolder, onNotebook }) {
  const input = h('input', {
    type: 'search', class: 'search-input', 'aria-label': '搜尋的文字', placeholder: '搜尋名稱、打字與講義的內容',
    autocomplete: 'off', enterkeyhint: 'search', 'data-key': 'search-input',
  })
  const clear = h('button', { type: 'button', class: 'icon-button', 'aria-label': '清除', 'data-key': 'search-clear' }, icon('close'))
  const node = h('div', { class: 'search-results' })
  const state = new LibrarySearch({ read, texts, onChange: render })
  /** data-key → { node, text }。內容相同時沿用同一列，講義陸續讀好時才不會中斷正在按的那一下。 */
  let rows = new Map()
  let shownQuery = null
  /** 從筆記回來時要捲到哪裡。講義可能還沒讀好，所以讀完之前每次都捲，直到使用者自己捲動。 */
  let restored = saved?.scrollTop ?? null

  const type = () => state.type(input.value)
  // 注音選字的途中不搜尋，選好才搜尋。
  input.addEventListener('input', (event) => { clear.hidden = !input.value; if (!event.isComposing) type() })
  input.addEventListener('compositionend', type)
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.isComposing) input.blur() })
  clear.addEventListener('click', () => { input.value = ''; clear.hidden = true; type(); input.focus() })
  for (const kind of ['pointerdown', 'wheel']) node.addEventListener(kind, () => { restored = null }, { passive: true })

  function resultRow({ key, name, path, excerpt, symbol, run }) {
    const place = path.length ? path.map((folder) => folder.name).join(' › ') : '資料夾（最上層）'
    const row = h('button', { type: 'button', class: 'result', 'data-key': key, on: { click: () => run() } },
      symbol,
      h('span', { class: 'result-text' },
        h('span', { class: 'result-name' }, ...marked(name)),
        excerpt && h('span', { class: 'result-excerpt' }, ...marked(excerpt)),
        // 最裡面的資料夾最能分辨在哪裡，所以太長時省略前面。
        h('span', { class: 'result-place' }, h('bdi', { text: place }))))
    return [key, row]
  }

  function group(title, { shown, total }, convert) {
    if (total === 0) return []
    return [
      [`title-${title}`, h('h2', { class: 'result-title', text: `${title}（${total}）` })],
      ...shown.map((match) => resultRow(convert(match))),
      ...(total > shown.length ? [[`more-${title}`, h('p', { class: 'result-more', text: `還有 ${total - shown.length} 項沒有列出，多輸入幾個字可以縮小範圍。` })]] : []),
    ]
  }

  const onPage = (kind, symbol) => ({ notebook, pageId, number, path, excerpt }) => ({
    key: `${kind}-${pageId}`, name: { text: `${notebook.name}・第 ${number} 頁`, marks: [] }, path, excerpt, symbol: icon(symbol), run: () => onNotebook(notebook, pageId),
  })

  const notice = (text) => [
    ['notice', h('p', { class: 'result-notice', text })],
    ['not-included', h('p', { class: 'result-notice is-note', text: NOT_INCLUDED })],
  ]

  function content() {
    const { results, isReadingDocuments } = state
    if (state.failed) {
      return [['failed', h('div', { class: 'warning-card' },
        h('p', { text: '筆記的內容無法讀取，所以不能搜尋。檔案仍保留在這台裝置上，沒有刪除。' }),
        h('button', { type: 'button', class: 'button is-plain', text: '再試一次', on: { click: () => state.reload() } }))]]
    }
    if (!state.query.trim()) return notice('輸入資料夾或筆記的名稱，或頁面上的文字。')
    if (!results) return notice('正在搜尋…')
    if (isEmpty(results)) return notice(isReadingDocuments ? `正在讀取講義，還沒有找到「${results.query}」…` : `找不到「${results.query}」。`)
    return [
      ...group('資料夾', results.folders, ({ item, name, path }) => {
        const symbol = icon('folder', 'is-filled')
        symbol.style.color = folderColor(item.color)
        return { key: `found-folder-${item.id}`, name, path, symbol, run: () => onFolder(item.id) }
      }),
      ...group('筆記', results.notebooks, ({ item, name, path }) => ({ key: `found-notebook-${item.id}`, name, path, symbol: icon('notes'), run: () => onNotebook(item) })),
      ...group('頁面上打字的內容', results.pages, onPage('found-page', 'text')),
      ...group('講義裡的文字', results.documents, onPage('found-document', 'pages')),
      ['not-included', h('p', { class: 'result-notice is-note', text: isReadingDocuments ? '正在讀取講義，可能還有其他結果…' : NOT_INCLUDED })],
    ]
  }

  function render() {
    const next = new Map(content().map(([key, row]) => {
      const old = rows.get(key)
      return [key, old?.isEqualNode(row) ? old : row]
    }))
    rows = next
    // 位置沒有變的不移動。
    let index = 0
    for (const row of next.values()) {
      if (node.children[index] !== row) node.insertBefore(row, node.children[index] ?? null)
      index++
    }
    while (node.children.length > index) node.lastChild.remove()

    const query = state.results?.query ?? null
    if (restored !== null && state.results) {
      scroller.scrollTop = restored
      if (!state.isReadingDocuments) restored = null
    } else if (query !== shownQuery) scroller.scrollTop = 0 // 上一次捲動的位置對新的結果沒有意義。
    shownQuery = query
  }

  input.value = saved?.query ?? ''
  clear.hidden = !input.value
  type()
  state.reload()
  return { bar: [input, clear], node, state, input, position: () => ({ query: input.value, scrollTop: scroller.scrollTop }) }
}
