import { onBeforeUnmount, ref } from 'vue'

interface UsePanelResizeOptions {
  enabled: () => boolean
  getWidth: () => number
  setWidth: (width: number) => void
  minWidth?: number
  maxWidth?: number
}

/** 侧边栏左边缘拖拽调宽交互 */
export function usePanelResize(options: UsePanelResizeOptions) {
  const minWidth = options.minWidth ?? 300
  const maxWidth = options.maxWidth ?? 560

  const isResizing = ref(false)
  let startX = 0
  let startWidth = 360

  function onResizeMove(e: MouseEvent): void {
    if (!isResizing.value) return
    const delta = startX - e.clientX
    options.setWidth(Math.max(minWidth, Math.min(maxWidth, startWidth + delta)))
  }

  function onResizeEnd(): void {
    if (!isResizing.value) return
    isResizing.value = false
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    window.removeEventListener('mousemove', onResizeMove)
    window.removeEventListener('mouseup', onResizeEnd)
  }

  function onResizeStart(e: MouseEvent): void {
    if (!options.enabled()) return
    isResizing.value = true
    startX = e.clientX
    startWidth = options.getWidth()
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', onResizeMove)
    window.addEventListener('mouseup', onResizeEnd)
  }

  onBeforeUnmount(() => {
    onResizeEnd()
  })

  return {
    isResizing,
    onResizeStart
  }
}
