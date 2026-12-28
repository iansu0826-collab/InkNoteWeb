/** 建立元素的小工具與圖示。有對應的都與三星版的 drawable 相同。 */

/**
 * @param {string} tag
 * @param {object} [props] class、text、on（事件）、style（自訂屬性）與其他屬性；false 與 null 略過。
 * @param {...(Node|string|null|false)} children
 */
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (value == null || value === false) continue
    if (name === 'class') node.className = value
    else if (name === 'text') node.textContent = value
    else if (name === 'on') for (const [type, run] of Object.entries(value)) node.addEventListener(type, run)
    else if (name === 'style') for (const [key, css] of Object.entries(value)) node.style.setProperty(key, css)
    else node.setAttribute(name, value === true ? '' : value)
  }
  node.append(...children.filter((child) => child != null && child !== false))
  return node
}

const FOLDER = 'M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'
const ICONS = {
  menu: 'M4 6h16M4 12h16M4 18h16',
  notes: 'M6 3h11a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6zM6 3v18M3.5 8H8M3.5 12H8M3.5 16H8',
  trash: 'M4 6h16M9 6V4h6v2M6 6l1 14h10l1-14M10 10v6M14 10v6',
  folder: FOLDER,
  collapsed: 'm9.5 6 6 6-6 6',
  expanded: 'm6 9.5 6 6 6-6',
  more: 'M12 5.5v.01M12 12v.01M12 18.5v.01',
  search: 'M10.5 4.5a6 6 0 1 0 .01 0zM15 15l5 5',
  back: 'M15 5l-7 7 7 7',
  pen: 'M4 20l1-5L16 4l4 4L9 19zM14 6l4 4',
  export: 'M12 15V4M8 7.5 12 3.5l4 4M6.5 11H6a1.5 1.5 0 0 0-1.5 1.5v6A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5v-6A1.5 1.5 0 0 0 18 11h-.5',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  close: 'm6 6 12 12M18 6 6 18',
  up: 'M12 15V4M8 8l4-4 4 4M5 14v5h14v-5',
  down: 'M12 4v11M8 11l4 4 4-4M5 14v5h14v-5',
  share: 'M12 14.5V3M8.5 6.5 12 3l3.5 3.5M8 10H5.5v11h13V10H16',
  addHome: 'M6.5 3.5h11a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3v-11a3 3 0 0 1 3-3ZM12 8v8M8 12h8',
  toggle: 'M8 7h8a5 5 0 0 1 0 10H8A5 5 0 0 1 8 7ZM16 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z',
  app: 'M6.5 3.5h11a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3v-11a3 3 0 0 1 3-3ZM8 16l.7-3L15 6.7 17.3 9 11 15.3Z',
  shield: 'M12 3.5 5 6v5.5c0 4.3 2.9 7.4 7 9 4.1-1.6 7-4.7 7-9V6Z',
  notice: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM12 8v5M12 16.2v.01',
}

/** 只是裝飾，意思要另外用文字說明。 */
export function icon(name, className = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const attributes = {
    class: `icon ${className}`.trim(),
    viewBox: '0 0 24 24',
    fill: name === 'folder' && className.includes('is-filled') ? 'currentColor' : 'none',
    stroke: 'currentColor',
    'stroke-width': name === 'more' ? 3 : 1.8,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  }
  for (const [key, value] of Object.entries(attributes)) svg.setAttribute(key, value)
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', ICONS[name])
  svg.append(path)
  return svg
}

const HOLD_MILLIS = 500
const HOLD_TOLERANCE = 10

/** 長按或按右鍵。只是捷徑，同樣的功能一定要另外有看得見的按鈕。 */
export function onLongPress(node, run) {
  let timer = 0
  let start = null
  let ignoresClick = false
  const stop = () => clearTimeout(timer)
  node.addEventListener('pointerdown', (event) => {
    ignoresClick = false
    stop()
    if (event.pointerType === 'mouse' || !event.isPrimary) return
    start = event
    timer = setTimeout(() => {
      ignoresClick = true
      run()
    }, HOLD_MILLIS)
  })
  node.addEventListener('pointermove', (event) => {
    if (start && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > HOLD_TOLERANCE) stop()
  })
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) node.addEventListener(type, stop)
  node.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    stop()
    if (!ignoresClick) run()
  })
  // 長按後放手不可再打開。
  node.addEventListener(
    'click',
    (event) => {
      if (!ignoresClick) return
      ignoresClick = false
      event.preventDefault()
      event.stopImmediatePropagation()
    },
    true,
  )
}
