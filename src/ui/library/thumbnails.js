/** 清單上的第一頁縮圖，以及打開後會先看到的那一頁（放大的動畫使用）。看得到的才畫，一次一張，畫好的留著重複使用。 */
import { paperOf } from '../../core/paper.js'
import { splitLayers } from '../../core/pens.js'
import { inDrawingOrder } from '../../edit/objects.js'
import { h } from './dom.js'

/** 縮圖的寬度。 */
const SIZE = 400
/** 非常細長的紙張只畫到這裡，不然一張就要幾十 MB。 */
const MAX_HEIGHT = 2 * SIZE
/** A4 每張約 0.9 MB，一本最多兩張。 */
const MAX_KEPT = 40
/** 每次最多連續畫多久，捲動與點擊才不會卡住。 */
const SLICE_MILLIS = 8

/** 正在畫哪一本。畫到一半 App 就結束時會留著，下次啟動先不畫那一本，才不會每次都打不開。 */
const DRAWING_KEY = 'inknote.drawing'
const remember = (id) => {
  try {
    if (id === null) localStorage.removeItem(DRAWING_KEY)
    else localStorage.setItem(DRAWING_KEY, String(id))
  } catch { /* 不能記錄時照常畫 */ }
}
let skipped = null
try {
  skipped = localStorage.getItem(DRAWING_KEY)
} catch { /* 同上 */ }

const pause = () => new Promise((resolve) => setTimeout(resolve))

export class Thumbnails {
  #kept = new Map() // 筆記編號 → { revision, canvas, page, pageId }，依使用順序。page 是 pageId 那一頁，與第一頁相同時就是 canvas
  /** 第一頁畫好了，還要畫即將打開的那一頁：元素 → 筆記。 */
  #openings = new Map()
  #drawn = new Map() // 筆記編號 → 等它畫好的函式
  #waiting = new Map() // 還沒畫的元素 → 筆記
  #isRunning = false
  #isAlive = true

  /** @param engine 可以是還在載入的 Promise。 */
  constructor(store, engine) {
    this.store = store
    this.engine = engine
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          const request = this.#waiting.get(target)
          if (request) request.isVisible = isIntersecting
        }
        this.#run()
      },
      { rootMargin: '200px' },
    )
  }

  /** 重新列出清單之前呼叫，不再畫已經不在的元素。 */
  reset() {
    this.observer.disconnect()
    this.#waiting.clear()
    this.#openings.clear()
  }

  /** 還沒畫好的是 null。 */
  pictures(id) {
    const { canvas = null, page = null } = this.#kept.get(id) ?? {}
    return { card: canvas, page }
  }

  /** 第一頁顯示後完成，不會因為畫不出來而失敗。 */
  whenDrawn(id) {
    if (this.#kept.has(id)) return Promise.resolve()
    return new Promise((resolve) => { this.#drawn.set(id, resolve) })
  }

  /** 把 notebook 的第一頁畫進 host。內容沒變時立刻顯示。 */
  show(host, notebook) {
    const kept = this.#kept.get(notebook.id)
    if (kept) {
      // 舊的先留著，畫好新的再換，才不會閃爍。
      host.replaceChildren(kept.canvas)
      this.#kept.delete(notebook.id)
      this.#kept.set(notebook.id, kept)
      if (kept.revision === notebook.revision) {
        if (kept.pageId !== (notebook.lastPageId ?? kept.pageId)) this.#openings.set(host, notebook)
        return
      }
    }
    this.#waiting.set(host, { notebook, isVisible: false })
    this.observer.observe(host)
  }

  async #run() {
    if (this.#isRunning) return
    this.#isRunning = true
    try {
      while (this.#isAlive) {
        const next = [...this.#waiting].find(([, request]) => request.isVisible)
        if (next) {
          const [host, { notebook }] = next
          this.#waiting.delete(host)
          this.observer.unobserve(host)
          await this.#draw(host, notebook)
        } else {
          // 看得到的都畫好了才輪到，不可拖慢清單。
          const [opening] = this.#openings
          if (!opening) break
          this.#openings.delete(opening[0])
          await this.#draw(...opening, true)
        }
        // 讓捲動與點擊先處理。
        await pause()
      }
    } finally {
      this.#isRunning = false
    }
  }

  /** isOpening 時只畫即將打開的那一頁，不改變清單。 */
  async #draw(host, notebook, isOpening = false) {
    if (String(notebook.id) === skipped) {
      if (!isOpening) this.#show(host, notebook, h('span', { class: 'cover-failed', text: '無法顯示預覽' }))
      return
    }
    remember(notebook.id)
    try {
      const [engine, pages] = await Promise.all([this.engine, this.store.pages(notebook.id)])
      const page = isOpening ? pages.find((it) => it.id === notebook.lastPageId) : pages[0]
      const canvas = page && await this.#paint(page, engine, () => this.#isAlive && host.isConnected)
      if (!canvas) return
      if (isOpening) {
        const kept = this.#kept.get(notebook.id)
        if (kept) Object.assign(kept, { page: canvas, pageId: page.id })
        return
      }
      const isFirst = notebook.lastPageId == null || notebook.lastPageId === page.id
      this.#kept.delete(notebook.id)
      this.#kept.set(notebook.id, { revision: notebook.revision, canvas, page: isFirst ? canvas : null, pageId: isFirst ? page.id : null })
      if (this.#kept.size > MAX_KEPT) this.#kept.delete(this.#kept.keys().next().value)
      if (!isFirst) this.#openings.set(host, notebook)
      this.#show(host, notebook, canvas)
    } catch (error) {
      console.error('縮圖沒有畫出來', error)
      if (this.#isAlive && !isOpening) this.#show(host, notebook, h('span', { class: 'cover-failed', text: '無法顯示預覽' }))
    } finally {
      remember(null)
    }
  }

  #show(host, { id }, content) {
    host.replaceChildren(content)
    this.#drawn.get(id)?.()
    this.#drawn.delete(id)
  }

  /** 中斷時為 null。 */
  async #paint(page, engine, isNeeded) {
    const [{ paintPattern, paintStrokes }, { loadImages, paintBackground, paintObjects, releasePdfs }, strokes, objects] = await Promise.all([
      import('../../engine/paint.js'),
      import('../../engine/images.js'),
      this.store.strokes(page.id),
      this.store.objects(page.id),
    ])
    const paper = paperOf(page), scale = SIZE / paper.width, height = Math.min(Math.round(paper.height * scale), MAX_HEIGHT)
    const images = await loadImages([page.pdf, ...inDrawingOrder(objects)], (id) => this.store.file(id), SIZE * height * 2)
    if (!isNeeded()) { images.close(); return null }
    const canvas = h('canvas', { width: SIZE, height, 'aria-hidden': 'true' })
    const context = canvas.getContext('2d')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, SIZE, height)
    context.scale(scale, scale)
    paintBackground(context, page, images.imageOf)
    paintPattern(context, page.style, scale, paper)
    paintObjects(context, inDrawingOrder(objects), images.imageOf)
    images.close()
    // 清單上每一本都是不同的檔案，不必留著。
    if (page.pdf) releasePdfs()
    let startedAt = performance.now()
    // 一筆一筆畫，所以螢光筆要先畫，才會在字的下面。
    const { highlights, pens } = splitLayers(strokes)
    for (const stroke of [...highlights, ...pens]) {
      paintStrokes(context, [stroke], engine)
      if (performance.now() - startedAt < SLICE_MILLIS) continue
      await pause()
      // 清單已經重畫，新的元素會另外排隊。
      if (!isNeeded()) return null
      startedAt = performance.now()
    }
    return canvas
  }

  destroy() {
    this.#isAlive = false
    this.reset()
    this.#kept.clear()
  }
}
