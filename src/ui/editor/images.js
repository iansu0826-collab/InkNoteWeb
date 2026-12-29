/** 選擇圖片檔並轉成要存的樣子，以及裁切畫面。 */
import { decodeSource } from '../../engine/images.js'
import { FULL_CROP, draggedCrop, smallestCrop, storedPixels } from '../../edit/objects.js'
import { openDialog } from '../dialog.js'
import { h } from '../library/dom.js'

/** 抓得到把手的範圍，CSS 像素。 */
const REACH = 24
/** 照片轉成 JPEG 的品質。 */
const QUALITY = 0.92

/** 選一個檔案，取消時一直不會有結果。要在按下按鈕後立刻呼叫。camera 是直接打開相機，電腦上仍是選檔案。 */
export function pickFile(host, accept, { camera = false } = {}) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, capture: camera && 'environment', class: 'image-picker', tabindex: -1, 'aria-hidden': 'true' })
    input.addEventListener('change', () => { input.remove(); resolve(input.files[0]) }, { once: true })
    input.addEventListener('cancel', () => input.remove(), { once: true })
    // Safari 要在頁面上才會打開。
    host.append(input)
    input.click()
  })
}

/** 依拍攝方向轉正並縮小到 300 dpi 的 A4 以內，回傳 { mimeType, width, height, bytes }。onWhite 時墊上白底，一定是 JPEG。讀不出來時丟出錯誤。 */
export async function prepareImage(file, { onWhite = false } = {}) {
  const url = URL.createObjectURL(file)
  const canvas = h('canvas')
  try {
    // Safari 讀得懂的格式（例如 HEIC）比 createImageBitmap 多。
    const image = new Image()
    image.src = url
    await image.decode()
    const { width, height } = storedPixels(image.naturalWidth, image.naturalHeight)
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    context.imageSmoothingQuality = 'high'
    if (onWhite) {
      context.fillStyle = '#fff'
      context.fillRect(0, 0, width, height)
    }
    context.drawImage(image, 0, 0, width, height)
    const mimeType = isOpaque(context, width, height) ? 'image/jpeg' : 'image/png'
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, mimeType, QUALITY))
    if (!blob) throw new Error('圖片無法轉換')
    return { mimeType: blob.type, width, height, bytes: new Uint8Array(await blob.arrayBuffer()) }
  } finally {
    URL.revokeObjectURL(url)
    canvas.width = canvas.height = 0
  }
}

/** 很多 PNG 有透明的欄位，但實際上完全不透明。 */
function isOpaque(context, width, height) {
  const rows = 256
  for (let top = 0; top < height; top += rows) {
    const { data } = context.getImageData(0, top, width, Math.min(rows, height - top))
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return false
  }
  return true
}

/** 碰到裁切框的哪裡：{ x, y }，見 draggedCrop；在外面時為 null。box 與位置都是 CSS 像素。整條邊都可以拖。 */
export function cropHandleAt({ left, top, right, bottom }, x, y) {
  if (x < left - REACH || x > right + REACH || y < top - REACH || y > bottom + REACH) return null
  // 範圍很小時，中間一定留三分之一可以移動。
  const side = (at, low, high) => {
    const half = (high - low) / 2, from = at - (low + high) / 2
    return Math.abs(from) < Math.max(half - REACH, half / 3) ? 0 : Math.sign(from)
  }
  const handle = { x: side(x, left, right), y: side(y, top, bottom) }
  const isInside = x >= left && x <= right && y >= top && y <= bottom
  return handle.x || handle.y || isInside ? handle : null
}

/** 顯示裁切畫面，圖片一律轉正。回傳新的範圍，取消時為 null。圖片讀不出來時丟出錯誤。 */
export async function askCrop(object, readFile) {
  const image = await decodeSource(object, readFile)
  const canvas = h('canvas', { width: image.width, height: image.height, 'aria-hidden': 'true' })
  canvas.getContext('2d').drawImage(image, 0, 0)
  image.close()
  const smallest = smallestCrop(object)
  let { crop } = object
  const frame = h('div', { class: 'crop-frame' }, ...['nw', 'ne', 'se', 'sw'].map((it) => h('span', { class: `crop-corner is-${it}` })))
  const area = h('div', { class: 'crop-area', role: 'img', 'aria-label': '要保留的範圍' }, canvas, frame)
  const reset = h('button', { type: 'button', class: 'button', text: '恢復整張', on: { click: () => show(FULL_CROP) } })
  function show(next) {
    crop = next
    const percent = (value) => `${value * 100}%`
    Object.assign(frame.style, { left: percent(crop.left), top: percent(crop.top), width: percent(crop.right - crop.left), height: percent(crop.bottom - crop.top) })
    reset.disabled = Object.keys(FULL_CROP).every((side) => crop[side] === FULL_CROP[side])
  }
  let drag = null
  area.addEventListener('pointerdown', (event) => {
    if (drag) return
    const box = canvas.getBoundingClientRect(), x = event.clientX - box.left, y = event.clientY - box.top
    const handle = cropHandleAt({ left: crop.left * box.width, top: crop.top * box.height, right: crop.right * box.width, bottom: crop.bottom * box.height }, x, y)
    if (!handle) return
    area.setPointerCapture(event.pointerId)
    drag = { id: event.pointerId, handle, box, from: crop, x: event.clientX, y: event.clientY }
  })
  area.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return
    const { box, from, handle } = drag
    show(draggedCrop(from, handle, (event.clientX - drag.x) / box.width, (event.clientY - drag.y) / box.height, smallest))
  })
  for (const name of ['pointerup', 'pointercancel']) area.addEventListener(name, (event) => { if (drag?.id === event.pointerId) drag = null })
  show(crop)
  const answer = await openDialog({
    title: '裁切圖片',
    body: h('div', { class: 'crop-dialog' }, area, h('p', { class: 'dialog-note', text: '拖動邊或角調整，拖動中間移動。裁掉的部分仍然保留。' }), reset),
    actions: [{ label: '取消' }, { label: '完成', kind: 'primary', value: true }],
  })
  canvas.width = canvas.height = 0
  return answer ? crop : null
}
