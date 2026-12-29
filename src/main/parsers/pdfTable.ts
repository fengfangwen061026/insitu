/**
 * PDF 表格与单元格几何提取器（纯函数，无 Electron 依赖，可单测）
 *
 * 解决 PDF 表格翻译时的核心结构问题：
 *   1. 从 PDF 绘制指令流（operatorList）还原向量横线、竖线与斑马纹行框，精准识别有框表（含合并单元格）与三线表；
 *   2. 对无边框但多行多列严格对齐的表格做保守列沟检测；
 *   3. 将单元格内跨行折行的文本合并为完整语义单元（如 "Independent samples t-" + "test" → "Independent samples t-test"），
 *      并输出每个单元格的精确几何边界 `cellBox` 与按行从左到右的阅读顺序。
 */

import type { BBox } from '@shared/types'

export interface PdfFrag {
  text: string
  x: number
  y: number // 基线（PDF 坐标系：左下原点，y 向上）
  width: number
  height: number
  fontName: string
  fontSize: number
  page: number
}

export interface HSegment {
  y: number
  x1: number
  x2: number
}

export interface VSegment {
  x: number
  y1: number
  y2: number
}

export interface FilledRect {
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface PageVectorGraphics {
  hSegs: HSegment[]
  vSegs: VSegment[]
  filledRects: FilledRect[]
}

export interface TableCellRegion {
  row: number
  col: number
  rowSpan: number
  colSpan: number
  box: BBox
}

export interface DetectedTable {
  page: number
  bbox: BBox
  cells: TableCellRegion[]
  source: 'vector-grid' | 'horizontal-rules' | 'borderless'
}

export interface CellLine {
  frags: PdfFrag[]
  bbox: BBox
  text: string
  fontSize: number
  baseline: number
}

export interface ExtractedTableUnit {
  frags: PdfFrag[]
  lines: CellLine[]
  bbox: BBox
  cellBox: BBox
  text: string
  fontSize: number
  tableIndex: number
  row: number
  col: number
}

export interface PageTableExtractionResult {
  tables: DetectedTable[]
  units: ExtractedTableUnit[]
  consumedFrags: Set<PdfFrag>
}

export const EMPTY_VECTOR_GRAPHICS: PageVectorGraphics = {
  hSegs: [],
  vSegs: [],
  filledRects: []
}

export type Matrix6 = [number, number, number, number, number, number]

interface PendingSubpath {
  points: Array<[number, number]>
  /** 与 points[k-1] -> points[k] 一一对应，标记是否为直线段（用于支持圆角边框提取直边） */
  straightTo: boolean[]
  closed: boolean
  hasCurve: boolean
  isRect: boolean
}

interface GraphicsState {
  ctm: Matrix6
  strokeTransparent: boolean
  fillTransparent: boolean
  strokeAlpha: number
  fillAlpha: number
}

const CJK_OR_FULLWIDTH_RE = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/
const LIST_ITEM_START_RE = /^(?:[•●▪◦‣–—\-*]|(?:\d+|[a-zA-Z])[.)]|\(\d+\))\s+/

export function mulMatrix(m1: Matrix6, m2: Matrix6): Matrix6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
  ]
}

/** 将 PDF.js viewport.transform（左上原点、y 向下）转为旋转后可视页面的左下原点、y 向上仿射矩阵 */
export function viewportToBottomLeftTransform(
  viewportTransform: readonly number[],
  pageHeight: number
): Matrix6 {
  return [
    viewportTransform[0],
    -viewportTransform[1],
    viewportTransform[2],
    -viewportTransform[3],
    viewportTransform[4],
    pageHeight - viewportTransform[5]
  ]
}

function transformPoint(ctm: Matrix6, x: number, y: number): [number, number] {
  return [
    ctm[0] * x + ctm[2] * y + ctm[4],
    ctm[1] * x + ctm[3] * y + ctm[5]
  ]
}

function median(xs: number[], fallback: number): number {
  if (xs.length === 0) return fallback
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

function fragBBox(frags: PdfFrag[]): BBox {
  const x = Math.min(...frags.map((f) => f.x))
  const y = Math.min(...frags.map((f) => f.y - f.fontSize * 0.25))
  const x2 = Math.max(...frags.map((f) => f.x + f.width))
  const y2 = Math.max(...frags.map((f) => f.y + f.height))
  return { x, y, width: Math.max(0.5, x2 - x), height: Math.max(0.5, y2 - y), page: frags[0].page }
}

function unionBBoxes(boxes: BBox[]): BBox {
  const x = Math.min(...boxes.map((b) => b.x))
  const y = Math.min(...boxes.map((b) => b.y))
  const x2 = Math.max(...boxes.map((b) => b.x + b.width))
  const y2 = Math.max(...boxes.map((b) => b.y + b.height))
  return { x, y, width: x2 - x, height: y2 - y, page: boxes[0].page }
}

function subpathBounds(sp: PendingSubpath): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (sp.points.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [px, py] of sp.points) {
    if (px < minX) minX = px
    if (px > maxX) maxX = px
    if (py < minY) minY = py
    if (py > maxY) maxY = py
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null
  return { minX, minY, maxX, maxY }
}

function isAxisAlignedRectSubpath(sp: PendingSubpath): boolean {
  if (sp.hasCurve) return false
  if (sp.isRect) return true
  if (!sp.closed || sp.points.length < 4 || sp.points.length > 5) return false
  const b = subpathBounds(sp)
  if (!b) return false
  return sp.points.every(([px, py]) =>
    (Math.abs(px - b.minX) <= 1.2 || Math.abs(px - b.maxX) <= 1.2) &&
    (Math.abs(py - b.minY) <= 1.2 || Math.abs(py - b.maxY) <= 1.2)
  )
}

/* ============ 1. 从 pdfjs operatorList 提取向量边线与底纹矩形 ============ */

export function extractVectorGraphics(
  operatorList: { fnArray: readonly number[]; argsArray: readonly unknown[] },
  ops: Record<string, number>,
  pageTransform: Matrix6,
  pageWidth: number,
  pageHeight: number
): PageVectorGraphics {
  const hSegs: HSegment[] = []
  const vSegs: VSegment[] = []
  const filledRects: FilledRect[] = []

  let state: GraphicsState = {
    ctm: [...pageTransform],
    strokeTransparent: false,
    fillTransparent: false,
    strokeAlpha: 1,
    fillAlpha: 1
  }
  const stack: GraphicsState[] = []
  let subpaths: PendingSubpath[] = []
  let curSubpath: PendingSubpath | null = null

  const pushH = (y: number, a: number, b: number): void => {
    const x1 = Math.min(a, b)
    const x2 = Math.max(a, b)
    const len = x2 - x1
    if (len < 8 || !Number.isFinite(y)) return
    if (len >= pageWidth * 0.98 && (y <= 2 || y >= pageHeight - 2)) return
    hSegs.push({ y, x1, x2 })
  }

  const pushV = (x: number, a: number, b: number): void => {
    const y1 = Math.min(a, b)
    const y2 = Math.max(a, b)
    const len = y2 - y1
    if (len < 6 || !Number.isFinite(x)) return
    if (len >= pageHeight * 0.98 && (x <= 2 || x >= pageWidth - 2)) return
    vSegs.push({ x, y1, y2 })
  }

  const pushLine = (p1: [number, number], p2: [number, number]): void => {
    const dx = Math.abs(p2[0] - p1[0])
    const dy = Math.abs(p2[1] - p1[1])
    if (dy <= 0.75 && dx >= 8) {
      pushH((p1[1] + p2[1]) / 2, p1[0], p2[0])
    } else if (dx <= 0.75 && dy >= 6) {
      pushV((p1[0] + p2[0]) / 2, p1[1], p2[1])
    }
  }

  const addRectSubpath = (x: number, y: number, w: number, h: number): void => {
    if (Math.abs(w) < 1e-6 || Math.abs(h) < 1e-6) {
      const p0 = transformPoint(state.ctm, x, y)
      const p1 = transformPoint(state.ctm, x + w, y + h)
      const sp: PendingSubpath = {
        points: [p0, p1],
        straightTo: [false, true],
        closed: false,
        hasCurve: false,
        isRect: false
      }
      subpaths.push(sp)
      curSubpath = sp
      return
    }
    const p0 = transformPoint(state.ctm, x, y)
    const p1 = transformPoint(state.ctm, x + w, y)
    const p2 = transformPoint(state.ctm, x + w, y + h)
    const p3 = transformPoint(state.ctm, x, y + h)
    const sp: PendingSubpath = {
      points: [p0, p1, p2, p3],
      straightTo: [false, true, true, true],
      closed: true,
      hasCurve: false,
      isRect: true
    }
    subpaths.push(sp)
    curSubpath = null
  }

  const appendSubOps = (pathOps: readonly number[], pathArgs: readonly number[]): void => {
    let j = 0
    for (let i = 0; i < pathOps.length; i++) {
      const op = pathOps[i] | 0
      if (op === ops.moveTo) {
        const pt = transformPoint(state.ctm, pathArgs[j++], pathArgs[j++])
        curSubpath = { points: [pt], straightTo: [false], closed: false, hasCurve: false, isRect: false }
        subpaths.push(curSubpath)
      } else if (op === ops.lineTo) {
        const pt = transformPoint(state.ctm, pathArgs[j++], pathArgs[j++])
        if (!curSubpath) {
          curSubpath = { points: [pt], straightTo: [false], closed: false, hasCurve: false, isRect: false }
          subpaths.push(curSubpath)
        } else {
          curSubpath.points.push(pt)
          curSubpath.straightTo.push(true)
        }
      } else if (op === ops.curveTo) {
        const pt = transformPoint(state.ctm, pathArgs[j + 4], pathArgs[j + 5])
        j += 6
        if (curSubpath) {
          curSubpath.hasCurve = true
          curSubpath.points.push(pt)
          curSubpath.straightTo.push(false)
        }
      } else if (op === ops.curveTo2 || op === ops.curveTo3) {
        const pt = transformPoint(state.ctm, pathArgs[j + 2], pathArgs[j + 3])
        j += 4
        if (curSubpath) {
          curSubpath.hasCurve = true
          curSubpath.points.push(pt)
          curSubpath.straightTo.push(false)
        }
      } else if (op === ops.closePath) {
        if (curSubpath) curSubpath.closed = true
      } else if (op === ops.rectangle) {
        const x = pathArgs[j++]
        const y = pathArgs[j++]
        const w = pathArgs[j++]
        const h = pathArgs[j++]
        addRectSubpath(x, y, w, h)
      }
    }
  }

  const flushStroke = (forceClose: boolean): void => {
    if (state.strokeTransparent || state.strokeAlpha <= 0.01) return
    for (const sp of subpaths) {
      if (sp.points.length < 2) continue
      for (let k = 0; k < sp.points.length - 1; k++) {
        if (sp.straightTo[k + 1]) {
          pushLine(sp.points[k], sp.points[k + 1])
        }
      }
      if ((sp.closed || forceClose) && sp.points.length >= 3) {
        pushLine(sp.points[sp.points.length - 1], sp.points[0])
      }
    }
  }

  const flushFill = (): void => {
    if (state.fillTransparent || state.fillAlpha <= 0.01) return
    const rectBounds: Array<{ minX: number; minY: number; maxX: number; maxY: number }> = []

    for (const sp of subpaths) {
      if (sp.hasCurve || sp.points.length < 3) continue
      const b = subpathBounds(sp)
      if (!b) continue
      const w = b.maxX - b.minX
      const h = b.maxY - b.minY
      if (w >= pageWidth * 0.96 && h >= pageHeight * 0.96) continue

      if (h > 0 && h <= 4.5 && w >= 8) {
        pushH((b.minY + b.maxY) / 2, b.minX, b.maxX)
        continue
      }
      if (w > 0 && w <= 4.5 && h >= 6) {
        pushV((b.minX + b.maxX) / 2, b.minY, b.maxY)
        continue
      }
      if (isAxisAlignedRectSubpath(sp) && w >= 12 && h >= 6) {
        rectBounds.push(b)
      }
    }

    // 兼容部分渲染引擎以「外框 + 内框奇偶填充」绘制细边框的模式
    const consumedHollow = new Set<number>()
    for (let i = 0; i < rectBounds.length; i++) {
      for (let j = 0; j < rectBounds.length; j++) {
        if (i === j || consumedHollow.has(i) || consumedHollow.has(j)) continue
        const outer = rectBounds[i]
        const inner = rectBounds[j]
        const dL = inner.minX - outer.minX
        const dR = outer.maxX - inner.maxX
        const dB = inner.minY - outer.minY
        const dT = outer.maxY - inner.maxY
        if (dL >= -0.2 && dR >= -0.2 && dB >= -0.2 && dT >= -0.2) {
          const thinSides = [dL, dR, dB, dT].filter((d) => d > 0.1 && d <= 3.5).length
          if (thinSides >= 2 && Math.max(dL, dR, dB, dT) <= 4) {
            if (dB > 0.1 && dB <= 3.5) pushH((outer.minY + inner.minY) / 2, outer.minX, outer.maxX)
            if (dT > 0.1 && dT <= 3.5) pushH((outer.maxY + inner.maxY) / 2, outer.minX, outer.maxX)
            if (dL > 0.1 && dL <= 3.5) pushV((outer.minX + inner.minX) / 2, outer.minY, outer.maxY)
            if (dR > 0.1 && dR <= 3.5) pushV((outer.maxX + inner.maxX) / 2, outer.minY, outer.maxY)
            consumedHollow.add(i)
            consumedHollow.add(j)
          }
        }
      }
    }

    for (let i = 0; i < rectBounds.length; i++) {
      if (consumedHollow.has(i)) continue
      const b = rectBounds[i]
      const w = b.maxX - b.minX
      const h = b.maxY - b.minY
      if (w >= 16 && h >= 8 && h <= pageHeight * 0.45) {
        filledRects.push({ x1: b.minX, y1: b.minY, x2: b.maxX, y2: b.maxY })
      }
    }
  }

  const clearPath = (): void => {
    subpaths = []
    curSubpath = null
  }

  const strokeColorOps = new Set([
    ops.setStrokeColor,
    ops.setStrokeColorN,
    ops.setStrokeGray,
    ops.setStrokeRGBColor,
    ops.setStrokeCMYKColor
  ])
  const fillColorOps = new Set([
    ops.setFillColor,
    ops.setFillColorN,
    ops.setFillGray,
    ops.setFillRGBColor,
    ops.setFillCMYKColor
  ])

  const { fnArray, argsArray } = operatorList
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i]
    const args = argsArray[i] as unknown[] | null | undefined

    if (fn === ops.save) {
      stack.push({
        ctm: [...state.ctm],
        strokeTransparent: state.strokeTransparent,
        fillTransparent: state.fillTransparent,
        strokeAlpha: state.strokeAlpha,
        fillAlpha: state.fillAlpha
      })
    } else if (fn === ops.restore) {
      const prev = stack.pop()
      if (prev) state = prev
    } else if (fn === ops.transform && Array.isArray(args) && args.length >= 6) {
      state.ctm = mulMatrix(state.ctm, [
        Number(args[0]),
        Number(args[1]),
        Number(args[2]),
        Number(args[3]),
        Number(args[4]),
        Number(args[5])
      ])
    } else if (fn === ops.paintFormXObjectBegin) {
      stack.push({
        ctm: [...state.ctm],
        strokeTransparent: state.strokeTransparent,
        fillTransparent: state.fillTransparent,
        strokeAlpha: state.strokeAlpha,
        fillAlpha: state.fillAlpha
      })
      const mat = Array.isArray(args) ? (args[0] as number[] | null | undefined) : null
      if (Array.isArray(mat) && mat.length >= 6) {
        state.ctm = mulMatrix(state.ctm, [
          Number(mat[0]),
          Number(mat[1]),
          Number(mat[2]),
          Number(mat[3]),
          Number(mat[4]),
          Number(mat[5])
        ])
      }
    } else if (fn === ops.paintFormXObjectEnd) {
      const prev = stack.pop()
      if (prev) state = prev
    } else if (fn === ops.setGState && Array.isArray(args) && Array.isArray(args[0])) {
      for (const entry of args[0] as unknown[]) {
        if (!Array.isArray(entry) || entry.length < 2) continue
        if (entry[0] === 'CA' && typeof entry[1] === 'number') state.strokeAlpha = entry[1]
        if (entry[0] === 'ca' && typeof entry[1] === 'number') state.fillAlpha = entry[1]
      }
    } else if (fn === ops.setStrokeTransparent) {
      state.strokeTransparent = true
    } else if (fn === ops.setFillTransparent) {
      state.fillTransparent = true
    } else if (strokeColorOps.has(fn)) {
      state.strokeTransparent = false
    } else if (fillColorOps.has(fn)) {
      state.fillTransparent = false
    } else if (fn === ops.constructPath && Array.isArray(args) && args.length >= 2) {
      const pathOps = args[0] as number[] | null | undefined
      const pathArgs = args[1] as number[] | null | undefined
      if (Array.isArray(pathOps) && Array.isArray(pathArgs)) {
        appendSubOps(pathOps, pathArgs)
      }
    } else if (fn === ops.moveTo && Array.isArray(args) && args.length >= 2) {
      appendSubOps([ops.moveTo], [Number(args[0]), Number(args[1])])
    } else if (fn === ops.lineTo && Array.isArray(args) && args.length >= 2) {
      appendSubOps([ops.lineTo], [Number(args[0]), Number(args[1])])
    } else if (fn === ops.closePath) {
      appendSubOps([ops.closePath], [])
    } else if (fn === ops.rectangle && Array.isArray(args) && args.length >= 4) {
      addRectSubpath(Number(args[0]), Number(args[1]), Number(args[2]), Number(args[3]))
    } else if (fn === ops.stroke) {
      flushStroke(false)
      clearPath()
    } else if (fn === ops.closeStroke) {
      flushStroke(true)
      clearPath()
    } else if (fn === ops.fill || fn === ops.eoFill) {
      flushFill()
      clearPath()
    } else if (fn === ops.fillStroke || fn === ops.eoFillStroke) {
      flushFill()
      flushStroke(false)
      clearPath()
    } else if (fn === ops.closeFillStroke || fn === ops.closeEOFillStroke) {
      flushFill()
      flushStroke(true)
      clearPath()
    } else if (fn === ops.endPath) {
      clearPath()
    }
  }

  return {
    hSegs: mergeCollinearH(hSegs),
    vSegs: mergeCollinearV(vSegs),
    filledRects
  }
}

/* ============ 2. 共线线段合并 ============ */

function mergeCollinearH(segs: readonly HSegment[]): HSegment[] {
  if (segs.length === 0) return []
  const sorted = [...segs].sort((a, b) => a.y - b.y || a.x1 - b.x1)
  const clusters: HSegment[][] = []
  for (const s of sorted) {
    const last = clusters[clusters.length - 1]
    if (last && Math.abs(s.y - last[0].y) <= 1.5) last.push(s)
    else clusters.push([s])
  }
  const merged: HSegment[] = []
  for (const group of clusters) {
    group.sort((a, b) => a.x1 - b.x1)
    let curX1 = group[0].x1
    let curX2 = group[0].x2
    let yWeightSum = group[0].y * (curX2 - curX1)
    let weightSum = curX2 - curX1
    for (let i = 1; i < group.length; i++) {
      const s = group[i]
      if (s.x1 <= curX2 + 2.5) {
        const w = Math.max(1, s.x2 - s.x1)
        curX2 = Math.max(curX2, s.x2)
        yWeightSum += s.y * w
        weightSum += w
      } else {
        merged.push({ y: yWeightSum / Math.max(1, weightSum), x1: curX1, x2: curX2 })
        curX1 = s.x1
        curX2 = s.x2
        weightSum = Math.max(1, curX2 - curX1)
        yWeightSum = s.y * weightSum
      }
    }
    merged.push({ y: yWeightSum / Math.max(1, weightSum), x1: curX1, x2: curX2 })
  }
  return merged
}

function mergeCollinearV(segs: readonly VSegment[]): VSegment[] {
  if (segs.length === 0) return []
  const sorted = [...segs].sort((a, b) => a.x - b.x || a.y1 - b.y1)
  const clusters: VSegment[][] = []
  for (const s of sorted) {
    const last = clusters[clusters.length - 1]
    if (last && Math.abs(s.x - last[0].x) <= 1.5) last.push(s)
    else clusters.push([s])
  }
  const merged: VSegment[] = []
  for (const group of clusters) {
    group.sort((a, b) => a.y1 - b.y1)
    let curY1 = group[0].y1
    let curY2 = group[0].y2
    let xWeightSum = group[0].x * (curY2 - curY1)
    let weightSum = curY2 - curY1
    for (let i = 1; i < group.length; i++) {
      const s = group[i]
      if (s.y1 <= curY2 + 2.5) {
        const w = Math.max(1, s.y2 - s.y1)
        curY2 = Math.max(curY2, s.y2)
        xWeightSum += s.x * w
        weightSum += w
      } else {
        merged.push({ x: xWeightSum / Math.max(1, weightSum), y1: curY1, y2: curY2 })
        curY1 = s.y1
        curY2 = s.y2
        weightSum = Math.max(1, curY2 - curY1)
        xWeightSum = s.x * weightSum
      }
    }
    merged.push({ x: xWeightSum / Math.max(1, weightSum), y1: curY1, y2: curY2 })
  }
  return merged
}

/* ============ 3. 通用坐标聚类与行/列边界推断 ============ */

function clusterCoords(items: Array<{ pos: number; weight: number }>, mergeTol: number, minSpan: number): number[] {
  if (items.length === 0) return []
  const sorted = [...items].sort((a, b) => a.pos - b.pos)
  const groups: Array<{ pos: number; weight: number }> = []
  for (const it of sorted) {
    const last = groups[groups.length - 1]
    if (last && Math.abs(it.pos - last.pos) <= mergeTol) {
      const total = last.weight + it.weight
      last.pos = (last.pos * last.weight + it.pos * it.weight) / Math.max(1, total)
      last.weight = total
    } else {
      groups.push({ ...it })
    }
  }
  // 去掉过窄的伪缝隙，保留支撑权重更大的一侧坐标
  const pruned: Array<{ pos: number; weight: number }> = []
  for (const g of groups) {
    const last = pruned[pruned.length - 1]
    if (last && g.pos - last.pos < minSpan) {
      if (g.weight > last.weight) pruned[pruned.length - 1] = g
    } else {
      pruned.push(g)
    }
  }
  return pruned.map((g) => g.pos)
}

function segmentsCoverage(
  intervals: Array<[number, number]>,
  rangeStart: number,
  rangeEnd: number
): number {
  const len = rangeEnd - rangeStart
  if (len <= 0 || intervals.length === 0) return 0
  const clipped = intervals
    .map(([a, b]): [number, number] => [Math.max(rangeStart, a), Math.min(rangeEnd, b)])
    .filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0])
  if (clipped.length === 0) return 0
  let covered = 0
  let curS = clipped[0][0]
  let curE = clipped[0][1]
  for (let i = 1; i < clipped.length; i++) {
    const [s, e] = clipped[i]
    if (s <= curE) curE = Math.max(curE, e)
    else {
      covered += curE - curS
      curS = s
      curE = e
    }
  }
  covered += curE - curS
  return covered / len
}

/** 将同一区域内的片段按基线粗聚成视觉行（按 y 降序，即从上到下） */
function groupFragsIntoVisualRows(frags: readonly PdfFrag[]): PdfFrag[][] {
  const sorted = [...frags].sort((a, b) => b.y - a.y || a.x - b.x)
  const rows: PdfFrag[][] = []
  for (const f of sorted) {
    const last = rows[rows.length - 1]
    if (last && Math.abs(last[0].y - f.y) <= Math.max(last[0].fontSize, f.fontSize) * 0.45) {
      last.push(f)
    } else {
      rows.push([f])
    }
  }
  for (const r of rows) r.sort((a, b) => a.x - b.x)
  return rows
}

interface InferredRowBand {
  yBottom: number
  yTop: number
  activeCols: Set<number>
}

/**
 * 在缺少行内横线的纵向区域内，根据跨列文本分布推断每一行的纵向区间 [yBottom, yTop]（从上到下）。
 * 正确处理单行垂直居中单元格与多行折行单元格（避免把同一行的折行拆成两行）。
 */
function inferRowBands(
  frags: readonly PdfFrag[],
  colXs: readonly number[],
  bandBottom: number,
  bandTop: number
): InferredRowBand[] {
  if (frags.length === 0 || colXs.length < 2) return []
  const medFs = median(frags.map((f) => f.fontSize), 10)
  const colOf = (f: PdfFrag): number => {
    const cx = f.x + f.width / 2
    for (let c = 0; c < colXs.length - 1; c++) {
      if (cx >= colXs[c] - 2 && cx <= colXs[c + 1] + 2) return c
    }
    return cx < colXs[0] ? 0 : colXs.length - 2
  }

  // 每条视觉行计算其 y 区间与命中的列集合
  const visualRows = groupFragsIntoVisualRows(frags).map((r) => {
    const y1 = Math.min(...r.map((f) => f.y - f.fontSize * 0.2))
    const y2 = Math.max(...r.map((f) => f.y + Math.min(f.height, f.fontSize * 0.8)))
    const cols = new Set(r.map(colOf))
    return { y1, y2, cols, frags: r }
  })

  // 1) 合并 y 区间直接重叠（含轻微容差）的视觉行（如左列 2 行、中列 1 行垂直居中）
  const merged: Array<{ y1: number; y2: number; cols: Set<number> }> = []
  for (const vr of visualRows) {
    const last = merged[merged.length - 1]
    if (last && vr.y2 > last.y1) {
      last.y1 = Math.min(last.y1, vr.y1)
      last.y2 = Math.max(last.y2, vr.y2)
      for (const c of vr.cols) last.cols.add(c)
    } else {
      merged.push({ y1: vr.y1, y2: vr.y2, cols: new Set(vr.cols) })
    }
  }

  if (merged.length <= 1) {
    return merged.map((m) => ({ yBottom: bandBottom, yTop: bandTop, activeCols: m.cols }))
  }

  // 2) 若某视觉行只命中前一行列集合的子集，且与上一行的间隙明显小于行间主间隙，则归入上一行（处理顶对齐的多行折行单元格）
  const gaps: number[] = []
  for (let i = 1; i < merged.length; i++) {
    gaps.push(Math.max(0, merged[i - 1].y1 - merged[i].y2))
  }
  const maxGap = Math.max(...gaps)
  const medGap = median(gaps, medFs * 0.5)
  const combined: Array<{ y1: number; y2: number; cols: Set<number> }> = [merged[0]]
  for (let i = 1; i < merged.length; i++) {
    const prev = combined[combined.length - 1]
    const cur = merged[i]
    const gap = Math.max(0, prev.y1 - cur.y2)
    const isStrictSubsetOfPrev =
      cur.cols.size < prev.cols.size && [...cur.cols].every((c) => prev.cols.has(c))
    const tightWrap =
      gap > 0 &&
      isStrictSubsetOfPrev &&
      gap < medFs * 0.55 &&
      (maxGap >= Math.max(medFs * 0.65, gap * 1.45) ||
        medGap >= Math.max(gap + medFs * 0.25, gap * 1.45))
    if (tightWrap) {
      prev.y1 = Math.min(prev.y1, cur.y1)
      for (const c of cur.cols) prev.cols.add(c)
    } else {
      combined.push(cur)
    }
  }

  // 3) 用相邻行外沿的中点作为行分割线，钳制在 [bandBottom, bandTop] 内
  const bands: InferredRowBand[] = []
  for (let i = 0; i < combined.length; i++) {
    const top = i === 0 ? bandTop : Math.min(bandTop, (combined[i - 1].y1 + combined[i].y2) / 2)
    const bot =
      i === combined.length - 1
        ? bandBottom
        : Math.max(bandBottom, (combined[i].y1 + combined[i + 1].y2) / 2)
    if (top > bot + 1) {
      bands.push({ yBottom: bot, yTop: top, activeCols: combined[i].cols })
    }
  }
  return bands
}

/* ============ 4. Tier 1: 有边框向量网格表检测 ============ */

function segsIntersect(h: HSegment, v: VSegment, tol = 3): boolean {
  return v.x >= h.x1 - tol && v.x <= h.x2 + tol && h.y >= v.y1 - tol && h.y <= v.y2 + tol
}

function detectVectorGridTables(
  graphics: PageVectorGraphics,
  frags: readonly PdfFrag[],
  page: number,
  pageWidth: number,
  pageHeight: number
): { tables: DetectedTable[]; usedH: Set<number>; usedV: Set<number> } {
  const { hSegs, vSegs } = graphics
  const tables: DetectedTable[] = []
  const usedH = new Set<number>()
  const usedV = new Set<number>()
  if (hSegs.length === 0 || vSegs.length === 0) return { tables, usedH, usedV }

  const hVisited = new Array(hSegs.length).fill(false)
  const vVisited = new Array(vSegs.length).fill(false)

  for (let seedH = 0; seedH < hSegs.length; seedH++) {
    if (hVisited[seedH]) continue
    const compH: number[] = []
    const compV: number[] = []
    const queue: Array<{ kind: 'h' | 'v'; idx: number }> = [{ kind: 'h', idx: seedH }]
    hVisited[seedH] = true

    while (queue.length > 0) {
      const node = queue.shift()!
      if (node.kind === 'h') {
        compH.push(node.idx)
        const h = hSegs[node.idx]
        for (let vi = 0; vi < vSegs.length; vi++) {
          if (!vVisited[vi] && segsIntersect(h, vSegs[vi])) {
            vVisited[vi] = true
            queue.push({ kind: 'v', idx: vi })
          }
        }
      } else {
        compV.push(node.idx)
        const v = vSegs[node.idx]
        for (let hi = 0; hi < hSegs.length; hi++) {
          if (!hVisited[hi] && segsIntersect(hSegs[hi], v)) {
            hVisited[hi] = true
            queue.push({ kind: 'h', idx: hi })
          }
        }
      }
    }

    if (compV.length < 1 || (compH.length < 2 && compV.length < 2)) continue

    const hs = compH.map((i) => hSegs[i])
    const vs = compV.map((i) => vSegs[i])

    const minX = Math.min(...hs.map((h) => h.x1), ...vs.map((v) => v.x))
    const maxX = Math.max(...hs.map((h) => h.x2), ...vs.map((v) => v.x))
    const minY = Math.min(...hs.map((h) => h.y), ...vs.map((v) => v.y1))
    const maxY = Math.max(...hs.map((h) => h.y), ...vs.map((v) => v.y2))
    const tableW = maxX - minX
    const tableH = maxY - minY
    if (tableW < 40 || tableH < 18) continue

    const xCandidates = vs.map((v) => ({ pos: v.x, weight: Math.max(1, v.y2 - v.y1) }))
    const minVx = Math.min(...vs.map((v) => v.x))
    const maxVx = Math.max(...vs.map((v) => v.x))
    if (minVx - minX > 12) xCandidates.push({ pos: minX, weight: tableH * 0.5 })
    if (maxX - maxVx > 12) xCandidates.push({ pos: maxX, weight: tableH * 0.5 })

    const yCandidates = hs.map((h) => ({ pos: h.y, weight: Math.max(1, h.x2 - h.x1) }))
    const minHy = Math.min(...hs.map((h) => h.y))
    const maxHy = Math.max(...hs.map((h) => h.y))
    if (minHy - minY > 8) yCandidates.push({ pos: minY, weight: tableW * 0.5 })
    if (maxY - maxHy > 8) yCandidates.push({ pos: maxY, weight: tableW * 0.5 })

    const xs = clusterCoords(xCandidates, 2.5, 10)
    const ys = clusterCoords(yCandidates, 2.5, 7) // 升序：底部到顶部
    const numCols = xs.length - 1
    const numRows = ys.length - 1
    if (numCols < 2 || numRows < 1) continue

    // 筛选落在此候选表格范围内的文本片段
    const inTableFrags = frags.filter((f) => {
      const cx = f.x + f.width / 2
      const cy = f.y + f.height / 2
      return cx >= minX - 2 && cx <= maxX + 2 && cy >= minY - 2 && cy <= maxY + 2
    })
    if (inTableFrags.length < 2) continue

    const rowTop = (r: number): number => ys[numRows - r]
    const rowBot = (r: number): number => ys[numRows - 1 - r]

    const hasVerticalWall = (x: number, y1: number, y2: number): boolean => {
      const matching = vs
        .filter((v) => Math.abs(v.x - x) <= 2.5)
        .map((v): [number, number] => [v.y1, v.y2])
      return segmentsCoverage(matching, y1, y2) >= 0.45
    }

    const hasHorizontalWall = (y: number, x1: number, x2: number): boolean => {
      const matching = hs
        .filter((h) => Math.abs(h.y - y) <= 2.5)
        .map((h): [number, number] => [h.x1, h.x2])
      return segmentsCoverage(matching, x1, x2) >= 0.45
    }

    // 合并 colspan / rowspan 单元格
    const visited = Array.from({ length: numRows }, () => new Array<boolean>(numCols).fill(false))
    const rawCells: TableCellRegion[] = []

    for (let r = 0; r < numRows; r++) {
      for (let c = 0; c < numCols; c++) {
        if (visited[r][c]) continue
        let c2 = c + 1
        while (c2 < numCols && !visited[r][c2] && !hasVerticalWall(xs[c2], rowBot(r), rowTop(r))) {
          c2++
        }
        let r2 = r + 1
        while (r2 < numRows) {
          let canExtendDown = true
          for (let cc = c; cc < c2; cc++) {
            if (visited[r2][cc] || hasHorizontalWall(rowBot(r2 - 1), xs[cc], xs[cc + 1])) {
              canExtendDown = false
              break
            }
          }
          if (canExtendDown && c > 0 && !hasVerticalWall(xs[c], rowBot(r2), rowTop(r2))) {
            canExtendDown = false
          }
          if (canExtendDown && c2 < numCols && !hasVerticalWall(xs[c2], rowBot(r2), rowTop(r2))) {
            canExtendDown = false
          }
          if (canExtendDown) {
            for (let cc = c + 1; cc < c2; cc++) {
              if (hasVerticalWall(xs[cc], rowBot(r2), rowTop(r2))) {
                canExtendDown = false
                break
              }
            }
          }
          if (!canExtendDown) break
          r2++
        }

        for (let rr = r; rr < r2; rr++) {
          for (let cc = c; cc < c2; cc++) visited[rr][cc] = true
        }
        rawCells.push({
          row: r,
          col: c,
          rowSpan: r2 - r,
          colSpan: c2 - c,
          box: {
            x: xs[c],
            y: rowBot(r2 - 1),
            width: xs[c2] - xs[c],
            height: rowTop(r) - rowBot(r2 - 1),
            page
          }
        })
      }
    }

    // 处理仅有竖线+首尾横线（正文行间无横线）的纵向大带：按跨列文本行自动细分行
    const medFs = median(inTableFrags.map((f) => f.fontSize), 10)
    const cells: TableCellRegion[] = []
    let nextRowIdx = 0
    for (let r = 0; r < numRows; r++) {
      const bandCells = rawCells.filter((cell) => cell.row === r)
      const hasRowSpanHere = rawCells.some(
        (cell) => cell.rowSpan > 1 && cell.row <= r && cell.row + cell.rowSpan > r
      )
      const bandH = rowTop(r) - rowBot(r)
      if (!hasRowSpanHere && numRows <= 2 && bandCells.length >= 2 && bandH > medFs * 3.5) {
        const bandFrags = inTableFrags.filter((f) => {
          const cy = f.y + f.height / 2
          return cy >= rowBot(r) - 1 && cy <= rowTop(r) + 1
        })
        const bandColXs = [
          ...new Set(bandCells.flatMap((cell) => [cell.box.x, cell.box.x + cell.box.width]))
        ].sort((a, b) => a - b)
        const subRows = inferRowBands(bandFrags, bandColXs, rowBot(r), rowTop(r))
        const multiColRows = subRows.filter((sr) => sr.activeCols.size >= 2).length
        if (subRows.length >= 2 && multiColRows >= 2) {
          for (const sr of subRows) {
            for (const bc of bandCells) {
              cells.push({
                row: nextRowIdx,
                col: bc.col,
                rowSpan: 1,
                colSpan: bc.colSpan,
                box: {
                  x: bc.box.x,
                  y: sr.yBottom,
                  width: bc.box.width,
                  height: sr.yTop - sr.yBottom,
                  page
                }
              })
            }
            nextRowIdx++
          }
          continue
        }
      }
      for (const bc of bandCells) {
        cells.push({ ...bc, row: nextRowIdx })
      }
      nextRowIdx++
    }

    // 校验：至少 2 列与 2 行含有效文本，过滤纯装饰边框/空白图网格/整页双栏边框
    const occupiedCols = new Set<number>()
    const occupiedRows = new Set<number>()
    const cellFragCounts = new Map<TableCellRegion, number>()
    for (const f of inTableFrags) {
      const cell = findContainingCell(cells, f)
      if (!cell) continue
      occupiedCols.add(cell.col)
      occupiedRows.add(cell.row)
      cellFragCounts.set(cell, (cellFragCounts.get(cell) ?? 0) + 1)
    }
    if (occupiedCols.size < 2 || occupiedRows.size < 2) continue

    const nonEmptyCells = cellFragCounts.size
    if (cells.length > 40 && nonEmptyCells < Math.max(4, cells.length * 0.15)) continue

    // 过滤整页双栏装饰边框（满页 2 列且单元内含十几行正文段落）
    if (tableW > pageWidth * 0.9 && tableH > pageHeight * 0.9 && numCols <= 2 && nextRowIdx <= 3) {
      const maxFragsInOneCell = Math.max(0, ...cellFragCounts.values())
      if (maxFragsInOneCell > 24) continue
    }

    tables.push({
      page,
      bbox: { x: minX, y: minY, width: tableW, height: tableH, page },
      cells,
      source: 'vector-grid'
    })
    for (const hi of compH) usedH.add(hi)
    for (const vi of compV) usedV.add(vi)
  }

  return { tables, usedH, usedV }
}

/* ============ 5. Tier 2: 三线表 / 横线表（含斑马纹底纹行） ============ */

function findColumnGutters(
  visualRows: readonly PdfFrag[][],
  x1: number,
  x2: number,
  minGutterW: number,
  minEmptyRatio: number
): number[] {
  const span = x2 - x1
  if (span < 40 || visualRows.length < 2) return []

  // 忽略跨越整行且内部无明显列间隙的通栏子标题行
  const medFs = median(visualRows.flat().map((f) => f.fontSize), 10)
  const candidateRows = visualRows.filter((row) => {
    if (row.length >= 2) {
      for (let i = 1; i < row.length; i++) {
        const gap = row[i].x - (row[i - 1].x + row[i - 1].width)
        if (gap >= minGutterW * 0.85) return true
      }
    }
    const rx1 = Math.min(...row.map((f) => f.x))
    const rx2 = Math.max(...row.map((f) => f.x + f.width))
    return rx2 - rx1 < span * 0.78
  })
  if (candidateRows.length < 2) return []

  const step = 1
  const lo = Math.floor(x1 / step)
  const hi = Math.ceil(x2 / step)
  const totalCols = hi - lo + 1
  if (totalCols <= 4) return []

  const emptyCounts = new Array<number>(totalCols).fill(0)
  for (const row of candidateRows) {
    for (let i = 0; i < totalCols; i++) {
      const x = (lo + i) * step
      const covered = row.some((f) => f.x - 0.5 <= x && x <= f.x + f.width + 0.5)
      if (!covered) emptyCounts[i]++
    }
  }

  const needed = Math.ceil(candidateRows.length * minEmptyRatio)
  const dataMinX = Math.min(...candidateRows.flat().map((f) => f.x))
  const dataMaxX = Math.max(...candidateRows.flat().map((f) => f.x + f.width))

  const gutters: number[] = []
  let start: number | null = null
  for (let i = 0; i <= totalCols; i++) {
    const ok = i < totalCols && emptyCounts[i] >= needed
    if (ok) {
      if (start === null) start = i
    } else if (start !== null) {
      const gx1 = (lo + start) * step
      const gx2 = (lo + i) * step
      const gw = gx2 - gx1
      // 仅保留位于文本左右外沿内部的列间沟
      if (gw >= minGutterW && gx1 > dataMinX + medFs * 0.5 && gx2 < dataMaxX - medFs * 0.5) {
        gutters.push((gx1 + gx2) / 2)
      }
      start = null
    }
  }
  return gutters
}

function synthesizeZebraHorizontalRules(
  filledRects: readonly FilledRect[],
  pageWidth: number
): HSegment[] {
  const wideRects = filledRects
    .filter((r) => r.x2 - r.x1 >= Math.min(120, pageWidth * 0.25) && r.y2 - r.y1 <= 65)
    .sort((a, b) => b.y2 - a.y2 || a.x1 - b.x1)
  const extra: HSegment[] = []
  const used = new Array(wideRects.length).fill(false)

  for (let i = 0; i < wideRects.length; i++) {
    if (used[i]) continue
    const base = wideRects[i]
    const group = [base]
    used[i] = true
    for (let j = i + 1; j < wideRects.length; j++) {
      if (used[j]) continue
      const r = wideRects[j]
      if (Math.abs(r.x1 - base.x1) <= 6 && Math.abs(r.x2 - base.x2) <= 6) {
        const last = group[group.length - 1]
        const vGap = last.y1 - r.y2
        if (vGap >= -2 && vGap <= Math.max(45, (last.y2 - last.y1) * 1.8)) {
          group.push(r)
          used[j] = true
        }
      }
    }
    if (group.length >= 2) {
      for (const r of group) {
        extra.push({ y: r.y1, x1: r.x1, x2: r.x2 })
        extra.push({ y: r.y2, x1: r.x1, x2: r.x2 })
      }
    }
  }
  return extra
}

function detectHorizontalRuledTables(
  graphics: PageVectorGraphics,
  usedH: ReadonlySet<number>,
  remainingFrags: readonly PdfFrag[],
  page: number,
  pageWidth: number
): DetectedTable[] {
  const tables: DetectedTable[] = []
  const minRuleW = Math.min(120, pageWidth * 0.25)
  const rawRules: HSegment[] = []
  graphics.hSegs.forEach((h, idx) => {
    if (!usedH.has(idx) && h.x2 - h.x1 >= minRuleW) rawRules.push(h)
  })
  rawRules.push(...synthesizeZebraHorizontalRules(graphics.filledRects, pageWidth))
  const rules = mergeCollinearH(rawRules).filter((h) => h.x2 - h.x1 >= minRuleW)
  if (rules.length < 2) return tables

  // 按相似的 [x1, x2] 水平跨度分组，并按 y 降序排列
  const grouped: HSegment[][] = []
  for (const r of [...rules].sort((a, b) => b.y - a.y)) {
    let matched: HSegment[] | null = null
    for (const g of grouped) {
      const ref = g[g.length - 1]
      if (
        Math.abs(r.x1 - ref.x1) <= 18 &&
        Math.abs(r.x2 - ref.x2) <= 18 &&
        ref.y - r.y <= 340
      ) {
        matched = g
        break
      }
    }
    if (matched) matched.push(r)
    else grouped.push([r])
  }

  for (const group of grouped) {
    if (group.length < 2) continue
    group.sort((a, b) => a.y - b.y) // 升序：底到顶
    const x1 = Math.min(...group.map((r) => r.x1))
    const x2 = Math.max(...group.map((r) => r.x2))
    const minY = group[0].y
    const maxY = group[group.length - 1].y
    if (maxY - minY < 18) continue

    const tableFrags = remainingFrags.filter((f) => {
      const cx = f.x + f.width / 2
      const cy = f.y + f.height / 2
      return cx >= x1 - 4 && cx <= x2 + 4 && cy >= minY - 2 && cy <= maxY + 2
    })
    if (tableFrags.length < 4) continue

    const medFs = median(tableFrags.map((f) => f.fontSize), 10)
    const visualRows = groupFragsIntoVisualRows(tableFrags)
    if (visualRows.length < 2) continue

    const gutters = findColumnGutters(visualRows, x1, x2, Math.max(6, medFs * 0.75), 0.8)
    if (gutters.length === 0) continue

    const colXs = [x1, ...gutters, x2]
    const numCols = colXs.length - 1

    // 兼容仅画行间横线（border-bottom）的表格：若顶线正上方或底线正下方存在严格对齐同一列沟的相邻行，一并纳入
    const fitsColumnGutters = (row: readonly PdfFrag[]): boolean => {
      if (row.length < 2) return false
      const hitCols = new Set<number>()
      for (const f of row) {
        if (gutters.some((gx) => f.x < gx - 2 && f.x + f.width > gx + 2)) return false
        const cx = f.x + f.width / 2
        for (let c = 0; c < numCols; c++) {
          if (cx >= colXs[c] - 2 && cx <= colXs[c + 1] + 2) {
            hitCols.add(c)
            break
          }
        }
      }
      return hitCols.size >= 2
    }

    let extMinY = minY
    let extMaxY = maxY
    const extraFrags: PdfFrag[] = []
    const aboveFrags = remainingFrags.filter((f) => {
      const cx = f.x + f.width / 2
      const cy = f.y + f.height / 2
      return cx >= x1 - 4 && cx <= x2 + 4 && cy > maxY + 1 && cy <= maxY + medFs * 2.6
    })
    if (aboveFrags.length >= 2) {
      const aboveRows = groupFragsIntoVisualRows(aboveFrags)
      const nearestAbove = aboveRows[aboveRows.length - 1]
      if (nearestAbove && fitsColumnGutters(nearestAbove)) {
        extMaxY = Math.max(extMaxY, Math.max(...nearestAbove.map((f) => f.y + f.height)) + 2)
        extraFrags.push(...nearestAbove)
      }
    }
    const belowFrags = remainingFrags.filter((f) => {
      const cx = f.x + f.width / 2
      const cy = f.y + f.height / 2
      return cx >= x1 - 4 && cx <= x2 + 4 && cy < minY - 1 && cy >= minY - medFs * 2.6
    })
    if (belowFrags.length >= 2) {
      const belowRows = groupFragsIntoVisualRows(belowFrags)
      const nearestBelow = belowRows[0]
      if (nearestBelow && fitsColumnGutters(nearestBelow)) {
        extMinY = Math.min(extMinY, Math.min(...nearestBelow.map((f) => f.y - f.fontSize * 0.25)) - 2)
        extraFrags.push(...nearestBelow)
      }
    }
    const effectiveTableFrags = extraFrags.length > 0 ? [...tableFrags, ...extraFrags] : tableFrags
    const effectiveVisualRows = extraFrags.length > 0 ? groupFragsIntoVisualRows(effectiveTableFrags) : visualRows

    // 统计多列命中行占比，避免把两条 <hr> 之间的普通引文误判成表格
    let multiColVisualRows = 0
    for (const row of effectiveVisualRows) {
      const cols = new Set<number>()
      for (const f of row) {
        const cx = f.x + f.width / 2
        for (let c = 0; c < numCols; c++) {
          if (cx >= colXs[c] - 1 && cx <= colXs[c + 1] + 1) {
            cols.add(c)
            break
          }
        }
      }
      if (cols.size >= 2) multiColVisualRows++
    }
    if (multiColVisualRows < 2 || multiColVisualRows < effectiveVisualRows.length * 0.5) continue

    // 按横线划分纵向大带，带内若含多行再按文本行细分
    const yRuleItems = group.map((r) => ({ pos: r.y, weight: r.x2 - r.x1 }))
    if (extMaxY > maxY + 2) yRuleItems.push({ pos: extMaxY, weight: (x2 - x1) * 0.5 })
    if (extMinY < minY - 2) yRuleItems.push({ pos: extMinY, weight: (x2 - x1) * 0.5 })
    const ys = clusterCoords(yRuleItems, 2.5, 8)
    const cells: TableCellRegion[] = []
    let rowIdx = 0
    for (let bi = ys.length - 1; bi >= 1; bi--) {
      const bandTop = ys[bi]
      const bandBot = ys[bi - 1]
      const bandFrags = effectiveTableFrags.filter((f) => {
        const cy = f.y + f.height / 2
        return cy >= bandBot - 1 && cy <= bandTop + 1
      })
      if (bandFrags.length === 0) continue

      const rowBands = inferRowBands(bandFrags, colXs, bandBot, bandTop)
      for (const rb of rowBands) {
        const rowFrags = bandFrags.filter((f) => {
          const cy = f.y + f.height / 2
          return cy >= rb.yBottom - 1 && cy <= rb.yTop + 1
        })
        // 检测该行是否有跨列片段（如三线表的跨列分组表头）
        let c = 0
        while (c < numCols) {
          let c2 = c + 1
          while (c2 < numCols) {
            const gx = colXs[c2]
            const crossed = rowFrags.some((f) => f.x < gx - 2 && f.x + f.width > gx + 2)
            if (crossed) c2++
            else break
          }
          cells.push({
            row: rowIdx,
            col: c,
            rowSpan: 1,
            colSpan: c2 - c,
            box: {
              x: colXs[c],
              y: rb.yBottom,
              width: colXs[c2] - colXs[c],
              height: rb.yTop - rb.yBottom,
              page
            }
          })
          c = c2
        }
        rowIdx++
      }
    }

    if (rowIdx < 2) continue
    tables.push({
      page,
      bbox: { x: x1, y: extMinY, width: x2 - x1, height: extMaxY - extMinY, page },
      cells,
      source: 'horizontal-rules'
    })
  }

  return tables
}

/* ============ 6. Tier 3: 无边框严格对齐多列表（保守策略） ============ */

function splitRowByGap(row: readonly PdfFrag[], gapFactor: number): PdfFrag[][] {
  const runs: PdfFrag[][] = []
  let cur: PdfFrag[] = []
  for (const f of row) {
    const prev = cur[cur.length - 1]
    const gap = prev ? f.x - (prev.x + prev.width) : 0
    if (prev && prev.width > 0 && gap > Math.max(prev.fontSize, f.fontSize) * gapFactor) {
      runs.push(cur)
      cur = []
    }
    cur.push(f)
  }
  if (cur.length > 0) runs.push(cur)
  return runs
}

function detectBorderlessTables(
  remainingFrags: readonly PdfFrag[],
  page: number,
  pageWidth: number,
  isSlide: boolean,
  hasPageTwoColSplit: boolean
): DetectedTable[] {
  if (isSlide || remainingFrags.length < 6) return []
  const visualRows = groupFragsIntoVisualRows(remainingFrags)
  if (visualRows.length < 3) return []

  const medFs = median(remainingFrags.map((f) => f.fontSize), 10)
  const tables: DetectedTable[] = []

  // 查找连续的「多列行」区块
  let i = 0
  while (i < visualRows.length) {
    const runs0 = splitRowByGap(visualRows[i], 1.4)
    if (runs0.length < 2) {
      i++
      continue
    }
    const block: PdfFrag[][] = [visualRows[i]]
    let j = i + 1
    let singleRunStreak = 0
    while (j < visualRows.length) {
      const prevRow = block[block.length - 1]
      const curRow = visualRows[j]
      const prevY = median(prevRow.map((f) => f.y), prevRow[0].y)
      const curY = median(curRow.map((f) => f.y), curRow[0].y)
      if (prevY - curY > medFs * 3.8) break

      const runs = splitRowByGap(curRow, 1.4)
      if (runs.length >= 2) {
        block.push(curRow)
        singleRunStreak = 0
        j++
      } else if (singleRunStreak === 0 && prevY - curY <= medFs * 1.8) {
        // 允许单行折行续行，但最多连续 1 行
        block.push(curRow)
        singleRunStreak++
        j++
      } else {
        break
      }
    }
    // 去掉尾部的孤立单列续行
    while (block.length > 0 && splitRowByGap(block[block.length - 1], 1.4).length < 2) {
      block.pop()
    }

    const multiColCount = block.filter((r) => splitRowByGap(r, 1.4).length >= 2).length
    if (block.length >= 3 && multiColCount >= 3) {
      const blockFrags = block.flat()
      const x1 = Math.max(0, Math.min(...blockFrags.map((f) => f.x)) - 4)
      const x2 = Math.min(pageWidth, Math.max(...blockFrags.map((f) => f.x + f.width)) + 4)
      const yBot = Math.min(...blockFrags.map((f) => f.y - f.fontSize * 0.25)) - 2
      const yTop = Math.max(...blockFrags.map((f) => f.y + f.height)) + 2
      const blockFs = median(blockFrags.map((f) => f.fontSize), medFs)

      const gutters = findColumnGutters(block, x1, x2, Math.max(8, blockFs * 1.2), 1.0)
      const numCols = gutters.length + 1
      const avgCellChars =
        blockFrags.reduce((s, f) => s + f.text.length, 0) / Math.max(1, block.length * numCols)

      // 3 列及以上严格对齐直接成立；2 列仅在非双栏论文且单元格较短时成立
      const accepted =
        numCols >= 3 ||
        (numCols === 2 &&
          !hasPageTwoColSplit &&
          block.length <= 25 &&
          avgCellChars <= 42 &&
          findColumnGutters(block, x1, x2, Math.max(12, blockFs * 2.0), 1.0).length >= 1)

      if (accepted) {
        const colXs = [x1, ...gutters, x2]
        const rowBands = inferRowBands(blockFrags, colXs, yBot, yTop)
        if (rowBands.length >= 3) {
          const cells: TableCellRegion[] = []
          rowBands.forEach((rb, rIdx) => {
            for (let c = 0; c < numCols; c++) {
              cells.push({
                row: rIdx,
                col: c,
                rowSpan: 1,
                colSpan: 1,
                box: {
                  x: colXs[c],
                  y: rb.yBottom,
                  width: colXs[c + 1] - colXs[c],
                  height: rb.yTop - rb.yBottom,
                  page
                }
              })
            }
          })
          tables.push({
            page,
            bbox: { x: x1, y: yBot, width: x2 - x1, height: yTop - yBot, page },
            cells,
            source: 'borderless'
          })
        }
      }
    }

    i = Math.max(i + 1, j)
  }

  return tables
}

/* ============ 7. 单元格内片段归属与多行文本智能合并 ============ */

function findContainingCell(cells: readonly TableCellRegion[], f: PdfFrag): TableCellRegion | null {
  const cx = f.x + f.width / 2
  const cy = f.y + f.height / 2
  let best: TableCellRegion | null = null
  let bestArea = Infinity
  for (const cell of cells) {
    const b = cell.box
    if (cx >= b.x - 1.5 && cx <= b.x + b.width + 1.5 && cy >= b.y - 1.5 && cy <= b.y + b.height + 1.5) {
      const area = b.width * b.height
      if (area < bestArea) {
        best = cell
        bestArea = area
      }
    }
  }
  if (best) return best

  // 回退：按最大重叠面积归属（兼容个别字符略微超出单元格边界的情况）
  const fx1 = f.x
  const fy1 = f.y - f.fontSize * 0.25
  const fx2 = f.x + Math.max(1, f.width)
  const fy2 = f.y + Math.max(1, f.height)
  let bestOverlap = 0
  for (const cell of cells) {
    const b = cell.box
    const ox = Math.min(fx2, b.x + b.width) - Math.max(fx1, b.x)
    const oy = Math.min(fy2, b.y + b.height) - Math.max(fy1, b.y)
    if (ox > 0 && oy > 0 && ox * oy > bestOverlap) {
      bestOverlap = ox * oy
      best = cell
    }
  }
  return bestOverlap > 0 ? best : null
}

/** 单元格内拼接相邻行文本：保留连字符（如 t- + test → t-test），中日韩字间不插空格 */
export function joinCellLinesText(lines: readonly string[]): string {
  let out = ''
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (!out) {
      out = line
      continue
    }
    const prevLast = out[out.length - 1]
    const nextFirst = line[0]
    if (CJK_OR_FULLWIDTH_RE.test(prevLast) && CJK_OR_FULLWIDTH_RE.test(nextFirst)) {
      out += line
    } else if (/[A-Za-z0-9]-$/.test(out) && /^[A-Za-z]/.test(line)) {
      out += line
    } else {
      out += ' ' + line
    }
  }
  return out.replace(/[ \t]{2,}/g, ' ').trim()
}

function buildCellLines(cellFrags: readonly PdfFrag[]): CellLine[] {
  const rows = groupFragsIntoVisualRows(cellFrags)
  const lines: CellLine[] = []
  for (const row of rows) {
    let text = ''
    for (let i = 0; i < row.length; i++) {
      const f = row[i]
      if (i > 0) {
        const prev = row[i - 1]
        const gap = f.x - (prev.x + prev.width)
        if (gap > Math.max(prev.fontSize, f.fontSize) * 0.15 && !/\s$/.test(text) && !/^\s/.test(f.text)) {
          text += ' '
        }
      }
      text += f.text
    }
    const cleaned = text.replace(/\s+/g, ' ').trim()
    if (!cleaned) continue
    lines.push({
      frags: row,
      bbox: fragBBox(row),
      text: cleaned,
      fontSize: median(row.map((f) => f.fontSize), 10),
      baseline: median(row.map((f) => f.y), row[0].y)
    })
  }
  return lines.sort((a, b) => b.baseline - a.baseline)
}

function splitCellLinesIntoParagraphs(lines: readonly CellLine[]): CellLine[][] {
  if (lines.length <= 1) return lines.length === 1 ? [[lines[0]]] : []
  const groups: CellLine[][] = [[lines[0]]]
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1]
    const cur = lines[i]
    const maxFs = Math.max(prev.fontSize, cur.fontSize)
    const minFs = Math.min(prev.fontSize, cur.fontSize)
    const baselineDiff = prev.baseline - cur.baseline
    const splitHere =
      baselineDiff > maxFs * 2.1 ||
      (minFs > 0 && maxFs / minFs > 1.25) ||
      LIST_ITEM_START_RE.test(cur.text)
    if (splitHere) groups.push([cur])
    else groups[groups.length - 1].push(cur)
  }
  return groups
}

function extractUnitsForTable(
  table: DetectedTable,
  tableIndex: number,
  tableFrags: readonly PdfFrag[]
): ExtractedTableUnit[] {
  const byCell = new Map<TableCellRegion, PdfFrag[]>()
  for (const f of tableFrags) {
    const cell = findContainingCell(table.cells, f)
    if (!cell) continue
    const list = byCell.get(cell)
    if (list) list.push(f)
    else byCell.set(cell, [f])
  }

  const orderedCells = [...table.cells].sort((a, b) => a.row - b.row || a.col - b.col)
  const units: ExtractedTableUnit[] = []
  for (const cell of orderedCells) {
    const cFrags = byCell.get(cell)
    if (!cFrags || cFrags.length === 0) continue
    const cellLines = buildCellLines(cFrags)
    const paraGroups = splitCellLinesIntoParagraphs(cellLines)
    for (const paraLines of paraGroups) {
      const text = joinCellLinesText(paraLines.map((l) => l.text))
      if (!text) continue
      const allFrags = paraLines.flatMap((l) => l.frags)
      units.push({
        frags: allFrags,
        lines: paraLines,
        bbox: unionBBoxes(paraLines.map((l) => l.bbox)),
        cellBox: cell.box,
        text,
        fontSize: median(paraLines.map((l) => l.fontSize), 10),
        tableIndex,
        row: cell.row,
        col: cell.col
      })
    }
  }
  return units
}

/* ============ 8. 页面级总入口 ============ */

export function extractPageTables(params: {
  frags: readonly PdfFrag[]
  graphics: PageVectorGraphics
  page: number
  pageWidth: number
  pageHeight: number
  isSlide: boolean
  hasPageTwoColSplit?: (remaining: readonly PdfFrag[]) => boolean
}): PageTableExtractionResult {
  const { frags, graphics, page, pageWidth, pageHeight, isSlide, hasPageTwoColSplit } = params
  if (frags.length < 4) {
    return { tables: [], units: [], consumedFrags: new Set() }
  }

  const consumedFrags = new Set<PdfFrag>()
  const allTables: DetectedTable[] = []

  const claimTableFrags = (table: DetectedTable): PdfFrag[] => {
    const b = table.bbox
    const claimed: PdfFrag[] = []
    for (const f of frags) {
      if (consumedFrags.has(f)) continue
      const cx = f.x + f.width / 2
      const cy = f.y + f.height / 2
      if (cx >= b.x - 2 && cx <= b.x + b.width + 2 && cy >= b.y - 2 && cy <= b.y + b.height + 2) {
        claimed.push(f)
      }
    }
    return claimed
  }

  const units: ExtractedTableUnit[] = []
  const acceptTables = (candidates: DetectedTable[]): void => {
    for (const table of candidates) {
      const claimed = claimTableFrags(table)
      if (claimed.length < 2) continue
      const tableIndex = allTables.length
      const tableUnits = extractUnitsForTable(table, tableIndex, claimed)
      if (tableUnits.length < 2) continue
      allTables.push(table)
      for (const unit of tableUnits) {
        for (const f of unit.frags) consumedFrags.add(f)
      }
      units.push(...tableUnits)
    }
  }

  // Tier 1: 有框向量网格表（最高优先级，支持多栏/合并单元格/紧单元格间距）
  const { tables: gridTables, usedH } = detectVectorGridTables(graphics, frags, page, pageWidth, pageHeight)
  acceptTables(gridTables)

  // Tier 2: 三线表 / 横线表（含斑马纹底纹行）
  const afterGrid = frags.filter((f) => !consumedFrags.has(f))
  if (afterGrid.length >= 4) {
    const ruledTables = detectHorizontalRuledTables(graphics, usedH, afterGrid, page, pageWidth)
    acceptTables(ruledTables)
  }

  // Tier 3: 无边框严格对齐多列表
  const afterRuled = frags.filter((f) => !consumedFrags.has(f))
  if (afterRuled.length >= 6) {
    const twoCol = hasPageTwoColSplit ? hasPageTwoColSplit(afterRuled) : false
    const borderlessTables = detectBorderlessTables(afterRuled, page, pageWidth, isSlide, twoCol)
    acceptTables(borderlessTables)
  }

  return { tables: allTables, units, consumedFrags }
}
