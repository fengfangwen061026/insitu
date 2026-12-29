// 动效系统纯逻辑工具：视图切换方向判定、滑块指示器几何计算

export type AppViewId = 'shelf' | 'reader' | 'vocab' | 'settings'

export const APP_VIEW_ORDER: readonly AppViewId[] = ['shelf', 'reader', 'vocab', 'settings']

export interface RectLike {
  left: number
  top: number
  width: number
  height: number
}

export interface SlidingIndicatorMetrics {
  visible: boolean
  x: number
  y: number
  width: number
  height: number
}

/**
 * 判定主视图切换动画方向：
 * - 从左往右切换标签页（如 书架 → 阅读器 → 单词本 → 设置）使用向左侧滑入
 * - 从右往左切换使用向右侧滑入
 * - 相同视图（例如阅读器内切换文档）使用轻柔淡入淡出
 */
export function resolveViewTransitionName(
  from: AppViewId | null | undefined,
  to: AppViewId | null | undefined
): 'view-slide-left' | 'view-slide-right' | 'view-fade' {
  if (!from || !to || from === to) return 'view-fade'
  const fromIdx = APP_VIEW_ORDER.indexOf(from)
  const toIdx = APP_VIEW_ORDER.indexOf(to)
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return 'view-fade'
  return toIdx > fromIdx ? 'view-slide-left' : 'view-slide-right'
}

/**
 * 判定设置子页面纵向切换方向（依据侧边栏顺序）
 */
export function resolveOrderedSlideDirection<T extends string>(
  from: T | null | undefined,
  to: T | null | undefined,
  orderedIds: readonly T[]
): 'forward' | 'backward' | 'none' {
  if (!from || !to || from === to) return 'none'
  const fromIdx = orderedIds.indexOf(from)
  const toIdx = orderedIds.indexOf(to)
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return 'none'
  return toIdx > fromIdx ? 'forward' : 'backward'
}

/**
 * 依据目标元素与容器矩形计算物理滑块指示器的坐标与尺寸
 */
export function computeIndicatorMetrics(
  target: RectLike | null | undefined,
  container: RectLike | null | undefined,
  scrollOffset: { left?: number; top?: number } = {}
): SlidingIndicatorMetrics {
  if (!target || !container || target.width <= 0 || target.height <= 0) {
    return { visible: false, x: 0, y: 0, width: 0, height: 0 }
  }
  const scrollLeft = scrollOffset.left ?? 0
  const scrollTop = scrollOffset.top ?? 0
  return {
    visible: true,
    x: Math.round((target.left - container.left + scrollLeft) * 100) / 100,
    y: Math.round((target.top - container.top + scrollTop) * 100) / 100,
    width: Math.round(target.width * 100) / 100,
    height: Math.round(target.height * 100) / 100
  }
}
