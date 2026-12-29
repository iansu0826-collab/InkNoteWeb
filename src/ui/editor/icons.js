/** 工具列的圖示，與三星版的 drawable 相同。 */
const NS = 'http://www.w3.org/2000/svg'

const PATHS = {
  back: 'M15,5l-7,7 7,7',
  pages: 'M4,4h7v7H4zM13,4h7v7h-7zM4,13h7v7H4zM13,13h7v7h-7z',
  style: 'M5,3h14v18H5zM8,8h8M8,12h8M8,16h8',
  more: 'M12,5v.01M12,12v.01M12,19v.01',
  text: 'M5,7V5h14v2M12,5v14M9.5,19h5',
  bold: 'M7,5h6a3.5,3.5 0 0 1 0,7H7zM7,12h7a3.5,3.5 0 0 1 0,7H7z',
  italic: 'M10,5h8M6,19h8M14,5l-4,14',
  'align-left': 'M4,6h16M4,11h10M4,16h16M4,21h8',
  'align-center': 'M4,6h16M7,11h10M4,16h16M8,21h8',
  'align-right': 'M4,6h16M10,11h10M4,16h16M12,21h8',
  pen: 'M4,20l1,-5L16,4l4,4L9,19zM14,6l4,4',
  highlighter: 'M9,10l6,-6 5,5 -6,6zM9,10l-2,4 3,3 4,-2M7,14l-3,5h4l2,-2',
  eraser: 'M8,19l-4,-4L14,5l6,6 -8,8zM9,10l6,6M12,19h8',
  lasso: 'M8,18a4,4 0 0 1 -3,-7 6,6 0 0 1 11,-3 5,5 0 0 1 2,10z',
  part: 'M2,8h4M18,8h4M6,4.5h12v7H6zM17,14.5v7M13.5,18h7',
  shape: 'M9,4l5,8H4zM15.5,20a5,5 0 1 0 0,-10 5,5 0 0 0 0,10z',
  circuit: 'M2,12h4l1.5,-5 3,10 3,-10 3,10 1.5,-5h4',
  plus: 'M12,4v16M4,12h16',
  minus: 'M5,12h14',
  hold: 'M4,20l1,-4 7,-7 3,3 -7,7zM17,3v4M20,8h-4M14,4l1.5,2',
  opacity: 'M12,3c4,5 6,8 6,11a6,6 0 0 1 -12,0c0,-3 2,-6 6,-11zM12,3v17',
  pressure: 'M3,17c5,0 5,-9 9,-9s4,9 9,9M12,3v2',
  star: 'M12,3.5l2.6,5.4l5.9,0.8l-4.3,4.1l1,5.9L12,16.9l-5.2,2.8l1,-5.9L3.5,9.7l5.9,-0.8z',
  dropper: 'M4,20l1,-4 8,-8 3,3 -8,8zM12,7l2,-2a2.8,2.8 0 0 1 4,0 2.8,2.8 0 0 1 0,4l-2,2',
  palette: 'M12,3a9,9 0 1 0 0,18a9,9 0 1 0 0,-18M12,3v18M4.2,7.5l15.6,9M4.2,16.5l15.6,-9',
  swap: 'M4,8h14l-3,-3M20,16H6l3,3',
  trash: 'M4,6h16M9,6V4h6v2M6,6l1,14h10l1,-14M10,10v6M14,10v6',
  'erase-whole': 'M4,16c3,-9 6,-9 8,-3s5,3 8,-5',
  'erase-part': 'M4,16c2,-6 3,-8 5,-7M15,14c2,0 3,-2 5,-6M11,8l2,8',
  undo: 'M8,5L4,9l4,4M4,9h10a5,5 0 0 1 0,10h-3',
  lock: 'M6,10h12a2,2 0 0 1 2,2v7a2,2 0 0 1 -2,2H6a2,2 0 0 1 -2,-2v-7a2,2 0 0 1 2,-2zM8,10V7a4,4 0 0 1 8,0v3',
  redo: 'M16,5l4,4 -4,4M20,9H10a5,5 0 0 0 0,10h3',
}

export function svg(tag, attributes, ...children) {
  const node = document.createElementNS(NS, tag)
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value)
  node.append(...children)
  return node
}

/** 縮圖左上角的書籤，縮圖一定是白紙，所以顏色不隨深色模式改變。 */
export const bookmarkIcon = () =>
  svg('svg', { class: 'page-bookmark', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('path', { d: 'M6,0h12v20l-6,-5l-6,5z' }))

/** 只是裝飾，名稱由按鈕的 aria-label 提供。 */
export const icon = (name) =>
  svg(
    'svg',
    {
      class: 'icon',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': name === 'more' ? 3 : 1.8,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    },
    svg('path', { d: PATHS[name] }),
  )

/** 折線範圍最長的一邊。 */
export function extentOf(lines) {
  const xs = lines.flat().map((p) => p.x), ys = lines.flat().map((p) => p.y)
  return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
}

/** 圖形的縮圖，等比例放進 width×height。lines 是 {x,y} 的折線。有 extent 時當成每一邊都這麼長，幾張縮圖的比例才會相同。 */
export function linesThumbnail(lines, width, height, extent) {
  const stroke = 1.75
  const points = lines.flat()
  const left = Math.min(...points.map((p) => p.x))
  const top = Math.min(...points.map((p) => p.y))
  const wide = Math.max(...points.map((p) => p.x)) - left
  const high = Math.max(...points.map((p) => p.y)) - top
  // 水平或垂直的直線有一邊是 0。
  const scale = Math.min((width - stroke) / Math.max(extent ?? wide, 1e-3), (height - stroke) / Math.max(extent ?? high, 1e-3))
  const x0 = (width - wide * scale) / 2
  const y0 = (height - high * scale) / 2
  const place = ({ x, y }) => `${(x0 + (x - left) * scale).toFixed(2)},${(y0 + (y - top) * scale).toFixed(2)}`
  return svg(
    'svg',
    { width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true', class: 'shape-thumbnail' },
    ...lines.map((line) => svg('polyline', { points: line.map(place).join(' '), 'stroke-width': stroke })),
  )
}
