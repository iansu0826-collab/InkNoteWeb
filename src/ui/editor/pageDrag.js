/** 頁面多選與拖動排序的計算（PageDrag.kt、PageSelection.kt）。不碰 DOM。 */

/** 預覽中選取的頁面。取消選取最後一頁時仍留在多選，才能繼續選別頁。 */
export class PageSelection {
  isActive = false
  ids = new Set()

  /** 已經在多選時不會取消其他選取的頁面。 */
  select(id) {
    this.isActive = true
    this.ids.add(id)
  }

  toggle(id) {
    if (!this.ids.delete(id)) this.ids.add(id)
  }

  replaceWith(ids) {
    this.isActive = true
    this.ids = new Set(ids)
  }

  /** 已經不存在的頁面不算。 */
  keepOnly(pageIds) {
    const known = new Set(pageIds)
    this.ids = new Set([...this.ids].filter((id) => known.has(id)))
  }

  close() {
    this.isActive = false
    this.ids = new Set()
  }
}

/**
 * 預覽上要列出的頁面：{ pages, isFiltered }。沒有任何書籤時不篩選。
 * 已經選取的一定要看得到，才知道操作會影響哪些頁面。
 */
export function shownPages(pages, selected, isFilterChosen) {
  const isFiltered = isFilterChosen && pages.some((page) => page.isBookmarked)
  return { isFiltered, pages: isFiltered ? pages.filter((page) => page.isBookmarked || selected.has(page.id)) : pages }
}

/**
 * 把 moved（Set）移到第 position 頁之後（0 代表最前面），彼此的順序不變。
 *
 * 第 position 頁本身也要移動時，改為跟在它前面不移動的那一頁之後。
 *
 * @returns {{ids: number[], afterId: number|null} | null} controller.movePages 的參數。順序不會改變時為 null。
 */
export function moveOf(pageIds, moved, position) {
  const ids = pageIds.filter((id) => moved.has(id))
  const afterId = pageIds.slice(0, position).findLast((id) => !moved.has(id)) ?? null
  const order = afterMoving(pageIds, ids, afterId)
  return order.every((id, index) => id === pageIds[index]) ? null : { ids, afterId }
}

export function afterMoving(pageIds, ids, afterId) {
  const rest = pageIds.filter((id) => !ids.includes(id))
  rest.splice(rest.indexOf(afterId) + 1, 0, ...ids)
  return rest
}

/**
 * 拖動途中的頁面順序。一起移動的頁面在途中收成 picked 一格，否則選取很多頁時，光是越過自己就要捲動好幾個畫面。
 *
 * target 是要放在第幾個不移動的頁面之後，0 代表最前面。
 */
export class PageDrag {
  constructor(pageIds, picked, moved, target = null) {
    this.pageIds = pageIds
    this.picked = picked
    this.moved = moved
    this.others = pageIds.filter((id) => !moved.has(id))
    this.origin = pageIds.slice(0, pageIds.indexOf(picked)).filter((id) => !moved.has(id)).length
    this.target = target ?? this.origin
  }

  /** selected 是要和 picked 一起移動的頁面，已經不存在的不算。 */
  static start(pageIds, picked, selected) {
    return new PageDrag(pageIds, picked, new Set(pageIds.filter((id) => id === picked || selected.has(id))))
  }

  /** 途中要顯示的順序。 */
  get slots() {
    return [...this.others.slice(0, this.target), this.picked, ...this.others.slice(this.target)]
  }

  /** controller.movePages 的參數。順序不會改變時為 null。 */
  get move() {
    // 選取的頁面不相鄰時也算放回原位，不可順便把它們排在一起。
    if (this.target === this.origin) return null
    const position = this.target === 0 ? 0 : this.pageIds.indexOf(this.others[this.target - 1]) + 1
    return moveOf(this.pageIds, this.moved, position)
  }

  /** 放開後的順序。 */
  get result() {
    const { move } = this
    return move ? afterMoving(this.pageIds, move.ids, move.afterId) : this.pageIds
  }

  /** 移到第 slot 格。超過最後一頁的位置（例如「新增頁面」）算最後面。 */
  at(slot) {
    const target = Math.min(Math.max(slot, 0), this.others.length)
    return target === this.target ? this : new PageDrag(this.pageIds, this.picked, this.moved, target)
  }
}

const distance = (value, low, high) => Math.abs(value - Math.min(Math.max(value, low), high))

/**
 * 離 (x, y) 最近的格子是第幾個，沒有格子時為 null。格子之間的空隙也要有落點。
 *
 * 先選列再選欄，拖到最後一列的空白處才會是最後面，而不是上一列。
 *
 * @param {{left,top,right,bottom}[]} cells
 */
export function nearestCell(cells, x, y) {
  let nearest = null
  let best = [Infinity, Infinity]
  cells.forEach((cell, index) => {
    const now = [distance(y, cell.top, cell.bottom), distance(x, cell.left, cell.right)]
    if (now[0] < best[0] || (now[0] === best[0] && now[1] < best[1])) {
      nearest = index
      best = now
    }
  })
  return nearest
}

/**
 * 靠近上下邊緣時的捲動速度。
 *
 * 從邊緣附近拿起頁面時，要再往外移動才開始捲動，否則一拿起來畫面就會跑掉。
 */
export class EdgeScroll {
  constructor(height, edge, startY) {
    this.height = height
    this.edge = edge
    this.top = Math.min(edge, startY)
    this.bottom = Math.max(height - edge, startY)
  }

  /** -1（最快往上）到 1（最快往下），0 代表不捲動。 */
  speedAt(y) {
    this.top = Math.max(this.top, Math.min(this.edge, y))
    this.bottom = Math.min(this.bottom, Math.max(this.height - this.edge, y))
    if (y < this.top) return -Math.min((this.top - y) / this.edge, 1)
    if (y > this.bottom) return Math.min((y - this.bottom) / this.edge, 1)
    return 0
  }
}
