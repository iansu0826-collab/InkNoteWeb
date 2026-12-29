/**
 * 打開與離開筆記的動畫（NotebookTransition.kt）。
 *
 * 只是蓋在上面的圖，不接收觸碰，也不縮放或淡入下面的畫布。網頁不能擷取畫面，所以複製工具列等元素，畫布的部分換成縮圖或圖塊合成的圖。
 * 筆或手指一碰到畫面就立刻結束；失敗時只是沒有動畫，不可擋住開關筆記。
 */
import { h } from './library/dom.js'
import { isMotionReduced, MOTION, play } from './motion.js'

/** 頁面一直沒有準備好時，縮圖最多蓋多久。 */
const READY_MILLIS = 1000
/** 等清單與那一本的縮圖多久，不可拖慢返回。 */
const LIST_MILLIS = 250
/** 剛打開時前幾格在建立筆記的畫面。這時開始放大的話，一動就停住。 */
const SETUP_FRAMES = 3
/** 等頁面真的畫到畫面上。 */
const DRAWING_FRAMES = 2
/** 放大到這個程度之前，從清單上的第一頁換成即將打開的那一頁。 */
const PAGE_SWAP_UNTIL = 0.3
const CARD_RADIUS = 14

let current = null
/** 立刻結束進行中的動畫。 */
export const endTransition = () => current?.()

const wait = (millis) => new Promise((resolve) => setTimeout(resolve, millis))
async function frames(count) {
  for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame)
}

/** 開始一次動畫。回傳 { isOver, own(finish), end }，end 只收拾一次。 */
function begin(cleanup) {
  endTransition()
  const touches = new AbortController()
  const running = []
  const transition = {
    isOver: false,
    own: (finish) => { running.push(finish) },
    end() {
      if (transition.isOver) return
      transition.isOver = true
      if (current === transition.end) current = null
      touches.abort()
      cleanup()
      for (const finish of running) finish()
    },
  }
  document.addEventListener('pointerdown', transition.end, { capture: true, signal: touches.signal })
  current = transition.end
  return transition
}

/** 與 editor 一模一樣的一層，畫布的部分是 picture。 */
function coverOf(editor, picture = null) {
  const copy = editor.cloneNode(true)
  copy.querySelector('.editor-view').replaceChildren(...(picture ? [picture] : []))
  const cover = h('div', { class: 'notebook-cover', 'aria-hidden': 'true' }, copy)
  cover.inert = true
  document.body.append(cover)
  copy.querySelector('.editor-tools').scrollLeft = editor.querySelector('.editor-tools').scrollLeft
  return cover
}

function copyOf(canvas) {
  const copy = h('canvas', { width: canvas.width, height: canvas.height })
  copy.getContext('2d').drawImage(canvas, 0, 0)
  return copy
}

/**
 * 點到的縮圖放大成即將打開的那一頁，到定位而且頁面畫好之後才淡出。
 *
 * @param {HTMLElement} options.editor 已經在畫面上的編輯畫面。
 * @param {HTMLElement} options.list 清單，蓋在 editor 上面直到完全被遮住，結束時由這裡移除。
 * @param {{card: DOMRect, pictures: {card: ?HTMLCanvasElement, page: ?HTMLCanvasElement}}} options.opening 還沒畫好的是 null，這時顯示白紙。
 * card 是 null 時（從搜尋的結果打開）只把清單淡出。
 * @param {() => ?{left,top,width,height}} options.pageRect 即將顯示的那一頁在視窗裡的位置。
 * @param {() => Promise} options.whenShown 頁面畫好時完成。
 */
export async function playOpening({ editor, list, opening: { card, pictures }, pageRect, whenShown }) {
  let cover = null
  const transition = begin(() => { list.remove(); cover?.remove() })
  try {
    if (isMotionReduced()) return transition.end()
    list.inert = true
    list.classList.add('is-ghost')
    const shown = whenShown()
    await frames(SETUP_FRAMES)
    if (transition.isOver) return undefined
    if (!card) {
      await Promise.race([shown, wait(READY_MILLIS)])
      await frames(DRAWING_FRAMES)
      if (!transition.isOver) transition.own(play(list, [{ opacity: 1 }, { opacity: 0 }], MOTION.REVEAL, transition.end))
      return undefined
    }

    const area = editor.querySelector('.editor-view').getBoundingClientRect(), page = pageRect() ?? area
    const picture = h('div', { class: 'opening-page' }, pictures.page ?? '')
    Object.assign(picture.style, { left: `${page.left}px`, top: `${page.top}px`, width: `${page.width}px`, height: `${page.height}px` })
    const layer = h('div', { class: 'opening-layer' }, picture)
    cover = coverOf(editor)
    cover.append(layer)
    if (pictures.card && pictures.card !== pictures.page) {
      const first = copyOf(pictures.card)
      picture.append(first)
      transition.own(play(first, [{ opacity: 1 }, { opacity: 0, offset: PAGE_SWAP_UNTIL }, { opacity: 0 }], MOTION.OPEN, () => first.remove()))
    }
    const { innerWidth: wide, innerHeight: high } = window
    const inset = ({ left, top, right, bottom }, radius) => `inset(${top}px ${wide - right}px ${high - bottom}px ${left}px round ${radius}px)`
    const whole = { left: 0, top: 0, right: wide, bottom: high }
    // 工具列直接露出來，畫布的部分在到定位之前都由縮圖蓋住，才不會看到大小不同的另一份。
    layer.style.clipPath = inset(area, 0)
    transition.own(play(layer, [{ clipPath: inset(whole, 0) }, { clipPath: inset(area, 0) }], MOTION.OPEN))
    transition.own(play(picture, [
      { transform: `translate(${card.left - page.left}px, ${card.top - page.top}px) scale(${card.width / page.width})` }, { transform: 'none' },
    ], MOTION.OPEN))
    await new Promise((resolve) => transition.own(play(cover, [{ clipPath: inset(card, CARD_RADIUS) }, { clipPath: inset(whole, 0) }], MOTION.OPEN, resolve)))
    if (transition.isOver) return undefined

    list.remove()
    await Promise.race([shown, wait(READY_MILLIS)])
    await frames(DRAWING_FRAMES)
    if (!transition.isOver) transition.own(play(cover, [{ opacity: 1 }, { opacity: 0 }], MOTION.REVEAL, transition.end))
  } catch (error) {
    console.error('打開的動畫沒有完成', error)
    transition.end()
  }
  return undefined
}

/**
 * 先蓋住離開時的畫面，換成清單之後才縮小。要在移除 editor 之前呼叫。
 *
 * @param {?HTMLCanvasElement} picture 畫布的樣子，null 代表不播動畫。
 * @returns {(library: {whenReady(id): Promise, cardOf(id): ?DOMRect}, id: number) => Promise<void>} 清單顯示後呼叫，縮回那一本的縮圖；看不到縮圖時只淡出。
 */
export function holdClosing(editor, picture) {
  if (!picture || isMotionReduced()) return async () => {}
  let cover = null
  const transition = begin(() => cover?.remove())
  try {
    cover = coverOf(editor, picture)
  } catch (error) {
    console.error('關閉的動畫沒有完成', error)
    transition.end()
  }
  return async (library, id) => {
    await Promise.race([library.whenReady(id), wait(LIST_MILLIS)]).catch(console.error)
    if (transition.isOver) return
    const { innerWidth: wide, innerHeight: high } = window, card = library.cardOf(id)
    const scale = card && card.width / wide
    transition.own(play(cover, card ? [
      { transform: 'none', clipPath: 'inset(0 0 0 0 round 0px)', opacity: 1 },
      // 前半段仍看得清楚，才看得出縮到哪裡。
      { opacity: 1, offset: 0.5 },
      {
        transform: `translate(${card.left}px, ${card.top}px) scale(${scale})`,
        clipPath: `inset(0px 0px ${Math.max(0, high - card.height / scale)}px 0px round ${CARD_RADIUS / scale}px)`, opacity: 0,
      },
    ] : [{ opacity: 1 }, { opacity: 0 }], MOTION.CLOSE, transition.end))
  }
}
