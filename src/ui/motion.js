/** 畫面切換的動畫，時間與三星版的 Motion.kt 相同。CSS 用 --motion-* 變數，其他用 play()。 */

/** 單位是毫秒。REVEAL 時縮圖與真正的頁面已經對齊，只是變清楚。 */
export const MOTION = Object.freeze({ OPEN: 300, CLOSE: 200, MOVE: 200, FADE: 150, REVEAL: 100, RING_CLOSE: 75, RING_EXPAND: 150 })
export const EASING = 'cubic-bezier(0.4, 0, 0.2, 1)'

const root = globalThis.document?.documentElement?.style
for (const [name, millis] of Object.entries(MOTION)) root?.setProperty(`--motion-${name.toLowerCase().replace('_', '-')}`, `${millis}ms`)
root?.setProperty('--motion-easing', EASING)

export const isMotionReduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * 播放一次。onDone 只呼叫一次；系統開啟「減少動態效果」時立刻呼叫，不播放。
 * 只能用在蓋在上面的東西與介面，不可用在書寫的畫布。
 *
 * easing 省略時與三星版的一般動畫相同。
 * @returns {() => void} 立刻結束。
 */
export function play(node, keyframes, duration, onDone, easing = EASING) {
  let isOver = false
  let animation = null
  const finish = () => {
    if (isOver) return
    isOver = true
    // 先收拾再拿掉效果，才不會閃回原本的樣子。
    onDone?.()
    animation?.cancel()
  }
  if (isMotionReduced()) finish()
  else {
    animation = node.animate(keyframes, { duration, easing, fill: 'both' })
    animation.onfinish = finish
  }
  return finish
}

export const fadeIn = (node) => play(node, [{ opacity: 0 }, { opacity: 1 }], MOTION.FADE)

/** 蓋住整個畫面的內容，打開時稍微放大。 */
const COVERING = [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }]
export const coverIn = (node) => play(node, COVERING, MOTION.MOVE)
/** 途中摸不到 node，下面的畫面可以立刻操作。 */
export function coverOut(node, onDone) {
  node.inert = true
  return play(node, COVERING.toReversed(), MOTION.MOVE, onDone)
}
