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
  let destroyed = false
  let lastLeftTop = leftPane.scrollTop
  let lastRightTop = rightPane.scrollTop
  let lastLeftX = leftPane.scrollLeft
  let lastRightX = rightPane.scrollLeft
  let observedLeftStage: Element | null = null
  let observedRightStage: Element | null = null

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

    if (verticalChanged && vArbiter.shouldSyncFrom(side, srcTop)) {
      ensureMeasured()
      const targetTop = mapScrollPosition(controlPoints, side, srcTop)
      if (Math.abs(dst.scrollTop - targetTop) >= SCROLL_WRITE_EPSILON) {
        vArbiter.recordProgrammaticScroll(dstSide, targetTop)
        dst.scrollTop = targetTop
        if (dstSide === 'left') lastLeftTop = targetTop
        else lastRightTop = targetTop
      }
    }

    if (horizontalChanged && isHorizontalSyncEnabled?.() && hArbiter.shouldSyncFrom(side, srcLeft)) {
      const srcMaxX = Math.max(0, src.scrollWidth - src.clientWidth)
      const dstMaxX = Math.max(0, dst.scrollWidth - dst.clientWidth)
      if (srcMaxX > 0 && dstMaxX > 0) {
        const targetLeft = Math.max(0, Math.min(dstMaxX, (srcLeft / srcMaxX) * dstMaxX))
        if (Math.abs(dst.scrollLeft - targetLeft) >= SCROLL_WRITE_EPSILON) {
          hArbiter.recordProgrammaticScroll(dstSide, targetLeft)
          dst.scrollLeft = targetLeft
          if (dstSide === 'left') lastLeftX = targetLeft
          else lastRightX = targetLeft
        }
      }
    }
  }

  function suppressSync(durationMs = 260): void {
    vArbiter.suppressAll(durationMs)
    hArbiter.suppressAll(durationMs)
    lastLeftTop = leftPane.scrollTop
    lastRightTop = rightPane.scrollTop
    lastLeftX = leftPane.scrollLeft
    lastRightX = rightPane.scrollLeft
  }

  const onLeftIntent = (): void => {
    vArbiter.markUserIntent('left')
    hArbiter.markUserIntent('left')
  }
  const onRightIntent = (): void => {
    vArbiter.markUserIntent('right')
    hArbiter.markUserIntent('right')
  }
  const onLeftKeyDown = (e: KeyboardEvent): void => {
    if (SCROLL_KEYS.has(e.key)) onLeftIntent()
  }
  const onRightKeyDown = (e: KeyboardEvent): void => {
    if (SCROLL_KEYS.has(e.key)) onRightIntent()
  }
  const onLeftScroll = (): void => handleScroll('left')
  const onRightScroll = (): void => handleScroll('right')

  const passive: AddEventListenerOptions = { passive: true }
  leftPane.addEventListener('wheel', onLeftIntent, passive)
  leftPane.addEventListener('pointerdown', onLeftIntent, passive)
  leftPane.addEventListener('touchstart', onLeftIntent, passive)
  leftPane.addEventListener('keydown', onLeftKeyDown, passive)
  leftPane.addEventListener('scroll', onLeftScroll, passive)

  rightPane.addEventListener('wheel', onRightIntent, passive)
  rightPane.addEventListener('pointerdown', onRightIntent, passive)
  rightPane.addEventListener('touchstart', onRightIntent, passive)
  rightPane.addEventListener('keydown', onRightKeyDown, passive)
  rightPane.addEventListener('scroll', onRightScroll, passive)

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
    mutationObs.disconnect()
    resizeObs.disconnect()

    leftPane.removeEventListener('wheel', onLeftIntent)
    leftPane.removeEventListener('pointerdown', onLeftIntent)
    leftPane.removeEventListener('touchstart', onLeftIntent)
    leftPane.removeEventListener('keydown', onLeftKeyDown)
    leftPane.removeEventListener('scroll', onLeftScroll)

    rightPane.removeEventListener('wheel', onRightIntent)
    rightPane.removeEventListener('pointerdown', onRightIntent)
    rightPane.removeEventListener('touchstart', onRightIntent)
    rightPane.removeEventListener('keydown', onRightKeyDown)
    rightPane.removeEventListener('scroll', onRightScroll)
  }

  return {
    scheduleMeasure,
    suppressSync,
    destroy
  }
}
