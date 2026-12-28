// 剛插入的電路元件（PartAdjuster.kt）。端點可以拖曳，也會吸附到其他元件的端點，直到點別處或開始書寫。
//
// 插入時就已經存成一般的筆跡，之後每次拖曳都是一個復原步驟，所以隨時結束都不會遺失內容。座標都是頁面單位；
// unitsPerMm 是螢幕上 1 毫米等於幾個頁面單位，吸附與抓取的距離以螢幕為準。
//
// host 是控制器提供的功能：
//   strokesOf(pageId, ids)  依 ids 的順序，任何一筆不在時為 null
//   existing(pageId, ids)   其他可以接上的筆跡，不含 ids，見 recognize/snap.js
//   save(pageId, removed, lines)  把 lines 存成 removed 的新樣子，編號不變，一個復原步驟。回傳新的筆跡
//   show(shown)             更新畫面，見 shown
import { DETACH_MM, PlacedPart, boundsOfPoints, centerOfBox, sizeGripOf } from '../edit/placed-part.js';
import { DRAG_SLOP_MM } from '../edit/selection.js';
import { distanceBetween, dot, getDistance, getDistanceSquared, minBy, minus, plus, times } from '../recognize/geometry.js';
import { endsIn } from '../recognize/snap.js';

/** 端點離目標這麼近就接上，要拉開更遠（DETACH_MM）才會脫離，才不會在邊界上反覆黏住。螢幕上的毫米。 */
const ATTACH_MM = 3;
/** 筆尖離節點這麼近就算抓到。 */
const GRIP_MM = 2.5;
/** 偏離引線的方向不超過這個距離時維持直線。 */
const STRAIGHTEN_MM = 1.5;
/** 尋找空白處時每次移動 10 毫米，新元件與既有筆跡至少相隔 3 毫米。 */
const SPOT_STEP = 100, SPOT_MARGIN = 30;
/** 兩點的座標只差計算誤差，視為接在一起。 */
const SAME_POINT = 0.05;
/** 手寫的線至少要這麼長才算電線，短的多半是文字。15 毫米，與自動對齊相同。 */
const HAND_WIRE = 150;

const isSame = (a, b) => distanceBetween(a, b) <= SAME_POINT;
const inflated = ({ left, top, right, bottom }, by) => ({ left: left - by, top: top - by, right: right + by, bottom: bottom + by });
const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const holds = (area, { x, y }) => x >= area.left && x < area.right && y >= area.top && y < area.bottom;

/** 一次拖曳途中可以接上的端點。existing 途中不會改變，所以只在離開看過的範圍時才重新尋找。 */
class NearbyEnds {
  #existing; #area = null; #found;

  constructor(existing) { this.#existing = existing; }

  #around({ x, y }, reach) {
    const needed = inflated({ left: x, top: y, right: x, bottom: y }, reach), area = this.#area;
    if (!area || needed.left < area.left || needed.top < area.top || needed.right > area.right || needed.bottom > area.bottom) {
      this.#area = inflated(needed, reach * 4);
      this.#found = endsIn(this.#existing, this.#area, HAND_WIRE);
    }
    return this.#found;
  }

  /** direction 是引線往哪個方向結束。會疊在既有的線上時不算。 */
  near(point, direction, reach) {
    const ends = this.#around(point, reach);
    const usable = ends.points.filter((it) => distanceBetween(it, point) <= reach && !ends.isTaken(it, direction));
    return minBy(usable, (it) => distanceBetween(it, point));
  }

  /** 最接近目標的端點 { index, point }，沒有時為 null。 */
  nearest(part, reach) {
    const found = part.tips.flatMap((tip, index) => { const point = this.near(tip, part.directionAt(index), reach); return point ? [{ index, point }] : []; });
    return minBy(found, (it) => distanceBetween(it.point, part.tips[it.index]));
  }

  /** 已經接在 tip 的端點。 */
  at(tip) { return this.#around(tip, SAME_POINT).points.find((it) => isSame(it, tip)) ?? null; }
}

export class PartAdjuster {
  #host;
  /** { pageId, paper, ids, part, snapshots }。snapshots 是曾經存檔的 { strokes, part }，strokes 是同一批實例，復原時才認得出來。 */
  #session = null;
  /** grip 是端點的順序、'body' 或 'size'；origin 是開始時的樣子，一律從它計算，拖回原處時才會完全復原。 */
  #drag = null;
  /** 拖曳途中的樣子，還沒存檔。 */
  #moving = null;
  #attachedTo = null;

  constructor(host) { this.#host = host; }

  get pageId() { return this.#session?.pageId ?? null; }

  /** 要顯示的 { pageId, part, attachedTo, moving }，沒有在調整時為 null。moving 是拖曳途中要隱藏的編號，由畫面代為顯示 part。 */
  get shown() {
    if (!this.#session) return null;
    const { pageId, ids, part } = this.#session;
    return { pageId, part: this.#moving ?? part, attachedTo: this.#attachedTo, moving: this.#moving ? ids : null };
  }

  #show() { this.#host.show(this.shown); }

  /** 靠近 area 中央的空白處的樣子。inkBounds 是每一筆的外框。 */
  place(pageId, part, { paper, area, inkBounds, unitsPerMm }) {
    const center = freeSpot(PlacedPart.standard(part, centerOfBox(area)).bounds, area, inkBounds);
    const placed = PlacedPart.standard(part, center).movedBy({ x: 0, y: 0 }, paper);
    const near = new NearbyEnds(this.#host.existing(pageId, [])).nearest(placed, ATTACH_MM * unitsPerMm);
    return near ? placed.attached(near.index, near.point) : placed;
  }

  /** 已經存好的 strokes 是 part 的線條，開始調整。 */
  start(pageId, paper, part, strokes) {
    this.#session = { pageId, paper, part, ids: strokes.map((s) => s.id), snapshots: [{ strokes, part }] };
    this.#show();
  }

  /** 結束調整，內容不變。途中的拖曳會先存檔。原本就沒有在調整時回傳 false。 */
  finish() {
    if (!this.#session) return false;
    this.penUp();
    this.#session = null;
    this.#show();
    return true;
  }

  /** 抓到節點或本體時開始拖曳。回傳 false 代表點在別處，這時仍在調整。 */
  penDown(point, unitsPerMm) {
    if (!this.#session) return false;
    this.penUp();
    const { pageId, ids, part } = this.#session, grip = gripAt(part, point, unitsPerMm);
    if (grip === null) return false;
    const targets = new NearbyEnds(this.#host.existing(pageId, ids));
    const connected = new Map(part.tips.flatMap((tip, i) => { const at = targets.at(tip); return at ? [[i, at]] : []; }));
    const index = grip === 'body' ? [...connected.keys()][0] : grip;
    const held = connected.has(index) ? { index, point: connected.get(index) } : null;
    this.#drag = { grip, start: point, unitsPerMm, origin: part, targets, connected: new Set(connected.keys()), held };
    return true;
  }

  penMove(point) {
    const drag = this.#drag;
    if (!drag) return;
    const { grip, start, origin, unitsPerMm } = drag, { paper } = this.#session, delta = minus(point, start);
    if (!this.#moving && getDistance(delta) < DRAG_SLOP_MM * unitsPerMm) return;
    if (grip === 'body') this.#moving = this.#carry(origin.movedBy(delta, paper));
    else if (grip === 'size') {
      const center = centerOfBox(origin.bodyBounds), from = minus(start, center), to = minus(point, center);
      // 只看對角線方向的分量，往旁邊滑動時大小才不會亂跳。
      this.#moving = origin.scaledBy(Math.max(dot(to, from) / getDistanceSquared(from), 0.01), drag.connected);
    } else this.#moving = this.#pull(grip, plus(origin.tips[grip], delta), paper);
    this.#attachedTo = drag.held?.point ?? null;
    this.#show();
  }

  #pull(index, to, paper) {
    const drag = this.#drag, { origin, unitsPerMm } = drag, kept = new Set([...drag.connected].filter((it) => it !== index));
    const placedAt = (target) => {
      const { root, outward } = origin.leads[index], from = minus(target, root), aside = minus(from, times(outward, dot(from, outward)));
      // 只差一點沒有對齊時移動整個元件，引線才不會多出很短的轉折。已經接上別的元件時不可移動。
      const isNearlyStraight = kept.size === 0 && getDistance(aside) <= DETACH_MM * unitsPerMm;
      return (isNearlyStraight ? origin.movedBy(aside, paper) : origin).withTipAt(index, target, paper, { kept });
    };
    const free = origin.withTipAt(index, to, paper, { straighten: STRAIGHTEN_MM * unitsPerMm, kept });
    const isHeld = drag.held && distanceBetween(drag.held.point, to) <= DETACH_MM * unitsPerMm;
    const target = isHeld ? drag.held.point : drag.targets.near(to, free.directionAt(index), ATTACH_MM * unitsPerMm);
    const reached = target && placedAt(target);
    if (!reached || !isSame(reached.tips[index], target)) { drag.held = null; return free; }
    drag.held = { index, point: reached.tips[index] };
    return reached;
  }

  #carry(moved) {
    const drag = this.#drag, { held, unitsPerMm } = drag;
    const isHeld = held && distanceBetween(held.point, moved.tips[held.index]) <= DETACH_MM * unitsPerMm;
    drag.held = isHeld ? held : drag.targets.nearest(moved, ATTACH_MM * unitsPerMm);
    return drag.held ? moved.attached(drag.held.index, drag.held.point) : moved;
  }

  /** 提筆，或被系統中斷。已經移動的部分存檔，成為一個復原步驟。 */
  penUp() {
    const placed = this.#moving, session = this.#session;
    this.#cancelDrag();
    if (!placed) return;
    if (!placed.equals(session.part)) {
      const removed = this.#host.strokesOf(session.pageId, session.ids);
      // 途中存檔會通知 onStrokesChanged，那時還沒有這個樣子的紀錄，所以先放著。
      this.#session = null;
      try {
        const strokes = this.#host.save(session.pageId, removed, placed.lines);
        this.#session = { ...session, part: placed, snapshots: [...session.snapshots, { strokes, part: placed }] };
      } catch (error) {
        this.#session = session;
        this.#show();
        throw error;
      }
    }
    this.#show();
  }

  #cancelDrag() {
    this.#drag = null;
    this.#moving = null;
    this.#attachedTo = null;
  }

  /** 頁面上的筆跡改變了。復原或重做到曾經有過的樣子時繼續調整，否則它已經是一般的筆跡。 */
  onStrokesChanged() {
    const session = this.#session;
    if (!session) return;
    const strokes = this.#host.strokesOf(session.pageId, session.ids);
    const found = strokes && session.snapshots.findLast((it) => it.strokes.every((s, i) => s === strokes[i]));
    if (found?.part === session.part && !this.#drag) return;
    this.#cancelDrag();
    this.#session = found ? { ...session, part: found.part } : null;
    this.#show();
  }
}

/** 端點的順序、'size'（縮放本體）或 'body'，沒有抓到時為 null。 */
function gripAt(part, point, unitsPerMm) {
  const grips = [...part.tips.map((at, i) => ({ grip: i, at })), { grip: 'size', at: sizeGripOf(part, unitsPerMm) }];
  const { grip, at } = minBy(grips, (it) => distanceBetween(it.at, point));
  if (distanceBetween(at, point) <= GRIP_MM * unitsPerMm) return grip;
  // 接地與電容很扁，所以本體的範圍往外多算一點。
  return holds(inflated(part.bodyBounds, unitsPerMm), point) ? 'body' : null;
}

/** 離 visible 中央最近、不會蓋到 ink 的位置。都放不下時錯開一點放在中央附近。 */
export function freeSpot(size, visible, ink) {
  const center = centerOfBox(visible), halfWidth = (size.right - size.left) / 2, halfHeight = (size.bottom - size.top) / 2;
  const steps = (room) => { const n = Math.trunc(Math.max(room, 0) / SPOT_STEP); return Array.from({ length: 2 * n + 1 }, (_, i) => (i - n) * SPOT_STEP); };
  const ys = steps((visible.bottom - visible.top) / 2 - halfHeight);
  const spots = steps((visible.right - visible.left) / 2 - halfWidth).flatMap((x) => ys.map((y) => plus(center, { x, y })));
  const near = ink.filter((it) => overlaps(it, visible)), shift = (near.length % 8) * SPOT_MARGIN;
  return spots.sort((a, b) => distanceBetween(a, center) - distanceBetween(b, center)).find((at) => {
    const area = inflated(boundsOfPoints([{ x: at.x - halfWidth, y: at.y - halfHeight }, { x: at.x + halfWidth, y: at.y + halfHeight }]), SPOT_MARGIN);
    return !near.some((it) => overlaps(area, it));
  }) ?? plus(center, { x: shift, y: shift });
}
