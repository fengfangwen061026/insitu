import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, type CSSProperties, type Ref } from 'vue'
import { computeIndicatorMetrics } from '@renderer/core/motion'
import { fontRevision } from '@renderer/stores/preferences'

export interface UseSlidingIndicatorOptions {
  /** 容器元素 ref（需为 position: relative） */
  containerRef: Ref<HTMLElement | null>
  /** 查找当前激活项的 CSS 选择器 */
  activeSelector: string
  /** 指示器形态：横向胶囊底板（pill）或侧边栏垂直线形滑轨（rail） */
  mode?: 'pill' | 'rail'
  /** 触发重新测量的响应式依赖 */
  deps: () => unknown[]
  /** 垂直滑轨相对条目高度的占比（0-1），默认 0.54 */
  railRatio?: number
}

export function useSlidingIndicator(options: UseSlidingIndicatorOptions) {
  const mode = options.mode ?? 'pill'
  const railRatio = options.railRatio ?? 0.54

  const state = reactive({
    visible: false,
    x: 0,
    y: 0,
    width: 0,
    height: 0
  })

  const ready = ref(false)
  const animate = ref(false)

  let resizeObserver: ResizeObserver | null = null
  let rafId = 0

  function measure(allowAnimate: boolean): void {
    const container = options.containerRef.value
    if (!container) {
      state.visible = false
      return
    }
    const target = container.querySelector<HTMLElement>(options.activeSelector)
    if (!target) {
      state.visible = false
      return
    }

    let targetLeft = target.offsetLeft
    let targetTop = target.offsetTop
    let offsetParent = target.offsetParent as HTMLElement | null
    while (offsetParent && offsetParent !== container) {
      targetLeft += offsetParent.offsetLeft
      targetTop += offsetParent.offsetTop
      offsetParent = offsetParent.offsetParent as HTMLElement | null
    }

    const next = computeIndicatorMetrics(
      {
        left: targetLeft,
        top: targetTop,
        width: target.offsetWidth,
        height: target.offsetHeight
      },
      {
        left: 0,
        top: 0,
        width: container.clientWidth,
        height: container.clientHeight
      }
    )

    const wasHidden = !state.visible
    if (!allowAnimate || !ready.value || wasHidden) {
      animate.value = false
    }

    state.visible = next.visible
    state.x = next.x
    state.y = next.y
    state.width = next.width
    state.height = next.height

    if (!ready.value || wasHidden) {
      ready.value = true
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        animate.value = true
        rafId = 0
      })
    } else if (allowAnimate) {
      animate.value = true
    }
  }

  function scheduleMeasure(allowAnimate = true): void {
    void nextTick(() => {
      measure(allowAnimate)
    })
  }

  watch(
    () => [...options.deps(), fontRevision.value],
    () => scheduleMeasure(true)
  )

  watch(options.containerRef, (el) => {
    resizeObserver?.disconnect()
    resizeObserver = null
    if (!el) return
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => measure(false))
      resizeObserver.observe(el)
    }
    scheduleMeasure(false)
  })

  onMounted(() => {
    scheduleMeasure(false)
  })

  onBeforeUnmount(() => {
    if (rafId) cancelAnimationFrame(rafId)
    resizeObserver?.disconnect()
  })

  const indicatorStyle = computed<CSSProperties>(() => {
    if (mode === 'rail') {
      const railH = Math.max(16, Math.round(state.height * railRatio))
      const railY = Math.round((state.y + (state.height - railH) / 2) * 100) / 100
      return {
        transform: `translate3d(0, ${railY}px, 0)`,
        height: `${railH}px`,
        opacity: state.visible ? '1' : '0'
      }
    }

    return {
      transform: `translate3d(${state.x}px, ${state.y}px, 0)`,
      width: `${state.width}px`,
      height: `${state.height}px`,
      opacity: state.visible ? '1' : '0'
    }
  })

  const indicatorVisible = computed(() => state.visible)
  const indicatorAnimated = computed(() => animate.value)

  return {
    indicatorStyle,
    indicatorVisible,
    indicatorAnimated,
    remeasure: () => scheduleMeasure(false)
  }
}
