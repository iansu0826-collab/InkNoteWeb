// 一筆畫成的直角（RightAngle.kt）。排在所有圖形判斷的最後，原本會轉換的都不變。
import { mm } from '../core/units.js';
import {
  LineSplitter, angleBetween, center, distanceBetween, dot, getDistance, intersection, minBy, minus, plus, squareAxes, times,
} from './geometry.js';

/** 每一邊在 100% 顯示時至少要這麼長。「口」的橫折與直角在幾何上相同，只能靠大小分辨，不可縮短。 */
const MIN_SIDE = mm(8.5);
/** 夾角與 90 度最多相差幾度。 */
const MAX_SKEW = 16;
/** 每一邊只是筆畫的一段，靠近轉角的一端略彎，所以比單獨一條直線放寬。這是直線誤差上限的倍數。 */
const SIDE_SLACK = 1.5;
/** 找方向時，每一邊去掉靠近轉角的這個比例，圓掉的轉角才不會讓邊歪掉。 */
const CORNER_MARGIN = 0.15;
/** 筆跡離兩邊的交點最多這麼遠，是較短一邊的比例。更遠就是大圓角。 */
const MAX_CORNER_GAP = 0.13;
/** 每一邊至少跨過這麼多個取樣間隔。 */
const MIN_SIDE_STEPS = 4;

const margin = (steps) => Math.max(Math.trunc(steps * CORNER_MARGIN), 1);

/**
 * 只有一個轉角、兩邊都夠直而且接近垂直的一筆，整理成準確的直角：端點、轉角、端點。不像時為 null。
 *
 * path 是去掉小鉤的筆跡，已經放大到 100% 顯示時的大小。fitLine 與 slackFor 見 shape.js。
 */
export function rightAngle(path, fitLine, slackFor) {
  if (path.length < 2 * MIN_SIDE) return null;
  const splitter = new LineSplitter(path, false), last = path.size - 1;
  const steps = Array.from({ length: last - 2 * MIN_SIDE_STEPS + 1 }, (_, i) => MIN_SIDE_STEPS + i);
  const turn = minBy(steps, (it) => splitter.error(0, it) + splitter.error(it, last));
  const sideOf = (from, to) => {
    if (to - from < 2) return null;
    const side = path.slice(from, to);
    return fitLine(side, SIDE_SLACK * slackFor(side.diagonal));
  };
  const before = sideOf(0, turn - margin(turn)), after = before && sideOf(turn + margin(last - turn), last);
  if (!after || Math.abs(angleBetween(before.direction, after.direction) - 90) > MAX_SKEW) return null;

  const corner = intersection(before.start, before.direction, after.start, after.direction);
  if (!corner) return null;
  const a = minus(before.start, corner), b = minus(after.end, corner);
  // 交點落在筆跡的另一頭時，兩邊其實沒有相接。
  if (dot(a, before.direction) >= 0 || dot(b, after.direction) <= 0) return null;
  const shorter = Math.min(getDistance(a), getDistance(b));
  if (shorter < MIN_SIDE) return null;
  let gap = Infinity;
  for (let i = 0; i <= last; i++) gap = Math.min(gap, distanceBetween(path.at(i), corner));
  if (gap > MAX_CORNER_GAP * shorter) return null;

  const [u, w] = squareAxes(a, b);
  const raw = [times(u, getDistance(a)), { x: 0, y: 0 }, times(w, getDistance(b))];
  const shift = minus(center([before.start, corner, after.end]), center(raw));
  const line = raw.map((p) => plus(p, shift));
  return { lines: [line], score: Math.min(before.score, after.score), terminals: cornerTerminals(line, u, w) };
}

/** 兩端，本體是轉角。只有水平與垂直時才有：自動接線把斜的端點當成一條直線的兩端，接上後轉角會不見。 */
function cornerTerminals(line, first, second) {
  if (first.x !== 0 && first.y !== 0) return [];
  return [
    { line: 0, isEnd: false, isLead: true, root: line[1], outward: first },
    { line: 0, isEnd: true, isLead: true, root: line[1], outward: second },
  ];
}
