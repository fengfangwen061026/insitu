/**
 * 阅读器放大缩小核心纯逻辑（无 DOM 依赖，可单测）
 *
 * 覆盖 PDF 单栏 / PDF 双栏与纯文本双栏的缩放边界、步进、滚轮/捏合手势、
 * 双栏同步或独立缩放状态变换与展示文案格式化。
 */

import type { WindowZoomAction } from '@shared/platform'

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

/** 将不同滚轮单位（像素 / 行 / 页）统一换算为像素位移（兼容 Windows 行滚动鼠标驱动） */
export function normalizeWheelDeltaY(deltaY: number, deltaMode = 0): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 0
  if (deltaMode === 1) return deltaY * 40
  if (deltaMode === 2) return deltaY * 120
  return deltaY
}

/** 处理触控板连续捏合缩放（支持单帧内多次小位移累积后一次性应用） */
export function applyContinuousWheelZoom(current: number, deltaY: number): number {
  const cur = clampReaderZoom(current)
  if (!Number.isFinite(deltaY) || deltaY === 0) return cur
  const clampedDelta = Math.max(-160, Math.min(160, deltaY))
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

export interface WindowZoomBridge {
  getZoomLevel: () => number
  setZoomLevel: (level: number) => void
  applyWindowZoom: (action: WindowZoomAction) => void
}

/**
 * 阅读器视图与窗口级缩放（webFrame.setZoomLevel）隔离器：
 * - 进入阅读器时暂存非阅读页的窗口缩放并归零，防止非整倍缩放污染 DPR 导致 PDF/正文发糊；
 * - 离开阅读器时恢复此前在非阅读页设置的窗口缩放；
 * - 在阅读器内收到缩放命令时先确保窗口缩放归零，再交给阅读器原生缩放处理。
 */
export function createReaderWindowZoomGuard(bridge: WindowZoomBridge) {
  let inReader = false
  let savedShellZoomLevel = 0

  function syncView(isReaderView: boolean): void {
    if (isReaderView) {
      const cur = bridge.getZoomLevel()
      if (!inReader) {
        savedShellZoomLevel = Number.isFinite(cur) ? cur : 0
        inReader = true
      }
      if (cur !== 0) {
        bridge.setZoomLevel(0)
      }
      return
    }
    if (inReader) {
      inReader = false
      if (bridge.getZoomLevel() !== savedShellZoomLevel) {
        bridge.setZoomLevel(savedShellZoomLevel)
      }
    }
  }

  function handleZoomCommand(
    isReaderView: boolean,
    action: WindowZoomAction,
    dispatchReaderZoom: (action: WindowZoomAction) => boolean
  ): void {
    if (isReaderView) {
      if (bridge.getZoomLevel() !== 0) {
        bridge.setZoomLevel(0)
      }
      dispatchReaderZoom(action)
      return
    }
    bridge.applyWindowZoom(action)
    const next = bridge.getZoomLevel()
    savedShellZoomLevel = Number.isFinite(next) ? next : 0
  }

  return {
    syncView,
    handleZoomCommand
  }
}
