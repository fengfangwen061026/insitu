/**
 * 阅读器放大缩小核心纯逻辑（无 DOM 依赖，可单测）
 *
 * 覆盖 PDF 单栏 / PDF 双栏与纯文本双栏的缩放边界、步进、滚轮/捏合手势、
 * 双栏同步或独立缩放状态变换与展示文案格式化。
 */

export type ZoomPaneSide = 'left' | 'right'
export type ZoomTarget = ZoomPaneSide | 'both'

export interface ReaderZoomState {
  left: number
  right: number
}

export const MIN_READER_ZOOM = 0.5
export const MAX_READER_ZOOM = 2.5
export const DEFAULT_READER_ZOOM = 1
export const READER_ZOOM_PRESETS = [0.75, 1, 1.25, 1.5, 2] as const

/** 将缩放倍率钳制在 [50%, 250%] 并保留两位小数，消除浮点尾差 */
export function clampReaderZoom(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_READER_ZOOM
  const clamped = Math.min(MAX_READER_ZOOM, Math.max(MIN_READER_ZOOM, value))
  return Math.round(clamped * 100) / 100
}

/** 按 10% 整档步进放大或缩小（遇到非 10% 档位时顺滑对齐至下一整档） */
export function stepReaderZoom(current: number, direction: 1 | -1): number {
  const cur = clampReaderZoom(current)
  if (direction > 0) {
    const next = (Math.floor((cur + 0.001) * 10) + 1) / 10
    return clampReaderZoom(next)
  }
  const next = (Math.ceil((cur - 0.001) * 10) - 1) / 10
  return clampReaderZoom(next)
}

/**
 * 处理 Ctrl/Cmd + 滚轮与触控板双指捏合缩放：
 * - 大步长离散滚轮（|deltaY| >= 40）按 10% 整档缩放
 * - 触控板捏合（小 deltaY）按指数连续缩放，保证跟手细腻
 */
export function applyWheelReaderZoom(current: number, deltaY: number): number {
  const cur = clampReaderZoom(current)
  if (!Number.isFinite(deltaY) || deltaY === 0) return cur
  if (Math.abs(deltaY) >= 40) {
    return stepReaderZoom(cur, deltaY < 0 ? 1 : -1)
  }
  const clampedDelta = Math.max(-39, Math.min(39, deltaY))
  const scaled = clampReaderZoom(cur * Math.exp(-clampedDelta * 0.006))
  if (scaled === cur && Math.abs(clampedDelta) >= 1) {
    return clampReaderZoom(cur + (clampedDelta < 0 ? 0.01 : -0.01))
  }
  return scaled
}

/** 设置目标栏缩放倍率；若开启双栏同步缩放或目标为 both，则左右两栏同时更新 */
export function applyPaneZoomChange(
  state: ReaderZoomState,
  target: ZoomTarget,
  nextZoom: number,
  dualSyncZoom: boolean
): ReaderZoomState {
  const z = clampReaderZoom(nextZoom)
  if (dualSyncZoom || target === 'both') {
    return { left: z, right: z }
  }
  if (target === 'left') {
    return { left: z, right: clampReaderZoom(state.right) }
  }
  return { left: clampReaderZoom(state.left), right: z }
}

/** 对目标栏执行一次步进放大或缩小 */
export function stepPaneZoom(
  state: ReaderZoomState,
  target: ZoomTarget,
  direction: 1 | -1,
  dualSyncZoom: boolean
): ReaderZoomState {
  const base = target === 'right' ? state.right : state.left
  return applyPaneZoomChange(state, target, stepReaderZoom(base, direction), dualSyncZoom)
}

/** 开启双栏同步缩放时，将两栏统一对齐到指定参考栏的当前倍率 */
export function syncReaderZoomState(
  state: ReaderZoomState,
  preferredSide: ZoomPaneSide = 'left'
): ReaderZoomState {
  const z = clampReaderZoom(preferredSide === 'right' ? state.right : state.left)
  return { left: z, right: z }
}

/** 根据当前文档类型、视图模式、最近交互栏与同步开关，确定顶栏/快捷键的缩放目标 */
export function resolveZoomTargetForView(
  isPdf: boolean,
  viewMode: 'dual' | 'inplace' | 'orig',
  activeSide: ZoomPaneSide,
  dualSyncZoom: boolean
): ZoomTarget {
  if (dualSyncZoom) return 'both'
  if (isPdf && viewMode === 'orig') return 'left'
  if (isPdf && viewMode === 'inplace') return 'right'
  return activeSide
}

/** 格式化单个缩放倍率为整数百分比（如 125%） */
export function formatZoomPercent(zoom: number): string {
  return `${Math.round(clampReaderZoom(zoom) * 100)}%`
}

/** 格式化工具栏缩放按钮文案：双栏独立且左右不同比例时显示紧凑双值（如 120/100%） */
export function formatDualZoomLabel(
  left: number,
  right: number,
  isDualView: boolean,
  dualSyncZoom: boolean,
  singleSide: ZoomPaneSide = 'left'
): string {
  const leftPct = Math.round(clampReaderZoom(left) * 100)
  const rightPct = Math.round(clampReaderZoom(right) * 100)
  if (!isDualView) {
    return `${singleSide === 'right' ? rightPct : leftPct}%`
  }
  if (dualSyncZoom || leftPct === rightPct) {
    return `${leftPct}%`
  }
  return `${leftPct}/${rightPct}%`
}
