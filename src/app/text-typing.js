// 在頁面上打字（TextTyping.kt、TypingText.kt）。一次打字是一個復原步驟，沒有內容的文字框不留下。
//
// 輸入由畫面上的 textarea 負責，這裡只比較前後的文字來保留格式。旋轉過的文字框打字時先轉正，完成後才轉回去。
//
// host 是控制器提供的功能：
//   paperOf(pageId)   objectsOf(pageId) 由下往上   visibleRight(pageId) 這一頁看得見的右緣，不知道時為 Infinity
//   replace(pageId, original, fields)  存檔，一個復原步驟。original 是 null 時新增，fields 是 null 時刪除
//   select(pageId, objectId)  選取鎖定的文字框
//   show()            typing 或 style 改變了
//   measure           見 edit/text.js 的 wrapped
import { hitsObject, objectBounds, turned, withinReach } from '../edit/objects.js';
import { DEFAULT_FORMAT, TEXT_SCALE, decodeText, encodeText, layOutText, reformatted, retyped, wrapped } from '../edit/text.js';

/** 新的文字框離紙張右邊 10 毫米，至少寬 40 毫米。太靠右時往左移。 */
const NEW_BOX_MARGIN = 100, NEW_BOX_MIN_WIDTH = 400;
/** 文字框最窄 5 毫米。 */
const MIN_WIDTH = 50;
const MAX_STEPS = 200;

const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));
const EMPTY = { text: '', align: 'left', runs: [], lines: [0] };
const isSameText = (a, b) => a.text === b.text && a.align === b.align && JSON.stringify(a.runs) === JSON.stringify(b.runs);

export class TextTyping {
  #host;
  /** { key, pageId, original, corner, width, content, format, caret, past, future }，沒有在打字時為 null。corner 是轉正後的左上角。 */
  #box = null;
  #isComposing = false;
  #nextKey = 1;
  /** 新的文字框使用的格式與對齊，也會記住最後的選擇。 */
  #style = { format: DEFAULT_FORMAT, align: 'left' };

  constructor(host) { this.#host = host; }

  /** 給畫面使用，每個文字框的 key 不同。沒有在打字時為 null。 */
  get typing() {
    if (!this.#box) return null;
    const { key, pageId, original, corner, width, content, format, caret } = this.#box;
    return { key, pageId, objectId: original?.id ?? null, corner, width, content, format, caret };
  }

  /** 設定列要顯示的 { format, align }。 */
  get style() { return this.#box ? { format: this.#box.format, align: this.#box.content.align } : this.#style; }

  get canUndo() { return Boolean(this.#box?.past.length); }
  get canRedo() { return Boolean(this.#box?.future.length); }

  /** 用文字工具點了一下：既有的文字框就修改它，空白處則新增一個。 */
  tap(pageId, point) {
    this.finish();
    const existing = this.#host.objectsOf(pageId).findLast((it) => it.kind === 'text' && hitsObject(it, point));
    if (existing?.isLocked) {
      // 不能修改，但要看得到怎麼解除鎖定。
      this.#host.select(pageId, existing.id);
      return;
    }
    if (existing) {
      const local = turned(point.x - existing.x, point.y - existing.y, -existing.radians);
      this.edit(pageId, existing, { x: local.x + existing.width / 2, y: local.y + existing.height / 2 });
      return;
    }
    const paper = this.#host.paperOf(pageId), { format, align } = this.#style;
    const left = clamp(point.x, 0, paper.width - NEW_BOX_MARGIN - NEW_BOX_MIN_WIDTH), line = format[0] * TEXT_SCALE;
    // 點的地方是第一行的中間。
    const corner = { x: Math.round(left), y: Math.round(clamp(point.y - line / 2, 0, paper.height - line)) };
    // 放大時不超出看得見的範圍，打的字才不會跑到畫面外。
    const right = Math.min(paper.width - NEW_BOX_MARGIN, this.#host.visibleRight(pageId) - NEW_BOX_MARGIN / 2);
    const width = Math.round(clamp(right - left, Math.min(NEW_BOX_MIN_WIDTH, paper.width - left), paper.width));
    this.#open({ pageId, original: null, corner, width, content: { ...EMPTY, align }, format, caret: 0 });
  }

  /** 修改既有的文字框。at 是點在框內的哪裡，游標就放在那裡，省略時在最後面。 */
  edit(pageId, original, at = null) {
    this.finish();
    const content = decodeText(original.text), paper = this.#host.paperOf(pageId);
    // 轉正之後可能超出紙張，那裡捲不到，所以打字時移進紙張內。
    const corner = {
      x: clamp(original.x - original.width / 2, 0, paper.width - original.width), y: clamp(original.y - original.height / 2, 0, paper.height - original.height),
    };
    const format = content.runs[0]?.slice(1) ?? this.#style.format;
    this.#open({ pageId, original, corner, width: original.width, content, format, caret: at ? caretAt(content, at, original.width, this.#host.measure) : content.text.length });
  }

  #open(box) {
    this.#isComposing = false;
    this.#box = { ...box, key: this.#nextKey++, past: [], future: [] };
    this.#host.show();
  }

  #change(changes, isStep = true) {
    const { past, ...box } = this.#box, { content, format, width, caret } = box;
    this.#box = { ...box, ...changes, past: isStep ? [...past, { content, format, width, caret }].slice(-MAX_STEPS) : past, future: isStep ? [] : box.future };
    this.#host.show();
  }

  /** 輸入欄位的文字改變了。選字途中只算一個步驟，整個詞才會一起復原。 */
  type(text, caret, isComposing = false) {
    if (!this.#box) return;
    const { content, format } = this.#box, next = retyped(content, text, format), isSame = this.#isComposing;
    this.#isComposing = isComposing;
    if (next !== content) this.#change({ content: next, caret }, !isSame);
  }

  /** 選取了第 from 到 to 個字時只改那些字，否則全部；也用於之後的文字框。沒有在打字時只改之後的。 */
  setFormat(change, from = 0, to = 0) {
    const format = change(this.style.format);
    this.#style = { ...this.#style, format };
    if (this.#box) {
      const { content } = this.#box, range = from < to ? [from, to] : [0, content.text.length];
      this.#change({ format, content: reformatted(content, ...range, change), caret: to });
    } else this.#host.show();
  }

  /** 顯示游標或選取處的格式，不算步驟。 */
  showFormat(format) { if (this.#box && format && String(format) !== String(this.#box.format)) this.#change({ format }, false); }

  setAlign(align) {
    this.#style = { ...this.#style, align };
    if (this.#box) this.#change({ content: { ...this.#box.content, align } });
    else this.#host.show();
  }

  /** 拖動右側的把手。isStep 只在開始拖動時為 true。 */
  setWidth(width, isStep) {
    if (!this.#box) return;
    const paper = this.#host.paperOf(this.#box.pageId);
    this.#change({ width: Math.round(clamp(width, MIN_WIDTH, paper.width - this.#box.corner.x)) }, isStep);
  }

  undo() { this.#step('past', 'future'); }
  redo() { this.#step('future', 'past'); }

  #step(from, to) {
    const box = this.#box, target = box?.[from].at(-1);
    if (!target) return;
    const { content, format, width, caret } = box;
    this.#isComposing = false;
    this.#box = { ...box, ...target, [from]: box[from].slice(0, -1), [to]: [...box[to], { content, format, width, caret }] };
    this.#host.show();
  }

  /** 完成並存檔，沒有改變時不算一個步驟。存不了時丟出錯誤，打的字還在。 */
  finish() {
    const box = this.#box;
    if (!box) return;
    const { pageId, original, content } = box, isEmpty = !content.text.trim();
    const isSame = original && !isEmpty && original.width === box.width && isSameText(decodeText(original.text), content);
    if (!isSame && (original || !isEmpty)) this.#host.replace(pageId, original, isEmpty ? null : this.#placed(box));
    this.#box = null;
    this.#host.show();
  }

  /** 左上角留在原處，只有下緣跟著內容改變；超出紙張看不到時才移動。 */
  #placed({ pageId, original, corner, width, content }) {
    const { measure } = this.#host, next = wrapped(content, width, measure), height = layOutText(next, measure).height;
    const paper = this.#host.paperOf(pageId), size = { text: encodeText(next), width, height };
    // 超出紙張下緣時往上移，但上緣不超出紙張。
    const aboveBottom = (it) => { const { top, bottom } = objectBounds(it), shift = Math.min(bottom - paper.height, top); return shift > 0 ? { ...it, y: it.y - shift } : it; };
    if (!original) return aboveBottom({ ...size, x: corner.x + width / 2, y: corner.y + height / 2, radians: 0 });
    const by = turned((width - original.width) / 2, (height - original.height) / 2, original.radians);
    const edited = { ...original, ...size, x: original.x + by.x, y: original.y + by.y };
    // 本來就超出下緣的，是使用者自己放的位置。
    return withinReach(objectBounds(original).bottom <= paper.height ? aboveBottom(edited) : edited, paper);
  }

  /** 第 index 個字那一行的上下緣，頁面座標。 */
  lineAt(index) {
    if (!this.#box) return null;
    const { corner, width, content } = this.#box, { measure } = this.#host, next = wrapped(content, width, measure);
    const found = next.lines.findIndex((end) => index < end), { lines } = layOutText(next, measure);
    const { baseline } = lines.at(found), size = this.#box.format[0] * TEXT_SCALE;
    return { top: corner.y + baseline - size, bottom: corner.y + baseline + size / 3 };
  }
}

/** 離點的位置最近的游標。 */
function caretAt(content, { x, y }, width, measure) {
  const { lines } = layOutText(content, measure), below = lines.findIndex((line) => y <= line.baseline), row = below < 0 ? lines.length - 1 : below;
  const spare = Math.max(0, width - lines[row].width), start = row ? content.lines[row - 1] : 0;
  const from = x - (content.align === 'center' ? spare / 2 : content.align === 'right' ? spare : 0);
  let caret = start;
  for (const { text, x: left, size, style } of lines[row].parts) {
    let index = 0;
    for (const letter of text) {
      const middle = (measure(text.slice(0, index), size, style) + measure(text.slice(0, index + letter.length), size, style)) / 2;
      if (left + middle > from) return caret;
      index += letter.length;
      caret += letter.length;
    }
  }
  return caret;
}
