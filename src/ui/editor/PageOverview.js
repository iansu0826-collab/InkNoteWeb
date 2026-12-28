/** 所有頁面的縮圖，蓋住整個編輯畫面：新增、刪除、複製、移動、底紋、多選與長按拖動排序。 */
import { paperOf, samePaper } from '../../core/paper.js'
import { askPaper } from './paper.js'
import { loadImages } from '../../engine/images.js'
import { paintPage } from '../../engine/paint.js'
import { openDialog, openMenu, toast } from '../dialog.js'
import { h } from '../library/dom.js'
import { exportNotebook } from '../export/flow.js'
import { deleteMessage } from './logic.js'
import { EdgeScroll, moveOf, nearestCell, PageDrag, PageSelection } from './pageDrag.js'

const HOLD_MILLIS = 400
/** 長按途中移動超過這個距離就是捲動。 */
const TOUCH_SLOP = 10
const SCROLL_EDGE = 96
/** 每秒捲動的距離。 */
const SCROLL_SPEED = 1600
const SETTLE_MILLIS = 200
/** 計算輪廓多久後讓出主執行緒。 */
const WORK_MILLIS = 8

const PAGE_STYLES = [
  ['blank', '空白'], ['ruled', '橫線'], ['grid', '方格'], ['dots', '點陣'],
  ['samsung-ruled', '三星橫線'], ['samsung-grid', '三星方格'],
]

/** 底紋選單的項目。selected 不一致時為 null。 */
export const styleItems = (selected) =>
  PAGE_STYLES.map(([value, label]) => ({ label: `底紋：${label}`, value, checked: value === selected }))

// 失敗時 controller 已經發出 failed，這裡只需要知道沒有結果。
const quiet = async (promise) => {
  try {
    return await promise
  } catch {
    return undefined
  }
}
const pause = () => new Promise((resolve) => setTimeout(resolve))

/**
 * @param engine 可以是還在載入的 Promise。
 * @param {number[]|null} [chosen] 一開始就選取的頁面，匯出時從縮圖選頁面用。
 * @param onClose 收到要捲到的頁面，沒有選時為 null。
 */
export function mountOverview(host, { controller, engine, chosen = null, onClose }) {
  const selection = new PageSelection()
  if (chosen) selection.replaceWith(chosen)
  const items = new Map() // 頁面編號 → 縮圖的元素與狀態
  let isAlive = true

  const button = (label, run, className = 'button is-plain') =>
    h('button', { type: 'button', class: className, text: label, on: { click: run } })
  const ids = () => controller.state.pages.map((page) => page.id)
  const selectedIds = () => ids().filter((id) => selection.ids.has(id))

  // ---- 上下兩排 ----

  const closeButton = button('關閉預覽', () => (selection.isActive ? endSelection() : onClose(null)))
  const title = h('h2', { class: 'overview-title' })
  const selectButton = button('選取', () => (selection.isActive ? toggleAll() : startSelection()))
  const undo = button('復原', () => quiet(controller.undo()))
  const redo = button('重做', () => quiet(controller.redo()))
  const actions = {
    remove: button('刪除…', () => remove(selectedIds()), 'button is-plain is-danger-text'),
    copy: button('複製', () => duplicate(selectedIds())),
    move: button('移動…', () => move(selectedIds())),
    style: button('底紋', chooseStyle),
    paper: button('紙張…', choosePaper),
    share: button('匯出…', () => exportNotebook(controller, { chosenIds: selectedIds() })),
  }
  actions.style.setAttribute('aria-haspopup', 'menu')
  const footer = h('div', { class: 'overview-actions', role: 'toolbar', 'aria-label': '選取的頁面' }, ...Object.values(actions))
  const addButton = button('＋ 新增頁面', () => add(ids().at(-1) ?? null), 'page-add')
  const grid = h('div', { class: 'overview-grid' }, addButton)
  const node = h('section', { class: 'overview', role: 'dialog', 'aria-modal': 'true', 'aria-label': '頁面預覽' },
    h('header', { class: 'overview-bar' }, closeButton, title, selectButton, undo, redo), grid, footer)

  function startSelection() {
    selection.replaceWith([])
    update()
  }
  function endSelection() {
    selection.close()
    update()
  }
  function toggleAll() {
    selection.replaceWith(selection.ids.size === ids().length ? [] : ids())
    update()
  }

  // ---- 頁面的操作 ----

  async function add(afterId) {
    const id = await quiet(controller.addPage(afterId))
    if (!isAlive) return
    update()
    reveal(id)
  }

  async function duplicate(pageIds) {
    const copies = await quiet(controller.duplicatePages(pageIds))
    if (!isAlive || !copies?.length) return
    if (selection.isActive) selection.replaceWith(copies)
    update()
    reveal(copies[0])
  }

  async function remove(pageIds) {
    if (pageIds.length === 0) return
    let count = 0
    let imageCount = 0
    try {
      for (const id of pageIds) {
        count += (await controller.strokesOf(id)).length
        imageCount += (await controller.objectsOf(id)).length
      }
    } catch (error) {
      console.error(error)
      toast('頁面無法讀取，所以沒有刪除')
      return
    }
    const number = ids().indexOf(pageIds[0]) + 1
    const isConfirmed = await openDialog({
      title: pageIds.length === 1 ? `刪除第 ${number} 頁？` : `刪除選取的 ${pageIds.length} 頁？`,
      body: h('p', { text: deleteMessage(pageIds.length, count, imageCount) }),
      actions: [{ label: '取消' }, { label: '刪除', kind: 'danger', value: true }],
    })
    if (!isConfirmed) return
    await quiet(controller.deletePages(pageIds))
    if (!isAlive) return
    selection.close()
    update()
  }

  async function move(pageIds) {
    const order = ids()
    const number = h('input', {
      type: 'number', inputmode: 'numeric', min: 1, max: order.length, step: 1, required: true, disabled: true,
    })
    const field = h('label', { class: 'field' }, h('span', { text: `第幾頁（1–${order.length}）` }), number)
    field.hidden = true
    let target = 'first'
    const choices = [['first', '移到最前面'], ['last', '移到最後面'], ['after', '移到指定的頁面之後']].map(([value, label]) => {
      const input = h('input', { type: 'radio', name: 'move-target', value })
      input.checked = value === target
      input.addEventListener('change', () => {
        target = value
        field.hidden = number.disabled = value !== 'after'
        if (value === 'after') number.focus()
      })
      return h('label', { class: 'choice' }, input, h('span', { text: label }))
    })
    const isConfirmed = await openDialog({
      title: `移動 ${pageIds.length} 頁`,
      body: h('div', {}, ...choices, field),
      actions: [{ label: '取消' }, { label: '移動', kind: 'primary', value: true }],
    })
    if (!isConfirmed) return
    const position = { first: 0, last: order.length, after: Number(number.value) }[target]
    const change = moveOf(order, new Set(pageIds), position)
    if (change) await quiet(controller.movePages(change.ids, change.afterId))
    if (!isAlive) return
    update()
    reveal(pageIds[0])
  }

  async function choosePaper() {
    const ids = selectedIds()
    const papers = controller.state.pages.filter((page) => ids.includes(page.id)).map(paperOf)
    const chosen = papers.length > 0 ? await askPaper(papers) : undefined
    if (chosen) quiet(controller.setPagePaper(ids, chosen.paper, chosen.fit))
  }

  async function chooseStyle() {
    const chosen = selectedIds()
    const styles = [...new Set(controller.state.pages.filter((page) => chosen.includes(page.id)).map((page) => page.style))]
    const style = await openMenu(actions.style, styleItems(styles.length === 1 ? styles[0] : null))
    if (style) quiet(controller.setPageStyle(chosen, style))
  }

  async function openPageMenu(id, anchor) {
    const number = ids().indexOf(id) + 1
    const run = await openMenu(anchor, [
      { label: '在後面新增一頁', value: () => add(id) },
      { label: '複製', value: () => duplicate([id]) },
      { label: '移動…', value: () => move([id]), disabled: ids().length < 2 },
      { label: '選取', value: () => { selection.select(id); update() } },
      null,
      { label: `刪除第 ${number} 頁…`, value: () => remove([id]), kind: 'danger' },
    ])
    run?.()
  }

  // ---- 每一頁 ----

  function createItem(id) {
    const canvas = h('canvas', { width: 0, height: 0, 'aria-hidden': 'true' })
    const note = h('span', { class: 'page-note' })
    const mark = h('span', { class: 'page-mark', 'aria-hidden': 'true' })
    const open = h('button', { type: 'button', class: 'page-open', on: { click: () => press(id) } }, canvas, note, mark)
    const label = h('span', { class: 'page-label' })
    const more = button('選項', () => openPageMenu(id, more), 'button is-plain page-more')
    more.setAttribute('aria-haspopup', 'menu')
    const item = {
      id, canvas, note, mark, open, label, more, isVisible: false, drawn: null,
      node: h('div', { class: 'page-item' }, open, h('div', { class: 'page-caption' }, label, more)),
    }
    item.node.pageId = id
    observer.observe(item.node)
    return item
  }

  function press(id) {
    if (!selection.isActive) return onClose(id)
    selection.toggle(id)
    return update()
  }

  function removeItem(item) {
    observer.unobserve(item.node)
    release(item)
    item.isVisible = false
    item.node.remove()
    items.delete(item.id)
  }

  // ---- 縮圖：只畫看得見的 ----

  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const item = items.get(target.pageId)
      if (!item) continue
      item.isVisible = isIntersecting
      if (!isIntersecting) release(item)
    }
    draw()
  }, { root: grid, rootMargin: '200px' })

  /** iPad 的畫布記憶體有限，離開畫面就要立刻釋放。 */
  function release(item) {
    item.canvas.width = item.canvas.height = 0
    item.drawn = null
  }

  let isDrawing = false
  let needsDraw = false
  /** 一次畫一頁，讓捲動與點擊先處理。 */
  async function draw() {
    needsDraw = true
    if (isDrawing) return
    isDrawing = true
    while (needsDraw && isAlive) {
      needsDraw = false
      for (const item of [...items.values()]) {
        if (!isAlive) break
        if (item.isVisible) await drawItem(item)
      }
    }
    isDrawing = false
  }

  async function drawItem(item) {
    try {
      const [strokes, objects, readyEngine] = await Promise.all([controller.strokesOf(item.id), controller.objectsOf(item.id), engine])
      const width = Math.round(item.open.clientWidth * Math.min(window.devicePixelRatio, 2))
      const style = pageOf(item.id)?.style
      const { drawn } = item
      const isSame = drawn && drawn.width === width && drawn.style === style && samePaper(drawn.paper, paperOf(pageOf(item.id))) &&
        drawn.strokes.length === strokes.length && drawn.strokes.every((stroke, i) => stroke === strokes[i]) &&
        drawn.objects.length === objects.length && drawn.objects.every((object, i) => object === objects[i])
      if (isSame || width === 0) return
      // 第一次計算輪廓很花時間，分批先算好；引擎會記住結果。
      let started = performance.now()
      for (const stroke of strokes) {
        readyEngine.outlines(stroke)
        if (performance.now() - started < WORK_MILLIS) continue
        await pause()
        if (!isAlive || !item.isVisible) return
        started = performance.now()
      }
      const images = await loadImages([pageOf(item.id)?.pdf, ...objects], (id) => controller.fileOf(id), width * width * 2)
      const page = pageOf(item.id)
      if (!isAlive || !item.isVisible || !page) { images.close(); return }
      const paper = paperOf(page)
      item.canvas.width = width
      item.canvas.height = Math.round((width * paper.height) / paper.width)
      const context = item.canvas.getContext('2d')
      const scale = width / paper.width
      context.fillStyle = '#fff'
      context.fillRect(0, 0, item.canvas.width, item.canvas.height)
      context.scale(scale, scale)
      const omitted = paintPage(context, page, strokes, readyEngine, scale, objects, images.imageOf)
      images.close()
      item.drawn = { width, style: page.style, paper, strokes, objects }
      item.note.textContent = omitted?.length > 0 ? `有 ${omitted.length} 筆無法顯示` : ''
      await pause()
    } catch (error) {
      // 途中被刪除的頁面不算錯誤。
      if (!isAlive || !pageOf(item.id)) return
      console.error('縮圖沒有畫出來', error)
      item.note.textContent = '這一頁無法顯示。資料仍然保留，沒有刪除。'
    }
  }

  const pageOf = (id) => controller.state.pages.find((page) => page.id === id)

  // ---- 長按拖動 ----

  let hold = null // 按著還沒放開的頁面
  let ignoresClick = false

  /** 位置都以清單的內容為準，捲動時才不會改變。 */
  const contentPoint = ({ clientX, clientY }) => {
    const box = grid.getBoundingClientRect()
    return { x: clientX - box.left, y: clientY - box.top + grid.scrollTop }
  }
  const cellOf = ({ offsetLeft, offsetTop, offsetWidth, offsetHeight }) => ({
    left: offsetLeft, top: offsetTop, right: offsetLeft + offsetWidth, bottom: offsetTop + offsetHeight,
  })

  grid.addEventListener('pointerdown', (event) => {
    ignoresClick = false
    // 第二根手指代表不是要拖動。
    if (hold) return cancelHold()
    const target = event.target.closest('.page-open')
    if (!target || event.button !== 0 || controller.state.readOnly) return undefined
    hold = {
      id: target.closest('.page-item').pageId, pointerId: event.pointerId, client: event, start: event,
      timer: setTimeout(lift, HOLD_MILLIS), drag: null, isLifted: false, isDropping: false,
    }
    return undefined
  })

  function lift() {
    const item = items.get(hold.id)
    // 指標可能剛好已經離開。
    try {
      grid.setPointerCapture(hold.pointerId)
    } catch {
      return cancelHold()
    }
    hold.isLifted = true
    hold.origin = contentPoint(hold.start)
    hold.cell = cellOf(item.node)
    const height = grid.clientHeight
    hold.edges = new EdgeScroll(height, Math.min(SCROLL_EDGE, height / 4), hold.origin.y - grid.scrollTop)
    ignoresClick = true
    item.node.classList.add('is-lifted')
    return undefined
  }

  grid.addEventListener('pointermove', (event) => {
    if (!hold || event.pointerId !== hold.pointerId || hold.isDropping) return
    hold.client = event
    const isMoved = Math.hypot(event.clientX - hold.start.clientX, event.clientY - hold.start.clientY) > TOUCH_SLOP
    if (!isMoved || hold.drag) return
    if (hold.isLifted) startDrag()
    else cancelHold()
  })

  function startDrag() {
    const pageIds = ids()
    // 拖動沒有選取的頁面時只移動那一頁，選取維持不變。
    hold.drag = PageDrag.start(pageIds, hold.id, selection.ids.has(hold.id) ? selection.ids : new Set())
    hold.cells = [...pageIds.map((id) => cellOf(items.get(id).node)), cellOf(addButton)]
    hold.hasLeft = false
    hold.last = performance.now()
    grid.classList.add('is-dragging')
    if (hold.drag.moved.size > 1) items.get(hold.id).mark.dataset.count = `${hold.drag.moved.size} 頁`
    arrange(hold.drag.slots)
    hold.frame = requestAnimationFrame(follow)
  }

  /** 手指不動但清單在捲動時，落點也要更新。 */
  function follow(now) {
    if (!hold?.drag || hold.isDropping) return
    const seconds = Math.min(Math.max(now - hold.last, 0) / 1000, 0.05)
    hold.last = now
    const before = grid.scrollTop
    const speed = hold.edges.speedAt(hold.client.clientY - grid.getBoundingClientRect().top)
    if (speed !== 0) grid.scrollTop += speed * SCROLL_SPEED * seconds
    if (grid.scrollTop !== before) hold.hasLeft = true
    updateTarget()
    hold.frame = requestAnimationFrame(follow)
  }

  function updateTarget() {
    const { cell, cells, origin } = hold
    const point = contentPoint(hold.client)
    const dx = point.x - origin.x
    const dy = point.y - origin.y
    items.get(hold.id).node.style.transform = `translate(${dx}px, ${dy}px) scale(1.04)`
    const x = (cell.left + cell.right) / 2 + dx
    const y = (cell.top + cell.bottom) / 2 + dy
    if (!hold.hasLeft) {
      // 其他選取的頁面收起來時格子會移動，還沒離開原處之前不可當成換了位置。
      if (x >= cell.left && x < cell.right && y >= cell.top && y < cell.bottom) return
      hold.hasLeft = true
    }
    const next = hold.drag.at(nearestCell(cells.slice(0, hold.drag.slots.length + 1), x, y))
    if (next === hold.drag) return
    hold.drag = next
    arrange(next.slots)
  }

  /** 用位移顯示 order 的順序，不改動元素，手勢才不會中斷。 */
  function arrange(order, includesPicked = false) {
    for (const [id, item] of items) {
      const slot = order.indexOf(id)
      item.node.classList.toggle('is-collapsed', slot < 0)
      if (slot < 0 || (id === hold.id && !includesPicked)) continue
      const from = hold.cells[hold.drag.pageIds.indexOf(id)]
      const to = hold.cells[slot]
      item.node.style.transform = `translate(${to.left - from.left}px, ${to.top - from.top}px)`
    }
  }

  async function drop() {
    updateTarget()
    const { drag, client } = hold
    const box = grid.getBoundingClientRect()
    const isInside = client.clientX >= box.left && client.clientX <= box.right && client.clientY >= box.top && client.clientY <= box.bottom
    const change = isInside ? drag.move : null
    if (!change) return cancelHold()
    hold.isDropping = true
    cancelAnimationFrame(hold.frame)
    items.get(hold.id).node.classList.remove('is-lifted')
    arrange(drag.result, true)
    await Promise.all([
      quiet(controller.movePages(change.ids, change.afterId)),
      new Promise((resolve) => setTimeout(resolve, SETTLE_MILLIS)),
    ])
    // 等到這裡才換成真正的順序，畫面不會閃回原位。
    if (isAlive) endHold()
    return undefined
  }

  function endHold() {
    clearTimeout(hold.timer)
    cancelAnimationFrame(hold.frame)
    if (grid.hasPointerCapture(hold.pointerId)) grid.releasePointerCapture(hold.pointerId)
    const needsReset = hold.isLifted
    hold = null
    if (!needsReset) return
    grid.classList.remove('is-dragging')
    for (const item of items.values()) {
      item.node.classList.remove('is-lifted', 'is-collapsed')
      item.node.style.transform = ''
      delete item.mark.dataset.count
    }
    update()
  }

  /** 回到原位。已經放下、正在存檔的不能取消。 */
  function cancelHold() {
    if (hold && !hold.isDropping) endHold()
  }

  grid.addEventListener('pointerup', (event) => {
    if (!hold || event.pointerId !== hold.pointerId || hold.isDropping) return
    hold.client = event
    if (hold.drag) return void drop()
    const { id, isLifted } = hold
    endHold()
    if (!isLifted) return
    // 長按後沒有移動就放開是選取。
    selection.select(id)
    update()
  })
  grid.addEventListener('pointercancel', cancelHold)
  // 拿起之後不可再變成捲動。
  grid.addEventListener('touchmove', (event) => { if (hold?.isLifted && event.cancelable) event.preventDefault() }, { passive: false })
  grid.addEventListener('contextmenu', (event) => event.preventDefault())
  grid.addEventListener('click', (event) => {
    if (!ignoresClick) return
    ignoresClick = false
    event.preventDefault()
    event.stopPropagation()
  }, true)

  // ---- 更新 ----

  const reveal = (id) => items.get(id)?.node.scrollIntoView({ block: 'nearest' })

  function update() {
    const { pages, currentPageId, canUndo, canRedo, readOnly } = controller.state
    // 放下途中先維持畫面，等存好再一次換上。
    if (hold?.isDropping) return
    const order = ids()
    if (hold && (hold.drag ? hold.drag.pageIds.join() !== order.join() : !order.includes(hold.id))) return cancelHold()
    selection.keepOnly(order)
    const known = new Set(order)
    for (const item of [...items.values()]) if (!known.has(item.id)) removeItem(item)
    pages.forEach((page, index) => {
      let item = items.get(page.id)
      if (!item) items.set(page.id, (item = createItem(page.id)))
      if (grid.children[index] !== item.node) grid.insertBefore(item.node, grid.children[index])
      const isCurrent = page.id === currentPageId
      const isSelected = selection.ids.has(page.id)
      const paper = paperOf(pages[index])
      item.open.style.aspectRatio = `${paper.width} / ${paper.height}`
      item.label.textContent = `第 ${index + 1} 頁${isCurrent ? '（目前）' : ''}`
      item.open.setAttribute('aria-label', `第 ${index + 1} 頁${isCurrent ? '，目前這一頁' : ''}`)
      if (selection.isActive) item.open.setAttribute('aria-pressed', String(isSelected))
      else item.open.removeAttribute('aria-pressed')
      item.node.classList.toggle('is-current', isCurrent)
      item.node.classList.toggle('is-selected', isSelected)
      item.more.setAttribute('aria-label', `第 ${index + 1} 頁的選項`)
      item.more.hidden = selection.isActive || readOnly
    })
    const count = selection.ids.size
    node.classList.toggle('is-selecting', selection.isActive)
    closeButton.textContent = selection.isActive ? '結束選取' : '關閉預覽'
    title.textContent = selection.isActive ? `已選 ${count} 頁` : `共 ${pages.length} 頁`
    selectButton.textContent = !selection.isActive ? '選取' : count === pages.length ? '取消全選' : '全選'
    undo.disabled = !canUndo
    redo.disabled = !canRedo
    undo.hidden = redo.hidden = addButton.hidden = readOnly
    footer.hidden = !selection.isActive
    for (const action of Object.values(actions)) action.disabled = count === 0 || (readOnly && action !== actions.share)
    // 選取全部時沒有地方可以移動。
    if (count === pages.length) actions.move.disabled = true
    draw()
    return undefined
  }

  host.append(node)
  update()
  items.get(controller.state.currentPageId)?.node.scrollIntoView({ block: 'center' })
  closeButton.focus({ preventScroll: true })
  const onResize = () => {
    cancelHold()
    draw()
  }
  window.addEventListener('resize', onResize)

  return {
    node,
    update,
    /** Esc：先取消拖動，再結束選取，最後才關閉。 */
    escape() {
      if (hold) cancelHold()
      else if (selection.isActive) endSelection()
      else onClose(null)
    },
    destroy() {
      isAlive = false
      clearTimeout(hold?.timer)
      cancelAnimationFrame(hold?.frame)
      window.removeEventListener('resize', onResize)
      observer.disconnect()
      for (const item of items.values()) release(item)
      node.remove()
    },
  }
}
