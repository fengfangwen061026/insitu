import { computed, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
import type { WindowZoomAction } from '@shared/platform'
import {
  applyContinuousWheelZoom,
  applyPaneZoomChange,
  DEFAULT_READER_ZOOM,
  formatDualZoomLabel,
  MAX_READER_ZOOM,
  MIN_READER_ZOOM,
  normalizeWheelDeltaY,
  resolveZoomTargetForView,
  stepPaneZoom,
  stepReaderZoom,
  syncReaderZoomState,
  type ReaderZoomState,
  type ZoomPaneSide,
  type ZoomTarget
} from '@renderer/core/readerZoom'
import { prefs } from '@renderer/stores/preferences'

const zoomByDocId = new Map<string, ReaderZoomState>()
let activeCommandHandler: ((action: WindowZoomAction) => void) | null = null

/** 将窗口菜单/快捷键触发的缩放命令分发给当前活跃的阅读器实例；若当前不在阅读器视图则返回 false */
export function dispatchReaderZoomCommand(action: WindowZoomAction): boolean {
  if (!activeCommandHandler) return false
  activeCommandHandler(action)
  return true
}

interface UseReaderZoomOptions {
  getDocId: () => string | null
  isPdf: ComputedRef<boolean>
  viewMode: Ref<'dual' | 'inplace' | 'orig'>
}

/**
 * 阅读器双栏/单栏缩放状态管理：
 * - 按文档 ID 在会话内记住缩放倍率（切去设置页再返回不丢失）；
 * - 响应 prefs.dualSyncZoom（开启时自动双栏同步，关闭时左右栏独立缩放）；
 * - 对接应用菜单与键盘快捷键命令。
 */
export function useReaderZoom(options: UseReaderZoomOptions) {
  const leftZoom = ref(DEFAULT_READER_ZOOM)
  const rightZoom = ref(DEFAULT_READER_ZOOM)
  const activeSide = ref<ZoomPaneSide>('left')

  const isDualView = computed(() => !options.isPdf.value || options.viewMode.value === 'dual')
  const singleSide = computed<ZoomPaneSide>(() =>
    options.isPdf.value && options.viewMode.value === 'inplace' ? 'right' : 'left'
  )

  const currentTarget = computed<ZoomTarget>(() =>
    resolveZoomTargetForView(options.isPdf.value, options.viewMode.value, activeSide.value, prefs.dualSyncZoom)
  )

  const toolbarZoomLabel = computed(() =>
    formatDualZoomLabel(
      leftZoom.value,
      rightZoom.value,
      isDualView.value,
      prefs.dualSyncZoom,
      singleSide.value
    )
  )

  const activeZoom = computed(() => (currentTarget.value === 'right' ? rightZoom.value : leftZoom.value))
  const canZoomIn = computed(() => activeZoom.value < MAX_READER_ZOOM)
  const canZoomOut = computed(() => activeZoom.value > MIN_READER_ZOOM)

  function persistCurrent(): void {
    const id = options.getDocId()
    if (!id) return
    zoomByDocId.set(id, { left: leftZoom.value, right: rightZoom.value })
  }

  let wheelZoomRafId: number | null = null
  let pendingWheelSide: ZoomPaneSide = 'left'
  let pendingDiscreteSteps = 0
  let pendingContinuousDelta = 0

  function cancelPendingWheelZoom(): void {
    if (wheelZoomRafId !== null) {
      cancelAnimationFrame(wheelZoomRafId)
      wheelZoomRafId = null
    }
    pendingDiscreteSteps = 0
    pendingContinuousDelta = 0
  }

  function applyState(next: ReaderZoomState): void {
    leftZoom.value = next.left
    rightZoom.value = next.right
    persistCurrent()
  }

  function flushPendingWheelZoom(): void {
    wheelZoomRafId = null
    const side = pendingWheelSide
    const steps = pendingDiscreteSteps
    const continuous = pendingContinuousDelta
    pendingDiscreteSteps = 0
    pendingContinuousDelta = 0
    if (steps === 0 && continuous === 0) return

    activeSide.value = side
    let next = side === 'right' ? rightZoom.value : leftZoom.value
    if (steps !== 0) {
      const dir: 1 | -1 = steps > 0 ? 1 : -1
      const count = Math.min(4, Math.abs(steps))
      for (let i = 0; i < count; i++) {
        next = stepReaderZoom(next, dir)
      }
    }
    if (continuous !== 0) {
      next = applyContinuousWheelZoom(next, continuous)
    }
    applyState(
      applyPaneZoomChange(
        { left: leftZoom.value, right: rightZoom.value },
        side,
        next,
        prefs.dualSyncZoom
      )
    )
  }

  function hydrateForDoc(id: string | null): void {
    const saved = id ? zoomByDocId.get(id) : undefined
    let next: ReaderZoomState = saved
      ? { left: saved.left, right: saved.right }
      : { left: DEFAULT_READER_ZOOM, right: DEFAULT_READER_ZOOM }
    if (prefs.dualSyncZoom && next.left !== next.right) {
      next = syncReaderZoomState(next, activeSide.value)
    }
    leftZoom.value = next.left
    rightZoom.value = next.right
    if (id && saved) {
      zoomByDocId.set(id, next)
    }
  }

  watch(options.getDocId, (id) => {
    hydrateForDoc(id)
  }, { immediate: true })

  watch(
    () => prefs.dualSyncZoom,
    (syncEnabled) => {
      if (syncEnabled && leftZoom.value !== rightZoom.value) {
        const refSide = isDualView.value ? activeSide.value : singleSide.value
        applyState(syncReaderZoomState({ left: leftZoom.value, right: rightZoom.value }, refSide))
      }
    }
  )

  function setActiveSide(side: ZoomPaneSide): void {
    activeSide.value = side
  }

  function setZoom(target: ZoomTarget, zoom: number): void {
    cancelPendingWheelZoom()
    if (target === 'left' || target === 'right') {
      activeSide.value = target
    }
    applyState(
      applyPaneZoomChange(
        { left: leftZoom.value, right: rightZoom.value },
        target,
        zoom,
        prefs.dualSyncZoom
      )
    )
  }

  function zoomIn(target?: ZoomTarget): void {
    cancelPendingWheelZoom()
    const resolved = target ?? currentTarget.value
    if (resolved === 'left' || resolved === 'right') {
      activeSide.value = resolved
    }
    applyState(
      stepPaneZoom(
        { left: leftZoom.value, right: rightZoom.value },
        resolved,
        1,
        prefs.dualSyncZoom
      )
    )
  }

  function zoomOut(target?: ZoomTarget): void {
    cancelPendingWheelZoom()
    const resolved = target ?? currentTarget.value
    if (resolved === 'left' || resolved === 'right') {
      activeSide.value = resolved
    }
    applyState(
      stepPaneZoom(
        { left: leftZoom.value, right: rightZoom.value },
        resolved,
        -1,
        prefs.dualSyncZoom
      )
    )
  }

  function resetZoom(target?: ZoomTarget): void {
    const resolved = target ?? currentTarget.value
    setZoom(resolved, DEFAULT_READER_ZOOM)
  }

  function resetAllZoom(): void {
    cancelPendingWheelZoom()
    applyState({ left: DEFAULT_READER_ZOOM, right: DEFAULT_READER_ZOOM })
  }

  function handleWheelZoom(side: ZoomPaneSide, deltaY: number, deltaMode = 0): void {
    const normalized = normalizeWheelDeltaY(deltaY, deltaMode)
    if (normalized === 0) return
    if (wheelZoomRafId !== null && pendingWheelSide !== side) {
      cancelAnimationFrame(wheelZoomRafId)
      flushPendingWheelZoom()
    }
    pendingWheelSide = side
    if (Math.abs(normalized) >= 40) {
      pendingDiscreteSteps += normalized < 0 ? 1 : -1
    } else {
      pendingContinuousDelta += normalized
    }
    if (wheelZoomRafId === null) {
      wheelZoomRafId = requestAnimationFrame(flushPendingWheelZoom)
    }
  }

  const commandHandler = (action: WindowZoomAction): void => {
    if (action === 'in') zoomIn()
    else if (action === 'out') zoomOut()
    else resetZoom()
  }

  onMounted(() => {
    activeCommandHandler = commandHandler
  })

  onBeforeUnmount(() => {
    cancelPendingWheelZoom()
    if (activeCommandHandler === commandHandler) {
      activeCommandHandler = null
    }
  })

  return {
    leftZoom,
    rightZoom,
    activeSide,
    isDualView,
    singleSide,
    toolbarZoomLabel,
    canZoomIn,
    canZoomOut,
    setActiveSide,
    setZoom,
    zoomIn,
    zoomOut,
    resetZoom,
    resetAllZoom,
    handleWheelZoom
  }
}
