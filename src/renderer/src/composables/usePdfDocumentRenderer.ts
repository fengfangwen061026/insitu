import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, type Ref } from 'vue'
import { normalizePdfRotation, type DocData, type PdfPageRotation } from '@shared/types'
import { samplePageBackgrounds, type BoxColorSample } from '@renderer/core/canvasBg'
import {
  applyPreviewRotationToPageInfo,
  buildPageOverlays,
  capturePdfScrollAnchor,
  clampPdfPage,
  computePdfScale,
  computePdfScrollRestore,
  extractPdfPlainText,
  groupPairsByPage,
  pickDominantVisiblePdfPage,
  type PdfOverlayItem,
  type PdfPageInfo,
  type PdfPageMetric,
  type PdfScrollAnchor,
  type PdfScrollAnchorAlign
} from '@renderer/core/pdfInplaceHelpers'
import { layoutPageOverlays, type PlannedOverlay } from '@renderer/core/pdfLayout'
import { fontRevision } from '@renderer/stores/preferences'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const MAX_CONCURRENT_RENDERS = 2
const MAX_CANVAS_DIM = 4096
const PDF_RENDER_MARGIN = '600px 0px'
const PDF_RETAIN_MARGIN = '2400px 0px'
const ZOOM_RERENDER_DEBOUNCE_MS = 90
const PDF_PAGE_TOP_PADDING = 22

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
  return (text: string, fontSize: number, bold: boolean): number => {
    ctx.font = `${bold ? '600' : '400'} ${fontSize}px ${fontFamily}`
    return ctx.measureText(text).width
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
  const loadedPages = ref<PdfPageInfo[]>([])

  let pdf: pdfjs.PDFDocumentProxy | null = null
  let pdfLease: ReturnType<typeof acquirePdf> | undefined
  let observer: IntersectionObserver | null = null
  let recycleObserver: IntersectionObserver | null = null
  let viewportObserver: IntersectionObserver | null = null
  let resizeObs: ResizeObserver | null = null
  let disposed = false
  let restoredInitialPage = false

  const canvasRefs = new Map<number, HTMLCanvasElement>()
  const textLayerRefs = new Map<number, HTMLElement>()
  const canvasTasks = new Map<number, pdfjs.RenderTask>()
  const textLayers = new Map<number, pdfjs.TextLayer>()
  const pageTextCache = new Map<number, string>()
  const rendered = new Map<number, number>() // page → 渲染时使用的 scale
  const renderedDpr = new Map<number, number>() // page → 渲染时实际使用的有效 DPR
  const renderedTextLayer = new Map<number, number>() // page → 文本层渲染时使用的 scale
  const visiblePages = new Set<number>()
  const inFlightPages = new Set<number>()
  const pendingRecycles = new Map<number, () => void>()
  const renderQueue: number[] = []
  const pendingColorSamples = new Set<number>()
  let idleSampleCancel: (() => void) | null = null
  let zoomRerenderTimer: ReturnType<typeof setTimeout> | null = null
  let latestVisiblePage = 1
  const plannedByPage = new Map<number, PlannedOverlay[]>()
  const pageColorsByPage = new Map<number, Record<string, BoxColorSample>>()
  const pageOverlays = reactive<Record<number, PdfOverlayItem[]>>({})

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
  const scale = computed(() => {
    const first = pageInfos.value[0]
    if (!first) return 1
    return computePdfScale(
      first.width,
      effectiveWidth.value,
      Boolean(options.fitNarrow?.()),
      options.zoom?.() ?? 1
    )
  })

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

  function samplePageColors(pageNum: number): void {
    if (options.getMode() !== 'zh' || canvasTasks.has(pageNum)) return
    const canvas = canvasRefs.get(pageNum)
    const list = ensurePageOverlays(pageNum)
    if (!canvas || !list || list.length === 0) return
    if (rendered.get(pageNum) !== scale.value) return
    const dpr = renderedDpr.get(pageNum) ?? (window.devicePixelRatio || 1)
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
      let nextPage: number | null = null
      for (const candidate of pendingColorSamples) {
        pendingColorSamples.delete(candidate)
        if (!visiblePages.has(candidate)) continue
        if (rendered.get(candidate) !== scale.value) continue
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
    if (options.getMode() === 'zh') {
      const list = ensurePageOverlays(pageNum)
      if (rendered.get(pageNum) === s && !canvasTasks.has(pageNum) && list.length && !pageColorsByPage.has(pageNum)) {
        scheduleIdleColorSample(pageNum)
      }
    } else if (!inFlightPages.has(pageNum)) {
      void renderTextLayerForPage(pageNum, s)
    }
    if (rendered.get(pageNum) === s) return
    if (!renderQueue.includes(pageNum)) renderQueue.push(pageNum)
    drainRenderQueue()
  }

  function drainRenderQueue(): void {
    while (inFlightPages.size < MAX_CONCURRENT_RENDERS && renderQueue.length > 0) {
      let best = -1
      let distance = Infinity
      for (let i = renderQueue.length - 1; i >= 0; i--) {
        const page = renderQueue[i]
        if (!visiblePages.has(page) || rendered.get(page) === scale.value) {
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
        } else if (!disposed && !loading.value && pdf && visiblePages.has(page)) {
          const s = scale.value
          if (rendered.get(page) === s) {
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

  function cancelTextLayerTask(pageNum: number): void {
    const prevTextLayer = textLayers.get(pageNum)
    if (prevTextLayer) {
      prevTextLayer.cancel()
      textLayers.delete(pageNum)
    }
    renderedTextLayer.delete(pageNum)
  }

  function cancelPageTasks(pageNum: number): void {
    const prevCanvasTask = canvasTasks.get(pageNum)
    if (prevCanvasTask) {
      prevCanvasTask.cancel()
      canvasTasks.delete(pageNum)
    }
    cancelTextLayerTask(pageNum)
  }

  function resolvePageRotation(pageNum: number, page: pdfjs.PDFPageProxy): PdfPageRotation {
    const info = pageInfos.value.find((item) => item.page === pageNum)
    return info?.rotation !== undefined
      ? normalizePdfRotation(info.rotation)
      : normalizePdfRotation(page.rotate)
  }

  async function renderTextLayerForPage(
    pageNum: number,
    s: number,
    pageProxy?: pdfjs.PDFPageProxy,
    existingTextContent?: Awaited<ReturnType<pdfjs.PDFPageProxy['getTextContent']>>
  ): Promise<void> {
    if (disposed || !pdf || options.getMode() !== 'orig') return
    if (!visiblePages.has(pageNum) || rendered.get(pageNum) !== s || renderedTextLayer.get(pageNum) === s) return
    const container = textLayerRefs.get(pageNum)
    if (!container) return
    cancelTextLayerTask(pageNum)
    renderedTextLayer.set(pageNum, s)

    let ownedPage: pdfjs.PDFPageProxy | undefined
    try {
      const page = pageProxy ?? (ownedPage = await pdf.getPage(pageNum))
      if (
        disposed ||
        options.getMode() !== 'orig' ||
        rendered.get(pageNum) !== s ||
        renderedTextLayer.get(pageNum) !== s ||
        !visiblePages.has(pageNum)
      ) {
        if (renderedTextLayer.get(pageNum) === s) renderedTextLayer.delete(pageNum)
        return
      }
      const textContent = existingTextContent ?? await page.getTextContent()
      if (
        disposed ||
        options.getMode() !== 'orig' ||
        rendered.get(pageNum) !== s ||
        renderedTextLayer.get(pageNum) !== s ||
        !visiblePages.has(pageNum) ||
        textLayerRefs.get(pageNum) !== container
      ) {
        if (renderedTextLayer.get(pageNum) === s) renderedTextLayer.delete(pageNum)
        return
      }
      if (!pageTextCache.has(pageNum)) {
        pageTextCache.set(
          pageNum,
          extractPdfPlainText(textContent.items as Array<{ str?: string; hasEOL?: boolean }>)
        )
      }
      container.innerHTML = ''
      const rotation = resolvePageRotation(pageNum, page)
      const textViewport = page.getViewport({ scale: s, rotation })
      const layer = new pdfjs.TextLayer({
        textContentSource: textContent,
        container,
        viewport: textViewport
      })
      textLayers.set(pageNum, layer)
      try {
        await layer.render()
      } finally {
        if (textLayers.get(pageNum) === layer) textLayers.delete(pageNum)
      }
    } catch (err) {
      if (renderedTextLayer.get(pageNum) === s) renderedTextLayer.delete(pageNum)
      const name = err instanceof Error ? err.name : ''
      if (disposed || name === 'RenderingCancelledException' || name === 'AbortException') return
      console.warn(`[pdf] 第 ${pageNum} 页文本层渲染异常:`, err)
    } finally {
      ownedPage?.cleanup()
    }
  }

  function recyclePage(pageNum: number): void {
    cancelPageTasks(pageNum)
    rendered.delete(pageNum)
    renderedDpr.delete(pageNum)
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
    if (!canvas || rendered.get(pageNum) === s) return
    rendered.set(pageNum, s)
    cancelPageTasks(pageNum)

    let page: pdfjs.PDFPageProxy | undefined
    try {
      page = await pdf.getPage(pageNum)
      if (disposed || rendered.get(pageNum) !== s || !visiblePages.has(pageNum)) {
        if (rendered.get(pageNum) === s) rendered.delete(pageNum)
        return
      }

      const rawDpr = window.devicePixelRatio || 1
      const maxPageDim = Math.max(page.view[2] - page.view[0], page.view[3] - page.view[1], 1) * s
      const effectiveDpr = Math.min(rawDpr, MAX_CANVAS_DIM / maxPageDim)
      const rotation = resolvePageRotation(pageNum, page)
      const viewport = page.getViewport({ scale: s * effectiveDpr, rotation })
      const targetW = Math.max(1, Math.floor(viewport.width))
      const targetH = Math.max(1, Math.floor(viewport.height))
      const useOffscreenSwap = canvas.width > 0 && canvas.height > 0

      const target = useOffscreenSwap ? document.createElement('canvas') : canvas
      try {
        target.width = targetW
        target.height = targetH
        const ctx = target.getContext('2d')
        if (!ctx) throw new Error('无法创建 PDF 画布')
        const renderTask = page.render({ canvasContext: ctx, viewport })
        canvasTasks.set(pageNum, renderTask)
        try {
          await renderTask.promise
        } finally {
          if (canvasTasks.get(pageNum) === renderTask) canvasTasks.delete(pageNum)
        }
        if (disposed || rendered.get(pageNum) !== s) return
        if (useOffscreenSwap) {
          canvas.width = targetW
          canvas.height = targetH
          canvas.getContext('2d')?.drawImage(target, 0, 0)
        }
        renderedDpr.set(pageNum, effectiveDpr)
      } finally {
        if (useOffscreenSwap) clearCanvas(target)
      }

      if (disposed || rendered.get(pageNum) !== s) return

      const currentMode = options.getMode()
      if (currentMode === 'zh' && !pageColorsByPage.has(pageNum)) scheduleIdleColorSample(pageNum)

      const needTextLayer =
        currentMode === 'orig' && textLayerRefs.has(pageNum) && renderedTextLayer.get(pageNum) !== s
      if (needTextLayer || !pageTextCache.has(pageNum)) {
        const textContent = await page.getTextContent()
        if (disposed || rendered.get(pageNum) !== s) return
        if (!pageTextCache.has(pageNum)) {
          pageTextCache.set(
            pageNum,
            extractPdfPlainText(textContent.items as Array<{ str?: string; hasEOL?: boolean }>)
          )
        }
        await renderTextLayerForPage(pageNum, s, page, textContent)
      }
    } catch (err) {
      if (rendered.get(pageNum) === s) rendered.delete(pageNum)
      const name = err instanceof Error ? err.name : ''
      if (disposed || name === 'RenderingCancelledException' || name === 'AbortException') return
      console.warn(`[pdf] 第 ${pageNum} 页渲染异常:`, err)
    } finally {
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
  }

  function scrollToPage(pageNum: number): boolean {
    if (disposed || loading.value || !pdf) return false
    const total = pageInfos.value.length
    if (total === 0) return false
    const target = clampPdfPage(pageNum, total)
    const rootEl = getScrollRoot()
    const pageEl = options.host.value?.querySelector<HTMLElement>(`.pdf-page[data-page="${target}"]`)
    if (!rootEl || !pageEl || effectiveWidth.value <= 0) return false
    const rootRect = rootEl.getBoundingClientRect()
    const pageRect = pageEl.getBoundingClientRect()
    const maxTop = Math.max(0, rootEl.scrollHeight - rootEl.clientHeight)
    const nextTop = rootEl.scrollTop + (pageRect.top - rootRect.top) - PDF_PAGE_TOP_PADDING
    rootEl.scrollTop = Math.max(0, Math.min(maxTop, nextTop))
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
              cancelPageTasks(n)
              rendered.delete(n)
            } else if (textLayers.has(n)) {
              cancelTextLayerTask(n)
            }
          }
        }
      },
      { root: rootEl, rootMargin: PDF_RENDER_MARGIN }
    )

    recycleObserver = new IntersectionObserver((entries) => {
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

  async function load(): Promise<void> {
    loading.value = true
    error.value = ''
    restoredInitialPage = false
    if (zoomRerenderTimer) {
      clearTimeout(zoomRerenderTimer)
      zoomRerenderTimer = null
    }
    pageTextCache.clear()
    rendered.clear()
    renderedDpr.clear()
    renderedTextLayer.clear()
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

  watch(scale, async (nextScale, prevScale) => {
    if (disposed || loading.value || !pdf) return
    const rootEl = getScrollRoot()
    const anchor =
      restoredInitialPage && prevScale > 0 && nextScale > 0 && prevScale !== nextScale
        ? captureScrollAnchor('center', rootEl)
        : null
    options.onBeforeScaleLayout?.()

    // 缩放时保留已采样的局部底色，并立即按新比例重排可见页译文叠层，避免文字错位或白屏闪烁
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

    if (zoomRerenderTimer) clearTimeout(zoomRerenderTimer)
    zoomRerenderTimer = setTimeout(() => {
      zoomRerenderTimer = null
      if (disposed || loading.value || !pdf) return
      const activePages = new Set<number>([
        ...rendered.keys(),
        ...canvasTasks.keys(),
        ...textLayers.keys()
      ])
      for (const pageNum of activePages) {
        if (rendered.get(pageNum) !== scale.value) {
          cancelPageTasks(pageNum)
          rendered.delete(pageNum)
        }
      }
      renderQueue.splice(0)
      cancelIdleSampling()
      observePages()
    }, ZOOM_RERENDER_DEBOUNCE_MS)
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
          if (rendered.get(pageNum) === s && !canvasTasks.has(pageNum) && list.length && !pageColorsByPage.has(pageNum)) {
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
      if (rendered.get(pageNum) !== scale.value) continue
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
        cancelPageTasks(pageNum)
        rendered.delete(pageNum)
        renderedDpr.delete(pageNum)
        renderedTextLayer.delete(pageNum)
        pageTextCache.delete(pageNum)
        if (visiblePages.has(pageNum)) enqueueRender(pageNum)
      } else if (visiblePages.has(pageNum)) {
        // 确认旋转后尺寸/角度未变、仅退出预览态时保留现有画布不闪烁，立即恢复叠层或文本层
        if (options.getMode() === 'zh') {
          const list = ensurePageOverlays(pageNum)
          if (list.length > 0 && rendered.get(pageNum) === scale.value) {
            scheduleIdleColorSample(pageNum)
          }
        } else if (!inFlightPages.has(pageNum)) {
          void renderTextLayerForPage(pageNum, scale.value)
        }
      }
    }
  })

  watch(fontRevision, () => {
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
      if (visiblePages.has(pageNum) && rendered.get(pageNum) === scale.value) {
        scheduleIdleColorSample(pageNum)
      }
    }
  })

  onMounted(() => {
    if (options.host.value) {
      hostWidth.value = options.host.value.clientWidth
      resizeObs = new ResizeObserver(() => {
        hostWidth.value = options.host.value?.clientWidth ?? 0
      })
      resizeObs.observe(options.host.value)
    }
    void load()
  })

  onBeforeUnmount(() => {
    disposed = true
    if (zoomRerenderTimer) {
      clearTimeout(zoomRerenderTimer)
      zoomRerenderTimer = null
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
