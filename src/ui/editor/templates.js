/** 頁面範本的對話框（PageTemplates.kt、TemplatePicker.kt）：選擇、改名、刪除，以及用圖片或 PDF 建立。 */
import { A4, paperOf } from '../../core/paper.js'
import { inDrawingOrder } from '../../edit/objects.js'
import { loadImages } from '../../engine/images.js'
import { paintPage } from '../../engine/paint.js'
import { imagePdf } from '../../pdf/image-pdf.js'
import { openDialog, openMenu } from '../dialog.js'
import { askName, confirm } from '../library/dialogs.js'
import { h } from '../library/dom.js'
import { pickFile, prepareImage } from './images.js'
import { askPage, readPdf } from './pdf.js'

const THUMBNAIL_WIDTH = 400
const NOT_SAVED = '範本無法存進這台裝置，請再試一次。'

/** 在直向 A4 的格子裡，與 paper 相同比例的最大範圍。 */
export function fitPaper(node, { width, height }) {
  node.style.aspectRatio = `${width} / ${height}`
  node.style.width = `${Math.min(1, (width * A4.height) / (height * A4.width)) * 100}%`
}

/** 由檔名決定範本一開始的名稱。 */
export const defaultName = (fileName) => fileName.replace(/\.pdf$/i, '').trim() || '範本'

const tell = (text, label = '關閉') => openDialog({
  title: '頁面範本', body: h('p', { class: 'dialog-lines', text }), actions: [{ label, kind: 'primary' }],
})
const fail = (error, text) => {
  console.error(error)
  return tell(`${text}\n\n筆記沒有受到影響。`)
}

export async function saveTemplate(controller, pageId) {
  const name = await askName({
    title: '把這一頁存成範本', action: '存成範本', text: '包含這一頁的全部內容，之後新增的頁面是複本，可以修改。',
  })
  if (!name) return
  try {
    await controller.makeTemplate(pageId, name)
  } catch (error) {
    await fail(error, NOT_SAVED)
    return
  }
  await tell(`已存成範本「${name}」。\n\n之後可以從「更多」的「從範本新增頁面…」使用。`, '完成')
}

/**
 * 選一個範本，加在 afterId 後面，省略時是目前這一頁。回傳新頁面的編號，取消或失敗時為 undefined。
 *
 * @param engine 可以是還在載入的 Promise。
 */
export async function browseTemplates({ controller, engine, afterId }) {
  const chosen = new AbortController()
  let template = null
  const list = h('div', {}, h('p', { text: '載入中…' }))
  const body = h('div', { class: 'text-dialog' },
    h('div', { class: 'text-row' },
      h('button', { type: 'button', class: 'button', text: '用圖片建立…', on: { click: () => create('image/*', fromImage) } }),
      h('button', { type: 'button', class: 'button', text: '用 PDF 建立…', on: { click: () => create('application/pdf,.pdf', fromPdf) } })),
    list)
  const thumbnails = new TemplateThumbnails(engine)

  async function show() {
    let templates
    try {
      templates = await controller.templates()
    } catch (error) {
      list.replaceChildren()
      await fail(error, '範本無法讀取，請再試一次。')
      return
    }
    if (chosen.signal.aborted) return
    list.className = templates.length > 0 ? 'template-grid' : ''
    list.replaceChildren(...(templates.length > 0 ? templates.map(createItem) : [
      h('p', { text: '還沒有範本。' }),
      h('p', { text: '用上面的按鈕選一張圖片或 PDF 的一頁當作底圖，或是先把頁面寫好，再從「更多」選「把這一頁存成範本…」。' }),
    ]))
  }

  function createItem(item) {
    const more = h('button', {
      type: 'button', class: 'button is-plain page-more', text: '選項', 'aria-haspopup': 'menu', 'aria-label': `範本「${item.name}」的選項`, on: { click: () => openOptions(item, more) },
    })
    const open = h('button', { type: 'button', class: 'page-open', 'aria-label': `用範本「${item.name}」新增頁面`, on: { click: () => { template = item; chosen.abort() } } })
    thumbnails.show(open, item)
    return h('div', { class: 'page-item' }, open, h('div', { class: 'page-caption' }, h('span', { class: 'page-label', text: item.name }), more))
  }

  async function openOptions(item, anchor) {
    const run = await openMenu(anchor, [{ label: '重新命名…', value: rename }, { label: '刪除…', value: remove, kind: 'danger' }])
    await run?.(item)
  }

  async function rename({ id, name }) {
    const changed = await askName({ title: '範本的名稱', initial: name, action: '完成' })
    if (!changed || changed === name) return
    await controller.renameTemplate(id, changed).catch((error) => fail(error, '名稱沒有更改，請再試一次。'))
    await show()
  }

  async function remove({ id, name }) {
    if (!(await confirm({ title: `刪除範本「${name}」？`, text: '刪除後無法救回。已經用它建立的頁面不受影響。', action: '刪除' }))) return
    await controller.deleteTemplate(id).catch((error) => fail(error, '範本沒有刪除，請再試一次。'))
    await show()
  }

  /** 選檔時清單留在畫面上，取消後就停在這裡。 */
  async function create(accept, read) {
    const pdf = await read(await pickFile(body, accept))
    if (!pdf) return
    let id
    try {
      id = await controller.makePdfTemplate(pdf, pdf.page, pdf.title)
    } catch (error) {
      await fail(error, NOT_SAVED)
      return
    }
    await show()
    await rename({ id, name: pdf.title })
  }

  show()
  await openDialog({ title: '從範本新增頁面', body, actions: [{ label: '取消' }], signal: chosen.signal })
  chosen.abort()
  thumbnails.destroy()
  if (!template) return undefined
  // 失敗時 controller 已經發出 failed。
  return controller.insertTemplate(template, afterId).catch(() => undefined)
}

/** 圖片轉成一頁的 PDF，範本就和其他底圖一樣，不會被圈選或擦除。 */
async function fromImage(file) {
  try {
    const bytes = imagePdf(await prepareImage(file, { onWhite: true }))
    return { name: '圖片.pdf', title: '圖片', bytes, sizes: [null], page: 0 }
  } catch (error) {
    await fail(error, '這張圖片讀不出來。')
    return null
  }
}

async function fromPdf(file) {
  const pdf = await readPdf(file, { title: '頁面範本', failed: '沒有建立範本' })
  if (!pdf) return null
  const page = pdf.sizes.length === 1 ? 0 : await askPage(pdf, '選擇要當作範本的頁面')
  if (page === null) return null
  if (!pdf.sizes[page]) {
    await fail(new Error('讀不出這一頁的大小'), '這份 PDF 的這一頁無法顯示。')
    return null
  }
  return { ...pdf, title: defaultName(pdf.name), page }
}

/** 看得到的才畫，一次一張。內容不會改變，所以改名後沿用畫好的。 */
class TemplateThumbnails {
  #drawn = new Map() // 範本的編號 → 畫好的元素
  #waiting = new Map() // 還沒畫的元素 → 範本
  #last = Promise.resolve()
  #isAlive = true

  constructor(engine) {
    this.engine = engine
    this.observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const template = this.#waiting.get(target)
        if (!isIntersecting || !template) continue
        this.#waiting.delete(target)
        this.observer.unobserve(target)
        this.#last = this.#last.then(() => this.#draw(target, template))
      }
    })
  }

  show(host, template) {
    const drawn = this.#drawn.get(template.id)
    if (drawn) return host.append(drawn)
    this.#waiting.set(host, template)
    return this.observer.observe(host)
  }

  async #draw(host, { id, bytes }) {
    if (!this.#isAlive || !host.isConnected) return
    const paper = h('span', { class: 'page-paper' })
    try {
      const [{ readArchive }, engine] = await Promise.all([import('../../format/archive.js'), this.engine])
      const { pages: [content], images = [], pdfs = [] } = await readArchive(new Blob([bytes]))
      // 檔案還沒有放進 store，所以用這個範本專用的編號。
      const files = new Map([...images.map((it, i) => [`template-${id}-image-${i}`, it]), ...pdfs.map((it, i) => [`template-${id}-pdf-${i}`, it])])
      const page = { ...content, pdf: content.pdf && { ...content.pdf, fileId: `template-${id}-pdf-${content.pdf.pdf}` } }
      const objects = inDrawingOrder((content.objects ?? []).map((it, order) => ({
        order, ...it, id: order, fileId: it.kind === 'image' ? `template-${id}-image-${it.image}` : it.kind === 'pdf' ? `template-${id}-pdf-${it.pdf}` : null,
      })))
      const size = paperOf(page), scale = THUMBNAIL_WIDTH / size.width, height = Math.round(size.height * scale)
      const canvas = h('canvas', { width: THUMBNAIL_WIDTH, height, 'aria-hidden': 'true' })
      const loaded = await loadImages([page.pdf, ...objects], async (fileId) => files.get(fileId), THUMBNAIL_WIDTH * height * 2)
      try {
        const context = canvas.getContext('2d')
        context.fillStyle = '#fff'
        context.fillRect(0, 0, canvas.width, canvas.height)
        context.scale(scale, scale)
        paintPage(context, page, content.strokes, engine, scale, objects, loaded.imageOf)
      } finally {
        loaded.close()
      }
      fitPaper(paper, size)
      paper.append(canvas)
    } catch (error) {
      console.error('範本的縮圖沒有畫出來', error)
      fitPaper(paper, A4)
      paper.append(h('span', { class: 'page-note', text: '無法顯示' }))
    }
    if (!this.#isAlive) return
    this.#drawn.set(id, paper)
    host.replaceChildren(paper)
  }

  destroy() {
    this.#isAlive = false
    this.observer.disconnect()
    this.#waiting.clear()
    this.#drawn.clear()
  }
}
