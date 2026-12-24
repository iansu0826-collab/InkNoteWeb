// 頁面座標的單位是 0.1 毫米，原點在頁面左上角。與三星版相同，不可更改。
export const UNITS_PER_MM = 10;
export const PAGE_WIDTH = 2100;
export const PAGE_HEIGHT = 2970;
/** 上下兩頁的間隔。 */
export const PAGE_GAP = 60;
export const PAGE_PITCH = PAGE_HEIGHT + PAGE_GAP;
export const mm = (value) => value * UNITS_PER_MM;
