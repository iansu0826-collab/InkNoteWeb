/** 從畫面取色（PixelSampler.kt）。不碰 DOM。顏色是 ARGB 整數。 */
import { OPACITY_RANGE, opacityOf, withOpacity } from './prefs.js'

/** 相差這麼多以內算同一個顏色。 */
const SAME_COLOR = 8
const OPACITY_STEP = 5
const channels = (argb) => [(argb >> 16) & 255, (argb >> 8) & 255, argb & 255]
const distance = (a, b) => { const other = channels(b); return channels(a).reduce((sum, v, i) => sum + Math.abs(v - other[i]), 0) }
const farthest = (colors, from) => colors.reduce((a, b) => (distance(b, from) > distance(a, from) ? b : a))

/**
 * (x, y) 看起來是什麼顏色，省略時是正中央，永遠不透明。data 是 RGBA，超出邊緣的用最近的像素。
 * 線條的邊緣是線與紙的混合，直接取用會變淡，所以找出離背景最遠的顏色，再看中心比較像線還是背景。
 */
export function sampleColor(data, width, height = width, x = (width - 1) / 2, y = (height - 1) / 2) {
  const at = (i0, j0) => { const i = (Math.min(Math.max(j0, 0), height - 1) * width + Math.min(Math.max(i0, 0), width - 1)) * 4; return (0xff << 24) | (data[i] << 16) | (data[i + 1] << 8) | data[i + 2] }
  const around = (reach) => Array.from({ length: (2 * reach + 1) ** 2 }, (_, i) =>
    at(x - reach + (i % (2 * reach + 1)), y - reach + Math.floor(i / (2 * reach + 1))))
  const center = at(x, y), own = channels(center)
  if (around(1).every((near) => channels(near).every((v, i) => Math.abs(v - own[i]) <= SAME_COLOR))) return center
  const counts = new Map()
  for (const color of around(4)) counts.set(color, (counts.get(color) ?? 0) + 1)
  const [background] = [...counts].reduce((a, b) => (b[1] > a[1] ? b : a))
  const line = farthest(around(2), background)
  return distance(center, background) * 2 >= distance(line, background) ? line : background
}

/** 畫在白紙上看起來是 seen 的螢光筆顏色。維持目前的不透明度，太淡而畫不出來時才提高。 */
export function highlighterColorFor(seen, current) {
  const shown = channels(seen)
  // 最暗的部分允許差 1，四捨五入才不會多跳一格。
  const needed = (1 - (Math.min(...shown) + 1) / 255) * 100
  const opacity = Math.min(Math.max(opacityOf(current), Math.ceil(needed / OPACITY_STEP) * OPACITY_STEP, OPACITY_RANGE[0]), OPACITY_RANGE[1])
  const alpha = (withOpacity(0, opacity) >>> 24) / 255
  const [r, g, b] = shown.map((v) => Math.min(Math.max(Math.round((v - 255 * (1 - alpha)) / alpha), 0), 255))
  return withOpacity((r << 16) | (g << 8) | b, opacity)
}
