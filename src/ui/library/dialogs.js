/** 筆記清單的各種對話框。取消時回傳 undefined 或 false。 */
import { openDialog } from '../dialog.js'
import { h, icon } from './dom.js'
import { FOLDER_COLORS, byteLabel, copyNotice, deleteNotice, folderColor, foreverNotice, isNearlyFull, nameOf, readOnlyReason } from './model.js'
import { paperPicker } from '../editor/paper.js'
import { paperName } from '../../core/paper.js'

const CANCEL = { label: '取消', kind: 'plain', value: null }
let lastGroup = 0

/** text 是名稱上面的說明，extra 是名稱下面的其他選擇。@returns {Promise<string|undefined>} 去掉頭尾空白的名稱 */
export async function askName({ title, initial = '', action, text, extra }, signal) {
  const input = h('input', { type: 'text', autocomplete: 'off', enterkeyhint: 'done', autofocus: true })
  input.value = initial
  const check = () => input.setCustomValidity(input.value.trim() ? '' : '名稱不可空白')
  input.addEventListener('input', check)
  check()
  const field = h('label', { class: 'field' }, h('span', { text: '名稱' }), input)
  const answer = openDialog({
    title,
    body: h('div', { class: text && 'text-dialog' }, text && h('p', { text }), field, extra),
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

/** 平常只顯示目前的紙張，按「更改…」才展開。@returns {Promise<{name: string, paper: object}|undefined>} */
export async function askNotebook({ initial, paper }, signal) {
  const picker = paperPicker(paper)
  const open = h('button', { type: 'button', class: 'button is-plain', text: '更改…', on: { click() {
    // 鍵盤會擋住選項。
    document.activeElement?.blur()
    row.replaceChildren(...picker.nodes)
    row.classList.add('is-open')
    row.querySelector('select').focus({ preventScroll: true })
  } } })
  const row = h('div', { class: 'notebook-paper paper-dialog' }, h('span', { text: `紙張：${paperName(paper)}` }), open)
  const name = await askName({ title: '新增筆記', initial, action: '新增', extra: row }, signal)
  return name === undefined ? undefined : { name, paper: picker.paper() }
}

/** 永久刪除最近刪除裡的。要先勾選才能按，不會連點兩下就刪掉。isAll 是清空最近刪除。 */
export async function confirmForever(notebooks, isAll, signal) {
  const copies = copyNotice(notebooks)
  const body = h(
    'div',
    {},
    h('p', { text: foreverNotice(notebooks) }),
    h('p', { class: copies.isMissing ? 'library-error' : '', text: copies.text }),
    h('label', { class: 'choice' }, h('input', { type: 'checkbox', required: true }), '我知道刪除後無法救回'),
  )
  const title = isAll ? '永久刪除最近刪除裡的全部筆記？' : `永久刪除${nameOf(notebooks, [])}？`
  const actions = [CANCEL, { label: '永久刪除', kind: 'danger', value: true }]
  return (await openDialog({ title, body, actions, signal })) === true
}

/**
 * 刪除筆記與資料夾的確認。deletesForever 只決定「永久刪除」一開始有沒有勾選。
 *
 * @returns {Promise<{withContents: boolean, isForever: boolean}|undefined>}
 */
export async function askDelete({ snapshot, notebooks, folders, deletesForever }, signal) {
  const choice = (label, isOn) => {
    const input = h('input', { type: 'radio', name: 'delete-folder' })
    input.checked = isOn
    return { input, node: h('label', { class: 'choice' }, input, h('span', { text: label })) }
  }
  const inside = snapshot.contentsOf(folders).length
  const keeps = choice('只刪除資料夾，筆記移到上一層', true)
  const removes = choice(`連同裡面的 ${inside} 本筆記一起刪除（包含子資料夾）`, false)
  const forever = h('input', { type: 'checkbox' })
  const notice = h('div', { class: 'delete-notice', 'aria-live': 'polite' })
  let isChecked = deletesForever
  let answer
  const update = () => {
    const withContents = removes.input.checked
    // 只刪除資料夾時，沒有筆記可以永久刪除。
    forever.disabled = !notebooks.length && !withContents
    forever.checked = isChecked && !forever.disabled
    const isForever = forever.checked
    answer = { withContents, isForever }
    const removed = withContents ? [...notebooks, ...snapshot.contentsOf(folders)] : notebooks
    const copies = isForever && removed.length ? copyNotice(removed) : null
    notice.replaceChildren(
      ...deleteNotice(snapshot, { notebooks, folders, ...answer }).map((text) => h('p', { text })),
      ...(copies?.isMissing ? [h('p', { class: 'library-error', text: copies.text })] : []),
    )
    const dialog = notice.closest('dialog')
    if (!dialog) return
    const label = isForever ? '永久刪除' : '刪除'
    dialog.querySelector('.dialog-title').textContent = `${label}${nameOf(notebooks, folders)}？`
    dialog.querySelector('.dialog-actions .is-danger').textContent = label
  }
  forever.addEventListener('change', () => { isChecked = forever.checked; update() })
  for (const { input } of [keeps, removes]) input.addEventListener('change', update)
  const body = h('div', {},
    ...(folders.length ? [h('div', { role: 'radiogroup', 'aria-label': '資料夾裡的筆記' }, keeps.node, removes.node)] : []),
    h('label', { class: 'choice' }, forever, h('span', { text: '永久刪除' })),
    notice)
  const isDone = openDialog({ title: '刪除', body, actions: [CANCEL, { label: '刪除', kind: 'danger', value: true }], signal })
  // 標題與按鈕跟著選擇改變。
  update()
  return (await isDone) ? answer : undefined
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

/** current 是目前在哪些資料夾（Set）。@returns {Promise<number|null|undefined>} null 是最上層 */
export async function askTarget({ name, current, targets }, signal) {
  const group = `move-target-${++lastGroup}`
  let selected = current.size === 1 ? [...current][0] : undefined
  const inputs = targets.map(({ folderId }) => {
    const input = h('input', { type: 'radio', name: group })
    input.checked = folderId === selected
    input.autofocus = input.checked
    input.addEventListener('change', () => {
      selected = folderId
      check()
    })
    return input
  })
  // 沒有選擇或沒有換地方時不能按「移動」。
  const check = () => inputs[0].setCustomValidity(selected === undefined || (current.size === 1 && current.has(selected)) ? '請選擇別的地方' : '')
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
  return (await openDialog({ title: `把${name}移動到`, body, actions, signal })) ? selected : undefined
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
