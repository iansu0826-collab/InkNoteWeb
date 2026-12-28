/** 編輯畫面：工具列、選取的操作列、電路符號建議、頁面預覽、存檔狀態與匯出。內容與存檔都由 controller 負責。 */
import { cssColor } from '../../core/pens.js'
import { isStandalone } from '../../app/storage.js'
import { loadEngine } from '../../engine/ink.js'
import { hideToast, openDialog, openMenu, toast } from '../dialog.js'
import { paperOf } from '../../core/paper.js'
import { h } from '../library/dom.js'
import { askPaper } from './paper.js'
import { readOnlyReason } from '../library/model.js'
import { hexOf } from './color.js'
import { exportArchive, exportImage, exportPdf } from './exporting.js'
import { askCrop, pickFile, prepareImage } from './images.js'
import { importPdf } from './pdf.js'
import { askText } from './text.js'
import { measureText } from '../../engine/text.js'
import { decodeText, encodeText, layOutText, wrapped } from '../../edit/text.js'
import { askPart } from './parts.js'
import { highlighterColorFor, sampleColor } from './sample.js'
import { askName, confirm } from '../library/dialogs.js'
import { icon, linesThumbnail } from './icons.js'
import {
  degreesShown, PalmGuard, parseDegrees, SaveNotice, selectionBarPosition, selectionOverlay, shortcutOf,
  SLOW_SAVE_MILLIS, inputReport, suggestionsSide,
} from './logic.js'
import { mountOverview, styleItems } from './PageOverview.js'
import {
  colorSlotPanel, eraserPanel, highlighterPanel, openPanel, penPanel, PIXELS_PER_MM, stylePanel, toolbarSettings, widthSlotPanel,
} from './panels.js'
import {
  adjustSlot, eraserTool, formatMm, isEraser, loadPrefs, needsTwoRows, pressResult, savePrefs, slotsOf,
} from './prefs.js'

const BAR_MARGIN = 16
const HINT_MILLIS = 4000
/** 停筆超過這個時間，之前的筆畫就不屬於同一個電路符號。 */
const SYMBOL_PAUSE_MILLIS = 3000
const storage = () => window.localStorage

// 失敗時 controller 已經發出 failed。
const quiet = (promise) => promise?.catch?.(() => {})

/**
 * @param {object} options
 * @param options.controller 見 app/controller.js，已經打開。
 * @param {() => Promise<void>|void} options.onBack 存好才會真的離開。
 * @param [options.engine] 畫縮圖用，沒有時自己載入一份。
 * @returns {{viewHost: HTMLElement, destroy: () => void}}
 */
export function mountEditor(host, { controller, onBack, engine }) {
  let prefs = loadPrefs(storage)
  let panel = null
  let overview = null
  let isLeaving = false
  let hintPending = true
  let enginePromise = engine ?? null
  const saveNotice = new SaveNotice()
  const timers = new Map()
  const listeners = new AbortController()
  const { signal } = listeners

  /** 同一個名稱只有一個計時器。 */
  function later(key, run, millis) {
    if (timers.has(key)) return
    timers.set(key, setTimeout(() => { timers.delete(key); run() }, millis))
  }
  const iconButton = (name, label, run) =>
    h('button', { type: 'button', class: 'icon-button', 'aria-label': label, title: label, on: { click: run } }, icon(name))
  const textButton = (label, run) => h('button', { type: 'button', class: 'button is-plain', text: label, on: { click: run } })
  const separator = () => h('span', { class: 'editor-separator', 'aria-hidden': 'true' })

  // ---- 工具列 ----

  const back = iconButton('back', '回到筆記清單', leave)
  const name = h('h1', { class: 'editor-name' })
  const tools = {
    pen: iconButton('pen', '筆', () => press('pen')),
    highlighter: iconButton('highlighter', '螢光筆', () => press('highlighter')),
    eraser: iconButton('eraser', '橡皮擦', () => press('eraser')),
    lasso: iconButton('lasso', '圈選', () => press('lasso')),
    part: iconButton('part', '插入電路符號', insertPart),
    shapes: iconButton('shape', '停頓變圖形', () => changeRecognition({ shapes: !prefs.shapes })),
    circuits: iconButton('circuit', '電路符號建議', () => changeRecognition({ circuits: !prefs.circuits })),
  }
  const highlighterMark = h('span', { class: 'tool-mark' })
  tools.highlighter.append(highlighterMark)
  const penMark = h('span', { class: 'tool-mark' })
  tools.pen.append(penMark)
  /** 常用色與常用粗細。格數改變時才重建，面板才不會失去它的按鈕。 */
  const colorSlots = h('div', { class: 'editor-slots', role: 'group', 'aria-label': '常用色' })
  const widthSlots = h('div', { class: 'editor-slots', role: 'group', 'aria-label': '常用粗細' })
  const undo = iconButton('undo', '復原', () => quiet(controller.undo()))
  const redo = iconButton('redo', '重做', () => quiet(controller.redo()))
  const pagesButton = iconButton('pages', '頁面預覽', openOverview)
  const plus = iconButton('plus', '插入', openInsert)
  const styleButton = iconButton('style', '頁面底紋', chooseStyle)
  const more = iconButton('more', '更多', openMore)
  for (const button of [plus, styleButton, more]) button.setAttribute('aria-haspopup', 'menu')
  const bar = h('header', { class: 'editor-bar' },
    h('div', { class: 'editor-title' }, back, name),
    h('div', { class: 'editor-tools', role: 'toolbar', 'aria-label': '書寫工具' },
      tools.pen, tools.highlighter, tools.eraser, tools.lasso, tools.part, separator(), colorSlots, separator(),
      undo, redo, separator(), tools.shapes, tools.circuits, separator(), widthSlots),
    h('div', { class: 'editor-actions' }, plus, pagesButton, styleButton, more))

  // ---- 畫布上面的東西 ----

  const viewHost = h('div', { class: 'editor-view' })
  // 寫字時手掌正好靠在這裡，所以不接收任何觸碰，筆可以直接寫在上面。
  const watermark = h('div', { class: 'editor-watermark', 'aria-hidden': 'true' })
  const readOnlyNotice = h('div', { class: 'editor-notice', role: 'note' })
  const slowNotice = h('div', { class: 'editor-saving', role: 'status' })
  const errorText = h('p')
  const errorNotice = h('div', { class: 'editor-notice is-error', role: 'alert' }, errorText,
    textButton('再試一次', () => quiet(controller.flush())))
  const suggestionList = h('div', { class: 'floating-items' })
  const suggestionBar = h('div', { class: 'floating-bar editor-suggestions', role: 'toolbar', 'aria-label': '換成電路符號' },
    suggestionList, textButton('保持原樣', () => controller.dismissSuggestions()))
  const pasteInBar = textButton('貼上', () => quiet(controller.paste()))
  const styleOfSelection = textButton('樣式', openStylePanel)
  const angleButton = textButton('', askAngle)
  const toFront = textButton('移到最前', () => quiet(controller.bringToFront()))
  const toBack = textButton('移到最後', () => quiet(controller.sendToBack()))
  // 不能貼上時也保留位置，否則按下複製後按鈕會移動，連按兩下可能變成剪下。
  const strokeButtons = [
    textButton('複製', () => quiet(controller.selectionCopy())), textButton('剪下', () => quiet(controller.selectionCut())), pasteInBar, styleOfSelection,
  ]
  const cropButton = textButton('裁切', cropImage)
  const editTextButton = textButton('編輯', editText)
  const imageButtons = [cropButton, editTextButton, textButton('再製', () => quiet(controller.duplicateObject())), toFront, toBack]
  const selectionBar = h('div', { class: 'floating-bar editor-selection', role: 'toolbar' },
    h('div', { class: 'floating-items' }, ...strokeButtons.slice(0, 3), ...imageButtons,
      textButton('刪除', () => quiet(controller.selectionDelete())), styleOfSelection, angleButton),
    textButton('取消', () => controller.clearSelection()))
  const pasteButton = h('button', { type: 'button', class: 'button editor-paste', text: '貼上', on: { click: () => quiet(controller.paste()) } })
  const hint = h('div', { class: 'editor-hint', role: 'status', text: '畫圈選取筆跡' })
  const stage = h('div', { class: 'editor-stage' }, viewHost, watermark, slowNotice, selectionBar, suggestionBar, pasteButton, hint,
    h('div', { class: 'editor-notices' }, readOnlyNotice, errorNotice))
  const main = h('div', { class: 'editor-main' }, bar, stage)
  const root = h('div', { class: 'editor' }, main)
  for (const node of [slowNotice, errorNotice, readOnlyNotice, selectionBar, suggestionBar, pasteButton, hint]) node.hidden = true

  // ---- 動作 ----

  const closePanel = () => panel?.close()

  /** 開著同一個按鈕的面板時，再按一次是關閉。 */
  function togglePanel(anchor, label, makeContent) {
    const isSame = panel?.anchor === anchor
    closePanel()
    if (!isSame) panel = openPanel(root, anchor, label, makeContent(), () => { panel = null })
  }

  function setPrefs(part) {
    prefs = { ...prefs, ...part }
    savePrefs(storage, prefs)
  }

  function press(button) {
    if (pressResult(button, controller.state.tool) === 'adjust') {
      if (button === 'highlighter') return togglePanel(tools.highlighter, '調整螢光筆', () => highlighterPanel(prefs.highlighter, changeHighlighter,
        () => pickColor((color) => changeHighlighter({ color: highlighterColorFor(color, prefs.highlighter.color) }))))
      if (button === 'eraser') return togglePanel(tools.eraser, '橡皮擦', () => eraserPanel(prefs, changeEraser))
      return togglePanel(tools.pen, '調整筆', () => penPanel(prefs.pen, changePen, () => pickColor((color) => changePen({ color }))))
    }
    closePanel()
    if (button === 'pen' || button === 'highlighter') {
      controller.setPenStyle(prefs[button])
      controller.setTool(button)
    } else {
      // 停頓後的選項與選取的按鈕在同一個位置。
      if (button === 'lasso') controller.dismissSuggestions()
      controller.setTool(button === 'eraser' ? eraserTool(prefs) : button)
    }
    return render()
  }

  /** 按下一格：第一下選用，已經在使用時第二下才調整。part 是這一格的內容，makePanel 收到調整後要呼叫的函式。 */
  function pressSlot(button, index, part, label, makePanel) {
    const { tool } = controller.state
    const { key, style } = slotsOf(prefs, tool)
    const [name] = Object.keys(part)
    if (tool === key && style[name] === part[name]) {
      return togglePanel(button, label, () => makePanel(style, key === 'highlighter', (change) => useStyle(adjustSlot(prefs, key, index, change), key)))
    }
    closePanel()
    controller.setTool(key)
    useStyle({ [key]: { ...style, ...part } }, key)
  }
  function useStyle(part, key) {
    setPrefs(part)
    controller.setPenStyle(prefs[key])
    render()
  }
  function pressColor(index) {
    const button = colorSlots.children[index]
    const color = slotsOf(prefs, controller.state.tool).colors[index]
    if (!button) return
    pressSlot(button, index, { color }, '調整常用色', (style, isHighlighter, change) => colorSlotPanel(style, isHighlighter, change,
      () => pickColor((picked) => change({ color: isHighlighter ? highlighterColorFor(picked, prefs.highlighter.color) : picked }))))
  }
  function pressWidth(index) {
    const widthMicrometers = slotsOf(prefs, controller.state.tool).widths[index]
    pressSlot(widthSlots.children[index], index, { widthMicrometers }, '調整常用粗細', widthSlotPanel)
  }

  /** 蓋一層接收下一次點擊，點到的顏色交給 onColor。按 Esc 或點工具列就取消。 */
  function pickColor(onColor) {
    closePanel()
    const finished = new AbortController()
    const cover = h('div', { class: 'color-dropper', role: 'status', 'aria-label': '點一下筆記上的顏色' }, h('p', { text: '點一下筆記上的顏色' }))
    const close = () => { finished.abort(); cover.remove() }
    cover.addEventListener('pointerdown', async (event) => {
      event.preventDefault()
      close()
      try {
        const pixels = await controller.pixelsAt(event.clientX, event.clientY)
        if (pixels) onColor(sampleColor(pixels.data, pixels.size))
      } catch (error) {
        console.error(error)
        toast('讀不到這裡的顏色')
      }
    })
    const options = { signal: finished.signal, capture: true }
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }, options)
    bar.addEventListener('pointerdown', close, options)
    signal.addEventListener('abort', close, { signal: finished.signal })
    stage.append(cover)
  }

  const changePen = (part) => useStyle({ pen: { ...prefs.pen, ...part } }, 'pen')
  const changeHighlighter = (part) => useStyle({ highlighter: { ...prefs.highlighter, ...part } }, 'highlighter')

  function changeEraser(part) {
    setPrefs(part)
    controller.setEraserSize(prefs.eraserMm)
    if (part.eraserMode) controller.setTool(eraserTool(prefs))
  }

  async function leave() {
    if (isLeaving) return
    closePanel()
    isLeaving = back.disabled = true
    try {
      await onBack()
    } finally {
      isLeaving = back.disabled = false
    }
  }

  async function chooseStyle() {
    closePanel()
    const { pages, currentPageId } = controller.state
    const style = await openMenu(styleButton, styleItems(pages.find((page) => page.id === currentPageId)?.style ?? null))
    if (style) quiet(controller.setPageStyle([currentPageId], style))
  }

  async function openInsert() {
    closePanel()
    const run = await openMenu(plus, [
      { label: '圖片…', value: insertImage },
      { label: 'PDF…', value: () => importPdf(root, controller, quiet) },
      { label: '文字…', value: insertText },
    ])
    run?.()
  }

  function changeToolbar() {
    openDialog({
      title: '工具列設定',
      body: toolbarSettings(prefs, (part) => { setPrefs(part); render() }),
      actions: [{ label: '完成', kind: 'primary' }],
    })
  }

  async function openMore() {
    closePanel()
    const { readOnly, zoom, currentPageId } = controller.state
    const isActual = Math.abs(zoom - 1) < 0.005
    // 縮放由畫布負責，controller 有提供時才列出。
    const zoomItems = controller.setActualSize && controller.fitWidth
      ? [{ label: isActual ? '符合頁寬' : '縮放到 100%', value: () => (isActual ? controller.fitWidth() : controller.setActualSize()) }]
      : []
    const run = await openMenu(more, [
      { label: '在後面新增一頁', disabled: readOnly, value: () => quiet(controller.addPage(currentPageId)) },
      { label: '紙張大小…', disabled: readOnly, value: changePaper },
      { label: '頁面範本…', disabled: readOnly, value: chooseTemplate },
      ...zoomItems,
      { label: '工具列設定…', value: changeToolbar },
      null,
      { label: '匯出 PDF', value: () => exportPdf(controller) },
      { label: '這一頁匯出 PNG', value: () => exportImage(controller, 'image/png') },
      { label: '這一頁匯出 JPG', value: () => exportImage(controller, 'image/jpeg') },
      { label: '匯出筆記檔（.inknote）', value: () => exportArchive(controller) },
      null,
      { label: '書寫診斷', value: showInputReport },
    ])
    run?.()
  }

  async function insertImage() {
    const file = await pickFile(root, 'image/*')
    let image
    try {
      image = await prepareImage(file)
    } catch (error) {
      console.error(error)
      toast('這張圖片讀不出來，沒有插入')
      return
    }
    quiet(controller.insertImage(image))
  }

  /** 重新換行。width 是文字框的寬，頁面單位。 */
  const placed = (content, width) => {
    const next = wrapped(content, width, measureText)
    return { text: encodeText(next), width, height: layOutText(next, measureText).height }
  }

  async function insertText() {
    const answer = await askText()
    if (!answer?.content.text.trim()) return
    quiet(controller.insertText((paper) => {
      // 字很少時文字框跟著變窄，多留一點才不會因為誤差又換行。
      const most = Math.round(paper.width * 0.6)
      const widest = Math.ceil(layOutText(wrapped(answer.content, most, measureText), measureText).width) + 2
      return placed(answer.content, Math.max(50, Math.min(most, widest)))
    }))
  }

  async function chooseTemplate() {
    try {
      const templates = await controller.templates()
      const answer = await openDialog({
        title: '頁面範本',
        body: (close) => h('div', { class: 'text-dialog' },
          templates.length === 0 && h('p', { text: '還沒有範本。可以把目前這一頁的底紋、紙張、筆跡、圖片與文字存成範本。' }),
          ...templates.map((it) => h('div', { class: 'template-row' },
            h('button', { type: 'button', class: 'button', text: it.name, 'aria-label': `用「${it.name}」新增一頁`, on: { click: () => close({ insert: it }) } }),
            h('button', { type: 'button', class: 'button is-plain', text: '刪除', 'aria-label': `刪除範本「${it.name}」`, on: { click: () => close({ remove: it }) } })))),
        actions: [{ label: '取消' }, { label: '把這一頁存成範本', kind: 'primary', value: { save: true } }],
      })
      if (answer?.insert) await quiet(controller.insertTemplate(answer.insert))
      else if (answer?.remove) {
        const isSure = await confirm({ title: `刪除範本「${answer.remove.name}」？`, text: '已經用它新增的頁面不會改變。無法復原。', action: '刪除' })
        if (isSure) await controller.deleteTemplate(answer.remove.id)
        await chooseTemplate()
      } else if (answer?.save) {
        const pageId = controller.state.currentPageId
        const name = await askName({ title: '存成範本', initial: '我的範本', action: '儲存' })
        if (!name) return
        await controller.makeTemplate(pageId, name)
        toast('已存成範本')
      }
    } catch (error) {
      console.error(error)
      toast('範本沒有完成，筆記不受影響')
    }
  }

  async function insertPart() {
    closePanel()
    const lines = await askPart()
    if (!lines) return
    // 用一般的筆的粗細與顏色，不用螢光筆的。
    controller.setPenStyle(prefs.pen)
    quiet(controller.insertPart(lines))
  }

  async function editText() {
    const object = controller.selectedText
    if (!object) return
    const content = decodeText(object.text)
    const answer = await askText({ content, width: object.width })
    if (!answer) return
    if (!answer.content.text.trim()) quiet(controller.changeText(null))
    // 沒有修改時不重新換行。
    else if (answer.content !== content || answer.width !== object.width) quiet(controller.changeText(placed(answer.content, answer.width)))
  }

  async function cropImage() {
    try {
      const selected = controller.selectedImage
      const crop = selected && await askCrop(selected, (id) => controller.fileOf(id))
      if (crop) quiet(controller.cropObject(crop))
    } catch (error) {
      console.error(error)
      toast('這張圖片讀不出來，不能裁切')
    }
  }

  async function changePaper() {
    const page = controller.state.pages.find((it) => it.id === controller.state.currentPageId)
    const chosen = page && await askPaper([paperOf(page)])
    if (chosen) quiet(controller.setPagePaper([page.id], chosen.paper, chosen.fit))
  }

  async function showInputReport() {
    const source = `版本 ${document.documentElement.dataset.version}　${isStandalone() ? '從主畫面打開' : '從瀏覽器打開'}`
    const report = inputReport(controller.inputStats(), `${source}\n${navigator.userAgent}　${screen.width}×${screen.height}　${devicePixelRatio}x`)
    const answer = await openDialog({
      title: '書寫診斷',
      body: h('div', {},
        h('p', { text: '最近幾筆的輸入情況，只有數字，不含筆記內容。' }),
        h('pre', { class: 'input-report', tabindex: 0, text: report })),
      actions: [{ label: '關閉' }, { label: '複製', kind: 'primary', value: 'copy' }],
    })
    if (answer !== 'copy') return
    await navigator.clipboard.writeText(report).then(() => toast('已複製'), () => toast('無法複製，請改用螢幕截圖'))
  }

  function changeRecognition(part) {
    setPrefs(part)
    controller.setRecognition(part)
    render()
  }

  function openStylePanel() {
    const { selection } = controller.state
    if (!selection) return
    togglePanel(styleOfSelection, '選取的筆跡的樣式', () =>
      stylePanel(selection.style, selection.isHighlighter ? [prefs.highlighter.color] : slotsOf(prefs, 'pen').colors,
        (part) => quiet(controller.selectionRestyle(part)), selection.isHighlighter))
  }

  async function askAngle() {
    const { selection } = controller.state
    if (!selection) return
    closePanel()
    const input = h('input', {
      type: 'text', inputmode: 'numeric', maxlength: 5, autocomplete: 'off', autofocus: true, value: degreesShown(selection.angle),
    })
    input.addEventListener('input', () => input.setCustomValidity(parseDegrees(input.value) === null ? '請輸入整數' : ''))
    const answer = openDialog({
      title: '旋轉角度',
      body: h('label', { class: 'field' }, h('span', { text: '度。水平是 0 度，順時針增加。' }), input),
      actions: [{ label: '取消' }, { label: '完成', kind: 'primary', value: true }],
    })
    // 先全部選取，直接打字就能取代。
    input.select()
    if (await answer) quiet(controller.selectionRotateTo((parseDegrees(input.value) * Math.PI) / 180))
  }

  // ---- 頁面預覽 ----

  function openOverview() {
    if (overview) return
    closePanel()
    controller.dismissSuggestions()
    controller.clearSelection()
    enginePromise ??= loadEngine()
    // 預覽蓋在上面時，螢幕閱讀器與鍵盤不可碰到下面的按鈕。
    main.inert = true
    overview = mountOverview(root, {
      controller,
      engine: enginePromise,
      onClose(pageId) {
        overview.destroy()
        overview = null
        main.inert = false
        if (pageId !== null) controller.goToPage(pageId)
        pagesButton.focus({ preventScroll: true })
        render()
      },
    })
  }

  // ---- 更新畫面 ----

  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text }
  const setPressed = (node, isPressed) => node.setAttribute('aria-pressed', String(isPressed))
  let shownSuggestions = null
  let strokeTop = null // 最近連續寫的幾筆離畫布上緣多遠
  let lastPenAt = -Infinity

  function render() {
    const { state } = controller
    const { notebook, pages, currentPageId, zoom, tool, canUndo, canRedo, readOnly } = state
    setText(name, notebook?.name ?? '')
    setPressed(tools.pen, tool === 'pen')
    setPressed(tools.highlighter, tool === 'highlighter')
    setPressed(tools.eraser, isEraser(tool))
    setPressed(tools.lasso, tool === 'lasso')
    setPressed(tools.shapes, prefs.shapes)
    setPressed(tools.circuits, prefs.circuits)
    penMark.dataset.line = prefs.pen.line
    highlighterMark.style.background = cssColor(prefs.highlighter.color | (0xff << 24))
    renderSlots(tool)
    bar.classList.toggle('is-two-rows', needsTwoRows(root.clientWidth, prefs))
    for (const button of [...Object.values(tools), ...colorSlots.children, ...widthSlots.children, plus, styleButton]) button.disabled = readOnly
    undo.disabled = readOnly || !canUndo
    redo.disabled = readOnly || !canRedo
    const page = pages.findIndex((candidate) => candidate.id === currentPageId) + 1
    setText(watermark, pages.length > 0 ? `${Math.round(zoom * 100)}%　${page} / ${pages.length}` : '')
    readOnlyNotice.hidden = !readOnly
    setText(readOnlyNotice, notebook?.readOnly
      ? `只能查看。${readOnlyReason(notebook)}要修改請在平板上打開。`
      : '目前只能查看，不能修改。')
    renderSave(state)
    renderSuggestions(state)
    renderSelection(state)
    overview?.update()
  }

  function renderSlots(tool) {
    const { key, style, colors, widths } = slotsOf(prefs, tool)
    const fill = (box, values, run) => {
      if (box.children.length === values.length) return
      closePanel()
      box.replaceChildren(...values.map((_, index) =>
        h('button', { type: 'button', class: 'icon-button editor-slot', on: { click: () => run(index) } }, h('span'))))
    }
    const name = key === 'highlighter' ? '螢光筆' : ''
    fill(colorSlots, colors, pressColor)
    colors.forEach((color, index) => {
      const button = colorSlots.children[index]
      setPressed(button, tool === key && color === style.color)
      button.setAttribute('aria-label', `${name}常用色 ${index + 1}，${hexOf(color)}`)
      button.firstChild.className = 'color-dot'
      button.firstChild.style.background = cssColor(color | (0xff << 24))
    })
    fill(widthSlots, widths, pressWidth)
    widths.forEach((width, index) => {
      const button = widthSlots.children[index]
      const mm = width / 1000
      setPressed(button, tool === key && width === style.widthMicrometers)
      button.setAttribute('aria-label', `${name}粗細 ${formatMm(mm)} 毫米`)
      const line = button.firstChild
      line.className = `width-line${key === 'highlighter' ? ' is-marker' : ''}`
      // 筆接近實際粗細；螢光筆比工具列還高，按比例縮小。
      line.style.height = `${Math.max(1.5, mm * (key === 'highlighter' ? 1.8 : PIXELS_PER_MM))}px`
      line.style.background = key === 'highlighter' ? cssColor(style.color | (0xff << 24)) : ''
    })
  }

  function renderSave({ saveState, saveError }) {
    const kind = saveNotice.update(saveState, performance.now())
    slowNotice.hidden = kind !== 'slow'
    setText(slowNotice, kind === 'slow' ? '正在存檔…' : '')
    errorNotice.hidden = kind !== 'error'
    if (kind !== 'error') setText(errorText, '')
    // 自動重試途中沒有原因，保留上一次的。
    else if (saveError || !errorText.textContent) {
      // 這幾種再試也不會成功，不可讓使用者一直等。
      const isStuck = ['outdated', 'taken', 'missing', 'readonly', 'invalid'].includes(saveError?.code)
      setText(errorText, `筆記還沒存好，請不要關閉或離開。${isStuck ? '' : '系統會自動再試。'}${saveError?.message ?? ''}`)
    }
    if (kind === 'none' && saveState !== 'saved') later('save', () => renderSave(controller.state), SLOW_SAVE_MILLIS)
  }

  function renderSuggestions({ suggestions, readOnly }) {
    suggestionBar.hidden = readOnly || suggestions.length === 0
    if (suggestions === shownSuggestions) return
    shownSuggestions = suggestions
    suggestionList.replaceChildren(...suggestions.map(({ name: label, lines }, index) =>
      h('button', { type: 'button', class: 'suggestion', on: { click: () => quiet(controller.acceptSuggestion(index)) } },
        linesThumbnail(lines, 64, 36), h('span', { text: label }))))
    if (suggestionBar.hidden) return
    suggestionList.scrollLeft = 0
    // 平常在上方，手才不會擋住。剛畫好的符號就在那裡時，改放在下方。
    suggestionBar.dataset.side = suggestionsSide(strokeTop, suggestionBar.offsetHeight + 2 * BAR_MARGIN)
  }

  function renderSelection({ tool, selection, canPaste, readOnly }) {
    const shown = readOnly ? 'none' : selectionOverlay({
      tool, count: selection?.objectId ? 1 : selection?.ids.length ?? 0, hasRect: Boolean(selection?.rect), canPaste, hintPending,
    })
    if (shown !== 'menu' && panel?.anchor === styleOfSelection) closePanel()
    selectionBar.hidden = shown !== 'menu'
    pasteButton.hidden = shown !== 'paste'
    hint.hidden = shown !== 'hint'
    if (shown === 'hint') later('hint', () => { hintPending = false; render() }, HINT_MILLIS)
    if (shown !== 'menu') return
    const isImage = Boolean(selection.objectId)
    for (const button of strokeButtons) button.hidden = isImage
    for (const button of imageButtons) button.hidden = !isImage
    if (isImage) (selection.kind === 'text' ? cropButton : editTextButton).hidden = true
    selectionBar.setAttribute('aria-label', selection.kind === 'text' ? '選取的文字框' : isImage ? '選取的圖片' : '選取的筆跡')
    toFront.disabled = !selection.canBringToFront
    toBack.disabled = !selection.canSendToBack
    pasteInBar.disabled = !canPaste
    const degrees = degreesShown(selection.angle)
    setText(angleButton, `${degrees}°`)
    angleButton.setAttribute('aria-label', `旋轉角度，目前 ${degrees} 度`)
    const { x, y } = selectionBarPosition(
      selection.rect,
      { width: selectionBar.offsetWidth, height: selectionBar.offsetHeight },
      { width: stage.clientWidth, height: stage.clientHeight },
      BAR_MARGIN,
    )
    selectionBar.style.transform = `translate(${x}px, ${y}px)`
  }

  // 捲動時狀態變得很頻繁，一格畫面只更新一次。
  let frame = 0
  const scheduleRender = () => {
    frame ||= requestAnimationFrame(() => { frame = 0; render() })
  }
  controller.addEventListener('change', scheduleRender, { signal })
  controller.addEventListener('failed', ({ error }) => toast(error?.isNotice ? error.message : '剛才的操作沒有完成，請再試一次'), { signal })

  // ---- 書寫中忽略手掌 ----

  const guard = new PalmGuard()
  let ignoresClick = false
  // 電腦檢查時可以用滑鼠寫字，與 view/NotebookView.js 相同。
  const allowsMouse = new URLSearchParams(location.search).has('mouse')
  const isPen = ({ pointerType }) => pointerType === 'pen' || (allowsMouse && pointerType === 'mouse')
  const passive = { capture: true, passive: true, signal }
  const topOf = (event) => event.clientY - stage.getBoundingClientRect().top

  root.addEventListener('pointerdown', (event) => {
    const now = performance.now()
    ignoresClick = false
    if (viewHost.contains(event.target)) {
      if (!isPen(event)) return
      guard.penDown(now)
      if (now - lastPenAt > SYMBOL_PAUSE_MILLIS) strokeTop = null
      lastPenAt = now
      strokeTop = Math.min(strokeTop ?? Infinity, topOf(event))
      // 點其他地方繼續寫，選項就消失。
      controller.dismissSuggestions()
      if (controller.state.tool === 'lasso' && hintPending) {
        hintPending = false
        scheduleRender()
      }
    } else if (event.pointerType === 'touch') {
      ignoresClick = !guard.touchDown(event.pointerId, now)
    }
  }, passive)
  root.addEventListener('pointermove', (event) => {
    if (!isPen(event) || event.buttons === 0 || !viewHost.contains(event.target)) return
    lastPenAt = performance.now()
    guard.penMove(lastPenAt)
    strokeTop = Math.min(strokeTop ?? Infinity, topOf(event))
  }, passive)
  // 筆可能在畫面外提起。
  const onUp = (event) => {
    if (isPen(event)) guard.penUp(performance.now())
    else if (event.pointerType === 'touch' && !viewHost.contains(event.target)) {
      ignoresClick = !guard.touchUp(event.pointerId, performance.now())
    }
  }
  document.addEventListener('pointerup', onUp, passive)
  document.addEventListener('pointercancel', onUp, passive)
  // 拉桿等元件不等 click 就會改變，所以從一開始就擋住。
  root.addEventListener('touchstart', (event) => {
    if (viewHost.contains(event.target) || !guard.isWriting(performance.now())) return
    if ([...event.changedTouches].some((touch) => touch.touchType === 'stylus')) return
    event.preventDefault()
    event.stopPropagation()
  }, { capture: true, passive: false, signal })
  root.addEventListener('click', (event) => {
    // 鍵盤與螢幕閱讀器的點擊沒有次數。
    if (!ignoresClick || event.detail === 0) return
    event.preventDefault()
    event.stopPropagation()
  }, { capture: true, signal })

  // ---- 鍵盤 ----

  const editing = {
    undo: () => controller.undo(),
    redo: () => controller.redo(),
    copy: () => controller.selectionCopy(),
    cut: () => controller.selectionCut(),
    paste: () => controller.paste(),
    delete: () => controller.selectionDelete(),
  }
  document.addEventListener('keydown', (event) => {
    // 對話框與選單自己處理按鍵。
    if (event.defaultPrevented || document.querySelector('dialog[open]')) return
    const action = shortcutOf(event)
    if (!action) return
    if (action === 'escape') {
      if (overview) overview.escape()
      else if (panel) closePanel()
      else controller.clearSelection()
      return
    }
    const { selection, canPaste, readOnly } = controller.state
    if (readOnly || (overview && action !== 'undo' && action !== 'redo')) return
    if (['copy', 'cut', 'delete'].includes(action) && !selection) return
    if (action === 'paste' && !canPaste) return
    event.preventDefault()
    if (editing[action]) quiet(editing[action]())
    else if (!event.repeat) (action.startsWith('pen-') ? pressColor(Number(action.slice(4))) : press(action))
  }, { signal })

  // ---- 開始 ----

  controller.setPenStyle(prefs.pen)
  controller.setEraserSize(prefs.eraserMm)
  controller.setRecognition({ shapes: prefs.shapes, circuits: prefs.circuits })
  // 一律從筆開始，避免一打開就誤擦。
  controller.setTool('pen')
  window.addEventListener('resize', scheduleRender, { signal })
  host.append(root)
  render()

  return {
    viewHost,
    destroy() {
      closePanel()
      overview?.destroy()
      overview = null
      listeners.abort()
      timers.forEach(clearTimeout)
      cancelAnimationFrame(frame)
      hideToast()
      root.remove()
    },
  }
}
