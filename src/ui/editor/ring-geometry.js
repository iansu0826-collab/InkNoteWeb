/** 環狀選單的位置計算（RingGeometry.kt、PenMenu.kt）。不碰 DOM。角度從 12 點鐘方向順時針算起，單位是度。 */

const RADIANS = Math.PI / 180
const clamp = (value, low, high) => Math.min(Math.max(value, low), high)

/** 從圓心往 degrees 方向走 radius 的位移。 */
export const ringOffset = (degrees, radius) => ({ x: Math.sin(degrees * RADIANS) * radius, y: -Math.cos(degrees * RADIANS) * radius })

/** offset 在圓心的哪個方向，-180 到 180。 */
export const ringAngle = ({ x, y }) => Math.atan2(x, -y) / RADIANS

/** 從 from 轉到 to 最短要轉幾度，正數是順時針。 */
export function turnBetween(from, to) {
  const turn = (((to - from) % 360) + 360) % 360
  return turn > 180 ? turn - 360 : turn
}

/** 放不下時取中間。 */
const within = (value, low, high) => (low > high ? (low + high) / 2 : clamp(value, low, high))

/** 圓心盡量在按住的位置，靠近邊緣時往內移，半徑 radius 的圓才會完整留在 area 裡。 */
export const ringCenter = (at, area, radius) => ({
  x: within(at.x, area.left + radius, area.right - radius),
  y: within(at.y, area.top + radius, area.bottom - radius),
})

/** 以 middle 為中心排開 count 個，每個相隔 step 度。 */
export const spreadAngles = (count, middle, step) => Array.from({ length: count }, (_, i) => middle + (i - (count - 1) / 2) * step)

/** 外圈的弧形範圍 { from, to } 有沒有包含這個角度。margin 是兩端各多算幾度。 */
export const arcContains = ({ from, to }, degrees, margin) => Math.abs(turnBetween((from + to) / 2, degrees)) <= (to - from) / 2 + margin

/** 弧形拉桿兩端的角度是正負這個數值。 */
export const SLIDER_REACH = 70
/** 靠近常用數值幾度以內會吸住。 */
const TICK_REACH = 2

/** value 在弧形拉桿上的角度。 */
export const sliderAngle = (value, [low, high]) => (((value - low) / (high - low)) * 2 - 1) * SLIDER_REACH

/** 弧形拉桿上 degrees 的數值，超出兩端時取最近的一端。靠近 ticks 時就是它。 */
export function sliderValue(degrees, range, ticks = []) {
  const angle = clamp(degrees, -SLIDER_REACH, SLIDER_REACH)
  const away = (tick) => Math.abs(sliderAngle(tick, range) - angle)
  const nearest = ticks.toSorted((a, b) => away(a) - away(b))[0]
  if (nearest !== undefined && away(nearest) <= TICK_REACH) return nearest
  const [low, high] = range
  return low + ((angle / SLIDER_REACH + 1) / 2) * (high - low)
}

/**
 * 視窗太小、改用長方形面板時左上角的位置，完整留在 area 裡面。menu 與 area 是 {width,height}。
 * 優先放在左邊，右手才不會擋住。左邊放不下時放右邊，兩邊都放不下就靠左。
 */
export function penMenuPosition(at, menu, area, gap) {
  const left = at.x - gap - menu.width, right = at.x + gap
  const x = left < 0 && right + menu.width <= area.width ? right : left
  return {
    x: clamp(x, 0, Math.max(area.width - menu.width, 0)),
    y: clamp(at.y - menu.height / 2, 0, Math.max(area.height - menu.height, 0)),
  }
}

/** 展開的彈簧：阻尼 0.54、剛度 360，稍微超出再縮回。 */
const DAMPING = 0.54
const FREQUENCY = Math.sqrt(360)
/** 之後與最終的位置相差不到 1%。 */
export const SPRING_MILLIS = 480

/** 開始 millis 毫秒後展開了多少，0 是還沒展開，1 是最終的大小。 */
export function springAt(millis) {
  if (millis >= SPRING_MILLIS) return 1
  const t = Math.max(millis, 0) / 1000, decay = DAMPING * FREQUENCY, wave = FREQUENCY * Math.sqrt(1 - DAMPING ** 2)
  return 1 - Math.exp(-decay * t) * (Math.cos(wave * t) + (decay / wave) * Math.sin(wave * t))
}

/** 選單開著時忽略手掌。筆在附近時手指也忽略；那時已經碰著的，拿開之前一直忽略。 */
export class HandFilter {
  #isPenNear = false
  #touches = new Set()
  #ignored = new Set()

  /** 回傳 true 代表忽略這個 PointerEvent。palm 是手掌的接觸長度，與 width 的單位相同。 */
  ignores({ type, pointerId, pointerType, width = 0, height = 0 }, palm) {
    const isOver = type === 'pointerup' || type === 'pointercancel'
    if (pointerType === 'pen') {
      this.#isPenNear = !isOver && type !== 'pointerleave'
      if (this.#isPenNear) for (const id of this.#touches) this.#ignored.add(id)
      return false
    }
    if (pointerType !== 'touch' || type === 'pointerleave') return false
    if (type === 'pointerdown') this.#touches.add(pointerId)
    if (this.#isPenNear || Math.max(width, height) >= palm) this.#ignored.add(pointerId)
    const isIgnored = this.#ignored.has(pointerId)
    if (isOver) {
      this.#touches.delete(pointerId)
      this.#ignored.delete(pointerId)
    }
    return isIgnored
  }
}
