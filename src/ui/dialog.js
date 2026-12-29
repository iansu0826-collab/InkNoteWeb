/** 共用的對話框、選單與短暫提示。文字一律用 textContent。樣式在 base.css。 */

const element = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

/** 螢幕鍵盤不會縮小版面，要自己讓出被蓋住的高度。 */
function followKeyboard(node) {
  const viewport = window.visualViewport
  if (!viewport) return () => {}
  const update = () => {
    const covered = Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop))
    node.style.setProperty('--keyboard', `${viewport.scale > 1.01 ? 0 : covered}px`)
  }
  update()
  viewport.addEventListener('resize', update)
  viewport.addEventListener('scroll', update)
  return () => {
    viewport.removeEventListener('resize', update)
    viewport.removeEventListener('scroll', update)
  }
}

/** 顯示 node，點外面或按 Esc 以 null 結束。回傳的 close 只有第一次有效。 */
function showModal(node, { resolve, dismissible, signal, onClose }) {
  let isOpen = true
  const close = (value) => {
    if (!isOpen) return
    isOpen = false
    signal?.removeEventListener('abort', dismiss)
    onClose?.()
    if (node.open) node.close()
    node.remove()
    resolve(value ?? null)
  }
  const dismiss = () => close(null)
  node.addEventListener('cancel', (event) => {
    // 裡面的檔案欄位也會送出 cancel。
    if (event.target !== node) return
    event.preventDefault()
    if (dismissible) dismiss()
  })
  // 連按兩次 Esc 時瀏覽器會略過 cancel，直接關閉。
  node.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    event.stopPropagation()
    if (dismissible) dismiss()
  })
  node.addEventListener('close', dismiss)
  // 按下與放開都在外面才算，選字拖出去或長按打開選單後放手都不會關掉。
  let pressedOutside = false
  node.addEventListener('pointerdown', (event) => {
    pressedOutside = event.target === node && isOutside(node, event)
  })
  node.addEventListener('click', (event) => {
    if (dismissible && pressedOutside && event.target === node && isOutside(node, event)) dismiss()
  })
  document.body.append(node)
  node.showModal()
  if (signal?.aborted) dismiss()
  else signal?.addEventListener('abort', dismiss)
  return close
}

function isOutside(node, { clientX, clientY }) {
  const box = node.getBoundingClientRect()
  return clientX < box.left || clientX > box.right || clientY < box.top || clientY > box.bottom
}

let lastId = 0

/**
 * 對話框，窄畫面是底部面板。取消、點外面、按 Esc 或 signal 中止時得到 null。
 *
 * 呼叫後畫面立刻顯示，所以可以接著選取 body 裡的文字。body 裡有欄位不合格（例如 required）時，
 * primary 與 danger 按鈕不能按；按 Enter 等於按第一個 primary，沒有時不送出。
 *
 * @param {object} options
 * @param {string} options.title
 * @param {Node | ((close: (value: any) => void) => Node)} [options.body] 點一下就結束的內容用函式。
 * @param {{label: string, kind?: 'primary'|'danger'|'plain', value?: any}[]} [options.actions]
 * @param {boolean} [options.dismissible] false 時只能按按鈕，或由 signal 關閉，用在顯示進度。
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<any>}
 */
export function openDialog({ title, body, actions = [], dismissible = true, signal }) {
  return new Promise((resolve) => {
    const node = element('dialog', 'dialog')
    const form = element('form')
    form.noValidate = true
    const heading = element('h2', 'dialog-title', title)
    heading.id = `dialog-title-${++lastId}`
    node.setAttribute('aria-labelledby', heading.id)
    form.append(heading)

    let close = () => {}
    const content = typeof body === 'function' ? body((value) => close(value)) : body
    if (content) {
      const area = element('div', 'dialog-body')
      area.append(content)
      form.append(area)
    }

    const guarded = []
    let submit = null
    if (actions.length) {
      const row = element('div', 'dialog-actions')
      for (const { label, kind = 'plain', value } of actions) {
        const button = element('button', `button is-${kind}`, label)
        button.type = 'button'
        button.addEventListener('click', () => close(value))
        if (kind !== 'plain') guarded.push(button)
        if (kind === 'primary') submit ??= button
        row.append(button)
      }
      form.append(row)
    }
    const validate = () => {
      const isValid = form.checkValidity()
      for (const button of guarded) button.disabled = !isValid
    }
    form.addEventListener('input', validate)
    form.addEventListener('change', validate)
    // 送出按鈕藏起來，Enter 才會觸發 submit；注音選字的 Enter 不會。
    const hidden = element('button')
    hidden.type = 'submit'
    hidden.hidden = true
    form.append(hidden)
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      if (submit && !submit.disabled) submit.click()
    })
    node.append(form)
    validate()

    const unfollow = followKeyboard(node)
    close = showModal(node, { resolve, dismissible, signal, onClose: unfollow })
    // 有危險的按鈕時，不可預設停在上面。
    const first =
      form.querySelector('[autofocus]') ?? form.querySelector('.dialog-actions .is-plain') ?? form.querySelector('.dialog-actions .is-primary')
    first?.focus({ preventScroll: true })
  })
}

/**
 * 從 anchor 旁邊打開的選單。沒有選擇時得到 null。
 *
 * @param {Element} anchor
 * @param {({label: string, note?: string（第二行的小字）, value: any, kind?: 'danger', checked?: boolean, role?: 'menuitemcheckbox', disabled?: boolean} | null)[]} items
 *   null 是分隔線；有 checked 的是單選項目，role 是 menuitemcheckbox 時是開關。
 * @returns {Promise<any>}
 */
export function openMenu(anchor, items, { signal } = {}) {
  return new Promise((resolve) => {
    const node = element('dialog', 'menu')
    const list = element('div')
    list.setAttribute('role', 'menu')
    list.setAttribute('aria-label', anchor.getAttribute('aria-label') ?? '選單')
    let close = () => {}
    const buttons = []
    const hasMarks = items.some((item) => item?.checked !== undefined)
    for (const item of items) {
      if (!item) {
        const line = element('div', 'menu-separator')
        line.setAttribute('role', 'separator')
        list.append(line)
        continue
      }
      const button = element('button', `menu-item${item.kind === 'danger' ? ' is-danger' : ''}`)
      button.type = 'button'
      button.tabIndex = -1
      button.disabled = item.disabled === true
      if (item.checked === undefined) button.setAttribute('role', 'menuitem')
      else {
        button.setAttribute('role', item.role ?? 'menuitemradio')
        button.setAttribute('aria-checked', String(item.checked))
      }
      if (hasMarks) {
        const mark = element('span', 'menu-mark', item.checked ? '✓' : '')
        mark.setAttribute('aria-hidden', 'true')
        button.append(mark)
      }
      const label = element('span', '', item.label)
      if (item.note) label.append(element('small', 'menu-note', item.note))
      button.append(label)
      button.addEventListener('click', () => close(item.value))
      list.append(button)
      if (!button.disabled) buttons.push(button)
    }
    node.append(list)
    // 編輯畫面的上排固定是淺色，打開的選單與它相同。
    node.style.colorScheme = getComputedStyle(anchor).colorScheme

    node.addEventListener('keydown', (event) => {
      const index = buttons.indexOf(document.activeElement)
      const last = buttons.length - 1
      const next = {
        ArrowDown: index >= last ? 0 : index + 1,
        ArrowUp: index <= 0 ? last : index - 1,
        Home: 0,
        End: last,
      }[event.key]
      if (event.key === 'Tab') {
        event.preventDefault()
        close(null)
      } else if (next !== undefined) {
        event.preventDefault()
        buttons[next]?.focus()
      }
    })

    // 轉向或調整分割畫面後位置就不對了。
    const onResize = () => close(null)
    const box = anchor.getBoundingClientRect()
    anchor.setAttribute('aria-expanded', 'true')
    close = showModal(node, {
      resolve: (value) => {
        // Safari 點按鈕時不會給它焦點，所以要自己還回去。
        anchor.focus({ preventScroll: true })
        resolve(value)
      },
      dismissible: true,
      signal,
      onClose: () => {
        window.removeEventListener('resize', onResize)
        anchor.removeAttribute('aria-expanded')
      },
    })
    window.addEventListener('resize', onResize)
    placeMenu(node, box)
    ;(buttons.find((button) => button.getAttribute('aria-checked') === 'true') ?? buttons[0])?.focus()
  })
}

/** 放得下就在下方，否則放上方；兩邊都放不下時靠空間大的那邊並可捲動。 */
function placeMenu(node, anchor) {
  const margin = 8
  const style = getComputedStyle(document.documentElement)
  const inset = (side) => margin + (parseFloat(style.getPropertyValue(`--safe-${side}`)) || 0)
  const top = inset('top')
  const bottom = window.innerHeight - inset('bottom')
  const below = bottom - anchor.bottom
  const above = anchor.top - top
  const isBelow = node.offsetHeight <= below || below >= above
  const height = Math.min(node.offsetHeight, Math.max(120, isBelow ? below : above))
  node.style.maxHeight = `${height}px`
  const y = isBelow ? anchor.bottom : anchor.top - height
  node.style.top = `${Math.max(top, Math.min(y, bottom - height))}px`
  // 靠右的按鈕往左展開。
  const isRight = anchor.left + anchor.width / 2 > window.innerWidth / 2
  const x = isRight ? anchor.right - node.offsetWidth : anchor.left
  node.style.left = `${Math.max(margin, Math.min(x, window.innerWidth - node.offsetWidth - margin))}px`
}

let toastNode = null
let toastTimer = 0

/**
 * 短暫提示，新的會取代舊的。需要使用者處理的錯誤不要用這個，它會自己消失。
 *
 * @param {string} text
 * @param {{action?: string, onAction?: () => void}} [options] 例如「復原」。
 */
export function toast(text, { action, onAction } = {}) {
  hideToast()
  if (!toastNode) {
    toastNode = element('div', 'toast')
    toastNode.setAttribute('role', 'status')
    toastNode.popover = 'manual'
  }
  // 編輯畫面可能重建過 body。
  if (!toastNode.isConnected) document.body.append(toastNode)
  // 每次重新顯示才會排在對話框上面。
  toastNode.showPopover()
  toastNode.replaceChildren(element('span', '', text))
  if (action) {
    const button = element('button', 'button is-plain', action)
    button.type = 'button'
    button.addEventListener('click', () => {
      hideToast()
      onAction?.()
    })
    toastNode.append(button)
  }
  toastTimer = setTimeout(hideToast, action ? 8000 : 4000)
}

/** 離開畫面時呼叫，按鈕才不會對已經不在的畫面動作。 */
export function hideToast() {
  clearTimeout(toastTimer)
  if (toastNode?.isConnected && toastNode.matches(':popover-open')) toastNode.hidePopover()
  toastNode?.replaceChildren()
}
