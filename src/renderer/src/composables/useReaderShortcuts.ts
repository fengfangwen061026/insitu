import { ANNOTATION_COLORS, type AnnotationColor } from '@shared/annotations'
import { isPrimaryModifierEvent, type PlatformOS } from '@shared/platform'

export interface ReaderShortcutHandlersOptions {
  os: PlatformOS
  isNoteMode: () => boolean
  setPenColor: (color: AnnotationColor) => void
  canUndoAnnotation: () => boolean
  undoAnnotation: () => void | Promise<unknown>
  isFindOpen: () => boolean
  openFind: () => void
  closeFind: () => void
  canOpenTocJump: () => boolean
  openTocJump: () => void
  zoomIn: () => void
  zoomOut: () => void
  resetZoom: () => void
  isSelectionBarOpen: () => boolean
  closeSelectionBar: () => void
  isWordPopOpen: () => boolean
  closeWordPop: () => void
  dismissToolbarOnEscape: () => boolean
  handleToolbarOutsideMouseDown: (target: HTMLElement | null) => void
  isAnnotationPopoverOpen: () => boolean
  flushAndCloseAnnotationPopover: () => void
  isExportModalOpen: () => boolean
  closeExportModal: () => void
  isGlossaryModalOpen: () => boolean
  closeGlossaryModal: () => void
  isAnnotationsDrawerOpen: () => boolean
  closeAnnotationsDrawer: () => void
  isTocOpen: () => boolean
  closeToc: () => void
  exitNoteMode: () => void
  isAskFloatOpen: () => boolean
  closeAskFloat: () => void
}

/** 判断事件目标是否处于可编辑输入控件内（笔记模式空捕获框不阻塞阅读器快捷键） */
export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { dataset?: DOMStringMap; closest?: (selector: string) => Element | null }
  if (typeof el.closest !== 'function') return false
  if (el.dataset?.noteCapture === 'armed') return false
  return Boolean(el.closest('input, textarea, select, [contenteditable="true"]'))
}

/**
 * 构建阅读器全局键盘快捷键与点击外部收起处理器：
 * 涵盖笔记切色（Alt+1~4）、撤销（⌘/Ctrl+Z）、检索（⌘/Ctrl+F）、导航跳转（⌘/Ctrl+G）、缩放与 Esc 逐级收起链。
 */
export function createReaderShortcutHandlers(opts: ReaderShortcutHandlersOptions) {
  function onGlobalKeyDown(e: KeyboardEvent): void {
    const editable = isEditableShortcutTarget(e.target)

    // 笔记模式下 Alt+1~4 秒切荧光笔颜色（按 e.code 匹配，避免 macOS Option+1~4 输出符号导致失效）
    if (opts.isNoteMode() && !e.isComposing && e.altKey && !e.ctrlKey && !e.metaKey && !editable) {
      const idx = ['Digit1', 'Digit2', 'Digit3', 'Digit4'].indexOf(e.code)
      const color = idx >= 0 ? ANNOTATION_COLORS[idx] : undefined
      if (color) {
        e.preventDefault()
        opts.setPenColor(color)
        return
      }
    }

    // ⌘/Ctrl+Z 在非编辑态撤销最近一次标注/删除
    if (
      !e.isComposing &&
      !e.altKey &&
      !e.shiftKey &&
      !editable &&
      isPrimaryModifierEvent(e, opts.os) &&
      e.key.toLowerCase() === 'z' &&
      opts.canUndoAnnotation()
    ) {
      e.preventDefault()
      void opts.undoAnnotation()
      return
    }

    if (
      !e.isComposing &&
      !editable &&
      !e.altKey &&
      !e.defaultPrevented &&
      isPrimaryModifierEvent(e, opts.os) &&
      e.key.toLowerCase() === 'f'
    ) {
      e.preventDefault()
      opts.openFind()
      return
    }

    if (
      !e.isComposing &&
      !editable &&
      !e.altKey &&
      !e.shiftKey &&
      !e.defaultPrevented &&
      isPrimaryModifierEvent(e, opts.os) &&
      e.key.toLowerCase() === 'g' &&
      opts.canOpenTocJump() &&
      !opts.isFindOpen()
    ) {
      e.preventDefault()
      opts.openTocJump()
      return
    }

    if (e.key === 'Escape' && opts.isFindOpen()) {
      opts.closeFind()
      return
    }

    if (!e.isComposing && !e.altKey && !e.defaultPrevented && !editable && isPrimaryModifierEvent(e, opts.os)) {
      if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') {
        e.preventDefault()
        opts.zoomIn()
        return
      }
      if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') {
        e.preventDefault()
        opts.zoomOut()
        return
      }
      if (e.key === '0' || e.code === 'Numpad0') {
        e.preventDefault()
        opts.resetZoom()
        return
      }
    }

    if (e.key === 'Escape' && !e.isComposing) {
      if (opts.isSelectionBarOpen()) {
        opts.closeSelectionBar()
        return
      }
      if (opts.isWordPopOpen()) {
        opts.closeWordPop()
        return
      }
      if (opts.dismissToolbarOnEscape()) {
        return
      }
      if (opts.isAnnotationPopoverOpen()) {
        opts.flushAndCloseAnnotationPopover()
        return
      }
      if (opts.isExportModalOpen()) {
        opts.closeExportModal()
        return
      }
      if (opts.isGlossaryModalOpen()) {
        opts.closeGlossaryModal()
        return
      }
      if (opts.isAnnotationsDrawerOpen()) {
        opts.closeAnnotationsDrawer()
        return
      }
      if (opts.isTocOpen()) {
        opts.closeToc()
        return
      }
      if (opts.isNoteMode()) {
        opts.exitNoteMode()
        return
      }
      if (opts.isAskFloatOpen()) {
        opts.closeAskFloat()
      }
    }
  }

  function onGlobalMouseDown(e: MouseEvent): void {
    const target = e.target as HTMLElement | null
    if (opts.isSelectionBarOpen() && !target?.closest('.selection-bar')) {
      opts.closeSelectionBar()
    }
    if (
      opts.isAnnotationPopoverOpen() &&
      !target?.closest('.annotation-popover') &&
      !target?.closest('.reader-hl') &&
      !target?.closest('.note-mode-bar')
    ) {
      opts.flushAndCloseAnnotationPopover()
    }
    if (opts.isWordPopOpen() && !target?.closest('.word-pop') && !target?.closest('.pdf-word-token')) {
      opts.closeWordPop()
    }
    opts.handleToolbarOutsideMouseDown(target)
  }

  return {
    onGlobalKeyDown,
    onGlobalMouseDown
  }
}
