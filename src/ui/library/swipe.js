/** 長按後滑過清單的多選（SwipeSelection.kt）。SwipeSelection 不碰 DOM。 */
import { EdgeScroll, nearestCell } from '../editor/pageDrag.js'

const HOLD_MILLIS = 500
/** 長按途中移動超過這個距離就是捲動，長按後超過才算滑動。 */
const TOUCH_SLOP = 10
const SCROLL_EDGE = 96
/** 每秒捲動的距離。 */
const SCROLL_SPEED = 1600

/**
 * 選取從起點到手指之間的每一項。往回滑時，離開範圍的取消選取，長按之前已經選取的不變。
 *
 * 位置都以清單看得到的範圍的左上角為準。
 */
export class SwipeSelection {
  #hold = null

  /**
   * @param {import('../editor/pageDrag.js').PageSelection} selection
   * @param {object} area
   * @param {() => {key: string, left: number, top: number, right: number, bottom: number}[]} area.cells 順序與畫面相同。
   * @param {() => number} area.height
   * @param {(dy: number) => void} area.scrollBy
   */
  constructor(selection, area) {
    this.selection = selection
    this.area = area
  }

  get isHolding() { return this.#hold !== null }
  get hasMoved() { return this.#hold?.hasMoved === true }

  /** 長按了 key。 */
  hold(key, point) {
    const height = this.area.height()
    this.#hold = {
      key, start: point, point, hasMoved: false, wasActive: this.selection.isActive, base: this.selection.ids,
      edges: new EdgeScroll(height, Math.min(SCROLL_EDGE, height / 4), point.y),
    }
  }

  move(point) {
    const hold = this.#hold
    if (!hold || (!hold.hasMoved && Math.hypot(point.x - hold.start.x, point.y - hold.start.y) <= TOUCH_SLOP)) return
    hold.hasMoved = true
    hold.point = point
    this.#update()
  }

  /** 每一格都要呼叫：手指停在邊緣不動時也要繼續捲動。 */
  tick(seconds) {
    if (!this.hasMoved) return
    const speed = this.#hold.edges.speedAt(this.#hold.point.y)
    if (speed === 0) return
    this.area.scrollBy(speed * SCROLL_SPEED * seconds)
    this.#update()
  }

  /** 放開。沒有滑動過時回傳要做的事：打開選單，或在多選中選取這一項。 */
  release() {
    const { hasMoved, wasActive } = this.#hold
    this.#hold = null
    return hasMoved ? null : wasActive ? 'select' : 'menu'
  }

  /** 已經選取的留著。 */
  cancel() { this.#hold = null }

  #update() {
    const { key, point, base } = this.#hold
    const cells = this.area.cells()
    const to = nearestCell(cells, point.x, point.y), from = cells.findIndex((it) => it.key === key)
    // 途中清單改變，起點已經不在。
    if (from < 0) return this.cancel()
    this.selection.replaceWith([...base, ...cells.slice(Math.min(from, to), Math.max(from, to) + 1).map((it) => it.key)])
  }
}

/**
 * 把手勢接到清單上。item 是有 data-key 的按鈕，每次都重新尋找。按著的期間（isHolding）不可重建清單，否則手勢會中斷。
 *
 * @param {HTMLElement} scroller
 * @param {object} options
 * @param options.items CSS 選擇器。
 * @param {() => boolean} options.canSelect 不能多選時，長按立刻打開選單。
 * @param {(key: string) => void} options.onMenu 長按後放開、按右鍵或鍵盤的選單鍵。
 * @param {() => void} options.onChange 選取改變了，只能更新樣式。
 * @param {() => void} options.onEnd 放開了，可以重建清單。
 * @param {AbortSignal} options.signal
 */
export function attachSwipe(scroller, selection, { items, canSelect, onMenu, onChange, onEnd, signal }) {
  let press = null // { item, pointerId, event, timer }
  let frame = 0
  let ignoresClick = false
  const listen = (type, run, more) => scroller.addEventListener(type, run, { signal, ...more })
  const pointOf = ({ clientX, clientY }) => {
    const { left, top } = scroller.getBoundingClientRect()
    return { x: clientX - left, y: clientY - top }
  }
  const swipe = new SwipeSelection(selection, {
    cells() {
      const area = scroller.getBoundingClientRect()
      return [...scroller.querySelectorAll(items)].map((item) => {
        const { left, top, right, bottom } = item.getBoundingClientRect()
        return { key: item.dataset.key, left: left - area.left, top: top - area.top, right: right - area.left, bottom: bottom - area.top }
      })
    },
    height: () => scroller.clientHeight,
    scrollBy(dy) { scroller.scrollTop += dy },
  })

  function end() {
    if (!press) return
    clearTimeout(press.timer)
    cancelAnimationFrame(frame)
    press.item.classList.remove('is-held')
    const { pointerId } = press, wasHolding = swipe.isHolding
    press = null
    swipe.cancel()
    if (scroller.hasPointerCapture(pointerId)) scroller.releasePointerCapture(pointerId)
    if (wasHolding) onEnd()
  }

  function lift() {
    ignoresClick = true
    if (!canSelect()) {
      const { key } = press.item.dataset
      end()
      return onMenu(key)
    }
    try {
      scroller.setPointerCapture(press.pointerId)
    } catch {
      return end() // 指標可能剛好已經離開。
    }
    press.item.classList.add('is-held')
    swipe.hold(press.item.dataset.key, pointOf(press.event))
  }

  function follow(before) {
    frame = requestAnimationFrame((now) => {
      const ids = selection.ids
      swipe.tick(Math.min(Math.max(now - before, 0) / 1000, 0.05))
      if (selection.ids !== ids) onChange()
      if (swipe.isHolding) follow(now)
    })
  }

  listen('pointerdown', (event) => {
    ignoresClick = false
    // 第二根手指代表不是要選取。
    if (press) return end()
    const item = event.target.closest(items)
    if (!item || event.button !== 0 || !event.isPrimary) return
    press = { item, pointerId: event.pointerId, event, timer: setTimeout(lift, HOLD_MILLIS) }
  })
  listen('pointermove', (event) => {
    if (event.pointerId !== press?.pointerId) return
    if (!swipe.isHolding) {
      if (Math.hypot(event.clientX - press.event.clientX, event.clientY - press.event.clientY) > TOUCH_SLOP) end()
      return
    }
    const hadMoved = swipe.hasMoved
    swipe.move(pointOf(event))
    if (!swipe.hasMoved) return
    onChange()
    if (!hadMoved) follow(performance.now())
  })
  listen('pointerup', (event) => {
    if (event.pointerId !== press?.pointerId) return
    // 只是點一下，由後面的 click 處理。
    if (!swipe.isHolding) return end()
    const { key } = press.item.dataset, action = swipe.release()
    if (action === 'select') selection.select(key)
    end()
    onEnd()
    if (action === 'menu') onMenu(key)
  })
  listen('pointercancel', (event) => { if (event.pointerId === press?.pointerId) end() })
  // 長按之後不可再變成捲動。
  listen('touchmove', (event) => { if (swipe.isHolding && event.cancelable) event.preventDefault() }, { passive: false })
  listen('contextmenu', (event) => {
    const item = event.target.closest(items)
    if (!item) return
    event.preventDefault()
    // 觸控的長按由上面處理。
    if (press && press.event.pointerType !== 'mouse') return
    end()
    onMenu(item.dataset.key)
  })
  // 長按後放開不可再打開。detail 是 0 的來自鍵盤。
  listen('click', (event) => {
    if (!ignoresClick || event.detail === 0) return
    ignoresClick = false
    event.preventDefault()
    event.stopPropagation()
  }, { capture: true })
  signal.addEventListener('abort', end)

  return { get isHolding() { return swipe.isHolding } }
}
