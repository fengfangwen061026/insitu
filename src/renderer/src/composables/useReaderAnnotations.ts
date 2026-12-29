import { computed, reactive, ref, watch, type Ref } from 'vue'
import {
  ANNOTATION_COLOR_META,
  type AnnotationAnchor,
  type AnnotationColor,
  type AnnotationSide,
  type AnnotationSource,
  type AnnotationUpdatePatch,
  type AnnotationUpsertInput,
  type ReaderAnnotation
} from '@shared/annotations'
import type { SelectionAskContextInput } from '@shared/ipc'
import type { DocData, ParaPair } from '@shared/types'
import type { PopoverMode } from '@renderer/components/reader/ReaderAnnotationPopover.vue'
import type { CapturedReaderSelection } from '@renderer/composables/useReaderSelectionAsk'
import { findDuplicateAnnotation, resolvePairedQuote } from '@renderer/core/annotationHighlight'
import {
  copyAnnotationsMarkdown,
  fetchDocAnnotations,
  persistDeleteAnnotation,
  persistUpdateAnnotation,
  persistUpsertAnnotation,
  resolveAnnotationParaIdx
} from '@renderer/core/annotations'
import {
  createSampleDemoAnnotations,
  deleteSampleAnnotation,
  isSampleDocId,
  updateSampleAnnotation,
  upsertSampleAnnotation
} from '@renderer/core/sampleReaderSandbox'
import { store } from '@renderer/stores/app'
import { prefs } from '@renderer/stores/preferences'
import { toast } from '@renderer/utils/toast'

interface RectBox {
  left: number
  top: number
  right: number
  bottom: number
}

type UndoEntry =
  | { type: 'created'; docId: string; id: string }
  | { type: 'deleted'; snapshot: ReaderAnnotation }

interface UseReaderAnnotationsOptions {
  doc: Ref<DocData | null>
  pairs: Ref<ParaPair[]>
  activeIdx: Ref<number>
  onOpenDrawer?: () => void
  onFlushPopover?: () => void
}

/**
 * 阅读器精读标注与「笔记模式」状态机：
 * 负责主进程落盘同步、选色自动高亮、折叠态零吞字打字批注、撤销栈与 AI 回答沉淀。
 */
export function useReaderAnnotations(opts: UseReaderAnnotationsOptions) {
  const annotations = ref<ReaderAnnotation[]>([])
  const noteMode = ref(false)
  const activePenColor = ref<AnnotationColor | null>(prefs.notePenColor)
  const annotationsOpen = ref(false)
  const flashAnnotationId = ref('')
  const undoStack = ref<UndoEntry[]>([])

  let flashTimer: ReturnType<typeof setTimeout> | null = null
  let suppressPdfPairClickUntil = 0
  let loadSeq = 0

  const popover = reactive<{
    open: boolean
    mode: PopoverMode
    annotationId: string
    anchorRect: RectBox | null
  }>({
    open: false,
    mode: 'view',
    annotationId: '',
    anchorRect: null
  })

  const activePopoverAnnotation = computed<ReaderAnnotation | null>(() =>
    popover.annotationId
      ? (annotations.value.find((item) => item.id === popover.annotationId) ?? null)
      : null
  )

  const isArmedForTyping = computed(
    () => noteMode.value && popover.open && popover.mode === 'capture' && Boolean(activePopoverAnnotation.value)
  )

  const canUndo = computed(() => undoStack.value.length > 0)

  function syncDocMetaCount(docId: string, count: number): void {
    if (isSampleDocId(docId)) return
    const meta = store.docs.find((d) => d.id === docId)
    if (meta) meta.annotationCount = count
    if (opts.doc.value?.id === docId) opts.doc.value.annotationCount = count
  }

  function applyList(docId: string, list: ReaderAnnotation[]): void {
    if (opts.doc.value?.id !== docId) return
    annotations.value = list
    syncDocMetaCount(docId, list.length)
  }

  function triggerFlash(id: string): void {
    flashAnnotationId.value = id
    if (flashTimer) clearTimeout(flashTimer)
    flashTimer = setTimeout(() => {
      if (flashAnnotationId.value === id) flashAnnotationId.value = ''
      flashTimer = null
    }, 1250)
  }

  function pushUndo(entry: UndoEntry): void {
    undoStack.value = [...undoStack.value.slice(-19), entry]
  }

  function closePopover(): void {
    popover.open = false
    popover.annotationId = ''
    popover.anchorRect = null
  }

  function clearBrowserSelection(): void {
    suppressPdfPairClickUntil = Date.now() + 200
    try {
      window.getSelection()?.removeAllRanges()
    } catch {
      // ignore
    }
  }

  function shouldSuppressPdfPairClick(): boolean {
    return Date.now() < suppressPdfPairClickUntil
  }

  function isNoteAutoHighlightActive(): boolean {
    return noteMode.value && activePenColor.value !== null
  }

  function setPenColor(color: AnnotationColor | null): void {
    activePenColor.value = color
    if (color) {
      prefs.notePenColor = color
    }
  }

  function toggleNoteMode(): void {
    if (noteMode.value) {
      exitNoteMode()
      return
    }
    noteMode.value = true
    if (!activePenColor.value) {
      activePenColor.value = prefs.notePenColor
    }
  }

  function exitNoteMode(): void {
    opts.onFlushPopover?.()
    closePopover()
    noteMode.value = false
  }

  async function createOrActivateHighlight(args: {
    context: Omit<SelectionAskContextInput, 'docId'>
    anchor?: AnnotationAnchor
    rect?: RectBox | null
    color: AnnotationColor
    note?: string
    source?: AnnotationSource
    popoverMode: PopoverMode | 'none'
  }): Promise<ReaderAnnotation | null> {
    const docId = opts.doc.value?.id
    if (!docId) return null
    const paraIdx = resolveAnnotationParaIdx(
      opts.pairs.value,
      args.context.paraIdx ?? (args.context.pageNumber ? -1 : opts.activeIdx.value),
      args.context.pageNumber
    )
    if (paraIdx < 0) return null
    const side: AnnotationSide = args.context.sourceSide === 'zh' ? 'zh' : 'en'

    // 同一位置避免重复叠层：若已存在同选区标注则更新颜色/追加笔记并激活
    const duplicate = findDuplicateAnnotation(annotations.value, {
      paraIdx,
      pageNumber: args.context.pageNumber,
      side,
      quote: args.context.selectedText,
      anchor: args.anchor
    })

    let target: ReaderAnnotation | null = null
    const sampleMode = isSampleDocId(docId)
    if (duplicate) {
      const nextNote = args.note?.trim()
        ? (duplicate.note.trim() ? `${duplicate.note.trim()}\n\n${args.note.trim()}` : args.note.trim())
        : duplicate.note
      const patch: AnnotationUpdatePatch = {
        color: args.color,
        ...(nextNote !== duplicate.note ? { note: nextNote } : {}),
        ...(args.anchor && !duplicate.anchor ? { anchor: args.anchor } : {})
      }
      const list = sampleMode
        ? updateSampleAnnotation(annotations.value, duplicate.id, patch)
        : await persistUpdateAnnotation(docId, duplicate.id, patch)
      applyList(docId, list)
      target = list.find((item) => item.id === duplicate.id) ?? null
    } else {
      const pairedQuote = resolvePairedQuote(opts.pairs.value, paraIdx, side, args.context.selectedText)
      const upsertInput: AnnotationUpsertInput = {
        docId,
        kind: 'highlight',
        source: args.source ?? 'manual',
        color: args.color,
        quote: args.context.selectedText,
        ...(pairedQuote ? { pairedQuote } : {}),
        note: args.note ?? '',
        paraIdx,
        pageNumber: args.context.pageNumber,
        side,
        ...(args.anchor ? { anchor: args.anchor } : {})
      }
      const { list, item } = sampleMode
        ? upsertSampleAnnotation(annotations.value, upsertInput)
        : await persistUpsertAnnotation(upsertInput)
      applyList(docId, list)
      target = item
      if (target) {
        pushUndo({ type: 'created', docId, id: target.id })
      }
    }

    if (!target) return null
    clearBrowserSelection()
    triggerFlash(target.id)

    if (args.popoverMode !== 'none') {
      popover.annotationId = target.id
      popover.anchorRect = args.rect ?? null
      popover.mode = args.popoverMode
      popover.open = true
    }
    return target
  }

  /** 笔记模式下划选文本松手：直接以当前色标注，并进入折叠捕获态等待直接打字 */
  async function handleNoteModeAutoSelection(captured: CapturedReaderSelection): Promise<void> {
    if (!noteMode.value || !activePenColor.value) return
    opts.onFlushPopover?.()
    const item = await createOrActivateHighlight({
      context: captured.context,
      anchor: captured.anchor,
      rect: captured.rect,
      color: activePenColor.value,
      popoverMode: 'capture'
    })
    if (item) {
      const meta = ANNOTATION_COLOR_META[item.color]
      toast(`已标为${meta.label}（${meta.shortLabel}），直接打字可写笔记`)
    }
  }

  async function addSelectionAnnotation(args: {
    context: Omit<SelectionAskContextInput, 'docId'> | null
    anchor?: AnnotationAnchor
    rect?: RectBox | null
    color?: AnnotationColor
    withNote: boolean
  }): Promise<ReaderAnnotation | null> {
    if (!args.context) return null
    opts.onFlushPopover?.()
    const color = args.color ?? activePenColor.value ?? prefs.notePenColor
    const item = await createOrActivateHighlight({
      context: args.context,
      anchor: args.anchor,
      rect: args.rect,
      color,
      popoverMode: args.withNote ? 'editing' : 'none'
    })
    if (item && !args.withNote) {
      const meta = ANNOTATION_COLOR_META[item.color]
      toast(`已添加${meta.label}高亮`)
    }
    return item
  }

  async function addDocNote(note: string, color?: AnnotationColor, source: AnnotationSource = 'manual'): Promise<ReaderAnnotation | null> {
    const docId = opts.doc.value?.id
    const trimmed = note.trim()
    if (!docId || !trimmed) return null
    const input = {
      docId,
      kind: 'doc-note' as const,
      source,
      color: color ?? activePenColor.value ?? prefs.notePenColor,
      quote: '',
      note: trimmed,
      paraIdx: -1,
      side: 'zh' as const
    }
    const { list, item } = isSampleDocId(docId)
      ? upsertSampleAnnotation(annotations.value, input)
      : await persistUpsertAnnotation(input)
    applyList(docId, list)
    if (item) {
      pushUndo({ type: 'created', docId, id: item.id })
    }
    return item
  }

  /** 将「划词问 AI」的回复沉淀为带原划词锚点的精读笔记 */
  async function saveSelectionAskReply(args: {
    context: Omit<SelectionAskContextInput, 'docId'>
    reply: string
    question?: string
  }): Promise<ReaderAnnotation | null> {
    const docId = opts.doc.value?.id
    if (!docId || !args.reply.trim()) return null
    const noteBody = args.question?.trim()
      ? `**问**：${args.question.trim()}\n\n${args.reply.trim()}`
      : args.reply.trim()
    if (args.context.selectedText.trim()) {
      const item = await createOrActivateHighlight({
        context: args.context,
        color: 'green',
        note: noteBody,
        source: 'selection-ask',
        popoverMode: 'none'
      })
      if (item) toast('已存入精读笔记')
      return item
    }
    const item = await addDocNote(noteBody, 'green', 'selection-ask')
    if (item) toast('已存入全文笔记')
    return item
  }

  async function updateNoteById(id: string, patch: AnnotationUpdatePatch): Promise<void> {
    const docId = opts.doc.value?.id
    if (!docId) return
    const list = isSampleDocId(docId)
      ? updateSampleAnnotation(annotations.value, id, patch)
      : await persistUpdateAnnotation(docId, id, patch)
    applyList(docId, list)
  }

  async function deleteById(id: string): Promise<void> {
    const docId = opts.doc.value?.id
    if (!docId) return
    const snapshot = annotations.value.find((item) => item.id === id)
    const list = isSampleDocId(docId)
      ? deleteSampleAnnotation(annotations.value, id)
      : await persistDeleteAnnotation(docId, id)
    applyList(docId, list)
    if (popover.annotationId === id) closePopover()
    if (snapshot) {
      pushUndo({ type: 'deleted', snapshot })
      toast('已删除标注（按撤销可恢复）')
    }
  }

  async function undoLastAction(): Promise<boolean> {
    const docId = opts.doc.value?.id
    const last = undoStack.value[undoStack.value.length - 1]
    if (!docId || !last) return false
    const sampleMode = isSampleDocId(docId)
    undoStack.value = undoStack.value.slice(0, -1)
    if (last.type === 'created') {
      if (last.docId !== docId) return false
      const list = sampleMode
        ? deleteSampleAnnotation(annotations.value, last.id)
        : await persistDeleteAnnotation(docId, last.id)
      applyList(docId, list)
      if (popover.annotationId === last.id) closePopover()
      toast('已撤销上一次标注')
      return true
    }
    if (last.snapshot.docId !== docId) return false
    const { list } = sampleMode
      ? upsertSampleAnnotation(annotations.value, last.snapshot)
      : await persistUpsertAnnotation(last.snapshot)
    applyList(docId, list)
    triggerFlash(last.snapshot.id)
    toast('已恢复删除的标注')
    return true
  }

  function openPopoverForAnnotation(
    annotation: ReaderAnnotation,
    rect: RectBox | null,
    mode: PopoverMode = 'view'
  ): void {
    opts.onFlushPopover?.()
    popover.annotationId = annotation.id
    popover.anchorRect = rect
    popover.mode = mode
    popover.open = true
  }

  function copyAnnotationBilingual(annotation: ReaderAnnotation): void {
    const parts: string[] = []
    if (annotation.quote) parts.push(`> ${annotation.quote}`)
    if (annotation.pairedQuote) parts.push(`> ${annotation.pairedQuote}`)
    if (annotation.note.trim()) parts.push(annotation.note.trim())
    const text = parts.join('\n\n')
    if (!text) return
    void copyAnnotationsMarkdown(text).then(
      () => toast('已复制摘录与笔记'),
      () => toast('复制失败', { tone: 'error' })
    )
  }

  function openDrawerWithFocus(): void {
    opts.onOpenDrawer?.()
    annotationsOpen.value = true
  }

  function closeDrawer(): void {
    annotationsOpen.value = false
  }

  async function reloadAnnotations(): Promise<void> {
    const id = opts.doc.value?.id
    const seq = ++loadSeq
    opts.onFlushPopover?.()
    closePopover()
    undoStack.value = []
    if (!id) {
      annotations.value = []
      return
    }
    if (isSampleDocId(id)) {
      annotations.value = createSampleDemoAnnotations()
      return
    }
    try {
      const list = await fetchDocAnnotations(id)
      if (seq !== loadSeq) return
      annotations.value = list
      syncDocMetaCount(id, list.length)
    } catch (err) {
      console.error('[annotations] 加载笔记失败:', err)
      if (seq === loadSeq) annotations.value = []
    }
  }

  watch(
    () => opts.doc.value?.id,
    () => {
      void reloadAnnotations()
    },
    { immediate: true }
  )

  function cleanup(): void {
    opts.onFlushPopover?.()
    if (flashTimer) {
      clearTimeout(flashTimer)
      flashTimer = null
    }
  }

  return {
    annotations,
    noteMode,
    activePenColor,
    annotationsOpen,
    flashAnnotationId,
    popover,
    activePopoverAnnotation,
    isArmedForTyping,
    canUndo,
    shouldSuppressPdfPairClick,
    isNoteAutoHighlightActive,
    setPenColor,
    toggleNoteMode,
    exitNoteMode,
    handleNoteModeAutoSelection,
    addSelectionAnnotation,
    addDocNote,
    saveSelectionAskReply,
    updateNoteById,
    deleteById,
    undoLastAction,
    openPopoverForAnnotation,
    closePopover,
    copyAnnotationBilingual,
    openDrawerWithFocus,
    closeDrawer,
    reloadAnnotations,
    triggerFlash,
    cleanup
  }
}
