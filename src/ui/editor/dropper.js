/**
 * 從筆記取色（ColorDropper.kt）：用放大鏡選一個像素，提筆才確認。
 *
 * 顏色只從開始時擷取的那一張讀取，拖動才會順，也不會取到放大鏡自己。
 * target 是 { key: 'pen'|'highlighter', index? }，有 index 時改的是工具列上的那一格。
 */
import { cssColor } from '../../core/pens.js'
import { h } from '../library/dom.js'
import { hexOf } from './color.js'
import { sampleColor } from './sample.js'

/** 放大鏡裡每邊幾個像素，單數才有正中央。 */
const CELLS = 15
const MAGNIFIER_SIZE = 140
/** 放大鏡與筆尖的距離，手指也擋不住。 */
const MAGNIFIER_GAP = 44

const clamp = (value, high) => Math.min(Math.max(value, 0), Math.max(high, 0))

/** 優先放在筆尖上方，放不下時放下方。左右超出時往內移。content 與 area 是 {width,height}。 */
export function magnifierPosition(pen, content, area, gap = MAGNIFIER_GAP) {
  const above = pen.y - gap - content.height
  return { x: clamp(pen.x - content.width / 2, area.width - content.width), y: clamp(above >= 0 ? above : pen.y + gap, area.height - content.height) }
}

/** 取色途中的筆與手指。筆在附近時忽略手，已經靠著的手掌也讓給筆。 */
export class DropperInput {
  /** 要看哪裡，不知道時為 null。 */
  position = null
  #touching = null // { id, isHand }
  #isPenNear = false

  /** 回傳 true 代表在 position 提筆確認。 */
  handle({ type, pointerId: id, pointerType, clientX: x, clientY: y }) {
    const isHand = pointerType === 'touch', isGone = type === 'pointerleave' || type === 'pointercancel'
    if (pointerType === 'pen') {
      this.#isPenNear = !isGone
      if (this.#touching?.isHand) this.#touching = null
    }
    if (isHand && this.#isPenNear) return false
    if (type === 'pointerdown') this.#touching ??= { id, isHand }
    const isMine = this.#touching?.id === id
    if (isMine || (!this.#touching && !isHand)) this.position = isGone ? null : { x, y }
    if (!isMine || (type !== 'pointerup' && !isGone)) return false
    this.#touching = null
    return type === 'pointerup'
  }
}

const EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerleave']
const pill = (className, props, ...children) => h('div', { class: `dropper-pill ${className}`, ...props }, ...children)
const swatch = (argb) => {
  const dot = h('span', { class: 'color-dot' })
  dot.style.background = cssColor(argb)
  return dot
}

/**
 * @param {object} options
 * @param options.root 整個編輯畫面，取色途中蓋住它。main 是下面的內容，途中不可操作。
 * @param options.stage 放結果說明的地方。viewHost 是畫布，與擷取的畫面範圍相同。
 * @param {() => Promise<HTMLCanvasElement|null>} options.capture 等剛寫完的筆跡出現後擷取畫布。
 * @param {(x: number, y: number) => boolean} options.isOnPaper 視窗上的這個位置是不是紙張。
 * @param {(target, seen: number) => void} options.onPick 改用在筆記上看到的顏色，不透明。
 * @param {() => void} options.onFail
 * @param {(target) => 'can'|'has'|'full'} options.favoriteState 目前的顏色能不能加入常用。
 * @param {(target) => void} options.onFavorite
 */
export function mountDropper({ root, main, stage, viewHost, capture, isOnPaper, onPick, onFail, favoriteState, onFavorite }) {
  let finish = null // 正在取色時，收掉它
  let result = null // { node, update }

  function dismissResult() {
    result?.node.remove()
    result = null
  }

  /** at 是筆尖的位置 {x,y}（clientX、clientY），不知道時為 null。 */
  async function start(target, at = null) {
    finish?.()
    dismissResult()
    const input = new DropperInput(), listeners = new AbortController(), { signal } = listeners
    input.position = at
    let picture = null // ImageData
    const size = MAGNIFIER_SIZE * devicePixelRatio
    const glass = h('canvas', { width: size, height: size }), cells = new OffscreenCanvas(CELLS, CELLS)
    const code = h('span'), dot = swatch(0)
    const magnifier = h('div', { class: 'dropper-magnifier', 'aria-hidden': 'true' }, glass, pill('is-code', {}, dot, code))
    const message = h('span', { text: '正在讀取畫面…' })
    const surface = h('div', { class: 'dropper-surface' })
    const cancelButton = h('button', { type: 'button', class: 'button is-plain', text: '取消', on: { click: close } })
    const overlay = h('div', { class: 'color-dropper', role: 'dialog', 'aria-label': '從筆記取色' }, surface, magnifier,
      pill('is-hint', { role: 'status' }, message, cancelButton))
    magnifier.hidden = true

    function close() {
      if (signal.aborted) return
      listeners.abort()
      overlay.remove()
      main.inert = false
      finish = null
    }
    finish = close

    /** 在擷取的畫面上是第幾個像素。 */
    const pixelAt = ({ x, y }) => {
      const area = viewHost.getBoundingClientRect(), scale = picture.width / area.width
      return { x: Math.floor((x - area.left) * scale), y: Math.floor((y - area.top) * scale) }
    }
    function colorAt(position) {
      const { x, y } = pixelAt(position)
      if (x < 0 || y < 0 || x >= picture.width || y >= picture.height || !isOnPaper(position.x, position.y)) return null
      return sampleColor(picture.data, picture.width, picture.height, x, y)
    }

    function render() {
      const { position } = input
      magnifier.hidden = !picture || !position
      if (magnifier.hidden) return
      const color = colorAt(position), area = overlay.getBoundingClientRect()
      drawMagnifier(glass, cells, picture, pixelAt(position), color)
      dot.hidden = color === null
      if (color !== null) dot.style.background = cssColor(color)
      code.textContent = color === null ? '紙張外面' : hexOf(color)
      const { x, y } = magnifierPosition({ x: position.x - area.left, y: position.y - area.top }, { width: magnifier.offsetWidth, height: magnifier.offsetHeight }, area)
      magnifier.style.transform = `translate(${x}px, ${y}px)`
    }

    for (const type of EVENTS) {
      surface.addEventListener(type, (event) => {
        event.preventDefault()
        if (type === 'pointerdown') surface.setPointerCapture(event.pointerId)
        const isConfirmed = input.handle(event)
        // 還沒擷取好時不算，可以再點一次。
        if (!isConfirmed || !picture) return render()
        const color = colorAt(input.position)
        close()
        if (color !== null) {
          onPick(target, color)
          showResult(target, color)
        }
      })
    }
    // 快捷鍵不可在途中作用。
    document.addEventListener('keydown', (event) => {
      event.stopPropagation()
      if (event.key === 'Escape') close()
    }, { signal, capture: true })
    // 旋轉或改變視窗大小後，擷取的畫面已經對不上了。
    window.addEventListener('resize', close, { signal })
    document.addEventListener('visibilitychange', close, { signal })
    main.inert = true
    root.append(overlay)
    cancelButton.focus({ preventScroll: true })

    try {
      const canvas = await capture()
      if (signal.aborted) return
      picture = canvas?.getContext('2d').getImageData(0, 0, canvas.width, canvas.height) ?? null
      // Safari 不會立刻回收，先放掉記憶體。
      if (canvas) canvas.width = canvas.height = 0
    } catch (error) {
      console.error(error)
    }
    if (signal.aborted) return
    if (!picture) {
      close()
      onFail()
      return
    }
    message.textContent = '點一下或按住拖動，提筆就取色'
    render()
  }

  /** 取到之後的說明。不會擋住書寫，下筆就消失。 */
  function showResult(target, seen) {
    dismissResult()
    // 工具列上的格子本來就是常用顏色。
    const isSlot = target.index !== undefined
    const favorite = h('button', { type: 'button', class: 'button is-plain', on: { click: () => onFavorite(target) } })
    favorite.hidden = isSlot
    const name = isSlot ? '這一格已改成' : target.key === 'highlighter' ? '螢光筆已改用' : '筆已改用'
    const node = pill('is-result', { role: 'status' }, swatch(seen), h('span', { text: `${name} ${hexOf(seen)}` }), favorite,
      h('button', { type: 'button', class: 'button is-plain', text: '再取一次', on: { click: () => start(target) } }))
    const update = () => {
      if (isSlot) return
      const state = favoriteState(target)
      favorite.disabled = state !== 'can'
      favorite.textContent = { can: '加入常用', has: '已在常用顏色', full: '常用顏色已滿' }[state]
    }
    update()
    stage.append(node)
    result = { node, update }
  }

  return {
    start,
    cancel: () => finish?.(),
    get isPicking() { return finish !== null },
    dismissResult,
    /** 顏色或常用顏色改變了。 */
    update: () => result?.update(),
  }
}

/** center 是正中央的像素，color 是即將取到的顏色，在紙張外面時為 null。 */
function drawMagnifier(glass, cells, picture, center, color) {
  const half = (CELLS - 1) / 2, left = center.x - half, top = center.y - half
  const small = cells.getContext('2d')
  small.fillStyle = '#888'
  small.fillRect(0, 0, CELLS, CELLS)
  small.putImageData(picture, -left, -top, left, top, CELLS, CELLS)
  const ctx = glass.getContext('2d'), ratio = glass.width / MAGNIFIER_SIZE, size = MAGNIFIER_SIZE, cell = size / CELLS
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(cells, 0, 0, size, size)
  const frame = (color, inset) => {
    ctx.strokeStyle = color
    ctx.strokeRect(half * cell - inset, half * cell - inset, cell + 2 * inset, cell + 2 * inset)
  }
  ctx.lineWidth = 1.5
  frame('#000', 1.5)
  frame('#fff', 0)
  const circle = (radius, style, width) => {
    ctx.strokeStyle = style
    ctx.lineWidth = width
    ctx.beginPath()
    ctx.arc(size / 2, size / 2, radius, 0, 2 * Math.PI)
    ctx.stroke()
  }
  const ring = 11
  circle((size - ring) / 2, color === null ? '#888' : cssColor(color), ring)
  // 取到白色時，兩側的細線才看得出放大鏡的範圍。
  circle(size / 2 - 0.5, '#777', 1)
  circle(size / 2 - ring, '#777', 1)
}
