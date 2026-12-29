import {
  buildSyncMap,
  createSyncArbiter,
  findAnchorIndex,
  findVisibleIndexRange,
  mapScrollPosition,
  type PaneSide,
  type ParaAnchor,
  type ScrollControlPoint
} from '../core/syncScroll'

export interface DualSyncScrollOptions {
  leftPane: HTMLElement
  rightPane: HTMLElement
  /** 是否开启左右双栏联动滚动（默认 true；关闭时仅独立滚动并保持左栏进度跟踪） */
  isSyncEnabled?: () => boolean
  /** 活跃段落下标变化回调（仅跨段时触发） */
  onActiveChange?: (idx: number) => void
  /** 左栏可见段落区间回调（已节流 + 停止滚动尾随触发，用于阅读进度统计） */
  onVisibleRange?: (startIdx: number, endIdx: number, anchors: ParaAnchor[]) => void
}

export interface DualSyncScrollController {
  /** 标记几何缓存脏并合帧重测（数据续翻、重译或排版设置变更后调用） */
  scheduleMeasure: () => void
  /** 程序化跳转到指定段落并双侧对齐（用于打开文档恢复阅读位置） */
  scrollToPara: (idx: number, offsetRatio?: number) => void
  /** 短时间抑制双向联动（用于点击联动 scrollIntoView 等程序滚动） */
  suppressSync: (durationMs?: number) => void
  /** 查询指定段落缓存几何，用于保存进度时计算 offsetRatio（免 DOM 回流） */
  getParaAnchor: (side: PaneSide, idx: number) => ParaAnchor | null
  /** 销毁全部监听器与定时器 */
  destroy: () => void
}

const PROGRESS_THROTTLE_MS = 120
const SCROLL_WRITE_EPSILON = 0.5
const SCROLL_SETTLE_MS = 90
const FAST_SCROLL_VELOCITY_PX_S = 2400
const FAST_SCROLL_STREAK = 2
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

function collectPaneAnchors(pane: HTMLElement): {
  anchors: ParaAnchor[]
  elByIdx: Map<number, HTMLElement>
} {
  const nodes = pane.querySelectorAll<HTMLElement>('.para')
  const anchors: ParaAnchor[] = []
  const elByIdx = new Map<number, HTMLElement>()
  if (nodes.length === 0) return { anchors, elByIdx }

  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i]
    const idx = Number(el.dataset.p)
    if (!Number.isInteger(idx)) continue
    const top = el.offsetTop
    const height = el.offsetHeight
    anchors.push({ idx, top, height, bottom: top + height })
    elByIdx.set(idx, el)
  }

  return { anchors, elByIdx }
}

/**
 * 文本双栏高性能同步滚动控制器：
 * - 缓存全部段落几何与单调控制点表，滚动时纯内存 O(log N) 二分插值，零 DOM 遍历与回流；
 * - 使用 SyncArbiter 区分主动驱动侧并过滤跨帧程序回声，杜绝双向拉扯、丢帧与惯性滚动中断；
 * - 用 data-active 属性 O(1) 切换活跃段落高亮，避免滚动期间高频触发 Vue 整页 diff；
 * - 对进度统计回调做节流 + 尾随补算。
 */
export function createDualSyncScroll(opts: DualSyncScrollOptions): DualSyncScrollController {
  const { leftPane, rightPane, isSyncEnabled, onActiveChange, onVisibleRange } = opts
  const arbiter = createSyncArbiter()

  let leftAnchors: ParaAnchor[] = []
  let rightAnchors: ParaAnchor[] = []
  let leftAnchorByIdx = new Map<number, ParaAnchor>()
  let rightAnchorByIdx = new Map<number, ParaAnchor>()
  let leftElByIdx = new Map<number, HTMLElement>()
  let rightElByIdx = new Map<number, HTMLElement>()
  let controlPoints: ScrollControlPoint[] = [
    { leftY: 0, rightY: 0 },
    { leftY: 0, rightY: 0 }
  ]
  let leftClientH = 0
  let rightClientH = 0
  let leftMax = 0
  let rightMax = 0

  let layoutDirty = true
  let measureRafId: number | null = null
  let reconcileRafId: number | null = null
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  let activeDriver: PaneSide | null = null
  let activeIdx = -1
  let lastProgressAt = -Infinity
  let progressTimer: ReturnType<typeof setTimeout> | null = null
  let lastScrollSampleAt = -Infinity
  let lastScrollSampleTop = 0
  let fastScrollHits = 0
  let destroyed = false

  function applyActiveHighlight(nextIdx: number): void {
    if (nextIdx === activeIdx) return
    if (activeIdx >= 0) {
      leftElByIdx.get(activeIdx)?.removeAttribute('data-active')
      rightElByIdx.get(activeIdx)?.removeAttribute('data-active')
    }
    activeIdx = nextIdx
    if (activeIdx >= 0) {
      leftElByIdx.get(activeIdx)?.setAttribute('data-active', 'true')
      rightElByIdx.get(activeIdx)?.setAttribute('data-active', 'true')
    }
    onActiveChange?.(activeIdx)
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

  function writeSyncedTop(dst: HTMLElement, dstSide: PaneSide, targetTop: number): void {
    const prevDstTop = dst.scrollTop
    if (Math.abs(prevDstTop - targetTop) < SCROLL_WRITE_EPSILON) return
    arbiter.recordProgrammaticScroll(dstSide, targetTop, undefined, prevDstTop)
    dst.scrollTop = targetTop
    const actualTop = dst.scrollTop
    if (Math.abs(actualTop - targetTop) >= SCROLL_WRITE_EPSILON) {
      arbiter.recordProgrammaticScroll(dstSide, actualTop, undefined, prevDstTop)
    }
  }

  function reconcileFromDriver(flushPendingActive = false): void {
    if (destroyed) return
    const side = activeDriver
    if (!side) return
    const syncEnabled = isSyncEnabled ? isSyncEnabled() : true
    if (!syncEnabled && side === 'right') return
    if (syncEnabled) {
      const src = side === 'left' ? leftPane : rightPane
      const dst = side === 'left' ? rightPane : leftPane
      const dstSide: PaneSide = side === 'left' ? 'right' : 'left'
      ensureMeasured()
      const targetTop = mapScrollPosition(controlPoints, side, src.scrollTop)
      writeSyncedTop(dst, dstSide, targetTop)
    }
    if (flushPendingActive) {
      fastScrollHits = 0
      const src = side === 'left' ? leftPane : rightPane
      const anchors = side === 'left' ? leftAnchors : rightAnchors
      const clientH = side === 'left' ? leftClientH : rightClientH
      const nextIdx = findAnchorIndex(anchors, src.scrollTop + clientH * 0.5)
      if (nextIdx >= 0) applyActiveHighlight(nextIdx)
    }
  }

  function scheduleReconcile(): void {
    if (reconcileRafId === null) {
      reconcileRafId = requestAnimationFrame(() => {
        reconcileRafId = null
        reconcileFromDriver(false)
      })
    }
    if (settleTimer !== null) clearTimeout(settleTimer)
    settleTimer = setTimeout(() => {
      settleTimer = null
      reconcileFromDriver(true)
    }, SCROLL_SETTLE_MS)
  }

  function measureNow(): void {
    if (destroyed) return
    if (measureRafId !== null) {
      cancelAnimationFrame(measureRafId)
      measureRafId = null
    }

    const leftCollected = collectPaneAnchors(leftPane)
    const rightCollected = collectPaneAnchors(rightPane)
    leftAnchors = leftCollected.anchors
    rightAnchors = rightCollected.anchors
    leftElByIdx = leftCollected.elByIdx
    rightElByIdx = rightCollected.elByIdx

    leftAnchorByIdx = new Map(leftAnchors.map((a) => [a.idx, a]))
    rightAnchorByIdx = new Map(rightAnchors.map((a) => [a.idx, a]))

    leftClientH = leftPane.clientHeight
    rightClientH = rightPane.clientHeight
    leftMax = Math.max(0, leftPane.scrollHeight - leftClientH)
    rightMax = Math.max(0, rightPane.scrollHeight - rightClientH)

    controlPoints = buildSyncMap(
      leftAnchors,
      rightAnchors,
      leftClientH,
      rightClientH,
      leftMax,
      rightMax
    )
    layoutDirty = false

    // DOM 节点若被替换后重新挂载，补齐当前活跃段标记
    if (activeIdx >= 0) {
      leftElByIdx.get(activeIdx)?.setAttribute('data-active', 'true')
      rightElByIdx.get(activeIdx)?.setAttribute('data-active', 'true')
    }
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

  function emitVisibleProgress(): void {
    if (destroyed || !onVisibleRange) return
    ensureMeasured()
    if (leftAnchors.length === 0) return
    const viewTop = leftPane.scrollTop
    const viewBottom = viewTop + leftClientH
    const range = findVisibleIndexRange(leftAnchors, viewTop, viewBottom)
    if (range) {
      onVisibleRange(range[0], range[1], leftAnchors)
    }
  }

  function scheduleProgress(): void {
    if (!onVisibleRange) return
    const now = performance.now()
    if (now - lastProgressAt >= PROGRESS_THROTTLE_MS) {
      lastProgressAt = now
      if (progressTimer !== null) {
        clearTimeout(progressTimer)
        progressTimer = null
      }
      emitVisibleProgress()
      return
    }
    if (progressTimer === null) {
      const wait = Math.max(16, PROGRESS_THROTTLE_MS - (now - lastProgressAt))
      progressTimer = setTimeout(() => {
        progressTimer = null
        lastProgressAt = performance.now()
        emitVisibleProgress()
      }, wait)
    }
  }

  function handleScroll(side: PaneSide): void {
    if (destroyed) return
    const syncEnabled = isSyncEnabled ? isSyncEnabled() : true
    // 关闭双栏联动时，右栏独立滚动不影响左栏位置、当前活跃段与阅读进度
    if (!syncEnabled && side === 'right') return

    const src = side === 'left' ? leftPane : rightPane
    const dst = side === 'left' ? rightPane : leftPane
    const dstSide: PaneSide = side === 'left' ? 'right' : 'left'
    const srcTop = src.scrollTop

    if (!arbiter.shouldSyncFrom(side, srcTop)) return

    activeDriver = side
    ensureMeasured()

    if (syncEnabled) {
      const targetTop = mapScrollPosition(controlPoints, side, srcTop)
      writeSyncedTop(dst, dstSide, targetTop)
    }

    const now = performance.now()
    const dt = now - lastScrollSampleAt
    const dy = Math.abs(srcTop - lastScrollSampleTop)
    if (dt > 0 && dt < 64 && (dy / dt) * 1000 >= FAST_SCROLL_VELOCITY_PX_S) {
      fastScrollHits++
    } else if (dt >= 80 || dt <= 0) {
      fastScrollHits = 0
    }
    lastScrollSampleAt = now
    lastScrollSampleTop = srcTop

    if (fastScrollHits < FAST_SCROLL_STREAK) {
      const anchors = side === 'left' ? leftAnchors : rightAnchors
      const clientH = side === 'left' ? leftClientH : rightClientH
      const nextIdx = findAnchorIndex(anchors, srcTop + clientH * 0.5)
      if (nextIdx >= 0) applyActiveHighlight(nextIdx)
    }

    scheduleReconcile()
    scheduleProgress()
  }

  function scrollToPara(idx: number, offsetRatio = 0): void {
    if (destroyed) return
    ensureMeasured()
    const anchor = leftAnchorByIdx.get(idx)
    if (!anchor) return

    const ratio = Number.isFinite(offsetRatio) ? Math.max(0, Math.min(1, offsetRatio)) : 0
    const leftTop = Math.max(0, Math.min(leftMax, anchor.top + ratio * anchor.height - leftClientH * 0.5))
    const rightTop = mapScrollPosition(controlPoints, 'left', leftTop)

    clearReconcileTimers()
    activeDriver = null
    fastScrollHits = 0
    arbiter.suppressAll(200)
    leftPane.scrollTop = leftTop
    rightPane.scrollTop = rightTop
    applyActiveHighlight(idx)
    emitVisibleProgress()
  }

  function suppressSync(durationMs = 240): void {
    clearReconcileTimers()
    activeDriver = null
    arbiter.suppressAll(durationMs)
  }

  function getParaAnchor(side: PaneSide, idx: number): ParaAnchor | null {
    ensureMeasured()
    return (side === 'left' ? leftAnchorByIdx : rightAnchorByIdx).get(idx) ?? null
  }

  const onLeftIntent = (): void => {
    if (activeDriver === 'right') {
      clearReconcileTimers()
      activeDriver = null
    }
    arbiter.markUserIntent('left')
  }
  const onRightIntent = (): void => {
    if (activeDriver === 'left') {
      clearReconcileTimers()
      activeDriver = null
    }
    arbiter.markUserIntent('right')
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
    if (activeDriver === 'left') reconcileFromDriver(true)
  }
  const onRightScrollEnd = (): void => {
    if (activeDriver === 'right') reconcileFromDriver(true)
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

  // 监听滚动容器与内容包裹层尺寸变化，自动重建几何缓存
  const resizeObs = new ResizeObserver(() => {
    scheduleMeasure()
  })
  resizeObs.observe(leftPane)
  resizeObs.observe(rightPane)
  if (leftPane.firstElementChild) resizeObs.observe(leftPane.firstElementChild)
  if (rightPane.firstElementChild) resizeObs.observe(rightPane.firstElementChild)

  measureNow()

  function destroy(): void {
    destroyed = true
    if (measureRafId !== null) {
      cancelAnimationFrame(measureRafId)
      measureRafId = null
    }
    clearReconcileTimers()
    if (progressTimer !== null) {
      clearTimeout(progressTimer)
      progressTimer = null
    }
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

    if (activeIdx >= 0) {
      leftElByIdx.get(activeIdx)?.removeAttribute('data-active')
      rightElByIdx.get(activeIdx)?.removeAttribute('data-active')
    }
  }

  return {
    scheduleMeasure,
    scrollToPara,
    suppressSync,
    getParaAnchor,
    destroy
  }
}
