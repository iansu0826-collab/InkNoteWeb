// 手指捲動與縮放、忽略手掌（FingerGestures.kt、PenInput.kt）。純計算，不碰 DOM。

/** 提筆或筆離開螢幕附近後，多久之內仍忽略手指。 */
const PEN_QUIET_MILLIS = 500;
/** 懸停的筆會持續回報。超過這段時間沒有消息，就當作離開的事件遺失了。 */
const HOVER_TIMEOUT_MILLIS = 2000;
/** 接觸範圍超過這個長度就當作手掌。 */
export const PALM_CONTACT_MM = 15;

/** 單指按住這麼久就是長按。 */
export const LONG_PRESS_MILLIS = 500;
/** 剛用過筆的手常常靠著不動，要隔久一點才算長按。 */
const LONG_PRESS_QUIET_MILLIS = 1500;

/** 判斷現在的手指觸控是不是書寫時靠著的手。pen 是 'touching'、'hovering' 或 'away'。 */
export class PenGuard {
  #pen = 'away';
  #lastSeen = -Infinity;

  onPen(time, pen) { this.#pen = pen; this.#lastSeen = time; }

  /** 多久沒有筆的消息了。 */
  quietFor(time) { return time - this.#lastSeen; }

  ignoresFingers(time) {
    if (this.#pen === 'touching') return true;
    return time - this.#lastSeen < (this.#pen === 'hovering' ? HOVER_TIMEOUT_MILLIS : PEN_QUIET_MILLIS);
  }
}

/** 筆的橡皮擦端、按住側鍵，或選了橡皮擦。手指與滑鼠都不行。 */
export const canErase = (pointerType, buttons, isEraserSelected) =>
  pointerType === 'pen' && ((buttons & 32) !== 0 || (buttons & 2) !== 0 || isEraserSelected);

/** 與垂直方向的夾角小於約 35 度。 */
export const isMostlyVertical = (dx, dy) => Math.abs(dy) > 1.4 * Math.abs(dx);

// ---- 慣性 ----
const VELOCITY_WINDOW_MILLIS = 100;
/** 放開前停住這麼久就沒有慣性。 */
const STOPPED_MILLIS = 50;
/** 每毫秒剩下多少速度，與 iPad 內建的捲動相同。 */
const FRICTION = Math.log(0.998);

export class VelocityTracker {
  #samples = [];

  add(time, x, y) {
    this.#samples.push({ time, x, y });
    while (this.#samples[0].time < time - VELOCITY_WINDOW_MILLIS) this.#samples.shift();
  }

  /** 每毫秒移動多少，time 是放開的時間。 */
  velocityAt(time) {
    const first = this.#samples[0], last = this.#samples.at(-1);
    if (!first || last.time - first.time < 5 || time - last.time > STOPPED_MILLIS) return { x: 0, y: 0 };
    const elapsed = last.time - first.time;
    return { x: (last.x - first.x) / elapsed, y: (last.y - first.y) / elapsed };
  }
}

/** 慣性開始 elapsed 毫秒後移動了多少。 */
export const flingDistance = (velocity, elapsed) => velocity * (Math.exp(FRICTION * elapsed) - 1) / FRICTION;
export const flingSpeed = (velocity, elapsed) => velocity * Math.exp(FRICTION * elapsed);

/**
 * 單指捲動、兩指無段縮放。
 *
 * 一旦判斷是手掌或正在用筆，就忽略螢幕上所有手指，直到全部離開，否則提筆後靠著的手掌會突然開始捲動。
 * target 提供 moveBy(dx, dy)、zoomBy(factor, focus)、settle()、startFling(velocity)、stopFling()。
 */
export class FingerGestures {
  #target; #touchSlop; #maxVelocity;
  #guard = new PenGuard();
  #fingers = new Map();
  #isIgnoring = false;
  #isMoving = false;
  /** 兩指很少同時離開，後離開的那一指不可觸發慣性。 */
  #hasZoomed = false;
  /** 單指上下滑動時鎖住左右。 */
  #isVerticalOnly = false;
  #center = { x: 0, y: 0 };
  #spread = 0;
  #travelled = { x: 0, y: 0 };
  #tracker = new VelocityTracker();
  /** 可能成為長按的那一指從什麼時候開始，不可能時為 null。 */
  #pressedAt = null;

  constructor(target, { touchSlop, maxVelocity }) { this.#target = target; this.#touchSlop = touchSlop; this.#maxVelocity = maxVelocity; }

  get isMoving() { return this.#isMoving; }
  get fingerCount() { return this.#fingers.size; }

  ignoresFingers(time) { return this.#isIgnoring || this.#guard.ignoresFingers(time); }

  onPen(time, pen) {
    this.#guard.onPen(time, pen);
    this.#target.stopFling();
    if (this.#fingers.size) this.#ignoreUntilAllUp();
  }

  /** 接觸面積大到像手掌。要在 down 或 move 之後呼叫。 */
  onPalm() { if (this.#fingers.size) this.#ignoreUntilAllUp(); }

  /** 畫布大小改變後座標會錯亂，要等手指全部離開。 */
  onResize() {
    this.#target.stopFling();
    if (this.#fingers.size) this.#ignoreUntilAllUp();
  }

  down(id, x, y, time) {
    if (!this.#fingers.size) this.#target.stopFling();
    this.#fingers.set(id, { x, y });
    if (this.#guard.ignoresFingers(time)) this.#ignoreUntilAllUp();
    if (!this.#isIgnoring) this.#restart();
    this.#pressedAt = !this.#isIgnoring && this.#fingers.size === 1 && this.#guard.quietFor(time) >= LONG_PRESS_QUIET_MILLIS ? time : null;
  }

  /** 是否已經長按：單指、幾乎沒有移動，途中沒有筆與手掌。 */
  isLongPress(time) {
    return this.#pressedAt !== null && !this.#isMoving && !this.#guard.ignoresFingers(time) && time - this.#pressedAt >= LONG_PRESS_MILLIS;
  }

  move(id, x, y, time) {
    const finger = this.#fingers.get(id);
    if (!finger) return;
    finger.x = x; finger.y = y;
    if (this.#guard.ignoresFingers(time)) this.#ignoreUntilAllUp();
    if (this.#isIgnoring) return;
    const old = this.#center, oldSpread = this.#spread;
    const [center, spread] = this.#measured();
    let dx = center.x - old.x;
    const dy = center.y - old.y;
    if (!this.#isMoving) {
      this.#isMoving = Math.hypot(dx, dy) > this.#touchSlop || Math.abs(spread - oldSpread) > this.#touchSlop;
      if (this.#isMoving) {
        this.#isVerticalOnly = this.#fingers.size === 1 && isMostlyVertical(dx, dy);
        this.#measure();
      }
      return;
    }
    this.#measure();
    if (this.#isVerticalOnly) dx = 0;
    this.#target.moveBy(dx, dy);
    if (this.#fingers.size > 1 && oldSpread > 0 && spread > 0) {
      this.#hasZoomed = true;
      this.#target.zoomBy(spread / oldSpread, center);
    }
    this.#travelled = { x: this.#travelled.x + dx, y: this.#travelled.y + dy };
    this.#tracker.add(time, this.#travelled.x, this.#travelled.y);
  }

  /** isCancelled 是被系統取消，這時沒有慣性。 */
  up(id, time, isCancelled = false) {
    if (!this.#fingers.delete(id)) return;
    this.#pressedAt = null;
    if (this.#fingers.size) {
      if (!this.#isIgnoring) this.#restart();
      return;
    }
    if (this.#isMoving) {
      const limit = (v) => Math.min(this.#maxVelocity, Math.max(-this.#maxVelocity, v));
      const { x, y } = this.#tracker.velocityAt(time);
      if (!this.#hasZoomed && !isCancelled && (x || y)) this.#target.startFling({ x: limit(x), y: limit(y) });
      else this.#target.settle();
    }
    this.#isIgnoring = this.#isMoving = this.#hasZoomed = this.#isVerticalOnly = false;
  }

  /** 手指增加或減少，從現在的位置重新計算。 */
  #restart() {
    if (this.#fingers.size > 1) this.#isVerticalOnly = false;
    this.#measure();
    this.#tracker = new VelocityTracker();
  }

  #measure() { [this.#center, this.#spread] = this.#measured(); }

  /** 所有手指的中點，以及與中點的平均距離。 */
  #measured() {
    const all = [...this.#fingers.values()], n = all.length;
    const center = { x: all.reduce((sum, p) => sum + p.x, 0) / n, y: all.reduce((sum, p) => sum + p.y, 0) / n };
    return [center, all.reduce((sum, p) => sum + Math.hypot(p.x - center.x, p.y - center.y), 0) / n];
  }

  #ignoreUntilAllUp() {
    this.#isIgnoring = true;
    this.#pressedAt = null;
    this.#target.stopFling();
    if (this.#isMoving) this.#target.settle();
    this.#isMoving = false;
  }
}
