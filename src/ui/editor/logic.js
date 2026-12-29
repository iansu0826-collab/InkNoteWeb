/** 編輯畫面的判斷與文字。純計算，不碰 DOM。 */

/** 輸入的角度，換算成 0 到 359。不是整數時為 null。 */
export function parseDegrees(text) {
  const trimmed = text.trim().replace(/°$/, '')
  return /^[+-]?\d+$/.test(trimmed) ? ((Number(trimmed) % 360) + 360) % 360 : null
}

/** 顯示用的角度，0 到 359。角度不一致（null）時從 0 度顯示。 */
export const degreesShown = (radians) => ((Math.round(((radians ?? 0) * 180) / Math.PI) % 360) + 360) % 360

/** 留出 margin。空間不夠時縮小留白，但起點一定在畫布內。 */
function clamped(start, length, available, margin) {
  const space = Math.max(available - length, 0)
  const edge = Math.min(margin, space / 2)
  return Math.round(Math.min(Math.max(start, edge), space - edge))
}

/**
 * 操作列左上角的位置：優先放在選取框上方，放不下時放下方，再放不下就放在框內的底部。
 * 選取框可能完全捲出畫布，這時停在最近的邊緣。
 *
 * @param anchor 選取框 {left,top,right,bottom}，已經包含把手。bar 與 canvas 是 {width,height}。
 * @param gap 與選取框上緣的距離。
 */
export function selectionBarPosition(anchor, bar, canvas, margin, gap = margin) {
  const lowest = canvas.height - margin - bar.height
  const above = Math.min(anchor.top - gap - bar.height, lowest)
  const below = Math.max(anchor.bottom + margin, margin)
  const y =
    above >= margin ? above : below <= lowest ? below : Math.min(anchor.bottom - margin - bar.height, lowest)
  return {
    x: clamped((anchor.left + anchor.right - bar.width) / 2, bar.width, canvas.width, margin),
    y: clamped(y, bar.height, canvas.height, margin),
  }
}

/**
 * 旋轉角度左上角的位置。放在旋轉把手旁邊，避開把手與外框之間的連線；慣用右手時手在右下方，所以先試左邊與上面。
 *
 * @param base 把手從外框的哪裡伸出來。label 與 canvas 是 {width,height}，gap 是與把手中心的距離。
 */
export function angleLabelPosition(handle, base, label, gap, canvas) {
  const beside = [handle.x - gap - label.width, handle.x + gap].map((x) => ({ x, y: handle.y - label.height / 2 }))
  const aboveBelow = [handle.y - gap - label.height, handle.y + gap].map((y) => ({ x: handle.x - label.width / 2, y }))
  const places = Math.abs(handle.y - base.y) >= Math.abs(handle.x - base.x) ? beside : aboveBelow
  const widest = Math.max(canvas.width - label.width, 0)
  const lowest = Math.max(canvas.height - label.height, 0)
  return places.find(({ x, y }) => x >= 0 && x <= widest && y >= 0 && y <= lowest)
    ?? { x: Math.min(Math.max(places[0].x, 0), widest), y: Math.min(Math.max(places[0].y, 0), lowest) }
}

/** 畫布上與選取有關的介面，同時只顯示一種。 */
export function selectionOverlay({ tool, count, hasRect, canPaste, hintPending }) {
  // 拖曳途中沒有位置，這時什麼都不顯示，才不會擋住筆跡。
  if (count > 0) return hasRect ? 'menu' : 'none'
  if (tool !== 'lasso') return 'none'
  if (canPaste) return 'paste'
  return hintPending ? 'hint' : 'none'
}

/** 剛寫的一筆在上緣附近時，電路符號的選項改放下方，才不會擋住。 */
export const suggestionsSide = (strokeTop, barHeight) =>
  strokeTop != null && strokeTop < barHeight ? 'bottom' : 'top'

/** 存檔中超過多久才提示。 */
export const SLOW_SAVE_MILLIS = 1000

/** 存檔狀態要不要提示。出錯後一直顯示到真的存好，自動重試途中不可消失。 */
export class SaveNotice {
  #since = null
  #failed = false

  /** 回傳 'none'、'slow' 或 'error'。 */
  update(saveState, now) {
    if (saveState === 'saved') {
      this.#since = null
      this.#failed = false
      return 'none'
    }
    if (saveState === 'error') this.#failed = true
    this.#since ??= now
    if (this.#failed) return 'error'
    return now - this.#since >= SLOW_SAVE_MILLIS ? 'slow' : 'none'
  }
}

/** 寫完一筆後多久內仍當成在書寫。字的筆畫之間手掌一直靠著。 */
const WRITING_TAIL_MILLIS = 500
/** 筆壓在螢幕上會一直送出事件。太久沒有消息代表漏掉了提筆，不可一直擋住。 */
const PEN_LOST_MILLIS = 3000

/** 書寫中忽略手指與手掌，才不會誤觸工具列。 */
export class PalmGuard {
  #isDown = false
  #last = -Infinity
  /** 正在碰工具列的手指，從什麼時候開始。 */
  #touches = new Map()

  penDown(now) {
    this.#isDown = true
    this.#last = now
  }

  penMove(now) {
    if (this.#isDown) this.#last = now
  }

  penUp(now) {
    if (this.#isDown) this.#last = now
    this.#isDown = false
  }

  isWriting(now) {
    return now - this.#last <= (this.#isDown ? PEN_LOST_MILLIS : WRITING_TAIL_MILLIS)
  }

  /** 手指碰到工具列。回傳 false 代表要忽略。 */
  touchDown(id, now) {
    const isAllowed = !this.isWriting(now)
    if (isAllowed) this.#touches.set(id, now)
    return isAllowed
  }

  /** 手指離開。先放手掌、再開始寫的也不算點擊。 */
  touchUp(id, now) {
    const since = this.#touches.get(id)
    this.#touches.delete(id)
    return since != null && !this.isWriting(now) && this.#last < since
  }
}

const EDITING_KEYS = { c: 'copy', x: 'cut', v: 'paste' }
const TOOL_KEYS = { t: 'text', p: 'pen', h: 'highlighter', e: 'eraser', l: 'lasso', 1: 'pen-0', 2: 'pen-1', 3: 'pen-2' }

/** 鍵盤快捷鍵代表的動作，沒有時為 null。event 是 KeyboardEvent。 */
export function shortcutOf({ key, metaKey, ctrlKey, shiftKey, altKey, isComposing }) {
  if (isComposing || altKey) return null
  const letter = key.toLowerCase()
  if (metaKey || ctrlKey) {
    if (letter === 'z') return shiftKey ? 'redo' : 'undo'
    if (letter === 'y' && !shiftKey) return 'redo'
    return shiftKey ? null : (EDITING_KEYS[letter] ?? null)
  }
  if (key === 'Delete' || key === 'Backspace') return 'delete'
  if (key === 'Escape') return 'escape'
  return shiftKey ? null : (TOOL_KEYS[letter] ?? null)
}

/** 刪除頁面前的說明。 */
export function deleteMessage(pageCount, strokeCount, imageCount = 0) {
  const pages = pageCount === 1 ? '這一頁' : `這 ${pageCount} 頁`
  const parts = [...(strokeCount > 0 ? [`${strokeCount} 筆筆跡`] : []), ...(imageCount > 0 ? [`${imageCount} 個圖片或文字框`] : [])]
  const content = parts.length > 0 ? `${pages}共 ${parts.join('與 ')}會一起刪除。` : `${pages}沒有筆跡。`
  return `${content}刪除後可以按「復原」放回來，但離開這本筆記後就無法救回。`
}

const FINGER_RESULTS = { none: '沒有反應', scroll: '捲動', zoom: '縮放', press: '長按', drag: '拖動選取框' }
const FINGER_REASONS = {
  pen: '正在用筆', careful: '筆或手在附近，滑得不夠遠', palm: '面積像手掌', near: '靠近手掌', resize: '畫面改變大小',
  stale: '手指離開的消息遺失', background: '進入背景', cancel: '系統取消',
}
/** 按著不動卻沒有打開選單的原因。 */
const PRESS_REASONS = {
  pen: '剛用過筆或筆在附近', large: '面積太大', motion: '用來停下捲動', busy: '只能看、正在打字或調整元件', spoiled: '途中有移動、第二指或筆', refused: '選單關閉或有其他畫面',
}
const LONG_PRESS_MILLIS = 500

/** 試寫的人複製後傳回來的文字。只有數字，沒有筆記內容。 */
export function inputReport(stats, environment, fingers = []) {
  const lines = stats.map((s, i) =>
    `${i + 1}. ${s.hadTouch ? '手靠著' : '懸空'}　${s.pointsPerSecond} 點/秒　${s.points} 點　${s.millis} 毫秒　密集 ${s.coalescedPerEvent}　預測 ${s.predictedPerEvent}　修正時間 ${s.fixedTimes} 次　重複 ${s.repeated} 點`)
  const touches = fingers.map((f, i) => [
    `${i + 1}. ${f.isDone ? `${f.ago} 秒前` : '還沒結束'}`, `${f.fingers} 指`, FINGER_RESULTS[f.result] + (f.reason ? `（${FINGER_REASONS[f.reason]}）` : ''),
    ...(f.result === 'none' && f.press && f.millis >= LONG_PRESS_MILLIS ? [`沒有長按（${PRESS_REASONS[f.press]}）`] : []),
    `移動 ${f.travel} 毫米`, `頁面動 ${f.moved} 毫米`, ...(f.zoom === 1 ? [] : [`放大 ${f.zoom} 倍`]), ...(f.isFlung ? ['有慣性'] : []),
    `${f.millis} 毫秒`, `接觸 ${f.size} 毫米`, `時鐘差 ${f.clockLag}`, f.penQuiet === null ? '沒有用過筆' : `離用筆 ${f.penQuiet} 毫秒`,
  ].join('　'))
  return ['InkNote 書寫診斷', environment, ...(lines.length ? lines : ['還沒有寫過字']), '手指', ...(touches.length ? touches : ['還沒有用過手指'])].join('\n')
}
