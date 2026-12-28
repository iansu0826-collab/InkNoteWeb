/** 清單上的第一頁縮圖。看得到的才畫，一次一張，畫好的留著重複使用。 */
import { paperOf } from '../../core/paper.js'
import { splitLayers } from '../../core/pens.js'
import { inDrawingOrder } from '../../edit/objects.js'
import { h } from './dom.js'

const SIZE = 400
/** 每張約 0.6 MB。 */
const MAX_KEPT = 48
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
  #kept = new Map() // 筆記編號 → { revision, canvas }，依使用順序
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
  }

  /** 把 notebook 的第一頁畫進 host。內容沒變時立刻顯示。 */
  show(host, notebook) {
    const kept = this.#kept.get(notebook.id)
    if (kept) {
      // 舊的先留著，畫好新的再換，才不會閃爍。
      host.replaceChildren(kept.canvas)
      this.#kept.delete(notebook.id)
      this.#kept.set(notebook.id, kept)
      if (kept.revision === notebook.revision) return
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
        if (!next) break
        const [host, { notebook }] = next
        this.#waiting.delete(host)
        this.observer.unobserve(host)
        await this.#draw(host, notebook)
        // 讓捲動與點擊先處理。
        await pause()
      }
    } finally {
      this.#isRunning = false
    }
  }

  async #draw(host, notebook) {
    if (String(notebook.id) === skipped) {
      host.replaceChildren(h('span', { class: 'cover-failed', text: '無法顯示預覽' }))
      return
    }
    remember(notebook.id)
    try {
      const [{ paintPattern, paintStrokes }, { loadImages, paintBackground, paintObjects, releasePdfs }, engine, [page]] = await Promise.all([
        import('../../engine/paint.js'),
        import('../../engine/images.js'),
        this.engine,
        this.store.pages(notebook.id),
      ])
      if (!page) return
      const [strokes, objects] = await Promise.all([this.store.strokes(page.id), this.store.objects(page.id)])
      const images = await loadImages([page.pdf, ...inDrawingOrder(objects)], (id) => this.store.file(id), SIZE * SIZE * 2)
      if (!this.#isAlive) return
      const canvas = h('canvas', { width: SIZE, height: SIZE, 'aria-hidden': 'true' })
      const context = canvas.getContext('2d')
      const paper = paperOf(page), scale = SIZE / paper.width
      context.fillStyle = '#fff'
      context.fillRect(0, 0, SIZE, SIZE)
      // 只顯示最上面的一塊正方形。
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
        if (!this.#isAlive || !host.isConnected) return
        startedAt = performance.now()
      }
      this.#kept.delete(notebook.id)
      this.#kept.set(notebook.id, { revision: notebook.revision, canvas })
      if (this.#kept.size > MAX_KEPT) this.#kept.delete(this.#kept.keys().next().value)
      host.replaceChildren(canvas)
    } catch (error) {
      console.error('縮圖沒有畫出來', error)
      if (this.#isAlive) host.replaceChildren(h('span', { class: 'cover-failed', text: '無法顯示預覽' }))
    } finally {
      remember(null)
    }
  }

  destroy() {
    this.#isAlive = false
    this.reset()
    this.#kept.clear()
  }
}
