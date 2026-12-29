/**
 * 双栏同步滚动核心算法与回声抑制仲裁器（纯逻辑，无 DOM 依赖，可单测）
 *
 * 解决原有实现中的三大核心问题：
 *   1. 同帧 rAF 解锁导致程序写入 dst.scrollTop 产生的跨帧回声反向覆写 src.scrollTop、丢帧并打断惯性滚动；
 *   2. 每次 scroll 全量遍历 DOM 段落导致的 O(N) 布局查询开销；
 *   3. 段落 margin 间隙中回退到下一段产生负比例 r，引起另一侧先倒跳再猛冲的视觉抽搐。
 */

export type PaneSide = 'left' | 'right'

export interface ParaAnchor {
  idx: number
  top: number
  height: number
  bottom: number
}

/** 单调分段线性控制点：(leftY, rightY) 表示两侧对应的 scrollTop */
export interface ScrollControlPoint {
  leftY: number
  rightY: number
}

export interface SyncArbiterOptions {
  /** 程序写入 scrollTop 后，忽略对侧回声事件的有效时间窗（毫秒） */
  echoWindowMs?: number
  /** 判断 scrollTop 是否匹配程序写入目标值的像素容差（兼容取整/DPR 舍入） */
  echoTolerancePx?: number
  /** 主动驱动侧静默超过该时长后，允许另一侧在无显式手势时接管 */
  driverLockMs?: number
}

export interface SyncArbiter {
  /** 记录用户在某侧触发的明确滚动手势（wheel / mousedown / pointerdown / touchstart / 滚动键） */
  markUserIntent: (side: PaneSide, now?: number) => void
  /** 记录即将通过程序写入某侧 scrollTop 的目标值，用于拦截跨帧或中间态回声 scroll */
  recordProgrammaticScroll: (
    side: PaneSide,
    targetScrollTop: number,
    now?: number,
    previousScrollTop?: number
  ) => void
  /** 短时间抑制双侧互推（用于打开文档恢复位置、缩放布局切换、点击段落联动跳转等场景） */
  suppressAll: (durationMs: number, now?: number) => void
  /** 判断本次 scroll 事件是否应由 side 侧驱动另一侧 */
  shouldSyncFrom: (side: PaneSide, currentScrollTop: number, now?: number) => boolean
}

const DEFAULT_ECHO_WINDOW_MS = 360
const DEFAULT_ECHO_TOLERANCE_PX = 3
const DEFAULT_DRIVER_LOCK_MS = 260
const MONOTONIC_EPS = 0.01

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min
  return Math.max(min, Math.min(max, v))
}

function nowMs(now?: number): number {
  if (typeof now === 'number') return now
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

/**
 * 构建双栏滚动的对称、严格单调分段线性控制点表。
 *
 * - 起点固定 (0, 0)，终点固定 (leftMax, rightMax)，保证顶部与底部平滑收敛；
 * - 每对段落的顶部与底部通过视口中线时作为内部锚点；
 * - 段内按相对高度线性对齐，段间间隙（margin）自动在相邻锚点之间连续插值，杜绝负比例倒跳；
 * - 正反方向共享同一份严格单调控制点表，切侧继续滚动时零跳变。
 */
export function buildSyncMap(
  leftAnchors: ParaAnchor[],
  rightAnchors: ParaAnchor[],
  leftClientH: number,
  rightClientH: number,
  leftMax: number,
  rightMax: number
): ScrollControlPoint[] {
  const maxL = Math.max(0, leftMax)
  const maxR = Math.max(0, rightMax)
  if (maxL <= MONOTONIC_EPS || maxR <= MONOTONIC_EPS) {
    return [
      { leftY: 0, rightY: 0 },
      { leftY: maxL, rightY: maxR }
    ]
  }

  const rightByIdx = new Map<number, ParaAnchor>()
  for (const r of rightAnchors) rightByIdx.set(r.idx, r)

  const halfL = Math.max(0, leftClientH) * 0.5
  const halfR = Math.max(0, rightClientH) * 0.5
  const points: ScrollControlPoint[] = [{ leftY: 0, rightY: 0 }]

  const pushPoint = (leftY: number, rightY: number): void => {
    if (leftY <= MONOTONIC_EPS || rightY <= MONOTONIC_EPS) return
    if (leftY >= maxL - MONOTONIC_EPS || rightY >= maxR - MONOTONIC_EPS) return
    const prev = points[points.length - 1]
    // 保证两侧坐标严格递增，使正反插值互为严格反函数且绝不倒跳
    if (leftY <= prev.leftY + MONOTONIC_EPS || rightY <= prev.rightY + MONOTONIC_EPS) return
    points.push({ leftY, rightY })
  }

  for (const left of leftAnchors) {
    const right = rightByIdx.get(left.idx)
    if (!right) continue
    pushPoint(left.top - halfL, right.top - halfR)
    if (left.height > MONOTONIC_EPS && right.height > MONOTONIC_EPS) {
      pushPoint(left.bottom - halfL, right.bottom - halfR)
    }
  }

  points.push({ leftY: maxL, rightY: maxR })
  return points
}

/**
 * 基于单调控制点表进行 O(log N) 二分插值，将一侧的 scrollTop 映射到另一侧。
 */
export function mapScrollPosition(
  points: ScrollControlPoint[],
  fromSide: PaneSide,
  scrollTop: number
): number {
  const n = points.length
  if (n === 0) return 0
  if (n === 1) return fromSide === 'left' ? points[0].rightY : points[0].leftY

  const getSrc = fromSide === 'left'
    ? (p: ScrollControlPoint) => p.leftY
    : (p: ScrollControlPoint) => p.rightY
  const getDst = fromSide === 'left'
    ? (p: ScrollControlPoint) => p.rightY
    : (p: ScrollControlPoint) => p.leftY

  const minSrc = getSrc(points[0])
  const maxSrc = getSrc(points[n - 1])
  if (scrollTop <= minSrc) return getDst(points[0])
  if (scrollTop >= maxSrc) return getDst(points[n - 1])

  // 二分查找最后一个 getSrc(points[lo]) <= scrollTop 的区间左端点
  let lo = 0
  let hi = n - 1
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1
    if (getSrc(points[mid]) <= scrollTop) lo = mid
    else hi = mid
  }

  const p0 = points[lo]
  const p1 = points[hi]
  const s0 = getSrc(p0)
  const s1 = getSrc(p1)
  const d0 = getDst(p0)
  const d1 = getDst(p1)
  const span = s1 - s0
  if (span <= 1e-6) return d0
  const t = clamp((scrollTop - s0) / span, 0, 1)
  return d0 + t * (d1 - d0)
}

/**
 * O(log N) 二分查找视口参考线 `midY` 对应的当前段落下标。
 * - 若落在某段 [top, bottom) 内，返回该段 idx；
 * - 若落在段间间隙中，返回紧邻的下一段 idx（与原阅读高亮语义一致）；
 * - 若超过末段，返回末段 idx。
 */
export function findAnchorIndex(anchors: ParaAnchor[], midY: number): number {
  const n = anchors.length
  if (n === 0) return -1
  if (midY < anchors[0].top) return anchors[0].idx

  // 找第一个 bottom > midY 的段落
  let lo = 0
  let hi = n
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (anchors[mid].bottom <= midY) lo = mid + 1
    else hi = mid
  }
  if (lo >= n) return anchors[n - 1].idx
  return anchors[lo].idx
}

/**
 * O(log N) 二分查找与视口 [viewTop, viewBottom] 相交的段落数组下标闭区间 [startPos, endPos]。
 */
export function findVisibleIndexRange(
  anchors: ParaAnchor[],
  viewTop: number,
  viewBottom: number
): [number, number] | null {
  const n = anchors.length
  if (n === 0 || viewBottom <= viewTop) return null

  // 第一个 bottom > viewTop 的元素
  let lo = 0
  let hi = n
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (anchors[mid].bottom <= viewTop) lo = mid + 1
    else hi = mid
  }
  const start = lo
  if (start >= n || anchors[start].top >= viewBottom) return null

  // 最后一个 top < viewBottom 的元素
  lo = start
  hi = n
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (anchors[mid].top < viewBottom) lo = mid + 1
    else hi = mid
  }
  const end = lo - 1
  if (end < start) return null
  return [start, end]
}

/**
 * 创建双向同步滚动仲裁器，彻底消除程序改写 scrollTop 带来的跨帧回声拉扯与丢帧。
 */
export function createSyncArbiter(options: SyncArbiterOptions = {}): SyncArbiter {
  const echoWindowMs = options.echoWindowMs ?? DEFAULT_ECHO_WINDOW_MS
  const echoTolerancePx = options.echoTolerancePx ?? DEFAULT_ECHO_TOLERANCE_PX
  const driverLockMs = options.driverLockMs ?? DEFAULT_DRIVER_LOCK_MS

  let driver: PaneSide | null = null
  let lastDriverActivityAt = -Infinity
  let suppressUntil = -Infinity
  const pendingProgrammatic: Record<
    PaneSide,
    { min: number; max: number; expiresAt: number } | null
  > = {
    left: null,
    right: null
  }

  function markUserIntent(side: PaneSide, now?: number): void {
    const t = nowMs(now)
    driver = side
    lastDriverActivityAt = t
    pendingProgrammatic[side] = null
  }

  function recordProgrammaticScroll(
    side: PaneSide,
    targetScrollTop: number,
    now?: number,
    previousScrollTop?: number
  ): void {
    const t = nowMs(now)
    const prev = pendingProgrammatic[side]
    let lo = targetScrollTop
    let hi = targetScrollTop
    if (typeof previousScrollTop === 'number' && Number.isFinite(previousScrollTop)) {
      if (previousScrollTop < lo) lo = previousScrollTop
      if (previousScrollTop > hi) hi = previousScrollTop
    }
    if (prev && t <= prev.expiresAt) {
      lo = Math.min(lo, prev.min)
      hi = Math.max(hi, prev.max)
    }
    pendingProgrammatic[side] = {
      min: lo,
      max: hi,
      expiresAt: t + echoWindowMs
    }
  }

  function suppressAll(durationMs: number, now?: number): void {
    const t = nowMs(now)
    suppressUntil = Math.max(suppressUntil, t + Math.max(0, durationMs))
    pendingProgrammatic.left = null
    pendingProgrammatic.right = null
  }

  function shouldSyncFrom(side: PaneSide, currentScrollTop: number, now?: number): boolean {
    const t = nowMs(now)
    if (t < suppressUntil) return false

    const otherActive = driver !== null && driver !== side && t - lastDriverActivityAt <= driverLockMs
    const pending = pendingProgrammatic[side]

    if (pending) {
      if (t <= pending.expiresAt) {
        if (
          currentScrollTop >= pending.min - echoTolerancePx &&
          currentScrollTop <= pending.max + echoTolerancePx
        ) {
          return false
        }
        if (otherActive) {
          return false
        }
      }
      pendingProgrammatic[side] = null
    }

    if (otherActive) {
      return false
    }

    driver = side
    lastDriverActivityAt = t
    return true
  }

  return {
    markUserIntent,
    recordProgrammaticScroll,
    suppressAll,
    shouldSyncFrom
  }
}
