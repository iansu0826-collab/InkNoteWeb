// 手指捲動與縮放、忽略手掌（FingerGestures.kt、PenInput.kt）。純計算，不碰 DOM。

/** 提筆或筆離開螢幕附近後，多久之內手指要滑得比較遠才算，靠著的手才不會移動頁面。 */
const PEN_QUIET_MILLIS = 500;
/** 懸停的筆會持續回報。超過這段時間沒有消息，就當作離開的事件遺失了。 */
const HOVER_TIMEOUT_MILLIS = 2000;
/**
 * 筆在附近時，接觸範圍超過這個長度就當作手掌；平常只是不算長按。
 * iPad 回報的大小每格約 4 毫米，一般手指就到 24.1（2026-12-29），所以不可沿用三星版的 15。
 */
export const PALM_CONTACT_MM = 30;
/** 筆在附近或手還靠著時，手指要滑多遠才開始移動。 */
export const CAREFUL_TRAVEL_MM = 4;
/** 離手掌這麼近的接觸也是同一隻手。 */
const HAND_RADIUS_MM = 30;
/** 手掌離開後，多久之內附近的接觸仍算同一隻手。 */
const HAND_MEMORY_MILLIS = 500;

/** 單指按住這麼久就是長按。 */
export const LONG_PRESS_MILLIS = 500;
/** 剛用過筆的手常常靠著不動，要隔久一點才算長按。 */
const LONG_PRESS_QUIET_MILLIS = 700;
/** 診斷保留最近幾次手指操作。 */
const MAX_LOG = 20;

/** 判斷現在的手指觸控是不是書寫時靠著的手。pen 是 'touching'、'hovering' 或 'away'。 */
export class PenGuard {
  #pen = 'away';
  #lastSeen = -Infinity;

  get isTouching() { return this.#pen === 'touching'; }

  onPen(time, pen) { this.#pen = pen; this.#lastSeen = time; }

  /** 多久沒有筆的消息了。時間倒退時不可當成剛用過筆，否則手指會一直沒有作用。 */
  quietFor(time) { return time < this.#lastSeen ? Infinity : time - this.#lastSeen; }

  /** 剛寫完，或筆還在附近。這時的接觸可能是靠著的手，要看得更仔細。 */
  isNearby(time) { return this.isTouching || this.quietFor(time) < (this.#pen === 'hovering' ? HOVER_TIMEOUT_MILLIS : PEN_QUIET_MILLIS); }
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

  /** 同一個時間只留最後的位置；時間倒退時重新開始。 */
  add(time, x, y) {
    const last = this.#samples.at(-1);
    if (last && time < last.time) this.#samples = [];
    else if (last?.time === time) this.#samples.pop();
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

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * 單指捲動、兩指無段縮放。time 是收到事件時的 performance.now()，用來判斷筆與手掌；
 * stamp 是事件自己的時間，只用來計算速度，卡頓時兩個事件擠在一起才不會失真。兩者不可相減。
 *
 * 下筆時已經在螢幕上的，直到全部離開之前都忽略，否則提筆後靠著的手掌會突然開始捲動。像手掌的接觸與它附近的也忽略，其他手指照常。
 * target 提供 moveBy(dx, dy)（回傳實際移動幾個像素）、zoomBy(factor, focus)（回傳實際的倍率）、settle()、startFling(velocity)、stopFling()；pixelsPerMm() 是 1 毫米幾個像素。
 */
export class FingerGestures {
  #target; #touchSlop; #maxVelocity; #pixelsPerMm;
  #guard = new PenGuard();
  /** 不知道時為 null。 */
  #penAt = null;
  /** 可以移動畫面的手指：{ x, y, start, penAt }，penAt 是碰到螢幕時筆的位置。 */
  #fingers = new Map();
  /** 離開之前都忽略的接觸：{ x, y, start, why, isLate }，isLate 是只受其他接觸牽連的。 */
  #hands = new Map();
  /** 剛離開的手：{ x, y, time }。 */
  #leftHands = [];
  /** 忽略所有接觸直到全部離開的原因，沒有時為 null。 */
  #blockedBy = null;
  #isMoving = false;
  /** 兩指很少同時離開，後離開的那一指不可觸發慣性。 */
  #hasZoomed = false;
  /** 單指上下滑動時鎖住左右。 */
  #isVerticalOnly = false;
  #center = { x: 0, y: 0 };
  #spread = 0;
  #tracker = new VelocityTracker();
  /** 可能成為長按的那一指從什麼時候開始，不可能時為 null。 */
  #pressedAt = null;
  /** 最近的手指操作，給診斷用。從第一指碰到到全部離開是一次。 */
  #log = [];

  constructor(target, { touchSlop, maxVelocity, pixelsPerMm }) {
    this.#target = target; this.#touchSlop = touchSlop; this.#maxVelocity = maxVelocity; this.#pixelsPerMm = pixelsPerMm;
  }

  get isMoving() { return this.#isMoving; }
  get fingerCount() { return this.#fingers.size + this.#hands.size; }

  /** 沒有靠著的手，筆也不在附近，而且不是剛寫完。 */
  isHandAway(time) { return !this.#hands.size && !this.#recentHands(time).length && !this.#guard.isNearby(time); }

  isPenNearby(time) { return this.#guard.isNearby(time); }

  /** position 是筆的位置，用來分辨手指是不是跟著筆移動。 */
  onPen(time, pen, position = null) {
    this.#guard.onPen(time, pen);
    this.#penAt = pen === 'away' ? null : position;
    if (pen === 'touching') this.#ignoreUntilAllUp('pen');
  }

  /** 接觸面積大到像手掌。 */
  onPalm(id) {
    const finger = this.#fingers.get(id);
    if (!finger) return;
    this.#explain('palm');
    this.#fingers.delete(id);
    this.#hands.set(id, { ...finger, why: 'palm' });
    this.#pressedAt = null;
    if (this.#fingers.size) this.#restart(); else this.#stopMoving();
  }

  /** 這一次不算長按。why 給診斷用。 */
  spoilPress(why) { this.#pressedAt = null; this.notePress(why); }

  /** 畫布大小改變後座標會錯亂，要等手指全部離開。 */
  onResize() { this.#ignoreUntilAllUp('resize'); }

  /** 進入背景後不一定收得到離開的事件，全部重新開始。 */
  clear(time) {
    this.#explain('background');
    this.#target.stopFling();
    this.#fingers.clear(); this.#hands.clear();
    this.#leftHands = [];
    this.#guard = new PenGuard();
    this.#penAt = null;
    this.#finish(time);
  }

  /** 離開的事件遺失了。只受牽連的手指改成有作用。 */
  drop(ids, time) {
    let isStale = false;
    for (const id of ids) isStale = this.#fingers.delete(id) || this.#hands.delete(id) || isStale;
    if (!isStale) return;
    this.#explain('stale', true);
    const late = [...this.#hands].filter(([, hand]) => hand.isLate);
    if (!this.#guard.isTouching && late.length === this.#hands.size) {
      this.#blockedBy = null;
      this.#hands.clear();
      for (const [id, hand] of late) this.#fingers.set(id, hand);
    }
    if (!this.fingerCount) { this.#finish(time); return; }
    // 剩下的手指算新的一次。
    this.#stopMoving();
    this.#closeLog(time);
    this.#openLog(time);
    if (this.#fingers.size) this.#restart();
    if (this.#fingers.size === 1) this.#press(time);
  }

  down(id, x, y, time, stamp = time) {
    if (!this.fingerCount) { this.#target.stopFling(); this.#openLog(time); }
    if (this.#guard.isTouching) this.#blockedBy ??= 'pen';
    const contact = { x, y, start: { x, y }, penAt: this.#penAt };
    const why = this.#blockedBy ?? (this.#isNearHand(contact, time) ? 'near' : null);
    this.#pressedAt = null;
    if (why) {
      this.#explain(why);
      this.#hands.set(id, { ...contact, why, isLate: true });
    } else {
      this.#fingers.set(id, contact);
      this.#restart(stamp);
      if (this.#fingers.size === 1) this.#press(time);
    }
    this.#log.at(-1).fingers = Math.max(this.#log.at(-1).fingers, this.fingerCount);
  }

  #press(time) {
    if (this.isHandAway(time) && this.#guard.quietFor(time) >= LONG_PRESS_QUIET_MILLIS) this.#pressedAt = time;
    else this.notePress('pen');
  }

  /** 是否已經長按：單指、幾乎沒有移動，途中沒有筆與手掌。 */
  isLongPress(time) {
    return this.#pressedAt !== null && !this.#isMoving && this.isHandAway(time) && time - this.#pressedAt >= LONG_PRESS_MILLIS;
  }

  /** 長按交給外部，這根手指不再捲動。 */
  takePress(id, time) {
    this.#log.at(-1).result = 'press';
    this.up(id, time, true);
  }

  move(id, x, y, time, stamp = time) {
    const contact = this.#fingers.get(id) ?? this.#hands.get(id);
    if (!contact) return;
    contact.x = x; contact.y = y;
    const log = this.#log.at(-1);
    log.travel = Math.max(log.travel, distance(contact, contact.start) / this.#pixelsPerMm());
    if (!this.#fingers.has(id)) return;
    const old = this.#center, oldSpread = this.#spread;
    const [center, spread] = this.#measured();
    const dx = center.x - old.x, dy = center.y - old.y;
    this.#tracker.add(stamp, center.x, center.y);
    if (!this.#isMoving) {
      if (Math.hypot(dx, dy) <= this.#touchSlop && Math.abs(spread - oldSpread) <= this.#touchSlop) return;
      this.#pressedAt = null;
      if (!this.#isDeliberate(time)) { this.#explain('careful'); return; }
      const slack = this.#needsCare(time) ? CAREFUL_TRAVEL_MM * this.#pixelsPerMm() : this.#touchSlop;
      this.#isMoving = true;
      this.#isVerticalOnly = this.#fingers.size === 1 && isMostlyVertical(dx, dy);
      this.#measure();
      log.reason = null;
      if (log.result === 'none') log.result = 'scroll';
      // 只扣掉門檻。快速短滑只有兩三個事件，整段丟掉的話頁面幾乎不動。
      const share = Math.max(0, 1 - slack / Math.hypot(dx, dy)) || 0, widened = spread - oldSpread;
      this.#follow(dx * share, dy * share, spread - Math.sign(widened) * Math.max(0, Math.abs(widened) - slack));
      return;
    }
    this.#measure();
    this.#follow(dx, dy, oldSpread);
  }

  #follow(dx, dy, oldSpread) {
    const log = this.#log.at(-1);
    log.moved += (this.#target.moveBy(this.#isVerticalOnly ? 0 : dx, dy) ?? 0) / this.#pixelsPerMm();
    if (this.#fingers.size < 2 || !(oldSpread > 0) || !(this.#spread > 0)) return;
    this.#hasZoomed = true;
    log.result = 'zoom';
    log.zoom *= this.#target.zoomBy(this.#spread / oldSpread, this.#center) ?? 1;
  }

  /** isCancelled 是被系統取消，這時沒有慣性。 */
  up(id, time, isCancelled = false, stamp = time) {
    const hand = this.#hands.get(id);
    if (hand) {
      this.#hands.delete(id);
      if (hand.why !== 'resize') this.#leftHands = [...this.#recentHands(time), { x: hand.x, y: hand.y, time }];
    } else if (!this.#fingers.delete(id)) return;
    this.#pressedAt = null;
    if (isCancelled) this.#explain('cancel');
    if (this.#fingers.size) { if (!hand) this.#restart(stamp); return; }
    if (this.#isMoving) {
      const limit = (v) => Math.min(this.#maxVelocity, Math.max(-this.#maxVelocity, v));
      const velocity = this.#tracker.velocityAt(stamp), x = this.#isVerticalOnly ? 0 : velocity.x, { y } = velocity;
      if (!this.#hasZoomed && !isCancelled && (x || y)) {
        this.#log.at(-1).isFlung = true;
        this.#target.startFling({ x: limit(x), y: limit(y) });
      } else this.#target.settle();
      this.#isMoving = false;
    }
    if (this.#hands.size) this.#stopMoving(); else this.#finish(time);
  }

  // ---- 靠著的手 ----

  #recentHands(time) { return this.#leftHands.filter((hand) => time - hand.time < HAND_MEMORY_MILLIS); }

  #isNearHand(contact, time) {
    const radius = HAND_RADIUS_MM * this.#pixelsPerMm();
    return [...this.#hands.values(), ...this.#recentHands(time)].some((hand) => distance(hand, contact) < radius);
  }

  #needsCare(time) { return this.#hands.size > 0 || this.#guard.isNearby(time); }

  /** 筆在附近或手還靠著時，要確定是手指在滑，不是寫字的手跟著筆移動。 */
  #isDeliberate(time) {
    if (!this.#needsCare(time)) return true;
    return [...this.#fingers.values()].every((finger) => {
      const travel = distance(finger, finger.start);
      const penTravel = finger.penAt && this.#penAt ? distance(this.#penAt, finger.penAt) : 0;
      return travel >= CAREFUL_TRAVEL_MM * this.#pixelsPerMm() && penTravel < travel / 2;
    });
  }

  #ignoreUntilAllUp(why) {
    this.#target.stopFling();
    this.#pressedAt = null;
    if (!this.fingerCount) return;
    this.#explain(why);
    this.#blockedBy = why;
    for (const hand of this.#hands.values()) hand.isLate = false;
    for (const [id, finger] of this.#fingers) this.#hands.set(id, { ...finger, why });
    this.#fingers.clear();
    this.#stopMoving();
  }

  // ---- 移動 ----

  #stopMoving() {
    if (this.#isMoving) this.#target.settle();
    this.#isMoving = this.#hasZoomed = this.#isVerticalOnly = false;
  }

  /** 全部離開了。 */
  #finish(time) {
    this.#stopMoving();
    this.#blockedBy = this.#pressedAt = null;
    this.#closeLog(time);
  }

  /** 手指增加或減少，從現在的位置重新計算。知道時間時，現在的位置就是第一個樣本，短滑才有慣性。 */
  #restart(stamp = null) {
    if (this.#fingers.size > 1) this.#isVerticalOnly = false;
    this.#measure();
    this.#tracker = new VelocityTracker();
    if (stamp !== null) this.#tracker.add(stamp, this.#center.x, this.#center.y);
  }

  #measure() { [this.#center, this.#spread] = this.#measured(); }

  /** 所有手指的中點，以及與中點的平均距離。 */
  #measured() {
    const all = [...this.#fingers.values()], n = all.length;
    const center = { x: all.reduce((sum, p) => sum + p.x, 0) / n, y: all.reduce((sum, p) => sum + p.y, 0) / n };
    return [center, all.reduce((sum, p) => sum + distance(p, center), 0) / n];
  }

  // ---- 診斷 ----

  #openLog(time, result = 'none') {
    const quiet = this.#guard.quietFor(time);
    this.#log = [...this.#log, {
      startedAt: time, endedAt: null, fingers: this.fingerCount, size: 0, travel: 0, moved: 0, zoom: 1, isFlung: false, result, reason: null, press: null, clockLag: 0, penQuiet: Number.isFinite(quiet) ? Math.round(quiet) : null,
    }].slice(-MAX_LOG);
  }

  #closeLog(time) { const log = this.#log.at(-1); if (log) log.endedAt ??= time; }

  /** 手指沒有作用的原因，以最早的為準。 */
  #explain(why, replaces = false) {
    const log = this.#log.at(-1);
    if (!log || log.endedAt !== null || (why === 'cancel' && log.result !== 'none')) return;
    if (replaces || !log.reason || log.reason === 'careful') log.reason = why;
  }

  /** 按著卻沒有打開長按選單的原因，以最早的為準。 */
  notePress(why) {
    const log = this.#log.at(-1);
    if (log && log.endedAt === null) log.press ??= why;
  }

  /** 接觸有多大（毫米），以及事件的時間比收到時早多少。 */
  note(size, clockLag) {
    const log = this.#log.at(-1);
    if (!log || log.endedAt !== null) return;
    log.size = Math.max(log.size, size);
    if (Math.abs(clockLag) > Math.abs(log.clockLag)) log.clockLag = Math.round(clockLag);
  }

  /** 手指抓住了選取框，不經過這裡。 */
  noteDrag(time) { this.#openLog(time, 'drag'); this.#log.at(-1).fingers = 1; this.#closeLog(time); }

  /** 由舊到新，沒有座標。travel（手指）、moved（頁面，不含慣性）與 size 是毫米，ago 是幾秒前結束。 */
  stats(time) {
    const round = (value) => Math.round(value * 10) / 10;
    return this.#log.map(({ startedAt, endedAt, size, travel, moved, zoom, ...rest }) => ({
      ...rest, size: round(size), travel: round(travel), moved: round(moved), zoom: Math.round(zoom * 100) / 100, millis: Math.round((endedAt ?? time) - startedAt), ago: Math.round((time - (endedAt ?? time)) / 1000), isDone: endedAt !== null,
    }));
  }
}
