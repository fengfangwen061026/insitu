import { normalizePdfRotation, type DocData, type ParaPair, type PdfPageInfo, type PdfPageRotation } from '@shared/types'
import type { BoxColorSample } from './canvasBg'
import type { PlannedOverlay } from './pdfLayout'

export type { PdfPageInfo }

export const PDF_STAGE_TOP_PADDING = 22
export const PDF_MAX_CANVAS_DIM = 4096
export const PDF_MAX_CANVAS_PIXELS = 8_388_608
export const PDF_LOW_DPR_THRESHOLD = 1.5
export const PDF_MIN_SUPERSAMPLE_DPR = 1.5

export interface PdfCanvasMetrics {
  cssWidth: number
  cssHeight: number
  backingWidth: number
  backingHeight: number
  effectiveDpr: number
}

/** 将 CSS 逻辑像素尺寸对齐到整数物理像素边界，消除非整数系统缩放下的二次插值发糊 */
export function alignCssPxToPhysical(dim: number, dpr: number): number {
  if (!Number.isFinite(dim) || dim <= 0) return 0
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
  return Math.max(1, Math.round(dim * safeDpr)) / safeDpr
}

/** 计算 PDF 画布的物理像素对齐 CSS 尺寸、低 DPR 超采样倍率与位图尺寸 */
export function computePdfCanvasMetrics(
  cssBaseWidth: number,
  cssBaseHeight: number,
  rawDpr: number,
  maxCanvasDim = PDF_MAX_CANVAS_DIM,
  maxCanvasPixels = PDF_MAX_CANVAS_PIXELS
): PdfCanvasMetrics {
  const safeDpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1
  const safeW = Number.isFinite(cssBaseWidth) && cssBaseWidth > 0 ? cssBaseWidth : 1
  const safeH = Number.isFinite(cssBaseHeight) && cssBaseHeight > 0 ? cssBaseHeight : 1
  const safeMaxDim = Number.isFinite(maxCanvasDim) && maxCanvasDim >= 1 ? Math.floor(maxCanvasDim) : PDF_MAX_CANVAS_DIM
  const safeMaxPixels =
    Number.isFinite(maxCanvasPixels) && maxCanvasPixels >= 1 ? Math.floor(maxCanvasPixels) : PDF_MAX_CANVAS_PIXELS
  const cssWidth = alignCssPxToPhysical(safeW, safeDpr)
  const cssHeight = alignCssPxToPhysical(safeH, safeDpr)
  const maxAllowedDpr = Math.min(
    safeMaxDim / Math.max(cssWidth, cssHeight, 1),
    Math.sqrt(safeMaxPixels / Math.max(cssWidth * cssHeight, 1))
  )
  const desiredDpr = safeDpr < PDF_LOW_DPR_THRESHOLD ? Math.max(safeDpr * 2, PDF_MIN_SUPERSAMPLE_DPR) : safeDpr
  const effectiveDpr = desiredDpr <= maxAllowedDpr
    ? desiredDpr
    : safeDpr >= 1 && safeDpr < PDF_LOW_DPR_THRESHOLD && safeDpr <= maxAllowedDpr
      ? safeDpr
      : maxAllowedDpr
  return {
    cssWidth,
    cssHeight,
    backingWidth: Math.max(1, Math.min(safeMaxDim, Math.round(cssWidth * effectiveDpr))),
    backingHeight: Math.max(1, Math.min(safeMaxDim, Math.round(cssHeight * effectiveDpr))),
    effectiveDpr
  }
}

export interface PdfZoomPreviewOrigin {
  x: number
  y: number
}

/** 根据容器滚动与视口尺寸计算 PDF 缩放 GPU 预览的中心变换原点（页面舞台坐标系） */
export function computePdfZoomPreviewOrigin(
  container: Pick<PdfScrollContainerMetrics, 'scrollTop' | 'scrollLeft' | 'clientHeight' | 'clientWidth'>
): PdfZoomPreviewOrigin {
  const x = Math.max(0, container.scrollLeft + container.clientWidth * 0.5)
  const y =
    container.scrollTop <= 1
      ? PDF_STAGE_TOP_PADDING
      : Math.max(PDF_STAGE_TOP_PADDING, container.scrollTop + container.clientHeight * 0.5)
  return { x, y }
}

/** 计算 GPU 缩放预览的 CSS transform 样式；缩放比与当前布局比例一致时返回 undefined */
export function computePdfZoomPreviewStyle(
  layoutScale: number,
  targetScale: number,
  origin: PdfZoomPreviewOrigin | null
): Record<string, string> | undefined {
  if (
    !origin ||
    !Number.isFinite(layoutScale) ||
    !Number.isFinite(targetScale) ||
    layoutScale <= 0 ||
    targetScale <= 0
  ) {
    return undefined
  }
  const ratio = targetScale / layoutScale
  if (!Number.isFinite(ratio) || Math.abs(ratio - 1) < 1e-4) return undefined
  return {
    transform: `scale(${ratio})`,
    transformOrigin: `${origin.x}px ${origin.y}px`,
    willChange: 'transform'
  }
}

export type PdfScrollAnchorAlign = 'top' | 'center'

export interface PdfScrollAnchor {
  pageNum: number
  relY: number
  relX: number
  align: PdfScrollAnchorAlign
}

export interface PdfPageMetric {
  pageNum: number
  top: number
  height: number
}

export interface PdfScrollContainerMetrics {
  scrollTop: number
  scrollLeft: number
  clientHeight: number
  clientWidth: number
  scrollHeight: number
  scrollWidth: number
}

export interface PdfOverlayItem {
  id: string
  text: string
  maskStyle: Record<string, string>
  textStyle: Record<string, string>
  overflow: boolean
  clipped: boolean
}

/** 将单页预览旋转角叠加到 PdfPageInfo，按 90°/270° 增量交换可视宽高 */
export function applyPreviewRotationToPageInfo(
  info: PdfPageInfo,
  previewRotation?: PdfPageRotation
): PdfPageInfo {
  if (previewRotation === undefined) return info
  const base = normalizePdfRotation(info.rotation ?? 0)
  const target = normalizePdfRotation(previewRotation)
  const delta = normalizePdfRotation(target - base)
  if (delta === 0) return info
  const swapped = delta === 90 || delta === 270
  return {
    ...info,
    width: swapped ? info.height : info.width,
    height: swapped ? info.width : info.height,
    rotation: target
  }
}

/** 计算 PDF 页面自适应容器宽度并叠加用户缩放倍率后的最终缩放比例 */
export function computePdfScale(
  firstPageWidth: number,
  hostWidth: number,
  embedded = false,
  zoom = 1
): number {
  if (firstPageWidth <= 0 || hostWidth <= 0) return 1
  const base = Math.min(2.2, Math.max(embedded ? 0 : 0.5, (hostWidth - 32) / firstPageWidth))
  if (base <= 0) return 0
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? Math.min(3, Math.max(0.25, zoom)) : 1
  return Math.min(4.5, Math.max(embedded ? 0.15 : 0.25, base * safeZoom))
}

/** 按页码归组包含有效 bbox 的段落对 */
export function groupPairsByPage(pairs: ParaPair[]): Record<number, ParaPair[]> {
  const map: Record<number, ParaPair[]> = {}
  for (const pair of pairs) {
    if (!pair.bbox) continue
    const list = map[pair.bbox.page] ?? (map[pair.bbox.page] = [])
    list.push(pair)
  }
  return map
}

/** 合并几何排版规划与画布局部背景采样，生成遮罩层与译文文字层样式 */
export function buildPageOverlays(
  planned: PlannedOverlay[],
  colors?: Record<string, BoxColorSample>
): PdfOverlayItem[] {
  return planned.map((item) => {
    const sample = colors?.[item.id]
    const bg = sample?.bg ?? '#ffffff'
    const ink = sample?.ink ?? '#1c1917'
    return {
      id: item.id,
      text: item.text,
      overflow: item.overflow,
      clipped: item.clipped,
      maskStyle: {
        left: `${item.maskBox.x}px`,
        top: `${item.maskBox.y}px`,
        width: `${item.maskBox.w}px`,
        height: `${item.maskBox.h}px`,
        backgroundColor: bg
      },
      textStyle: {
        left: `${item.textBox.x}px`,
        top: `${item.textBox.y}px`,
        width: `${item.textBox.w}px`,
        height: `${item.textBox.h}px`,
        fontSize: `${item.fontSize}px`,
        lineHeight: String(item.lineHeight),
        fontWeight: item.fontWeight,
        color: ink
      }
    }
  })
}

/** 从 PDF.js TextContent items 中提取规范化的整页纯文本（供划词问 AI 兜底上下文使用） */
export function extractPdfPlainText(items: Array<{ str?: string; hasEOL?: boolean }>): string {
  let out = ''
  for (const item of items) {
    if (typeof item.str !== 'string') continue
    if (item.str) {
      if (out && !out.endsWith('\n') && !out.endsWith(' ') && !item.str.startsWith(' ')) {
        out += ' '
      }
      out += item.str
    }
    if (item.hasEOL) out += '\n'
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** 根据页面内相对像素坐标命中面积最小的段落对（PDF 原点在左下角，容差 2pt） */
export function hitTestPdfPair(
  candidates: ParaPair[],
  pageHeight: number,
  scale: number,
  relX: number,
  relY: number
): ParaPair | null {
  if (scale <= 0) return null
  const xPdf = relX / scale
  const yPdf = pageHeight - relY / scale
  let best: ParaPair | null = null
  let bestArea = Infinity
  for (const p of candidates) {
    const b = p.bbox
    if (!b) continue
    if (xPdf >= b.x - 2 && xPdf <= b.x + b.width + 2 && yPdf >= b.y - 2 && yPdf <= b.y + b.height + 2) {
      const area = b.width * b.height
      if (area < bestArea) {
        best = p
        bestArea = area
      }
    }
  }
  return best
}

/** 从视口内各 PDF 页的可见像素高度中选出占屏最大的主页面（高度相同时取靠前页码） */
export function pickDominantVisiblePdfPage(visibleHeights: ReadonlyMap<number, number>): number | null {
  let bestPage: number | null = null
  let bestHeight = 0
  for (const [page, height] of visibleHeights) {
    if (!Number.isInteger(page) || page <= 0 || !Number.isFinite(height) || height <= 0) continue
    if (height > bestHeight || (height === bestHeight && (bestPage === null || page < bestPage))) {
      bestPage = page
      bestHeight = height
    }
  }
  return bestPage
}

/** 计算重新打开 PDF 时应恢复的目标页码（1-indexed） */
export function resolveResumePdfPage(
  doc: Pick<DocData, 'lastPdfPage' | 'lastParaIdx' | 'pct' | 'pairs'>,
  totalPages: number
): number {
  const safeTotal = Math.max(1, Math.floor(totalPages))
  if (safeTotal <= 1) return 1
  if (typeof doc.lastPdfPage === 'number' && Number.isInteger(doc.lastPdfPage) && doc.lastPdfPage >= 1) {
    return Math.min(safeTotal, doc.lastPdfPage)
  }
  if (typeof doc.lastParaIdx === 'number' && doc.lastParaIdx > 0) {
    const pairPage = doc.pairs[doc.lastParaIdx]?.bbox?.page
    if (typeof pairPage === 'number' && Number.isInteger(pairPage) && pairPage >= 1) {
      return Math.min(safeTotal, pairPage)
    }
  }
  if (typeof doc.pct === 'number' && Number.isFinite(doc.pct) && doc.pct > 0) {
    return Math.max(1, Math.min(safeTotal, Math.ceil((doc.pct / 100) * safeTotal)))
  }
  return 1
}

/** 查找 PDF 指定页对应的代表段落下标（优先该页首段，其次最近前序/后继段，用于 AI 检索与纯文本兜底） */
export function findPdfPageAnchorParaIndex(
  pairs: readonly ParaPair[],
  page: number,
  totalPages: number
): number {
  if (pairs.length === 0) return 0
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i].bbox?.page === page) return i
  }
  let prevIdx = -1
  let nextIdx = -1
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i].bbox?.page
    if (p === undefined) continue
    if (p < page) prevIdx = i
    else if (nextIdx === -1) nextIdx = i
  }
  if (prevIdx >= 0) return prevIdx
  if (nextIdx >= 0) return nextIdx
  const safeTotal = Math.max(1, Math.floor(totalPages))
  return Math.max(0, Math.min(pairs.length - 1, Math.floor(((page - 1) / safeTotal) * pairs.length)))
}

export interface PdfReadingProgressSnapshot {
  pct: number
  lastPdfPage: number
  lastParaIdx: number
  lastParaId: string
}

export type PageJumpParseResult =
  | { ok: true; page: number }
  | { ok: false; reason: 'empty' | 'invalid' | 'out-of-range'; max: number }

/** 将页码安全钳制至 [1, totalPages] 整数范围 */
export function clampPdfPage(page: number, totalPages: number): number {
  const safeTotal = Math.max(1, Math.floor(Number.isFinite(totalPages) ? totalPages : 1))
  const requested = Math.floor(Number.isFinite(page) ? page : 1)
  return Math.max(1, Math.min(safeTotal, requested))
}

/** 解析用户输入的跳转页码（兼容全角数字与首尾空白，校验正整数及总页数范围） */
export function parsePageJumpInput(raw: string, totalPages: number): PageJumpParseResult {
  const safeTotal = Math.max(1, Math.floor(Number.isFinite(totalPages) ? totalPages : 1))
  const normalized = raw
    .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\uFF0B/g, '+')
    .replace(/\uFF0D/g, '-')
    .trim()

  if (!normalized) {
    return { ok: false, reason: 'empty', max: safeTotal }
  }
  if (!/^[+-]?\d+$/.test(normalized)) {
    return { ok: false, reason: 'invalid', max: safeTotal }
  }

  const page = Number(normalized)
  if (!Number.isSafeInteger(page) || page < 1 || page > safeTotal) {
    return { ok: false, reason: 'out-of-range', max: safeTotal }
  }
  return { ok: true, page }
}

/** 结合当前主页面与视口可见页，计算 PDF 阅读进度百分比与锚点信息 */
export function computePdfReadingProgress(input: {
  currentPage: number
  visiblePages: readonly number[]
  totalPages: number
  pairs: readonly ParaPair[]
  prevPct?: number
}): PdfReadingProgressSnapshot {
  const safeTotal = Math.max(1, Math.floor(input.totalPages))
  const safePage = Math.max(1, Math.min(safeTotal, Math.round(input.currentPage)))
  let highestPage = safePage
  for (const p of input.visiblePages) {
    if (Number.isInteger(p) && p >= 1 && p <= safeTotal && p > highestPage) highestPage = p
  }

  const pctByReach = Math.round((highestPage / safeTotal) * 100)
  const prevPct = typeof input.prevPct === 'number' && Number.isFinite(input.prevPct) ? input.prevPct : 0
  const pct = Math.max(0, Math.min(100, Math.max(prevPct, pctByReach)))
  const lastParaIdx = findPdfPageAnchorParaIndex(input.pairs, safePage, safeTotal)
  const lastParaId = input.pairs[lastParaIdx]?.id ?? ''

  return {
    pct,
    lastPdfPage: safePage,
    lastParaIdx,
    lastParaId
  }
}

/** 根据各页布局位置与滚动状态捕获阅读锚点（纯布局像素，不受 CSS transform 影响） */
export function capturePdfScrollAnchor(
  pages: readonly PdfPageMetric[],
  container: PdfScrollContainerMetrics,
  align: PdfScrollAnchorAlign = 'center'
): PdfScrollAnchor | null {
  if (pages.length === 0) return null
  const relX =
    container.scrollWidth > container.clientWidth + 1
      ? (container.scrollLeft + container.clientWidth * 0.5) / container.scrollWidth
      : 0.5

  if (container.scrollTop <= 1) {
    return { pageNum: pages[0].pageNum, relY: 0, relX, align: 'top' }
  }

  if (align === 'top') {
    const refY = container.scrollTop + PDF_STAGE_TOP_PADDING
    let target = pages[pages.length - 1]
    for (let i = 0; i < pages.length; i++) {
      if (refY <= pages[i].top + pages[i].height) {
        target = pages[i]
        break
      }
    }
    const relY = target.height > 0 ? Math.max(0, Math.min(1, (refY - target.top) / target.height)) : 0
    return { pageNum: target.pageNum, relY, relX, align: 'top' }
  }

  const refY = container.scrollTop + container.clientHeight * 0.5
  let best = pages[0]
  let bestDist = Infinity
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i]
    const bottom = page.top + page.height
    if (page.top <= refY && bottom >= refY) {
      best = page
      break
    }
    const dist = Math.min(Math.abs(page.top - refY), Math.abs(bottom - refY))
    if (dist < bestDist) {
      bestDist = dist
      best = page
    }
  }
  const relY = best.height > 0 ? Math.max(0, Math.min(1, (refY - best.top) / best.height)) : 0
  return { pageNum: best.pageNum, relY, relX, align: 'center' }
}

/** 将阅读锚点还原为目标容器的 scrollTop 与 scrollLeft */
export function computePdfScrollRestore(
  page: PdfPageMetric,
  container: Pick<PdfScrollContainerMetrics, 'clientHeight' | 'clientWidth' | 'scrollHeight' | 'scrollWidth'>,
  anchor: PdfScrollAnchor
): { scrollTop: number; scrollLeft: number } {
  const relY = Math.max(0, Math.min(1, anchor.relY))
  const anchorY = page.top + relY * page.height
  const viewportOffset = anchor.align === 'top' ? PDF_STAGE_TOP_PADDING : container.clientHeight * 0.5
  const maxTop = Math.max(0, container.scrollHeight - container.clientHeight)
  const scrollTop = Math.max(0, Math.min(maxTop, anchorY - viewportOffset))
  let scrollLeft = 0
  if (container.scrollWidth > container.clientWidth + 1) {
    const maxLeft = Math.max(0, container.scrollWidth - container.clientWidth)
    const relX = Math.max(0, Math.min(1, anchor.relX))
    scrollLeft = Math.max(0, Math.min(maxLeft, relX * container.scrollWidth - container.clientWidth * 0.5))
  }
  return { scrollTop, scrollLeft }
}
