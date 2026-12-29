/** 把選取的頁面送到別本筆記的對話框（PageSender.kt）。 */
import { openDialog } from '../dialog.js'
import { h } from '../library/dom.js'

/** 送完之後的說明。result 見 controller.sendPages。 */
export function sentText(result, count, name) {
  switch (result) {
    case 'copied': return `已把 ${count} 頁複製到「${name}」的最後面。`
    case 'moved': return `已把 ${count} 頁移到「${name}」的最後面。\n\n按「復原」會讓頁面回到這一本，「${name}」裡的仍會保留。`
    case 'both': return `頁面已經複製到「${name}」，但沒有從這一本移除，所以兩邊都有。`
    case 'busy': return `「${name}」正在另一個畫面打開，不能寫入，所以兩本筆記都沒有改變。\n\n請先在那個畫面離開「${name}」，再試一次。`
    case 'uncertain': return `沒有確認完成。這一本沒有改變，但「${name}」的最後面可能已經有複本，請先打開它看看，再決定要不要重送。`
    default: return '沒有完成，兩本筆記都沒有改變。請再試一次。'
  }
}

/** 選擇要送到哪一本並完成。回傳是否已經送出。 */
export async function sendPages(controller, pageIds) {
  let targets
  try {
    targets = await controller.sendTargets()
  } catch (error) {
    console.error(error)
    await tell(sentText('failed'))
    return false
  }
  const chosen = await askTarget(targets, pageIds.length, `${controller.state.notebook.name}（節錄）`)
  if (!chosen) return false
  const { target, isMoving } = chosen
  const result = await controller.sendPages(pageIds, target, isMoving)
  await tell(sentText(result, pageIds.length, target.name))
  return ['copied', 'moved', 'both'].includes(result)
}

const tell = (text) => openDialog({
  title: '送到其他筆記', body: h('p', { class: 'dialog-lines', text }), actions: [{ label: '完成', kind: 'primary' }],
})

/** 回傳 { target: { notebookId, name }, isMoving }，取消時為 null。notebookId 是 null 時新增一本。 */
async function askTarget(targets, count, newName) {
  // 沒有其他筆記時，只能新增一本。
  let target = targets[0] ?? null
  const input = h('input', { type: 'text', autocomplete: 'off', enterkeyhint: 'done' })
  input.value = newName
  const field = h('label', { class: 'field send-name' }, h('span', { text: '名稱' }), input)
  const check = () => {
    field.hidden = target !== null
    input.setCustomValidity(target !== null || input.value.trim() ? '' : '名稱不可空白')
  }
  input.addEventListener('input', check)
  const row = (value, name, path) => {
    const radio = h('input', { type: 'radio', name: 'send-target' })
    radio.checked = value === target
    radio.addEventListener('change', () => { target = value; check() })
    return h('label', { class: 'choice' }, radio, h('span', {}, name, path && h('small', { class: 'send-path', text: path })))
  }
  check()
  const answer = await openDialog({
    title: `把 ${count} 頁送到其他筆記`,
    body: h('div', { role: 'radiogroup', 'aria-label': '送到哪一本' },
      row(null, '新的筆記'), field,
      h('div', { class: 'send-list' }, ...targets.map((it) => row(it, it.name, it.path))),
      h('p', { class: 'dialog-note', text: '頁面會依順序放在最後面。' })),
    actions: [{ label: '取消' }, { label: '複製', kind: 'primary', value: 'copy' }, { label: '移動', kind: 'primary', value: 'move' }],
  })
  return answer && { target: target ?? { notebookId: null, name: input.value.trim() }, isMoving: answer === 'move' }
}
