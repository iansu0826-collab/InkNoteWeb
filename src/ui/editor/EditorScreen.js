/** 編輯畫面：工具列、選取的操作列、電路符號建議、頁面預覽、存檔狀態與匯出。內容與存檔都由 controller 負責。 */
import { cssColor } from '../../core/pens.js'
import { isStandalone } from '../../app/storage.js'
import { loadEngine } from '../../engine/ink.js'
import { hideToast, openDialog, openMenu, toast } from '../dialog.js'
import { coverIn, coverOut } from '../motion.js'
import { paperOf } from '../../core/paper.js'
import { h } from '../library/dom.js'
import { askPaper } from './paper.js'
import { readOnlyReason } from '../library/model.js'
import { hexOf } from './color.js'
import { exportNotebook } from '../export/flow.js'
import { askCrop, pickFile, prepareImage } from './images.js'
import { importPdf } from './pdf.js'
import { mountTyping } from './typing.js'
import { partPanel } from './parts.js'
import { mountDropper } from './dropper.js'
import { mountRing } from './ring.js'
import { highlighterColorFor } from './sample.js'
import { askName } from '../library/dialogs.js'
import { icon, linesThumbnail } from './icons.js'
import {
  angleLabelPosition, degreesShown, PalmGuard, parseDegrees, SaveNotice, selectionBarPosition, selectionOverlay, shortcutOf,
  SLOW_SAVE_MILLIS, inputReport, suggestionsSide,
} from './logic.js'
import { mountOverview, styleItems } from './PageOverview.js'
import { browseTemplates, saveTemplate } from './templates.js'
import {
  colorSlotPanel, eraserPanel, highlighterPanel, openPanel, penPanel, PIXELS_PER_MM, selectionColorPanel, selectionLinePanel, selectionWidthPanel,
  toolbarSettings, widthSlotPanel,
} from './panels.js'
import {
  addFavorite, adjustSlot, COMMON_WIDTHS_MM, eraserTool, favoriteState, formatMm, isEraser, loadPrefs, micrometers, onPaper, pressResult, savePrefs, slotsOf,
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
 * @returns {{node: HTMLElement, viewHost: HTMLElement, destroy: () => void}}
 */
export function mountEditor(host, { controller, onBack, engine }) {
  let prefs = loadPrefs(storage)
  let panel = null
  let overview = null
  /** 手指按住頁面打開的選單，見 ring.js。 */
  let ring = null
  /** 立刻收掉正在淡出的頁面預覽。 */
  let endLeaving = () => {}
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
  // 只有文字本身可以點，旁邊的空白不算，才不會誤觸。
  const name = h('button', { type: 'button', class: 'editor-name', title: '重新命名', on: { click: rename } })
  const tools = {
    text: iconButton('text', '文字', () => press('text')),
    pen: iconButton('pen', '筆', () => press('pen')),
    highlighter: iconButton('highlighter', '螢光筆', () => press('highlighter')),
    eraser: iconButton('eraser', '橡皮擦', () => press('eraser')),
    lasso: iconButton('lasso', '圈選', () => press('lasso')),
    part: iconButton('part', '插入電路符號', insertPart),
    shapes: iconButton('shape', '停頓變圖形', () => changeRecognition({ shapes: !prefs.shapes })),
    circuits: iconButton('circuit', '停頓時辨識電路符號', () => changeRecognition({ circuits: !prefs.circuits })),
  }
  const highlighterMark = h('span', { class: 'tool-mark' })
  tools.highlighter.append(highlighterMark)
  const penMark = h('span', { class: 'tool-mark' })
  tools.pen.append(penMark)
  /** 常用色與常用粗細。格數改變時才重建，面板才不會失去它的按鈕。 */
  const colorSlots = h('div', { class: 'editor-slots', role: 'group', 'aria-label': '顏色快捷位' })
  const widthSlots = h('div', { class: 'editor-slots', role: 'group', 'aria-label': '粗細快捷位' })
  const undo = iconButton('undo', '復原', () => quiet(controller.undo()))
  const redo = iconButton('redo', '重做', () => quiet(controller.redo()))
  const pagesButton = iconButton('pages', '頁面預覽', () => openOverview())
  const plus = iconButton('plus', '插入', openInsert)
  const styleButton = iconButton('style', '頁面樣式', chooseStyle)
  const more = iconButton('more', '更多', openMore)
  for (const button of [plus, styleButton, more]) button.setAttribute('aria-haspopup', 'menu')
  /** 上排是整本筆記與頁面的功能，下排是書寫的工具。 */
  const title = h('div', { class: 'editor-title' }, back, h('h1', { class: 'editor-heading' }, name), pagesButton, plus, styleButton, more)
  const toolRow = h('div', { class: 'editor-tools', role: 'toolbar', 'aria-label': '書寫工具' },
    tools.text, tools.pen, tools.highlighter, tools.eraser, tools.lasso, tools.part, separator(), colorSlots, separator(),
    undo, redo, separator(), tools.shapes, tools.circuits, separator(), widthSlots)
  const bar = h('header', { class: 'editor-bar' }, h('div', { class: 'editor-title-bar' }, title), toolRow)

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
  // 選取筆跡與選取圖片、文字框共用一排，各自只顯示用得到的。
  const pasteInBar = textButton('貼上', () => quiet(controller.paste()))
  const colorOfSelection = textButton('', () => chooseStyleOfSelection(colorOfSelection, ({ color }, isMarker, onPick) =>
    selectionColorPanel(color, [...new Set(isMarker ? [...prefs.highlighterColors, prefs.highlighter.color] : [...prefs.colors, prefs.pen.color])], (it) => onPick({ color: it }))))
  const swatchOfSelection = h('span', { class: 'color-dot' })
  colorOfSelection.append(swatchOfSelection, '顏色')
  const widthOfSelection = textButton('粗細', () => chooseStyleOfSelection(widthOfSelection, ({ widthMicrometers }, isMarker, onPick) =>
    selectionWidthPanel(widthMicrometers, isMarker ? prefs.highlighterWidths : COMMON_WIDTHS_MM.map(micrometers), (it) => onPick({ widthMicrometers: it }))))
  const lineOfSelection = textButton('線型', () => chooseStyleOfSelection(lineOfSelection, ({ line }, _, onPick) => selectionLinePanel(line, (it) => onPick({ line: it }))))
  const editTextButton = textButton('編輯文字', () => quiet(controller.editSelectedText()))
  const cropButton = textButton('裁切', cropImage)
  const toFront = textButton('移到最上面', () => quiet(controller.bringToFront()))
  const toBack = textButton('移到最下面', () => quiet(controller.sendToBack()))
  const lockButton = () => textButton('鎖定', () => quiet(controller.setSelectionLocked(true)))
  const objectButtons = [textButton('複製一份', () => quiet(controller.duplicateObject())), toFront, toBack, lockButton()]
  const unlockButton = textButton('', () => quiet(controller.setSelectionLocked(false)))
  unlockButton.append(icon('lock'), '解除鎖定')
  // 不能貼上時也保留位置，否則按下複製後按鈕會移動，連按兩下可能變成剪下。
  const copyButton = textButton('複製', () => quiet(controller.selectionCopy()))
  const clipboardButtons = [copyButton, textButton('剪下', () => quiet(controller.selectionCut())), pasteInBar]
  const styleButtons = [colorOfSelection, widthOfSelection, lineOfSelection, lockButton()]
  const shareButton = textButton('分享…', () => { const { pageId, ids } = controller.state.selection; exportNotebook(controller, { selection: { pageId, ids } }) })
  const selectionBar = h('div', { class: 'floating-bar editor-selection', role: 'toolbar' },
    h('div', { class: 'floating-items' }, unlockButton, editTextButton, cropButton, ...clipboardButtons, ...objectButtons,
      textButton('刪除', () => quiet(controller.selectionDelete())), ...styleButtons, shareButton),
    textButton('取消', () => controller.clearSelection()))
  /** 旋轉把手旁邊的角度，點一下輸入數字。 */
  const angleButton = h('button', { type: 'button', class: 'editor-angle', on: { click: askAngle } }, h('span'))
  const footer = h('div', { class: 'editor-footer' }, textButton('新增頁面', () => quiet(controller.addPage())))
  const pasteButton = h('button', { type: 'button', class: 'button editor-paste', text: '貼上', on: { click: () => quiet(controller.paste()) } })
  const hint = h('div', { class: 'editor-hint', role: 'status', text: '畫圈選取筆跡，點一下選取圖片或文字' })
  const stage = h('div', { class: 'editor-stage' }, viewHost, footer, watermark, slowNotice, angleButton, selectionBar, suggestionBar, pasteButton, hint,
    h('div', { class: 'editor-notices' }, readOnlyNotice, errorNotice))
  const main = h('div', { class: 'editor-main' }, bar, stage)
  const root = h('div', { class: 'editor' }, main)
  for (const node of [slowNotice, errorNotice, readOnlyNotice, selectionBar, suggestionBar, pasteButton, hint, angleButton, footer]) node.hidden = true

  const typing = mountTyping(stage, title, { controller, colors: () => prefs.colors, onStyle: (text) => setPrefs({ text }) })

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
    // 只能看時只有圈選可用，再按一次恢復成用筆捲動。
    if (controller.state.readOnly) return button === 'lasso' && controller.setTool(controller.state.tool === 'lasso' ? 'pen' : 'lasso')
    if (pressResult(button, controller.state.tool) === 'adjust') {
      if (button === 'highlighter') return togglePanel(tools.highlighter, '調整螢光筆', () => highlighterPanel(prefs.highlighter, changeHighlighter, () => pickColor({ key: 'highlighter' })))
      if (button === 'eraser') return togglePanel(tools.eraser, '橡皮擦', () => eraserPanel(prefs, changeEraser))
      return togglePanel(tools.pen, '調整筆', () => penPanel(prefs.pen, changePen, () => pickColor({ key: 'pen' })))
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
    pressSlot(button, index, { color }, '調整這一格的顏色', (style, isHighlighter, change) => colorSlotPanel(style, isHighlighter, change,
      () => pickColor({ key: isHighlighter ? 'highlighter' : 'pen', index })))
  }
  function pressWidth(index) {
    const widthMicrometers = slotsOf(prefs, controller.state.tool).widths[index]
    pressSlot(widthSlots.children[index], index, { widthMicrometers }, '調整這一格的粗細', widthSlotPanel)
  }

  const dropper = mountDropper({
    root, main, stage, viewHost,
    capture: () => controller.stillPicture(),
    isOnPaper: (x, y) => controller.isOnPaper(x, y),
    onPick({ key, index }, seen) {
      const color = key === 'highlighter' ? highlighterColorFor(seen, prefs.highlighter.color) : seen
      if (controller.state.tool !== key) controller.setTool(key)
      useStyle(index === undefined ? { [key]: { ...prefs[key], color } } : adjustSlot(prefs, key, index, { color }), key)
    },
    onFail: () => toast('暫時無法取色，請再試一次。'),
    favoriteState: ({ key }) => favoriteState(prefs, key),
    onFavorite({ key }) { setPrefs(addFavorite(prefs, key)); render() },
  })
  /** 環狀選單也用這個開始取色。target 與 at 見 dropper.js。 */
  function pickColor(target, at) {
    closePanel()
    return dropper.start(target, at)
  }

  function openRing(event) {
    if (!prefs.ring || ring || overview || isLeaving || dropper.isPicking || document.querySelector('dialog[open]')) return
    event.preventDefault()
    closePanel()
    dropper.dismissResult()
    ring = mountRing(root, main, event.press, {
      prefs: () => prefs,
      controller,
      onClose() { ring = null },
      run: {
        tool: press,
        useStyle(part, key) {
          if (controller.state.tool !== key) controller.setTool(key)
          useStyle(part, key)
        },
        setPrefs(part) { setPrefs(part); render() },
        eraser: changeEraser,
        recognition: changeRecognition,
        undo: () => quiet(controller.undo()),
        redo: () => quiet(controller.redo()),
        pickFromPage: (key) => pickColor({ key }),
        insertPart,
      },
    })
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

  async function rename() {
    closePanel()
    const { notebook } = controller.state
    const chosen = await askName({ title: '重新命名', initial: notebook.name, action: '更改' })
    if (chosen && chosen !== notebook.name) controller.rename(chosen)
  }

  async function chooseStyle() {
    closePanel()
    const { pages, currentPageId } = controller.state
    const chosen = await openMenu(styleButton, [
      ...styleItems(pages.find((page) => page.id === currentPageId)?.style ?? null), null, { label: '紙張大小…', value: changePaper },
    ])
    if (chosen === changePaper) changePaper()
    else if (chosen) quiet(controller.setPageStyle([currentPageId], chosen))
  }

  async function openInsert() {
    closePanel()
    const run = await openMenu(plus, [
      { label: '圖片', value: insertImage },
      { label: '拍照', value: () => insertImage({ camera: true }) },
      { label: 'PDF', value: () => importPdf(root, controller, quiet) },
    ])
    run?.()
  }

  function changeToolbar() {
    openDialog({
      title: '工具列設定',
      body: toolbarSettings(prefs, (part) => { setPrefs(part); controller.setRecognition({ scribble: prefs.scribble }); render() }),
      actions: [{ label: '完成', kind: 'primary' }],
    })
  }

  async function openMore() {
    closePanel()
    const { readOnly, zoom, pages, currentPageId } = controller.state
    const isBookmarked = Boolean(pages.find((page) => page.id === currentPageId)?.isBookmarked)
    const run = await openMenu(more, [
      { label: '新增頁面', disabled: readOnly, value: () => quiet(controller.addPage()) },
      { label: '從範本新增頁面…', disabled: readOnly, value: () => browseTemplates({ controller, engine: (enginePromise ??= loadEngine()) }) },
      { label: '把這一頁存成範本…', disabled: readOnly, value: () => saveTemplate(controller, currentPageId) },
      { label: isBookmarked ? '移除這一頁的書籤' : '這一頁加上書籤', disabled: readOnly, value: () => quiet(controller.setBookmarked([currentPageId], !isBookmarked)) },
      { label: Math.round(zoom * 100) === 100 ? '顯示整頁' : '縮放到 100%', value: () => controller.toggleZoom() },
      { label: '匯出與分享…', value: () => exportNotebook(controller, { onPick: (pageIds) => openOverview(pageIds) }) },
      { label: '工具列設定', value: changeToolbar },
      null,
      { label: '書寫診斷', value: showInputReport },
    ])
    run?.()
  }

  async function insertImage(options) {
    const file = await pickFile(root, 'image/*', options)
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

  function insertPart() {
    togglePanel(tools.part, '插入電路符號', () => partPanel((part) => {
      closePanel()
      // 用一般的筆的粗細與顏色，不用螢光筆的。
      quiet(controller.insertPart(part, prefs.pen))
    }))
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
    const report = inputReport(controller.inputStats(), `${source}\n${navigator.userAgent}　${screen.width}×${screen.height}　${devicePixelRatio}x`, controller.fingerStats())
    const answer = await openDialog({
      title: '書寫診斷',
      body: h('div', {},
        h('p', { text: '最近幾筆與幾次手指操作的情況，只有數字，不含筆記內容。' }),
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

  /** 選了就關閉。makePanel 收到選取的筆跡目前的樣式、是否全部是螢光筆，以及選好時要呼叫的函式。 */
  function chooseStyleOfSelection(button, makePanel) {
    const { selection } = controller.state
    if (!selection) return
    togglePanel(button, button.textContent, () => makePanel(selection.style, selection.isHighlighter, (part) => {
      closePanel()
      quiet(controller.selectionRestyle(part))
    }))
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

  /** chosen 是一開始就選取的頁面。 */
  function openOverview(chosen = null) {
    if (overview) return
    endLeaving()
    closePanel()
    controller.dismissSuggestions()
    controller.clearSelection()
    enginePromise ??= loadEngine()
    // 預覽蓋在上面時，螢幕閱讀器與鍵盤不可碰到下面的按鈕。
    main.inert = true
    overview = mountOverview(root, {
      controller,
      engine: enginePromise,
      chosen,
      onClose(pageId) {
        endLeaving = coverOut(overview.node, overview.destroy)
        overview = null
        main.inert = false
        if (pageId !== null) controller.goToPage(pageId)
        pagesButton.focus({ preventScroll: true })
        render()
      },
    })
    coverIn(overview.node)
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
    setPressed(tools.text, tool === 'text')
    setPressed(tools.pen, tool === 'pen')
    setPressed(tools.highlighter, tool === 'highlighter')
    setPressed(tools.eraser, isEraser(tool))
    setPressed(tools.lasso, tool === 'lasso')
    setPressed(tools.shapes, prefs.shapes)
    setPressed(tools.circuits, prefs.circuits)
    penMark.dataset.line = prefs.pen.line
    highlighterMark.style.background = cssColor(onPaper(prefs.highlighter.color))
    renderSlots(tool)
    for (const button of [...Object.values(tools), ...colorSlots.children, ...widthSlots.children, plus, styleButton]) button.disabled = readOnly && button !== tools.lasso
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
    ring?.update()
    dropper.update()
  }

  /** 打字途中換顏色、復原時，不可搶走輸入欄位的焦點。 */
  const keepTyping = (event) => { if (controller.state.typing) event.preventDefault() }
  for (const button of [undo, redo]) button.addEventListener('mousedown', keepTyping)

  function renderSlots(tool) {
    const { key, style, colors, widths } = slotsOf(prefs, tool)
    const fill = (box, values, className, run) => {
      if (box.children.length === values.length) return
      closePanel()
      box.replaceChildren(...values.map((_, index) =>
        h('button', { type: 'button', class: `icon-button ${className}`, on: { click: () => run(index) } }, h('span'))))
    }
    const name = key === 'highlighter' ? '螢光筆' : ''
    fill(colorSlots, colors, 'color-slot', pressColor)
    colors.forEach((color, index) => {
      const button = colorSlots.children[index]
      // 使用其他工具時仍看得出筆是哪一種。
      setPressed(button, color === style.color)
      button.setAttribute('aria-label', `${name}顏色 ${index + 1}，${hexOf(color)}`)
      button.firstChild.className = 'color-dot'
      button.firstChild.style.background = cssColor(onPaper(color))
    })
    fill(widthSlots, widths, 'width-slot', pressWidth)
    widths.forEach((width, index) => {
      const button = widthSlots.children[index]
      const mm = width / 1000
      setPressed(button, width === style.widthMicrometers)
      button.setAttribute('aria-label', `${name}粗細 ${formatMm(mm)} 毫米`)
      const line = button.firstChild
      line.className = `width-line${key === 'highlighter' ? ' is-marker' : ''}`
      // 筆接近實際粗細；螢光筆比工具列還高，按比例縮小。
      line.style.height = `${Math.max(1.5, mm * (key === 'highlighter' ? 1.8 : PIXELS_PER_MM))}px`
      line.style.background = key === 'highlighter' ? cssColor(onPaper(style.color)) : ''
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
    const shown = selectionOverlay({
      tool, count: selection?.objectId ? 1 : selection?.ids.length ?? 0, hasRect: Boolean(selection?.rect), canPaste, hintPending,
    })
    if ((shown !== 'menu' || selection.isLocked) && selectionBar.contains(panel?.anchor ?? null)) closePanel()
    selectionBar.hidden = shown !== 'menu'
    pasteButton.hidden = shown !== 'paste'
    hint.hidden = shown !== 'hint'
    if (shown === 'hint') later('hint', () => { hintPending = false; render() }, HINT_MILLIS)
    if (shown !== 'menu') return
    const isImage = Boolean(selection.objectId)
    const isText = selection.kind === 'text'
    for (const button of copyButton.parentElement.children) button.hidden = false
    unlockButton.hidden = !selection.isLocked
    for (const button of [...styleButtons, shareButton]) button.hidden = isImage
    for (const button of objectButtons) button.hidden = !isImage
    editTextButton.hidden = !isText
    cropButton.hidden = !isImage || isText
    if (selection.isHighlighter) lineOfSelection.hidden = true
    const color = selection.style?.color ?? null
    swatchOfSelection.hidden = color === null
    if (color !== null) swatchOfSelection.style.background = cssColor(onPaper(color))
    selectionBar.setAttribute('aria-label', `${selection.isLocked ? '已鎖定，' : ''}${isText ? '選取的文字框' : isImage ? '選取的圖片' : '選取的筆跡'}`)
    toFront.disabled = !selection.canBringToFront
    toBack.disabled = !selection.canSendToBack
    pasteInBar.disabled = !canPaste
    // 只能看的筆記仍可複製到別本，鎖定的另外可以解除。
    if (readOnly || selection.isLocked) for (const button of copyButton.parentElement.children) button.hidden = button !== copyButton && (readOnly || button !== unlockButton)
    const { x, y } = selectionBarPosition(
      selection.rect,
      { width: selectionBar.offsetWidth, height: selectionBar.offsetHeight },
      { width: stage.clientWidth, height: stage.clientHeight },
      BAR_MARGIN,
    )
    selectionBar.style.transform = `translate(${x}px, ${y}px)`
  }

  /** 跟著頁面移動的東西，每次改變都立刻放好，捲動與旋轉時才不會慢一格。 */
  function placeOnPages({ angleAt, footerTop, selection, readOnly, pages }) {
    footer.hidden = readOnly || footerTop === null || pages.length === 0
    if (!footer.hidden) footer.style.transform = `translateY(${footerTop}px)`
    angleButton.hidden = readOnly || !angleAt || !selection
    if (angleButton.hidden) return
    const degrees = degreesShown(selection.angle)
    setText(angleButton.firstChild, `${degrees}°`)
    angleButton.setAttribute('aria-label', `旋轉角度，目前 ${degrees} 度`)
    const { x, y } = angleLabelPosition(angleAt.handle, angleAt.base, { width: angleButton.offsetWidth, height: angleButton.offsetHeight },
      angleAt.gap, { width: stage.clientWidth, height: stage.clientHeight })
    angleButton.style.transform = `translate(${x}px, ${y}px)`
  }

  // 捲動時狀態變得很頻繁，一格畫面只更新一次。
  let frame = 0
  const scheduleRender = () => {
    frame ||= requestAnimationFrame(() => { frame = 0; render() })
  }
  controller.addEventListener('change', scheduleRender, { signal })
  // 打字的欄位要立刻更新，才能在同一次觸碰裡取得焦點，捲動時也不會慢一格。
  controller.addEventListener('change', () => { typing.update(controller.state); placeOnPages(controller.state) }, { signal })
  controller.addEventListener('longpress', openRing, { signal })
  controller.addEventListener('scribbled', ({ count }) => toast(`已塗掉 ${count} 筆，按「復原」可以放回來`), { signal })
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
      endLeaving()
      if (!isPen(event)) return
      guard.penDown(now)
      dropper.dismissResult()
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
      else if (ring) ring.close()
      else if (panel) closePanel()
      else controller.clearSelection()
      return
    }
    const { selection, canPaste, readOnly } = controller.state
    if ((readOnly && action !== 'copy' && action !== 'lasso') || ((overview || ring) && action !== 'undo' && action !== 'redo')) return
    if (['copy', 'cut', 'delete'].includes(action) && !selection) return
    if (action === 'paste' && !canPaste) return
    event.preventDefault()
    if (editing[action]) quiet(editing[action]())
    else if (!event.repeat) (action.startsWith('pen-') ? pressColor(Number(action.slice(4))) : press(action))
  }, { signal })

  // ---- 開始 ----

  controller.setPenStyle(prefs.pen)
  controller.setEraserSize(prefs.eraserMm)
  controller.setTextFormat(() => prefs.text.format)
  controller.setTextAlign(prefs.text.align)
  controller.setRecognition({ shapes: prefs.shapes, circuits: prefs.circuits, scribble: prefs.scribble })
  // 一律從筆開始，避免一打開就誤擦。
  controller.setTool('pen')
  window.addEventListener('resize', scheduleRender, { signal })
  host.append(root)
  render()

  return {
    node: root,
    viewHost,
    destroy() {
      closePanel()
      ring?.close()
      dropper.cancel()
      endLeaving()
      overview?.destroy()
      overview = null
      listeners.abort()
      timers.forEach(clearTimeout)
      cancelAnimationFrame(frame)
      hideToast()
      typing.destroy()
      root.remove()
    },
  }
}
