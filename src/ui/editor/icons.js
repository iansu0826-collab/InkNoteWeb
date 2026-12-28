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
  highlighter: 'M9,14l7,-10 4,3 -7,10zM9,14l-2,4 3,1 3,-2M4,21h16',
  eraser: 'M8,19l-4,-4L14,5l6,6 -8,8zM9,10l6,6M12,19h8',
  lasso: 'M8,18a4,4 0 0 1 -3,-7 6,6 0 0 1 11,-3 5,5 0 0 1 2,10z',
  part: 'M2,8h4M18,8h4M6,4.5h12v7H6zM17,14.5v7M13.5,18h7',
  shape: 'M9,4l5,8H4zM15.5,20a5,5 0 1 0 0,-10 5,5 0 0 0 0,10z',
  circuit: 'M2,12h4l1.5,-5 3,10 3,-10 3,10 1.5,-5h4',
  plus: 'M12,4v16M4,12h16',
  minus: 'M4,12h16',
  undo: 'M8,5L4,9l4,4M4,9h10a5,5 0 0 1 0,10h-3',
  redo: 'M16,5l4,4 -4,4M20,9H10a5,5 0 0 0 0,10h3',
}

export function svg(tag, attributes, ...children) {
  const node = document.createElementNS(NS, tag)
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value)
  node.append(...children)
  return node
}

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

/** 圖形的縮圖，等比例放進 width×height。lines 是 {x,y} 的折線。 */
export function linesThumbnail(lines, width, height) {
  const stroke = 1.75
  const points = lines.flat()
  const left = Math.min(...points.map((p) => p.x))
  const top = Math.min(...points.map((p) => p.y))
  const wide = Math.max(...points.map((p) => p.x)) - left
  const high = Math.max(...points.map((p) => p.y)) - top
  // 水平或垂直的直線有一邊是 0。
  const scale = Math.min((width - stroke) / Math.max(wide, 1e-3), (height - stroke) / Math.max(high, 1e-3))
  const x0 = (width - wide * scale) / 2
  const y0 = (height - high * scale) / 2
  const place = ({ x, y }) => `${(x0 + (x - left) * scale).toFixed(2)},${(y0 + (y - top) * scale).toFixed(2)}`
  return svg(
    'svg',
    { width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true', class: 'shape-thumbnail' },
    ...lines.map((line) => svg('polyline', { points: line.map(place).join(' '), 'stroke-width': stroke })),
  )
}
