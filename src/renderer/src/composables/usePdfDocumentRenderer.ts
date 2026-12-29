import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, type Ref } from 'vue'
import { normalizePdfRotation, type DocData, type PdfPageRotation } from '@shared/types'
import { samplePageBackgrounds, type BoxColorSample } from '@renderer/core/canvasBg'
import {
  PDF_MAX_CANVAS_DIM,
  applyPreviewRotationToPageInfo,
  buildPageOverlays,
  capturePdfScrollAnchor,
  clampPdfPage,
  computePdfCanvasMetrics,
  computePdfScale,
  computePdfScrollRestore,
  computePdfZoomPreviewOrigin,
  computePdfZoomPreviewStyle,
  extractPdfPlainText,
  groupPairsByPage,
  pickDominantVisiblePdfPage,
  type PdfOverlayItem,
  type PdfPageInfo,
  type PdfPageMetric,
  type PdfScrollAnchor,
  type PdfScrollAnchorAlign,
  type PdfZoomPreviewOrigin
} from '@renderer/core/pdfInplaceHelpers'
import { layoutPageOverlays, type PlannedOverlay } from '@renderer/core/pdfLayout'
import { fontRevision } from '@renderer/stores/preferences'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const MAX_CONCURRENT_RENDERS = 2
const PDF_RENDER_MARGIN = '600px 0px'
const PDF_RETAIN_MARGIN = '2400px 0px'
const ZOOM_COMMIT_DEBOUNCE_MS = 160
const SCROLL_IDLE_MS = 110
const FAST_SCROLL_VELOCITY_PX_S = 2200
const PDF_PAGE_TOP_PADDING = 22
const MEASURE_REF_FONT_SIZE = 20
const MAX_MEASURE_CACHE_ENTRIES = 4096

function readWindowDpr(): number {
  if (typeof window === 'undefined') return 1
  const raw = window.devicePixelRatio
  return Number.isFinite(raw) && raw > 0 ? raw : 1
}

interface SharedPdf {
  refs: number
  task?: pdfjs.PDFDocumentLoadingTask
  document: Promise<pdfjs.PDFDocumentProxy>
  resolved?: pdfjs.PDFDocumentProxy
  pageInfos?: Promise<PdfPageInfo[]>
}

const sharedPdfs = new Map<string, SharedPdf>()
const pdfReadyListeners = new Map<string, Set<(pdf: pdfjs.PDFDocumentProxy) => void>>()

function notifyPdfReady(id: string, docPromise: Promise<pdfjs.PDFDocumentProxy>): void {
  void docPromise
    .then((pdf) => {
      const entry = sharedPdfs.get(id)
      if (entry?.document !== docPromise) return
      entry.resolved = pdf
      const listeners = pdfReadyListeners.get(id)
      if (!listeners) return
      for (const cb of [...listeners]) cb(pdf)
    })
    .catch(() => {
      // 加载失败由主渲染链路负责提示
    })
}

/** 订阅当前已打开 PDF 文档的 PDFDocumentProxy（复用共享实例，供目录大纲读取使用） */
export function subscribeSharedPdf(
  id: string,
  listener: (pdf: pdfjs.PDFDocumentProxy) => void
): () => void {
  const set = pdfReadyListeners.get(id) ?? new Set<(pdf: pdfjs.PDFDocumentProxy) => void>()
  if (!pdfReadyListeners.has(id)) pdfReadyListeners.set(id, set)
  set.add(listener)
  const existing = sharedPdfs.get(id)
  if (existing?.resolved) {
    listener(existing.resolved)
  }
  return () => {
    set.delete(listener)
    if (set.size === 0) pdfReadyListeners.delete(id)
  }
}

function acquirePdf(id: string) {
  let entry = sharedPdfs.get(id)
  if (!entry) {
    const shared: SharedPdf = {
      refs: 0,
      document: Promise.resolve().then(async () => {
        if (!shared.refs) throw new Error('PDF 阅读视图已关闭')
        const bytes = await window.electronAPI.docPdfData(id)
        if (!shared.refs) throw new Error('PDF 阅读视图已关闭')
        if (!bytes) throw new Error('找不到原 PDF 文件（可能已被移动或删除）')
        // PDF.js 接管缓冲区；双栏共用一个加载任务与 worker，不复制整份文件。
        shared.task = pdfjs.getDocument({ data: bytes, isEvalSupported: false })
        return shared.task.promise
      })
    }
    sharedPdfs.set(id, shared)
    notifyPdfReady(id, shared.document)
    entry = shared
  }
  const shared = entry
  shared.refs++
  return {
    document: shared.document,
    pageInfos: () => shared.pageInfos ??= shared.document.then(async (pdf) => {
      const infos: PdfPageInfo[] = []
      for (let n = 1; n <= pdf.numPages && shared.refs > 0; n++) {
        const page = await pdf.getPage(n)
        const rotation = normalizePdfRotation(page.rotate)
        const viewport = page.getViewport({ scale: 1, rotation })
        infos.push({ page: n, width: viewport.width, height: viewport.height, rotation })
      }
      return infos
    }),
    release: () => {
      if (--shared.refs !== 0) return
      sharedPdfs.delete(id)
      void shared.task?.destroy().catch((err) => console.warn('[pdf] 关闭 PDF 失败:', err))
    }
  }
}

const OVERLAY_FONT_FALLBACK =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Source Han Sans SC', 'Noto Sans SC', 'WenQuanYi Micro Hei', sans-serif"

let measureCtx: CanvasRenderingContext2D | null = null
let cachedMeasureFontFamily = ''
let lastMeasureCtxFont = ''
const regularWidthCache = new Map<string, number>()
const boldWidthCache = new Map<string, number>()

function clearMeasureWidthCache(): void {
  regularWidthCache.clear()
  boldWidthCache.clear()
  lastMeasureCtxFont = ''
}

function resolveOverlayFontFamily(): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') return OVERLAY_FONT_FALLBACK
  const token = getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim()
  return token || OVERLAY_FONT_FALLBACK
}

function getMeasureWidthFn(): ((text: string, fontSize: number, bold: boolean) => number) | undefined {
  if (!measureCtx && typeof document !== 'undefined') {
    measureCtx = document.createElement('canvas').getContext('2d')
  }
  if (!measureCtx) return undefined
  const ctx = measureCtx
  const fontFamily = resolveOverlayFontFamily()
  if (fontFamily !== cachedMeasureFontFamily) {
    cachedMeasureFontFamily = fontFamily
    clearMeasureWidthCache()
  }
  const regularFont = `400 ${MEASURE_REF_FONT_SIZE}px ${fontFamily}`
  const boldFont = `600 ${MEASURE_REF_FONT_SIZE}px ${fontFamily}`
  return (text: string, fontSize: number, bold: boolean): number => {
    const cache = bold ? boldWidthCache : regularWidthCache
    let refWidth = cache.get(text)
    if (refWidth === undefined) {
      const targetFont = bold ? boldFont : regularFont
      if (lastMeasureCtxFont !== targetFont) {
        ctx.font = targetFont
        lastMeasureCtxFont = targetFont
      }
      refWidth = ctx.measureText(text).width
      if (cache.size >= MAX_MEASURE_CACHE_ENTRIES) cache.clear()
      cache.set(text, refWidth)
    }
    return refWidth * (fontSize / MEASURE_REF_FONT_SIZE)
  }
}

interface UsePdfDocumentRendererOptions {
  host: Ref<HTMLElement | null>
  getDoc: () => DocData
  getMode: () => 'zh' | 'orig'
  onPageVisible: (page: number, visiblePages: number[], totalPages: number) => void
  onLoadError?: (message: string) => void
  onBeforeScaleLayout?: () => void
  onAfterScaleLayout?: () => void
  initialPage?: () => number
  initialAnchor?: () => PdfScrollAnchor | null
  fitNarrow?: () => boolean
  paneWidth: () => number | undefined
  zoom?: () => number
  previewRotations?: () => Readonly<Record<number, PdfPageRotation>>
}

function getOffsetTopWithin(el: HTMLElement, container: HTMLElement): number {
  let top = 0
  let cur: HTMLElement | null = el
  while (cur && cur !== container) {
    top += cur.offsetTop
    cur = cur.offsetParent as HTMLElement | null
  }
  return top
}

/**
 * PDF.js 文档加载、按需渲染（Canvas + 原生 TextLayer）、译文叠层排版与画布背景采样。
 */
export function usePdfDocumentRenderer(options: UsePdfDocumentRendererOptions) {
  const error = ref('')
  const loading = ref(true)
  const hostWidth = ref(0)
  const displayDpr = ref(readWindowDpr())
  const loadedPages = ref<PdfPageInfo[]>([])

  let pdf: pdfjs.PDFDocumentProxy | null = null
  let pdfLease: ReturnType<typeof acquirePdf> | undefined
  let observer: IntersectionObserver | null = null
  let recycleObserver: IntersectionObserver | null = null
  let viewportObserver: IntersectionObserver | null = null
  let resizeObs: ResizeObserver | null = null
  let stopDprMediaListener: (() => void) | null = null
  let disposed = false
  let restoredInitialPage = false

  const canvasRefs = new Map<number, HTMLCanvasElement>()
  const textLayerRefs = new Map<number, HTMLElement>()
  const canvasTasks = new Map<number, pdfjs.RenderTask>()
  const textLayers = new Map<number, pdfjs.TextLayer>()
  const pageTextCache = new Map<number, string>()
  const rendered = new Map<number, number>() // page → 渲染时使用的 scale
  const renderedDpr = new Map<number, number>() // page → 渲染时实际使用的有效 DPR
  const renderedRawDpr = new Map<number, number>() // page → 渲染时窗口物理 DPR
  const renderedTextLayer = new Map<number, PdfPageRotation>() // page → 文本层旋转角
  const inFlightTextLayers = new Set<number>()
  const visiblePages = new Set<number>()
  const inFlightPages = new Set<number>()
  const inFlightRenderKeys = new Map<number, string>()
  const pendingRecycles = new Map<number, () => void>()
  const renderQueue: number[] = []
  const pendingColorSamples = new Set<number>()
  let idleSampleCancel: (() => void) | null = null
  let zoomCommitTimer: ReturnType<typeof setTimeout> | null = null
  let scrollIdleTimer: ReturnType<typeof setTimeout> | null = null
  let zoomPreviewing = false
  let previewAnchor: PdfScrollAnchor | null = null
  let previewOrigin: PdfZoomPreviewOrigin | null = null
  let mountedHostEl: HTMLElement | null = null
  let isScrolling = false
  let fastScrolling = false
  let lastScrollAt = -Infinity
  let lastScrollTop = 0
  let ignoreScrollUntil = -Infinity
  let latestVisiblePage = 1
  const plannedByPage = new Map<number, PlannedOverlay[]>()
  const pageColorsByPage = new Map<number, Record<string, BoxColorSample>>()
  const pageOverlays = reactive<Record<number, PdfOverlayItem[]>>({})
  const stageStyle = ref<Record<string, string> | undefined>(undefined)

  const basePageInfos = computed<PdfPageInfo[]>(() => {
    const pages = options.getDoc().pdfPages
    if (!pages?.length) return loadedPages.value
    if (loadedPages.value.length === pages.length && pages.some((p) => p.rotation === undefined)) {
      return pages.map((p, i) => (p.rotation !== undefined ? p : loadedPages.value[i]))
    }
    return pages
  })

  const pageInfos = computed<PdfPageInfo[]>(() => {
    const previews = options.previewRotations?.()
    if (!previews || Object.keys(previews).length === 0) return basePageInfos.value
    return basePageInfos.value.map((info) => applyPreviewRotationToPageInfo(info, previews[info.page]))
  })

  function getBasePageRotation(pageNum: number): PdfPageRotation | undefined {
    const info = basePageInfos.value.find((item) => item.page === pageNum)
    return info?.rotation !== undefined ? normalizePdfRotation(info.rotation) : undefined
  }

  const pageGeometryEntries = computed(() => {
    const previews = options.previewRotations?.()
    return pageInfos.value.map((info) => ({
      page: info.page,
      geo: `${info.width}x${info.height}@${info.rotation ?? ''}`,
      preview: previews?.[info.page] !== undefined
    }))
  })

  const effectiveWidth = computed(() => options.paneWidth() || hostWidth.value)
  const targetScale = computed(() => {
    const first = pageInfos.value[0]
    if (!first) return 1
    return computePdfScale(
      first.width,
      effectiveWidth.value,
      Boolean(options.fitNarrow?.()),
      options.zoom?.() ?? 1
    )
  })
  const scale = ref(targetScale.value)

  function getScrollRoot(): HTMLElement | null {
    return options.host.value
  }

  const pairsByPage = computed(() => groupPairsByPage(options.getDoc().pairs))

  function syncPageOverlayView(pageNum: number): void {
    pageOverlays[pageNum] = markRaw(buildPageOverlays(
      plannedByPage.get(pageNum) ?? [],
      pageColorsByPage.get(pageNum)
    ))
  }

  function ensurePageOverlays(pageNum: number): PlannedOverlay[] {
    if (options.getMode() !== 'zh') return []
    if (options.previewRotations?.()[pageNum] !== undefined) {
      plannedByPage.set(pageNum, [])
      syncPageOverlayView(pageNum)
      return []
    }
    const cached = plannedByPage.get(pageNum)
    if (cached) return cached
    const info = pageInfos.value.find((item) => item.page === pageNum)
    if (!info) return []
    const planned = layoutPageOverlays({
      pairs: pairsByPage.value[pageNum] ?? [],
      pageWidth: info.width,
      pageHeight: info.height,
      scale: scale.value,
      measureWidth: getMeasureWidthFn()
    })
    plannedByPage.set(pageNum, planned)
    syncPageOverlayView(pageNum)
    return planned
  }

  const overlays = pageOverlays

  function clearCanvas(canvas: HTMLCanvasElement | undefined): void {
    if (!canvas) return
    canvas.width = 0
    canvas.height = 0
  }

  function setCanvasRef(page: number, el: unknown): void {
    const previous = canvasRefs.get(page)
    if (el === previous) return
    if (el instanceof HTMLCanvasElement) {
      // 尚未进入渲染窗口的占位 canvas 不申请位图。
      clearCanvas(el)
      canvasRefs.set(page, el)
    } else {
      canvasRefs.delete(page)
    }
  }

  function setTextLayerRef(page: number, el: unknown): void {
    const previous = textLayerRefs.get(page)
    if (el === previous) return
    if (el instanceof HTMLElement) {
      textLayerRefs.set(page, el)
    } else {
      textLayerRefs.delete(page)
      renderedTextLayer.delete(page)
    }
  }

  function isPageRendered(pageNum: number, s: number, rawDpr: number): boolean {
    return rendered.get(pageNum) === s && renderedRawDpr.get(pageNum) === rawDpr && renderedDpr.has(pageNum)
  }

  function getCanvasRenderKey(pageNum: number, s: number, rawDpr: number): string {
    return `${s}@${rawDpr}@${getExpectedPageRotation(pageNum) ?? ''}`
  }

  function invalidatePageCanvas(pageNum: number): void {
    cancelCanvasTask(pageNum)
    rendered.delete(pageNum)
    renderedDpr.delete(pageNum)
    renderedRawDpr.delete(pageNum)
    inFlightRenderKeys.delete(pageNum)
  }

  function bindDprMediaQuery(currentDpr: number): void {
    stopDprMediaListener?.()
    stopDprMediaListener = null
    if (disposed || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia(`(resolution: ${currentDpr}dppx)`)
    const onChange = (): void => {
      if (disposed) return
      syncDisplayDpr()
    }
    mql.addEventListener('change', onChange)
    stopDprMediaListener = () => mql.removeEventListener('change', onChange)
  }

  function syncDisplayDpr(): void {
    const next = readWindowDpr()
    if (Math.abs(next - displayDpr.value) > 1e-4) {
      displayDpr.value = next
    }
    bindDprMediaQuery(next)
  }

  function onWindowResize(): void {
    if (disposed) return
    const next = readWindowDpr()
    if (Math.abs(next - displayDpr.value) > 1e-4) {
      syncDisplayDpr()
    }
  }

  function samplePageColors(pageNum: number): void {
    if (options.getMode() !== 'zh' || canvasTasks.has(pageNum)) return
    const canvas = canvasRefs.get(pageNum)
    const list = ensurePageOverlays(pageNum)
    if (!canvas || !list || list.length === 0) return
    if (!isPageRendered(pageNum, scale.value, displayDpr.value)) return
    const dpr = renderedDpr.get(pageNum) ?? displayDpr.value
    const sampled = samplePageBackgrounds(
      canvas,
      list.map((o) => ({ id: o.id, rect: o.maskBox })),
      dpr
    )
    pageColorsByPage.set(pageNum, sampled)
    syncPageOverlayView(pageNum)
  }

  function scheduleIdleColorSample(pageNum: number): void {
    if (options.getMode() !== 'zh') return
    pendingColorSamples.add(pageNum)
    if (idleSampleCancel || !('requestIdleCallback' in window)) return

    const runNext = (): void => {
      idleSampleCancel = null
      if (isScrolling || zoomPreviewing) return
      let nextPage: number | null = null
      for (const candidate of pendingColorSamples) {
        pendingColorSamples.delete(candidate)
        if (!visiblePages.has(candidate)) continue
        if (!isPageRendered(candidate, scale.value, displayDpr.value)) continue
        nextPage = candidate
        break
      }
      if (nextPage !== null) {
        samplePageColors(nextPage)
      }
      if (pendingColorSamples.size > 0) {
        scheduleIdleTimer()
      }
    }

    const scheduleIdleTimer = (): void => {
      const id = window.requestIdleCallback(runNext, { timeout: 220 })
      idleSampleCancel = () => window.cancelIdleCallback(id)
    }

    scheduleIdleTimer()
  }

  function cancelIdleSampling(): void {
    idleSampleCancel?.()
    idleSampleCancel = null
    pendingColorSamples.clear()
  }

  function enqueueRender(pageNum: number): void {
    const s = scale.value
    const rawDpr = displayDpr.value
    const upToDate = isPageRendered(pageNum, s, rawDpr)
    if (zoomPreviewing || fastScrolling) {
      if (!upToDate && !renderQueue.includes(pageNum)) renderQueue.push(pageNum)
      return
    }
    if (options.getMode() === 'zh') {
      const list = ensurePageOverlays(pageNum)
      if (!isScrolling && upToDate && !canvasTasks.has(pageNum) && list.length && !pageColorsByPage.has(pageNum)) {
        scheduleIdleColorSample(pageNum)
      }
    } else if (!isScrolling && upToDate && !inFlightPages.has(pageNum)) {
      void renderTextLayerForPage(pageNum, s)
    }
    if (upToDate || inFlightRenderKeys.get(pageNum) === getCanvasRenderKey(pageNum, s, rawDpr)) return
    if (!renderQueue.includes(pageNum)) renderQueue.push(pageNum)
    drainRenderQueue()
  }

  function drainRenderQueue(): void {
    if (zoomPreviewing || fastScrolling) return
    const limit = options.fitNarrow?.() ? 1 : MAX_CONCURRENT_RENDERS
    while (inFlightPages.size < limit && renderQueue.length > 0) {
      let best = -1
      let distance = Infinity
      for (let i = renderQueue.length - 1; i >= 0; i--) {
        const page = renderQueue[i]
        if (!visiblePages.has(page) || isPageRendered(page, scale.value, displayDpr.value)) {
          renderQueue.splice(i, 1)
          continue
        }
        if (inFlightPages.has(page)) continue
        const dist = Math.abs(page - latestVisiblePage)
        if (dist < distance) {
          distance = dist
          best = i
        }
      }
      if (best < 0) return
      const [page] = renderQueue.splice(best, 1)
      inFlightPages.add(page)
      void renderPage(page).finally(() => {
        inFlightPages.delete(page)
        const pendingRecycle = pendingRecycles.get(page)
        if (pendingRecycle) {
          pendingRecycle()
          pendingRecycles.delete(page)
        } else if (!disposed && !loading.value && pdf && visiblePages.has(page) && !zoomPreviewing) {
          const s = scale.value
          if (isPageRendered(page, s, displayDpr.value) && !isScrolling) {
            if (options.getMode() === 'orig') {
              void renderTextLayerForPage(page, s)
            } else if (!pageColorsByPage.has(page) && ensurePageOverlays(page).length > 0) {
              scheduleIdleColorSample(page)
            }
          }
        }
        drainRenderQueue()
      })
    }
  }

  function cancelCanvasTask(pageNum: number): void {
    const prevCanvasTask = canvasTasks.get(pageNum)
    if (prevCanvasTask) {
      prevCanvasTask.cancel()
      canvasTasks.delete(pageNum)
    }
  }

  function cancelTextLayerTask(pageNum: number): void {
    const prevTextLayer = textLayers.get(pageNum)
    if (prevTextLayer) {
      prevTextLayer.cancel()
      textLayers.delete(pageNum)
    }
    inFlightTextLayers.delete(pageNum)
    renderedTextLayer.delete(pageNum)
  }

  function resolvePageRotation(pageNum: number, page: pdfjs.PDFPageProxy): PdfPageRotation {
    const info = pageInfos.value.find((item) => item.page === pageNum)
    return info?.rotation !== undefined
      ? normalizePdfRotation(info.rotation)
      : normalizePdfRotation(page.rotate)
  }

  function getExpectedPageRotation(pageNum: number): PdfPageRotation | undefined {
    const info = pageInfos.value.find((item) => item.page === pageNum)
    return info?.rotation !== undefined ? normalizePdfRotation(info.rotation) : undefined
  }

  async function renderTextLayerForPage(pageNum: number, s: number): Promise<void> {
    if (disposed || !pdf || options.getMode() !== 'orig') return
    if (!visiblePages.has(pageNum) || rendered.get(pageNum) !== s || inFlightTextLayers.has(pageNum)) return
    const expectedRot = getExpectedPageRotation(pageNum)
    if (expectedRot !== undefined && renderedTextLayer.get(pageNum) === expectedRot) return
    const container = textLayerRefs.get(pageNum)
    if (!container) return
    cancelTextLayerTask(pageNum)
    inFlightTextLayers.add(pageNum)

    let page: pdfjs.PDFPageProxy | undefined
    let targetRotation: PdfPageRotation | undefined
    try {
      page = await pdf.getPage(pageNum)
      if (
        disposed ||
        options.getMode() !== 'orig' ||
        rendered.get(pageNum) !== s ||
        !visiblePages.has(pageNum)
      ) {
        return
      }
      targetRotation = resolvePageRotation(pageNum, page)
      const textContent = await page.getTextContent()
      if (
        disposed ||
        options.getMode() !== 'orig' ||
        rendered.get(pageNum) !== s ||
        !visiblePages.has(pageNum) ||
        textLayerRefs.get(pageNum) !== container
      ) {
        return
      }
      if (!pageTextCache.has(pageNum)) {
        pageTextCache.set(
          pageNum,
          extractPdfPlainText(textContent.items as Array<{ str?: string; hasEOL?: boolean }>)
        )
      }
      container.innerHTML = ''
      const textViewport = page.getViewport({ scale: s, rotation: targetRotation })
      const layer = new pdfjs.TextLayer({
        textContentSource: textContent,
        container,
        viewport: textViewport
      })
      renderedTextLayer.set(pageNum, targetRotation)
      textLayers.set(pageNum, layer)
      try {
        await layer.render()
      } finally {
        if (textLayers.get(pageNum) === layer) textLayers.delete(pageNum)
      }
    } catch (err) {
      if (targetRotation !== undefined && renderedTextLayer.get(pageNum) === targetRotation) {
        renderedTextLayer.delete(pageNum)
      }
      const name = err instanceof Error ? err.name : ''
      if (disposed || name === 'RenderingCancelledException' || name === 'AbortException') return
      console.warn(`[pdf] 第 ${pageNum} 页文本层渲染异常:`, err)
    } finally {
      inFlightTextLayers.delete(pageNum)
      page?.cleanup()
    }
  }

  function recyclePage(pageNum: number): void {
    invalidatePageCanvas(pageNum)
    cancelTextLayerTask(pageNum)
    pendingColorSamples.delete(pageNum)
    pageTextCache.delete(pageNum)
    plannedByPage.delete(pageNum)
    pageColorsByPage.delete(pageNum)
    delete pageOverlays[pageNum]
    const canvas = canvasRefs.get(pageNum)
    const textLayer = textLayerRefs.get(pageNum)
    const releaseGraphics = (): void => {
      clearCanvas(canvas)
      textLayer?.replaceChildren()
    }
    // 等待当前 RenderTask 退出后再改写 canvas，避免和 PDF.js 并发使用同一位图。
    if (inFlightPages.has(pageNum)) pendingRecycles.set(pageNum, releaseGraphics)
    else releaseGraphics()
  }

  async function renderPage(pageNum: number): Promise<void> {
    if (!pdf || disposed) return
    const canvas = canvasRefs.get(pageNum)
    const s = scale.value
    const rawDpr = displayDpr.value
    if (!canvas || isPageRendered(pageNum, s, rawDpr)) return
    const renderKey = getCanvasRenderKey(pageNum, s, rawDpr)
    inFlightRenderKeys.set(pageNum, renderKey)
    cancelCanvasTask(pageNum)

    const isStale = (): boolean =>
      disposed ||
      inFlightRenderKeys.get(pageNum) !== renderKey ||
      getCanvasRenderKey(pageNum, scale.value, displayDpr.value) !== renderKey ||
      !visiblePages.has(pageNum)

    let page: pdfjs.PDFPageProxy | undefined
    try {
      page = await pdf.getPage(pageNum)
      if (isStale()) return

      const rotation = resolvePageRotation(pageNum, page)
      const viewport = page.getViewport({ scale: s, rotation })
      const metrics = computePdfCanvasMetrics(viewport.width, viewport.height, rawDpr, PDF_MAX_CANVAS_DIM)
      const targetW = metrics.backingWidth
      const targetH = metrics.backingHeight
      const effectiveDpr = metrics.effectiveDpr
      const useOffscreenSwap = canvas.width > 0 && canvas.height > 0

      const target = useOffscreenSwap ? document.createElement('canvas') : canvas
      try {
        target.width = targetW
        target.height = targetH
        const ctx = target.getContext('2d', { alpha: false })
        if (!ctx) throw new Error('无法创建 PDF 画布')
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, targetW, targetH)
        const transform = effectiveDpr !== 1 ? [effectiveDpr, 0, 0, effectiveDpr, 0, 0] : undefined
        const renderTask = page.render({ canvasContext: ctx, viewport, transform })
        canvasTasks.set(pageNum, renderTask)
        try {
          await renderTask.promise
        } finally {
          if (canvasTasks.get(pageNum) === renderTask) canvasTasks.delete(pageNum)
        }
        if (isStale()) return
        if (useOffscreenSwap) {
          canvas.width = targetW
          canvas.height = targetH
          canvas.getContext('2d', { alpha: false })?.drawImage(target, 0, 0)
        }
        rendered.set(pageNum, s)
        renderedDpr.set(pageNum, effectiveDpr)
        renderedRawDpr.set(pageNum, rawDpr)
      } finally {
        if (useOffscreenSwap) clearCanvas(target)
      }
    } catch (err) {
      const name = err instanceof Error ? err.name : ''
      if (disposed || name === 'RenderingCancelledException' || name === 'AbortException') return
      console.warn(`[pdf] 第 ${pageNum} 页渲染异常:`, err)
    } finally {
      if (inFlightRenderKeys.get(pageNum) === renderKey) inFlightRenderKeys.delete(pageNum)
      // PDF.js 会等同一个页面上的其他 render task 结束再清理，共享文档时也可安全调用。
      page?.cleanup()
    }
  }

  function captureScrollAnchor(
    align: PdfScrollAnchorAlign = 'center',
    rootEl: HTMLElement | null = getScrollRoot()
  ): PdfScrollAnchor | null {
    if (!rootEl || loading.value) return null
    const pages = rootEl.querySelectorAll<HTMLElement>('.pdf-page')
    if (pages.length === 0) return null
    const metrics: PdfPageMetric[] = []
    for (let i = 0; i < pages.length; i++) {
      const el = pages[i]
      const pageNum = Number(el.dataset.page)
      if (!Number.isInteger(pageNum) || pageNum <= 0) continue
      metrics.push({ pageNum, top: getOffsetTopWithin(el, rootEl), height: el.offsetHeight })
    }
    return capturePdfScrollAnchor(
      metrics,
      {
        scrollTop: rootEl.scrollTop,
        scrollLeft: rootEl.scrollLeft,
        clientHeight: rootEl.clientHeight,
        clientWidth: rootEl.clientWidth,
        scrollHeight: rootEl.scrollHeight,
        scrollWidth: rootEl.scrollWidth
      },
      align
    )
  }

  function restoreScrollAnchor(rootEl: HTMLElement | null, anchor: PdfScrollAnchor | null): void {
    if (!rootEl || !anchor) return
    const pageEl = rootEl.querySelector<HTMLElement>(`.pdf-page[data-page="${anchor.pageNum}"]`)
    if (!pageEl) return
    const { scrollTop, scrollLeft } = computePdfScrollRestore(
      { pageNum: anchor.pageNum, top: getOffsetTopWithin(pageEl, rootEl), height: pageEl.offsetHeight },
      {
        clientHeight: rootEl.clientHeight,
        clientWidth: rootEl.clientWidth,
        scrollHeight: rootEl.scrollHeight,
        scrollWidth: rootEl.scrollWidth
      },
      anchor
    )
    rootEl.scrollTop = scrollTop
    rootEl.scrollLeft = scrollLeft
    lastScrollTop = rootEl.scrollTop
    lastScrollAt = -Infinity
    ignoreScrollUntil = performance.now() + 60
  }

  function scrollToPage(pageNum: number): boolean {
    if (disposed || loading.value || !pdf) return false
    const total = pageInfos.value.length
    if (total === 0) return false
    const target = clampPdfPage(pageNum, total)
    const rootEl = getScrollRoot()
    const pageEl = options.host.value?.querySelector<HTMLElement>(`.pdf-page[data-page="${target}"]`)
    if (!rootEl || !pageEl || effectiveWidth.value <= 0) return false
    const maxTop = Math.max(0, rootEl.scrollHeight - rootEl.clientHeight)
    const nextTop = getOffsetTopWithin(pageEl, rootEl) - PDF_PAGE_TOP_PADDING
    rootEl.scrollTop = Math.max(0, Math.min(maxTop, nextTop))
    lastScrollTop = rootEl.scrollTop
    lastScrollAt = -Infinity
    ignoreScrollUntil = performance.now() + 60
    latestVisiblePage = target
    restoredInitialPage = true
    return true
  }

  function restoreInitialPageIfNeeded(): void {
    if (restoredInitialPage || loading.value || !pdf) return
    const total = pageInfos.value.length
    if (total === 0) return
    const rootEl = getScrollRoot()
    if (!rootEl || effectiveWidth.value <= 0) return

    const anchor = options.initialAnchor?.() ?? null
    if (anchor) {
      const clampedPage = clampPdfPage(anchor.pageNum, total)
      const pageEl = options.host.value?.querySelector<HTMLElement>(`.pdf-page[data-page="${clampedPage}"]`)
      if (!pageEl) return
      options.onBeforeScaleLayout?.()
      restoreScrollAnchor(rootEl, { ...anchor, pageNum: clampedPage })
      restoredInitialPage = true
      options.onAfterScaleLayout?.()
      return
    }

    const target = clampPdfPage(options.initialPage?.() ?? 1, total)
    if (target <= 1) {
      restoredInitialPage = true
      return
    }
    options.onBeforeScaleLayout?.()
    if (scrollToPage(target)) {
      options.onAfterScaleLayout?.()
    }
  }

  function observePages(): void {
    observer?.disconnect()
    recycleObserver?.disconnect()
    viewportObserver?.disconnect()
    visiblePages.clear()
    renderQueue.splice(0)
    const rootEl = getScrollRoot()
    if (!rootEl) return

    observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const n = Number((e.target as HTMLElement).dataset.page)
          if (!Number.isInteger(n) || n <= 0) continue
          if (e.isIntersecting) {
            visiblePages.add(n)
            latestVisiblePage = n
            enqueueRender(n)
          } else {
            visiblePages.delete(n)
            pendingColorSamples.delete(n)
            const idx = renderQueue.indexOf(n)
            if (idx >= 0) renderQueue.splice(idx, 1)
            if (inFlightPages.has(n)) {
              invalidatePageCanvas(n)
            } else if (textLayers.has(n)) {
              cancelTextLayerTask(n)
            }
          }
        }
      },
      { root: rootEl, rootMargin: PDF_RENDER_MARGIN }
    )

    recycleObserver = new IntersectionObserver((entries) => {
      if (zoomPreviewing) return
      for (const entry of entries) {
        if (entry.isIntersecting) continue
        const page = Number((entry.target as HTMLElement).dataset.page)
        if (!canvasRefs.get(page)?.width && !inFlightPages.has(page) && !plannedByPage.has(page)) continue
        recyclePage(page)
      }
    }, { root: rootEl, rootMargin: PDF_RETAIN_MARGIN })

    const viewportHeights = new Map<number, number>()
    viewportObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const n = Number((e.target as HTMLElement).dataset.page)
          if (!Number.isInteger(n) || n <= 0) continue
          if (e.isIntersecting && e.intersectionRect.height > 0) {
            viewportHeights.set(n, e.intersectionRect.height)
          } else {
            viewportHeights.delete(n)
          }
        }
        if (zoomPreviewing) return
        const dominant = pickDominantVisiblePdfPage(viewportHeights)
        if (restoredInitialPage && dominant !== null) {
          options.onPageVisible(
            dominant,
            [...viewportHeights.keys()].sort((a, b) => a - b),
            pageInfos.value.length
          )
        }
      },
      { root: rootEl, rootMargin: '0px', threshold: [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1] }
    )

    options.host.value?.querySelectorAll('.pdf-page').forEach((el) => {
      observer!.observe(el)
      recycleObserver!.observe(el)
      viewportObserver!.observe(el)
    })
  }

  function flushVisibleWork(): void {
    if (disposed || loading.value || !pdf || zoomPreviewing) return
    const ordered = [...visiblePages].sort(
      (a, b) => Math.abs(a - latestVisiblePage) - Math.abs(b - latestVisiblePage)
    )
    for (const pageNum of ordered) {
      enqueueRender(pageNum)
    }
    drainRenderQueue()
  }

  function clearZoomPreviewState(): void {
    if (zoomCommitTimer !== null) {
      clearTimeout(zoomCommitTimer)
      zoomCommitTimer = null
    }
    zoomPreviewing = false
    previewAnchor = null
    previewOrigin = null
    stageStyle.value = undefined
  }

  async function commitZoomLayout(): Promise<void> {
    const anchor = previewAnchor
    clearZoomPreviewState()
    if (disposed || loading.value || !pdf) return

    const nextScale = targetScale.value
    if (Math.abs(scale.value - nextScale) < 1e-5) {
      options.onAfterScaleLayout?.()
      flushVisibleWork()
      return
    }

    const rootEl = getScrollRoot()
    options.onBeforeScaleLayout?.()
    scale.value = nextScale

    // 缩放提交时保留已采样的局部底色，立即重排可见页译文叠层（测宽缓存已将单页耗时压至毫秒级）
    plannedByPage.clear()
    for (const key of Object.keys(pageOverlays)) delete pageOverlays[Number(key)]
    if (options.getMode() === 'zh') {
      for (const pageNum of visiblePages) {
        ensurePageOverlays(pageNum)
      }
    }

    await nextTick()
    if (disposed || loading.value || !pdf) return
    if (anchor) {
      restoreScrollAnchor(rootEl, anchor)
    } else {
      restoreInitialPageIfNeeded()
    }
    options.onAfterScaleLayout?.()

    // 仅清理旧比例 Canvas 任务并按距视口中心远近重绘可见页；保留 TextLayer 与 IntersectionObserver
    const activePages = new Set<number>([...rendered.keys(), ...canvasTasks.keys(), ...inFlightRenderKeys.keys()])
    for (const pageNum of activePages) {
      if (!isPageRendered(pageNum, scale.value, displayDpr.value)) {
        invalidatePageCanvas(pageNum)
      }
    }
    renderQueue.splice(0)
    cancelIdleSampling()
    flushVisibleWork()
  }

  async function load(): Promise<void> {
    loading.value = true
    error.value = ''
    restoredInitialPage = false
    clearZoomPreviewState()
    if (scrollIdleTimer !== null) {
      clearTimeout(scrollIdleTimer)
      scrollIdleTimer = null
    }
    isScrolling = false
    fastScrolling = false
    pageTextCache.clear()
    rendered.clear()
    renderedDpr.clear()
    renderedRawDpr.clear()
    inFlightRenderKeys.clear()
    renderedTextLayer.clear()
    inFlightTextLayers.clear()
    plannedByPage.clear()
    pageColorsByPage.clear()
    for (const key of Object.keys(pageOverlays)) delete pageOverlays[Number(key)]
    cancelIdleSampling()
    try {
      const doc = options.getDoc()
      const lease = acquirePdf(doc.id)
      pdfLease = lease
      const loadedPdf = await lease.document
      if (disposed) return
      pdf = loadedPdf
      const hasLegacyPages = Boolean(doc.pdfPages?.some((p) => p.rotation === undefined))
      if (!doc.pdfPages?.length || hasLegacyPages) {
        const infos = await lease.pageInfos()
        if (disposed) return
        loadedPages.value = infos
      }
      scale.value = targetScale.value
      // 先切换出加载占位，再等待页面节点挂载，否则 IntersectionObserver 看不到任何页面。
      loading.value = false
      await nextTick()
      if (!disposed) {
        restoreInitialPageIfNeeded()
        observePages()
      }
    } catch (err) {
      if (!disposed) {
        const raw = err instanceof Error ? err.message : String(err)
        const name = err instanceof Error ? err.name : ''
        const msg = /[\u4e00-\u9fa5]/.test(raw) && !raw.includes('Error invoking remote method')
          ? raw
          : name === 'PasswordException' || /password/i.test(raw)
            ? '原 PDF 文件已加密，暂不支持直接预览'
            : name === 'InvalidPDFException' || /invalid pdf/i.test(raw)
              ? '原 PDF 文件已损坏或格式异常'
              : '原 PDF 文件暂时无法加载'
        error.value = msg
        options.onLoadError?.(msg)
      }
    } finally {
      if (!disposed) loading.value = false
    }
  }

  function getPageText(pageNum: number): string {
    return pageTextCache.get(pageNum) ?? ''
  }

  watch(targetScale, async (nextScale, prevScale) => {
    if (disposed || loading.value || !pdf) {
      scale.value = nextScale
      return
    }
    if (nextScale <= 0) return

    const rootEl = getScrollRoot()
    if (!restoredInitialPage || scale.value <= 0 || !rootEl) {
      clearZoomPreviewState()
      scale.value = nextScale
      await nextTick()
      if (!disposed && !loading.value && pdf) {
        restoreInitialPageIfNeeded()
      }
      return
    }

    if (prevScale === nextScale && !zoomPreviewing) return

    if (!zoomPreviewing) {
      zoomPreviewing = true
      previewAnchor = captureScrollAnchor('center', rootEl)
      previewOrigin = computePdfZoomPreviewOrigin(rootEl)
      cancelIdleSampling()
      renderQueue.splice(0)
    }
    options.onBeforeScaleLayout?.()
    stageStyle.value = computePdfZoomPreviewStyle(scale.value, nextScale, previewOrigin)

    if (zoomCommitTimer !== null) clearTimeout(zoomCommitTimer)
    zoomCommitTimer = setTimeout(() => {
      zoomCommitTimer = null
      void commitZoomLayout()
    }, ZOOM_COMMIT_DEBOUNCE_MS)
  })

  watch(displayDpr, () => {
    if (disposed || loading.value || !pdf) return
    const s = scale.value
    const rawDpr = displayDpr.value
    const activePages = new Set<number>([...rendered.keys(), ...canvasTasks.keys(), ...inFlightRenderKeys.keys()])
    for (const pageNum of activePages) {
      if (!isPageRendered(pageNum, s, rawDpr)) {
        invalidatePageCanvas(pageNum)
      }
    }
    renderQueue.splice(0)
    cancelIdleSampling()
    flushVisibleWork()
  })

  watch(
    () => options.getMode(),
    async (nextMode) => {
      if (nextMode === 'zh') {
        for (const pageNum of [...textLayers.keys()]) cancelTextLayerTask(pageNum)
        renderedTextLayer.clear()
        if (disposed || loading.value || !pdf) return
        const s = scale.value
        for (const pageNum of visiblePages) {
          const list = ensurePageOverlays(pageNum)
          if (isPageRendered(pageNum, s, displayDpr.value) && !canvasTasks.has(pageNum) && list.length && !pageColorsByPage.has(pageNum)) {
            scheduleIdleColorSample(pageNum)
          }
        }
        return
      }

      cancelIdleSampling()
      if (disposed || loading.value || !pdf) return
      await nextTick()
      if (disposed || loading.value || !pdf || options.getMode() !== 'orig') return
      const s = scale.value
      const pages = [...visiblePages].sort(
        (a, b) => Math.abs(a - latestVisiblePage) - Math.abs(b - latestVisiblePage)
      )
      for (const pageNum of pages) {
        if (!inFlightPages.has(pageNum)) {
          void renderTextLayerForPage(pageNum, s)
        }
      }
    }
  )

  watch(effectiveWidth, async (width) => {
    if (width <= 0 || restoredInitialPage || disposed || loading.value || !pdf) return
    await nextTick()
    if (!disposed && !loading.value && pdf) {
      restoreInitialPageIfNeeded()
      observePages()
    }
  })

  watch(pairsByPage, () => {
    if (options.getMode() !== 'zh') {
      plannedByPage.clear()
      pageColorsByPage.clear()
      for (const key of Object.keys(pageOverlays)) delete pageOverlays[Number(key)]
      return
    }
    const affected = new Set<number>([...visiblePages, ...plannedByPage.keys()])
    plannedByPage.clear()
    for (const pageNum of affected) {
      const list = ensurePageOverlays(pageNum)
      if (!isPageRendered(pageNum, scale.value, displayDpr.value)) continue
      if (list.length === 0) { pageColorsByPage.delete(pageNum); syncPageOverlayView(pageNum); continue }
      const existing = pageColorsByPage.get(pageNum)
      if (!existing || list.some((item) => !existing[item.id])) {
        pageColorsByPage.delete(pageNum)
        if (visiblePages.has(pageNum)) scheduleIdleColorSample(pageNum)
      }
    }
  })

  watch(pageGeometryEntries, (next, prev) => {
    if (disposed || loading.value || !pdf || !prev) return
    const prevMap = new Map(prev.map((item) => [item.page, item]))
    for (const item of next) {
      const old = prevMap.get(item.page)
      if (!old) continue
      const geoChanged = old.geo !== item.geo
      const previewChanged = old.preview !== item.preview
      if (!geoChanged && !previewChanged) continue

      const pageNum = item.page
      plannedByPage.delete(pageNum)
      pageColorsByPage.delete(pageNum)
      delete pageOverlays[pageNum]

      if (geoChanged) {
        invalidatePageCanvas(pageNum)
        cancelTextLayerTask(pageNum)
        pageTextCache.delete(pageNum)
        if (visiblePages.has(pageNum)) enqueueRender(pageNum)
      } else if (visiblePages.has(pageNum)) {
        // 确认旋转后尺寸/角度未变、仅退出预览态时保留现有画布不闪烁，立即恢复叠层或文本层
        if (options.getMode() === 'zh') {
          const list = ensurePageOverlays(pageNum)
          if (list.length > 0 && isPageRendered(pageNum, scale.value, displayDpr.value)) {
            scheduleIdleColorSample(pageNum)
          }
        } else if (!inFlightPages.has(pageNum)) {
          void renderTextLayerForPage(pageNum, scale.value)
        }
      }
    }
  })

  watch(fontRevision, () => {
    clearMeasureWidthCache()
    if (options.getMode() !== 'zh') {
      plannedByPage.clear()
      for (const key of Object.keys(pageOverlays)) delete pageOverlays[Number(key)]
      return
    }
    const affected = new Set<number>([...visiblePages, ...plannedByPage.keys()])
    if (affected.size === 0) return
    plannedByPage.clear()
    for (const pageNum of affected) {
      ensurePageOverlays(pageNum)
      if (visiblePages.has(pageNum) && isPageRendered(pageNum, scale.value, displayDpr.value)) {
        scheduleIdleColorSample(pageNum)
      }
    }
  })

  const onHostScroll = (): void => {
    const rootEl = options.host.value
    if (!rootEl || disposed) return
    const now = performance.now()
    const top = rootEl.scrollTop
    if (now < ignoreScrollUntil) {
      lastScrollTop = top
      return
    }
    if (zoomPreviewing) {
      return
    }
    const dt = now - lastScrollAt
    const dy = Math.abs(top - lastScrollTop)
    lastScrollAt = now
    lastScrollTop = top
    isScrolling = true
    if (
      (dt > 0 && dt < 100 && (dy / dt) * 1000 >= FAST_SCROLL_VELOCITY_PX_S) ||
      (rootEl.clientHeight > 0 && dy >= rootEl.clientHeight * 0.65)
    ) {
      fastScrolling = true
    }
    if (scrollIdleTimer !== null) clearTimeout(scrollIdleTimer)
    scrollIdleTimer = setTimeout(() => {
      scrollIdleTimer = null
      isScrolling = false
      fastScrolling = false
      flushVisibleWork()
    }, SCROLL_IDLE_MS)
  }

  const onHostInteractiveCommit = (e: Event): void => {
    if (!zoomPreviewing) return
    if (e instanceof WheelEvent && (e.ctrlKey || e.metaKey)) return
    void commitZoomLayout()
  }

  onMounted(() => {
    bindDprMediaQuery(displayDpr.value)
    window.addEventListener('resize', onWindowResize)
    const hostEl = options.host.value
    if (hostEl) {
      mountedHostEl = hostEl
      hostWidth.value = hostEl.clientWidth
      lastScrollTop = hostEl.scrollTop
      resizeObs = new ResizeObserver(() => {
        hostWidth.value = options.host.value?.clientWidth ?? 0
      })
      resizeObs.observe(hostEl)
      const passive: AddEventListenerOptions = { passive: true }
      hostEl.addEventListener('scroll', onHostScroll, passive)
      hostEl.addEventListener('wheel', onHostInteractiveCommit, passive)
      hostEl.addEventListener('mousedown', onHostInteractiveCommit, passive)
      hostEl.addEventListener('touchstart', onHostInteractiveCommit, passive)
    }
    void load()
  })

  onBeforeUnmount(() => {
    disposed = true
    stopDprMediaListener?.()
    stopDprMediaListener = null
    window.removeEventListener('resize', onWindowResize)
    clearZoomPreviewState()
    if (scrollIdleTimer !== null) {
      clearTimeout(scrollIdleTimer)
      scrollIdleTimer = null
    }
    if (mountedHostEl) {
      mountedHostEl.removeEventListener('scroll', onHostScroll)
      mountedHostEl.removeEventListener('wheel', onHostInteractiveCommit)
      mountedHostEl.removeEventListener('mousedown', onHostInteractiveCommit)
      mountedHostEl.removeEventListener('touchstart', onHostInteractiveCommit)
      mountedHostEl = null
    }
    observer?.disconnect()
    recycleObserver?.disconnect()
    viewportObserver?.disconnect()
    resizeObs?.disconnect()
    cancelIdleSampling()
    renderQueue.splice(0)
    visiblePages.clear()
    for (const pageNum of canvasRefs.keys()) recyclePage(pageNum)
    renderedTextLayer.clear()
    inFlightTextLayers.clear()
    pdfLease?.release()
    pdfLease = undefined
    pdf = null
    canvasRefs.clear()
    textLayerRefs.clear()
  })

  return {
    loading,
    error,
    pageInfos,
    scale,
    displayDpr,
    stageStyle,
    pairsByPage,
    overlays,
    setCanvasRef,
    setTextLayerRef,
    getPageText,
    getBasePageRotation,
    captureScrollAnchor,
    scrollToPage
  }
}
