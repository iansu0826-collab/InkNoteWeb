// 包裝筆刷引擎。座標是頁面單位（0.1 毫米），時間是毫秒。
import createInk from '../vendor/ink-engine.js';
import { brushSettings, settingsFor } from '../core/pens.js';
import { decodeInputs, encodeInputs } from '../format/strokeInput.js';
import { decodeErasures } from '../format/erasures.js';
import { drawnPieces } from '../edit/eraser.js';
import { sliceRaw } from '../edit/slice.js';

const FLOATS_PER_INPUT = 6; // x、y、毫秒、筆壓、傾斜、方向；沒有時為 -1
const STYLUS = 3;
const UNIT_LENGTH_CM = Math.fround(0.01);
const MAX_TILT = Math.fround(Math.PI / 2);
const FULL_TURN = Math.fround(Math.PI * 2);

export async function loadEngine() {
  const m = await createInk();
  const base = m._ink_input_buffer() >> 2;
  const maxInputs = m._ink_max_inputs();

  const check = (ok) => { if (!ok) throw new Error(`筆刷引擎：${m.UTF8ToString(m._ink_error())}`); };

  // 書寫中的筆跡在開始時已複製一份筆刷，之後換筆刷不會影響它。
  let brushKey = null;
  function useBrush(settings) {
    const values = [settings.widthMm, settings.variation, settings.softness, settings.smoothing, settings.taper];
    const key = `${values}|${settings.pattern ?? ''}`;
    if (key === brushKey) return;
    brushKey = null;
    if (settings.pattern) {
      const [dash, gap, spacing] = settings.pattern, period = dash + gap;
      // 界線放在兩個圓點的正中間，週期往前移半個間隔，計算誤差才不會影響結果。點線的每一點都看得見。
      check(dash === 1
        ? m._ink_set_patterned_brush(...values, period, 0, 0, 0)
        : m._ink_set_patterned_brush(...values, spacing, (dash - 1 + spacing) / period, -spacing / 2, period - spacing / 2));
    } else check(m._ink_set_brush(...values));
    brushKey = key;
  }

  function put(slot, x, y, t, p, tilt, orientation) {
    const heap = m.HEAPF32, at = base + slot * FLOATS_PER_INPUT;
    heap[at] = x; heap[at + 1] = y; heap[at + 2] = t; heap[at + 3] = p; heap[at + 4] = tilt; heap[at + 5] = orientation;
  }

  function readOutlines(count) {
    const sizes = m._ink_outline_sizes() >> 2;
    let at = m._ink_outline_points() >> 2;
    return Array.from({ length: count }, (_, i) => {
      const start = at;
      at += m.HEAP32[sizes + i] * 2;
      return m.HEAPF32.slice(start, at);
    });
  }

  /** 與三星版重新顯示已存檔筆跡相同的路徑：一次給全部輸入點。 */
  function batch(raw, settings) {
    if (raw.toolType < 0 || raw.toolType > STYLUS) throw new Error(`不認得的輸入工具：${raw.toolType}`);
    useBrush(settings);
    m._ink_batch_clear();
    const { x, y, t, pressure, tilt, orientation } = raw;
    for (let from = 0; from < x.length; from += maxInputs) {
      const count = Math.min(maxInputs, x.length - from);
      for (let i = 0; i < count; i++) {
        const k = from + i;
        put(i, x[k], y[k], t[k], pressure ? pressure[k] : -1, tilt ? tilt[k] : -1, orientation ? orientation[k] : -1);
      }
      check(m._ink_batch_add(count));
    }
    return readOutlines(m._ink_batch_outlines());
  }

  const known = new WeakMap(); // stroke → { outlines, problem }
  // 沒有切斷過的形狀也用輸入點記住，提筆後加上編號或換顏色時不必重算。
  const shapes = new WeakMap(); // inputs → { key, outlines }

  function wholeShape(inputs, raw, settings) {
    const key = Object.values(settings).join();
    const old = shapes.get(inputs);
    if (old?.key === key) return old.outlines;
    const outlines = batch(raw ?? decodeInputs(inputs), settings);
    shapes.set(inputs, { key, outlines });
    return outlines;
  }

  function compute(stroke) {
    const settings = brushSettings(stroke);
    if (!settings) return { outlines: null, problem: settingsFor(stroke.penName, stroke.penVersion) ? 'damaged' : 'unknown-pen' };
    try {
      const isCut = stroke.erasures && decodeErasures(stroke.erasures).ranges.length > 0;
      if (!isCut) return { outlines: wholeShape(stroke.inputs, null, settings), problem: null };
      const raw = decodeInputs(stroke.inputs);
      const outlines = drawnPieces(stroke).flatMap(({ start, end, isSolid }) =>
        batch(sliceRaw(raw, start, end), isSolid ? { ...settings, pattern: undefined } : settings));
      return { outlines, problem: null };
    } catch (error) {
      return { outlines: null, problem: 'damaged', error };
    }
  }

  function resultOf(stroke) {
    let result = known.get(stroke);
    if (!result) known.set(stroke, result = compute(stroke));
    return result;
  }

  let active = null;

  return {
    outlines: (stroke) => resultOf(stroke).outlines,
    /** outlines 為 null 的原因：'unknown-pen' 或 'damaged'（資料損毀或引擎拒絕）。畫得出來時為 null。 */
    problem: (stroke) => resultOf(stroke).problem,
    startLive(pen) {
      if (active) throw new Error('上一筆還沒有結束');
      const settings = brushSettings(pen);
      if (!settings) throw new Error(`不認得的筆刷：${pen.penName} ${pen.penVersion}`);
      useBrush(settings);
      check(m._ink_start());

      const points = []; // 送進引擎的數值，時間從 0 開始，可以有小數
      let startTime = 0, hasTilt = false, hasOrientation = false;
      const live = {};
      const isActive = () => { if (active !== live) throw new Error('這一筆已經結束'); };

      /** 換成引擎接受的數值；位置重複或不是數字時為 null。 */
      function accept(q, last) {
        const x = Math.fround(q.x), y = Math.fround(q.y);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(q.t)) return null;
        if (last && x === last.x && y === last.y) return null;
        // 時間倒退時夾到上一點，不可丟掉寫過的地方。
        const t = last ? Math.max(last.t, q.t - startTime) : 0;
        const p = Number.isFinite(q.p) ? Math.fround(Math.min(1, Math.max(0, q.p))) : last?.p ?? 0;
        // 同一筆的每一點要有相同的欄位，所以由第一點決定，之後缺少時沿用前一點。
        let tilt = -1, orientation = -1;
        if (hasTilt) tilt = Number.isFinite(q.tilt) ? Math.min(MAX_TILT, Math.fround(Math.max(0, q.tilt))) : last.tilt;
        if (hasOrientation) {
          if (Number.isFinite(q.orientation)) {
            const angle = Math.fround(((q.orientation % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI));
            orientation = angle >= FULL_TURN ? 0 : angle;
          } else orientation = last.orientation;
        }
        return { x, y, t, p, tilt, orientation };
      }

      function send(real, predicted) {
        [...real, ...predicted].forEach((q, i) => put(i, q.x, q.y, q.t, q.p, q.tilt, q.orientation));
        check(m._ink_extend(real.length, predicted.length, points.at(-1).t));
      }

      live.extend = (added, predicted = []) => {
        isActive();
        const fresh = [];
        for (const q of added) {
          if (!points.length) {
            startTime = q.t;
            hasTilt = Number.isFinite(q.tilt);
            hasOrientation = Number.isFinite(q.orientation);
          }
          const point = accept(q, points.at(-1));
          if (point) { points.push(point); fresh.push(point); }
        }
        if (!points.length) return [];
        const guesses = [];
        for (const q of predicted) {
          const last = guesses.at(-1) ?? points.at(-1);
          const point = accept(q, last);
          if (point && point.t > last.t) guesses.push(point);
        }
        const half = maxInputs >> 1;
        while (fresh.length > half) send(fresh.splice(0, half), []);
        send(fresh, guesses.slice(0, half));
        return readOutlines(m._ink_live_outlines());
      };

      live.raw = () => ({
        toolType: STYLUS,
        noiseSeed: 0,
        strokeUnitLengthCm: UNIT_LENGTH_CM,
        x: Float32Array.from(points, (q) => q.x),
        y: Float32Array.from(points, (q) => q.y),
        t: Float64Array.from(points, (q) => Math.round(q.t)),
        pressure: Float32Array.from(points, (q) => q.p),
        tilt: hasTilt ? Float32Array.from(points, (q) => q.tilt) : null,
        orientation: hasOrientation ? Float32Array.from(points, (q) => q.orientation) : null,
      });

      // 只看記下的輸入點，不碰引擎裡書寫中的筆跡，所以途中畫面出錯也能存檔。
      live.finish = () => {
        isActive();
        active = null;
        if (!points.length) throw new Error('這一筆沒有輸入點');
        const raw = live.raw();
        const inputs = encodeInputs(raw);
        let outlines = null;
        try { outlines = wholeShape(inputs, raw, settings); } catch { /* 內容仍要交出去存檔 */ }
        return { inputs, outlines };
      };

      live.cancel = () => { if (active === live) active = null; };

      active = live;
      return live;
    },
  };
}
