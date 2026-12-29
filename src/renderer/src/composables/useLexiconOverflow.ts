import { nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import type { WordItem } from '@shared/types'

interface LexiconRowHandle {
  hasOverflow: () => boolean
}

/**
 * 词表行溢出检测与展开/收起状态管理：
 * 使用单个 ResizeObserver 监听词表容器尺寸，避免每行各自创建观察器。
 */
export function useLexiconOverflow(
  listRef: Ref<HTMLElement | null>,
  getWords: () => WordItem[]
) {
  const expandedIds = ref<Set<string>>(new Set())
  const overflowIds = ref<Set<string>>(new Set())
  const rowHandles = new Map<string, LexiconRowHandle>()

  let resizeObserver: ResizeObserver | null = null
  let measureRafId = 0

  function setRowHandle(id: string, handle: unknown): void {
    if (handle && typeof (handle as LexiconRowHandle).hasOverflow === 'function') {
      rowHandles.set(id, handle as LexiconRowHandle)
    } else {
      rowHandles.delete(id)
    }
  }

  function isExpanded(id: string): boolean {
    return expandedIds.value.has(id)
  }

  function shouldShowToggle(id: string): boolean {
    return expandedIds.value.has(id) || overflowIds.value.has(id)
  }

  function measureOverflow(): void {
    const next = new Set<string>()
    for (const word of getWords()) {
      if (expandedIds.value.has(word.id)) {
        if (overflowIds.value.has(word.id)) next.add(word.id)
        continue
      }
      if (rowHandles.get(word.id)?.hasOverflow()) {
        next.add(word.id)
      }
    }
    overflowIds.value = next
  }

  function scheduleMeasure(): void {
    if (measureRafId) cancelAnimationFrame(measureRafId)
    void nextTick(() => {
      measureRafId = requestAnimationFrame(() => {
        measureRafId = 0
        measureOverflow()
      })
    })
  }

  function toggleExpand(id: string): void {
    const next = new Set(expandedIds.value)
    const collapsing = next.has(id)
    if (collapsing) next.delete(id)
    else next.add(id)
    expandedIds.value = next
    if (collapsing) {
      scheduleMeasure()
    }
  }

  watch(
    () => getWords().map((w) => `${w.id}\u0000${w.def}\u0000${w.eg}`).join('\n'),
    () => {
      const validIds = new Set(getWords().map((w) => w.id))
      let expandedChanged = false
      const nextExpanded = new Set<string>()
      for (const id of expandedIds.value) {
        if (validIds.has(id)) nextExpanded.add(id)
        else expandedChanged = true
      }
      if (expandedChanged) expandedIds.value = nextExpanded
      scheduleMeasure()
    },
    { immediate: true }
  )

  watch(listRef, (el, prev) => {
    if (prev && resizeObserver) resizeObserver.unobserve(prev)
    if (el && resizeObserver) {
      resizeObserver.observe(el)
      scheduleMeasure()
    }
  })

  onMounted(() => {
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        scheduleMeasure()
      })
      if (listRef.value) resizeObserver.observe(listRef.value)
    }
    scheduleMeasure()
  })

  onBeforeUnmount(() => {
    if (measureRafId) cancelAnimationFrame(measureRafId)
    resizeObserver?.disconnect()
    resizeObserver = null
    rowHandles.clear()
  })

  return {
    setRowHandle,
    isExpanded,
    shouldShowToggle,
    toggleExpand
  }
}
