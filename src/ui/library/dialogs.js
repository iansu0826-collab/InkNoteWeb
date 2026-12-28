/** 筆記清單的各種對話框。取消時回傳 undefined 或 false。 */
import { openDialog } from '../dialog.js'
import { h, icon } from './dom.js'
import { FOLDER_COLORS, byteLabel, folderColor, isNearlyFull, readOnlyReason } from './model.js'

const CANCEL = { label: '取消', kind: 'plain', value: null }
let lastGroup = 0

/** @returns {Promise<string|undefined>} 去掉頭尾空白的名稱 */
export async function askName({ title, initial = '', action }, signal) {
  const input = h('input', { type: 'text', autocomplete: 'off', enterkeyhint: 'done', autofocus: true })
  input.value = initial
  const check = () => input.setCustomValidity(input.value.trim() ? '' : '名稱不可空白')
  input.addEventListener('input', check)
  check()
  const answer = openDialog({
    title,
    body: h('label', { class: 'field' }, h('span', { text: '名稱' }), input),
    actions: [CANCEL, { label: action, kind: 'primary', value: true }],
    signal,
  })
  // 先全選，直接輸入就能取代。
  input.select()
  return (await answer) ? input.value.trim() : undefined
}

export async function confirm({ title, text, action }, signal) {
  const actions = [CANCEL, { label: action, kind: 'danger', value: true }]
  return (await openDialog({ title, body: h('p', { text }), actions, signal })) === true
}

/** 要先勾選才能按，不會連點兩下就刪掉。 */
export async function confirmForever(notebook, wasExported, signal) {
  const pages = `${notebook.pageCount} 頁與上面的所有筆跡都會刪除，無法救回。`
  const warning = wasExported ? '匯出過的檔案不受影響。' : '最新的內容還沒有匯出，刪除後就沒有任何副本。'
  const body = h(
    'div',
    {},
    h('p', { text: pages }),
    h('p', { class: wasExported ? '' : 'library-error', text: warning }),
    h('label', { class: 'choice' }, h('input', { type: 'checkbox', required: true }), '我知道刪除後無法救回'),
  )
  const actions = [CANCEL, { label: '永久刪除', kind: 'danger', value: true }]
  return (await openDialog({ title: `永久刪除「${notebook.name}」？`, body, actions, signal })) === true
}

/** 點一下就套用。@returns {Promise<string|null|undefined>} null 是預設的灰色 */
export async function askColor(folder, signal) {
  const body = (close) =>
    h(
      'div',
      { class: 'color-choices', role: 'group', 'aria-label': '顏色' },
      ...[{ key: null, label: '預設' }, ...FOLDER_COLORS].map(({ key, label }) => {
        const isCurrent = folderColor(folder.color) === folderColor(key)
        return h(
          'button',
          {
            type: 'button',
            class: 'color-choice',
            'aria-label': label,
            'aria-pressed': String(isCurrent),
            autofocus: isCurrent,
            style: { color: folderColor(key) },
            on: { click: () => close({ key }) },
          },
          icon('folder', 'is-filled'),
        )
      }),
    )
  const answer = await openDialog({ title: `「${folder.name}」的顏色`, body, actions: [CANCEL], signal })
  return answer?.key
}

/** @returns {Promise<number|null|undefined>} null 是最上層 */
export async function askTarget({ name, current, targets }, signal) {
  const group = `move-target-${++lastGroup}`
  let selected = current
  const inputs = targets.map(({ folderId }) => {
    const input = h('input', { type: 'radio', name: group })
    input.checked = folderId === current
    input.autofocus = input.checked
    input.addEventListener('change', () => {
      selected = folderId
      check()
    })
    return input
  })
  // 沒有換地方時不能按「移動」。
  const check = () => inputs[0].setCustomValidity(selected === current ? '請選擇別的地方' : '')
  check()
  const body = h(
    'div',
    { role: 'radiogroup', 'aria-label': '移動到' },
    ...targets.map(({ name: label, depth }, index) =>
      h(
        'label',
        { class: 'choice move-target', style: { '--depth': Math.min(depth, 6) } },
        inputs[index],
        h('span', { text: label }),
      ),
    ),
  )
  const actions = [CANCEL, { label: '移動', kind: 'primary', value: true }]
  return (await openDialog({ title: `把「${name}」移動到`, body, actions, signal })) ? selected : undefined
}

export const explainReadOnly = (notebook, signal) =>
  openDialog({
    title: '為什麼只能看？',
    body: h('p', {
      text: `${readOnlyReason(notebook)}為了不弄丟這些內容，這裡只能看，匯出時會拿到原本的檔案。要修改請用三星平板。`,
    }),
    actions: [{ label: '知道了', kind: 'primary', value: true }],
    signal,
  })

/** 加到主畫面的步驟，圖示與 Safari 的相同。 */
function installSteps(hasNotebooks) {
  const steps = [
    hasNotebooks && ['up', '先把這裡的筆記匯出成 InkNote 檔。瀏覽器與主畫面的筆記互相看不到，之後才能帶過去。'],
    ['share', '用 Safari 打開這個網頁，點「分享」。iPad 在右上角，iPhone 在下方；沒看到時先點「⋯」。'],
    ['addHome', '往下找到「加入主畫面」並點它。沒看到時，先點「更多」或「編輯動作」。'],
    ['toggle', '有「以網頁 App 開啟」時保持開啟，再點「加入」。'],
    ['app', '之後都從主畫面的 InkNote 圖示打開。'],
    hasNotebooks && ['down', '在那裡用「匯入筆記檔或 Goodnotes」，把剛才的檔案加進來。'],
  ]
  return h('ol', { class: 'install-steps' }, ...steps.filter(Boolean).map(([name, text]) => h('li', {}, icon(name), h('span', { text }))))
}

export const explainInstall = (hasNotebooks, signal) => openDialog({
  title: '加到主畫面',
  body: h('div', { class: 'storage-info' }, installSteps(hasNotebooks)),
  actions: [{ label: '知道了', kind: 'primary', value: true }],
  signal,
})

/** 資料保護的狀態，以及怎麼加到主畫面。 */
export function explainStorage(status, hasNotebooks, signal) {
  const row = (isOk, title, text) =>
    h(
      'div',
      { class: `storage-row ${isOk ? 'is-ok' : 'is-notice'}` },
      icon(isOk ? 'check' : 'notice'),
      h('div', {}, h('strong', { text: title }), h('p', { text })),
    )
  const body = h('div', { class: 'storage-info' })
  if (!status) {
    body.append(h('p', { text: '這個瀏覽器沒有提供儲存狀態，無法確認資料會不會被清除。請記得匯出。' }))
  } else {
    body.append(
      status.standalone
        ? row(true, '從主畫面開啟', '筆記存在主畫面的 InkNote 裡。')
        : row(false, '目前在瀏覽器裡', '瀏覽器與主畫面的 InkNote 各有各的筆記，互相看不到。瀏覽器也可能清除很久沒開的網站資料。'),
      status.persisted
        ? row(true, '受系統保護', '空間不足時，系統不會自動清除筆記。')
        : row(false, status.persisted == null ? '無法確認系統保護' : '還沒受系統保護', '空間不足時，系統可能清除筆記。從主畫面開啟並使用一段時間後，通常會自動受到保護。'),
    )
    if (Number.isFinite(status.usage)) {
      const isFull = isNearlyFull(status)
      const text = isFull ? '空間快用完了，請刪除不需要的筆記，或清出裝置的空間。' : ''
      body.append(row(!isFull, `已使用 ${byteLabel(status.usage)}`, text))
    }
    if (!status.standalone) body.append(h('h3', { text: '加到主畫面' }), installSteps(hasNotebooks))
  }
  body.append(
    h('p', { class: 'quiet', text: '受保護不等於備份。裝置遺失，或刪除主畫面的 InkNote，筆記都會一起消失，請定期匯出。' }),
    // 開在新視窗，否則從主畫面開啟時沒有返回的按鈕。
    h('a', { class: 'licenses', href: './licenses.txt', target: '_blank', rel: 'noopener', text: '開放原始碼授權' }),
  )
  return openDialog({
    title: '資料保護',
    body,
    actions: [{ label: '知道了', kind: 'primary', value: true }],
    signal,
  })
}
