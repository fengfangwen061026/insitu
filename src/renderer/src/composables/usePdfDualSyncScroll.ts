import {
  buildSyncMap,
  createSyncArbiter,
  mapScrollPosition,
  type PaneSide,
  type ParaAnchor,
  type ScrollControlPoint
} from '@renderer/core/syncScroll'

export interface PdfDualSyncScrollOptions {
  leftPane: HTMLElement
  rightPane: HTMLElement
  /** 是否在双栏缩放同步且同比例时同步横向滚动 */
  isHorizontalSyncEnabled?: () => boolean
}

export interface PdfDualSyncScrollController {
  /** 标记页锚点缓存脏并在下一帧重测（缩放、载入或窗口尺寸变化后调用） */
  scheduleMeasure: () => void
  /** 短时间抑制双侧互相跟随（用于缩放锚点恢复与初始页跳转） */
  suppressSync: (durationMs?: number) => void
  /** 销毁全部监听器与定时任务 */
  destroy: () => void
}

const SCROLL_WRITE_EPSILON = 0.5
const SCROLL_SETTLE_MS = 90
const SCROLL_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' '
])

function collectPdfPageAnchors(pane: HTMLElement): ParaAnchor[] {
  const nodes = pane.querySelectorAll<HTMLElement>('.pdf-page')
  const anchors: ParaAnchor[] = []
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i]
    const page = Number(el.dataset.page)
    if (!Number.isInteger(page) || page <= 0) continue
    const top = el.offsetTop
    const height = el.offsetHeight
    anchors.push({ idx: page, top, height, bottom: top + height })
  }
  return anchors
}

/**
 * PDF 双栏页级同步滚动控制器：
 * - 支持左右两栏各自独立缩放（不同缩放比例下仍按页眉/页尾精准对齐）；
 * - 纵横双仲裁器分离：纵向按页锚点分段线性映射，横向在双栏同步缩放时同步平移；
 * - 过滤程序写入回声，兼容惯性滚动与双指斜向平移。
 */
export function createPdfDualSyncScroll(opts: PdfDualSyncScrollOptions): PdfDualSyncScrollController {
  const { leftPane, rightPane, isHorizontalSyncEnabled } = opts
  const vArbiter = createSyncArbiter()
  const hArbiter = createSyncArbiter()

  let controlPoints: ScrollControlPoint[] = [
    { leftY: 0, rightY: 0 },
    { leftY: 0, rightY: 0 }
  ]
  let layoutDirty = true
  let measureRafId: number | null = null
  let reconcileRafId: number | null = null
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  let activeVDriver: PaneSide | null = null
  let activeHDriver: PaneSide | null = null
  let destroyed = false
  let lastLeftTop = leftPane.scrollTop
  let lastRightTop = rightPane.scrollTop
  let lastLeftX = leftPane.scrollLeft
  let lastRightX = rightPane.scrollLeft
  let observedLeftStage: Element | null = null
  let observedRightStage: Element | null = null

  function snapshotScrollPositions(): void {
    lastLeftTop = leftPane.scrollTop
    lastRightTop = rightPane.scrollTop
    lastLeftX = leftPane.scrollLeft
    lastRightX = rightPane.scrollLeft
  }

  function clearReconcileTimers(): void {
    if (reconcileRafId !== null) {
      cancelAnimationFrame(reconcileRafId)
      reconcileRafId = null
    }
    if (settleTimer !== null) {
      clearTimeout(settleTimer)
      settleTimer = null
    }
  }

  function measureNow(): void {
    if (destroyed) return
    if (measureRafId !== null) {
      cancelAnimationFrame(measureRafId)
      measureRafId = null
    }
    const leftAnchors = collectPdfPageAnchors(leftPane)
    const rightAnchors = collectPdfPageAnchors(rightPane)
    const leftClientH = leftPane.clientHeight
    const rightClientH = rightPane.clientHeight
    const leftMax = Math.max(0, leftPane.scrollHeight - leftClientH)
    const rightMax = Math.max(0, rightPane.scrollHeight - rightClientH)

    controlPoints = buildSyncMap(
      leftAnchors,
      rightAnchors,
      leftClientH,
      rightClientH,
      leftMax,
      rightMax
    )
    layoutDirty = false
    snapshotScrollPositions()
  }

  function scheduleMeasure(): void {
    if (destroyed) return
    layoutDirty = true
    if (measureRafId !== null) return
    measureRafId = requestAnimationFrame(() => {
      measureRafId = null
      measureNow()
    })
  }

  function ensureMeasured(): void {
    if (layoutDirty) measureNow()
  }

  function writeSyncedVertical(dst: HTMLElement, dstSide: PaneSide, targetTop: number): void {
    const prevDstTop = dst.scrollTop
    if (Math.abs(prevDstTop - targetTop) < SCROLL_WRITE_EPSILON) return
    vArbiter.recordProgrammaticScroll(dstSide, targetTop, undefined, prevDstTop)
    dst.scrollTop = targetTop
    const actualTop = dst.scrollTop
    if (Math.abs(actualTop - targetTop) >= SCROLL_WRITE_EPSILON) {
      vArbiter.recordProgrammaticScroll(dstSide, actualTop, undefined, prevDstTop)
    }
    if (dstSide === 'left') lastLeftTop = actualTop
    else lastRightTop = actualTop
  }

  function writeSyncedHorizontal(src: HTMLElement, dst: HTMLElement, dstSide: PaneSide, srcLeft: number): void {
    const srcMaxX = Math.max(0, src.scrollWidth - src.clientWidth)
    const dstMaxX = Math.max(0, dst.scrollWidth - dst.clientWidth)
    if (srcMaxX <= 0 || dstMaxX <= 0) return
    const targetLeft = Math.max(0, Math.min(dstMaxX, (srcLeft / srcMaxX) * dstMaxX))
    const prevDstLeft = dst.scrollLeft
    if (Math.abs(prevDstLeft - targetLeft) < SCROLL_WRITE_EPSILON) return
    hArbiter.recordProgrammaticScroll(dstSide, targetLeft, undefined, prevDstLeft)
    dst.scrollLeft = targetLeft
    const actualLeft = dst.scrollLeft
    if (Math.abs(actualLeft - targetLeft) >= SCROLL_WRITE_EPSILON) {
      hArbiter.recordProgrammaticScroll(dstSide, actualLeft, undefined, prevDstLeft)
    }
    if (dstSide === 'left') lastLeftX = actualLeft
    else lastRightX = actualLeft
  }

  function reconcileFromDriver(): void {
    if (destroyed) return
    if (activeVDriver) {
      const side = activeVDriver
      const src = side === 'left' ? leftPane : rightPane
      const dst = side === 'left' ? rightPane : leftPane
      const dstSide: PaneSide = side === 'left' ? 'right' : 'left'
      ensureMeasured()
      const srcTop = src.scrollTop
      if (side === 'left') lastLeftTop = srcTop
      else lastRightTop = srcTop
      writeSyncedVertical(dst, dstSide, mapScrollPosition(controlPoints, side, srcTop))
    }
    if (activeHDriver && isHorizontalSyncEnabled?.()) {
      const side = activeHDriver
      const src = side === 'left' ? leftPane : rightPane
      const dst = side === 'left' ? rightPane : leftPane
      const dstSide: PaneSide = side === 'left' ? 'right' : 'left'
      const srcLeft = src.scrollLeft
      if (side === 'left') lastLeftX = srcLeft
      else lastRightX = srcLeft
      writeSyncedHorizontal(src, dst, dstSide, srcLeft)
    }
  }

  function scheduleReconcile(): void {
    if (reconcileRafId === null) {
      reconcileRafId = requestAnimationFrame(() => {
        reconcileRafId = null
        reconcileFromDriver()
      })
    }
    if (settleTimer !== null) clearTimeout(settleTimer)
    settleTimer = setTimeout(() => {
      settleTimer = null
      reconcileFromDriver()
    }, SCROLL_SETTLE_MS)
  }

  function handleScroll(side: PaneSide): void {
    if (destroyed) return
    const src = side === 'left' ? leftPane : rightPane
    const dst = side === 'left' ? rightPane : leftPane
    const dstSide: PaneSide = side === 'left' ? 'right' : 'left'
    const srcTop = src.scrollTop
    const srcLeft = src.scrollLeft

    const prevTop = side === 'left' ? lastLeftTop : lastRightTop
    const prevLeft = side === 'left' ? lastLeftX : lastRightX
    if (side === 'left') {
      lastLeftTop = srcTop
      lastLeftX = srcLeft
    } else {
      lastRightTop = srcTop
      lastRightX = srcLeft
    }

    const verticalChanged = Math.abs(srcTop - prevTop) >= SCROLL_WRITE_EPSILON
    const horizontalChanged = Math.abs(srcLeft - prevLeft) >= SCROLL_WRITE_EPSILON
    let synced = false

    if (verticalChanged && vArbiter.shouldSyncFrom(side, srcTop)) {
      activeVDriver = side
      ensureMeasured()
      writeSyncedVertical(dst, dstSide, mapScrollPosition(controlPoints, side, srcTop))
      synced = true
    }

    if (horizontalChanged && isHorizontalSyncEnabled?.() && hArbiter.shouldSyncFrom(side, srcLeft)) {
      activeHDriver = side
      writeSyncedHorizontal(src, dst, dstSide, srcLeft)
      synced = true
    }

    if (synced) scheduleReconcile()
  }

  function suppressSync(durationMs = 260): void {
    clearReconcileTimers()
    activeVDriver = null
    activeHDriver = null
    vArbiter.suppressAll(durationMs)
    hArbiter.suppressAll(durationMs)
    snapshotScrollPositions()
  }

  const onLeftIntent = (): void => {
    if (activeVDriver === 'right' || activeHDriver === 'right') {
      clearReconcileTimers()
      if (activeVDriver === 'right') activeVDriver = null
      if (activeHDriver === 'right') activeHDriver = null
    }
    vArbiter.markUserIntent('left')
    hArbiter.markUserIntent('left')
  }
  const onRightIntent = (): void => {
    if (activeVDriver === 'left' || activeHDriver === 'left') {
      clearReconcileTimers()
      if (activeVDriver === 'left') activeVDriver = null
      if (activeHDriver === 'left') activeHDriver = null
    }
    vArbiter.markUserIntent('right')
    hArbiter.markUserIntent('right')
  }
  const onLeftWheel = (e: WheelEvent): void => {
    if (e.ctrlKey || e.metaKey) return
    onLeftIntent()
  }
  const onRightWheel = (e: WheelEvent): void => {
    if (e.ctrlKey || e.metaKey) return
    onRightIntent()
  }
  const onLeftKeyDown = (e: KeyboardEvent): void => {
    if (SCROLL_KEYS.has(e.key)) onLeftIntent()
  }
  const onRightKeyDown = (e: KeyboardEvent): void => {
    if (SCROLL_KEYS.has(e.key)) onRightIntent()
  }
  const onLeftScroll = (): void => handleScroll('left')
  const onRightScroll = (): void => handleScroll('right')
  const onLeftScrollEnd = (): void => {
    if (activeVDriver === 'left' || activeHDriver === 'left') reconcileFromDriver()
  }
  const onRightScrollEnd = (): void => {
    if (activeVDriver === 'right' || activeHDriver === 'right') reconcileFromDriver()
  }

  const passive: AddEventListenerOptions = { passive: true }
  leftPane.addEventListener('wheel', onLeftWheel, passive)
  leftPane.addEventListener('mousedown', onLeftIntent, passive)
  leftPane.addEventListener('pointerdown', onLeftIntent, passive)
  leftPane.addEventListener('touchstart', onLeftIntent, passive)
  leftPane.addEventListener('keydown', onLeftKeyDown, passive)
  leftPane.addEventListener('scroll', onLeftScroll, passive)
  leftPane.addEventListener('scrollend', onLeftScrollEnd, passive)

  rightPane.addEventListener('wheel', onRightWheel, passive)
  rightPane.addEventListener('mousedown', onRightIntent, passive)
  rightPane.addEventListener('pointerdown', onRightIntent, passive)
  rightPane.addEventListener('touchstart', onRightIntent, passive)
  rightPane.addEventListener('keydown', onRightKeyDown, passive)
  rightPane.addEventListener('scroll', onRightScroll, passive)
  rightPane.addEventListener('scrollend', onRightScrollEnd, passive)

  const resizeObs = new ResizeObserver(() => {
    scheduleMeasure()
  })
  resizeObs.observe(leftPane)
  resizeObs.observe(rightPane)

  function syncStageObservers(): void {
    const nextLeft = leftPane.firstElementChild
    if (nextLeft !== observedLeftStage) {
      if (observedLeftStage) resizeObs.unobserve(observedLeftStage)
      observedLeftStage = nextLeft
      if (observedLeftStage) resizeObs.observe(observedLeftStage)
    }
    const nextRight = rightPane.firstElementChild
    if (nextRight !== observedRightStage) {
      if (observedRightStage) resizeObs.unobserve(observedRightStage)
      observedRightStage = nextRight
      if (observedRightStage) resizeObs.observe(observedRightStage)
    }
  }
  syncStageObservers()

  const mutationObs = new MutationObserver(() => {
    syncStageObservers()
    scheduleMeasure()
  })
  mutationObs.observe(leftPane, { childList: true })
  mutationObs.observe(rightPane, { childList: true })

  measureNow()

  function destroy(): void {
    destroyed = true
    if (measureRafId !== null) {
      cancelAnimationFrame(measureRafId)
      measureRafId = null
    }
    clearReconcileTimers()
    mutationObs.disconnect()
    resizeObs.disconnect()

    leftPane.removeEventListener('wheel', onLeftWheel)
    leftPane.removeEventListener('mousedown', onLeftIntent)
    leftPane.removeEventListener('pointerdown', onLeftIntent)
    leftPane.removeEventListener('touchstart', onLeftIntent)
    leftPane.removeEventListener('keydown', onLeftKeyDown)
    leftPane.removeEventListener('scroll', onLeftScroll)
    leftPane.removeEventListener('scrollend', onLeftScrollEnd)

    rightPane.removeEventListener('wheel', onRightWheel)
    rightPane.removeEventListener('mousedown', onRightIntent)
    rightPane.removeEventListener('pointerdown', onRightIntent)
    rightPane.removeEventListener('touchstart', onRightIntent)
    rightPane.removeEventListener('keydown', onRightKeyDown)
    rightPane.removeEventListener('scroll', onRightScroll)
    rightPane.removeEventListener('scrollend', onRightScrollEnd)
  }

  return {
    scheduleMeasure,
    suppressSync,
    destroy
  }
}
