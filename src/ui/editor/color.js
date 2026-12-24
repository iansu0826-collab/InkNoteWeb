/** 色盤的顏色計算（PickedColor.kt、PenPicker.kt）。純計算。 */

/** 色盤中央的濃淡，也就是顏色最鮮明的地方。 */
const MIDDLE_LIGHTNESS = 0.5
/** 最淡的顏色。再淡就幾乎看不見。 */
export const MAX_LIGHTNESS = 0.95

const clamp = (value, low, high) => Math.min(Math.max(value, low), high)

/**
 * 選色途中要保留色相、鮮豔度與濃淡，不能只留 RGB：黑、白、灰沒有色相，換算回來後色盤上的位置會跑掉。
 * hue 是 0 到 360，其餘是 0 到 1。
 */
export function pickedOf(argb) {
  const red = ((argb >> 16) & 255) / 255
  const green = ((argb >> 8) & 255) / 255
  const blue = (argb & 255) / 255
  const max = Math.max(red, green, blue)
  const min = Math.min(red, green, blue)
  const chroma = max - min
  const lightness = (max + min) / 2
  if (chroma === 0) return { hue: 0, saturation: 0, lightness }
  const sector =
    max === red ? (green - blue) / chroma : max === green ? (blue - red) / chroma + 2 : (red - green) / chroma + 4
  const saturation = Math.min(chroma / (1 - Math.abs(2 * lightness - 1)), 1)
  return { hue: (sector * 60 + 360) % 360, saturation, lightness }
}

/** 有號 32 位元 ARGB，不透明。 */
export function argbOf({ hue, saturation, lightness }) {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation
  const channel = (offset) => {
    // 每個顏色在色相環上佔 120 度，前後各 60 度逐漸消失。
    const distance = Math.abs(((hue + offset) % 360) - 180)
    const strength = clamp((distance - 60) / 60, 0, 1)
    return clamp(Math.round((lightness + chroma * (strength - 0.5)) * 255), 0, 255)
  }
  return (0xff << 24) | (channel(0) << 16) | (channel(240) << 8) | channel(120)
}

/** 在色盤上選了新的位置。原本太深或太淺時回到中間，否則從黑色開始選，選什麼都還是黑色。 */
export function pickAt(picked, hue, saturation) {
  const isVisible = picked.lightness >= 0.15 && picked.lightness <= 0.85
  return { hue, saturation, lightness: isVisible ? picked.lightness : MIDDLE_LIGHTNESS }
}

/** 色盤上的色相與鮮豔度，dx、dy 從圓心算起。拖到圓盤外面時取最近的邊緣。 */
export function discPosition(dx, dy, radius) {
  return {
    hue: ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360,
    saturation: Math.min(Math.hypot(dx, dy) / radius, 1),
  }
}

/** 例如 #C62828。 */
export const hexOf = (argb) => `#${(argb & 0xffffff).toString(16).padStart(6, '0').toUpperCase()}`
