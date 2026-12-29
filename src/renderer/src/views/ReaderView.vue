<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AnnotationColor, ReaderAnnotation } from '@shared/annotations'
import { ALL_WORDBOOK_ID } from '@shared/types'
import AppIcon from '@renderer/components/AppIcon.vue'
import MotionCollapse from '@renderer/components/common/MotionCollapse.vue'
import SelectionAskFloat from '@renderer/components/selectionAsk/SelectionAskFloat.vue'
import DocExportModal from '@renderer/components/reader/DocExportModal.vue'
import GlossaryEditorModal from '@renderer/components/reader/GlossaryEditorModal.vue'
import ReaderAnnotationPopover from '@renderer/components/reader/ReaderAnnotationPopover.vue'
import ReaderAnnotationsDrawer from '@renderer/components/reader/ReaderAnnotationsDrawer.vue'
import ReaderFindBar from '@renderer/components/reader/ReaderFindBar.vue'
import ReaderNoteModeBar from '@renderer/components/reader/ReaderNoteModeBar.vue'
import PdfRotationConfirmBar from '@renderer/components/reader/PdfRotationConfirmBar.vue'
import ReaderPdfCanvas from '@renderer/components/reader/ReaderPdfCanvas.vue'
import ReaderPdfWordTray from '@renderer/components/reader/ReaderPdfWordTray.vue'
import ReaderSampleBanner from '@renderer/components/reader/ReaderSampleBanner.vue'
import ReaderSelectionBar from '@renderer/components/reader/ReaderSelectionBar.vue'
import ReaderTextPanes from '@renderer/components/reader/ReaderTextPanes.vue'
import ReaderTocDrawer from '@renderer/components/reader/ReaderTocDrawer.vue'
import ReaderToolbar from '@renderer/components/reader/ReaderToolbar.vue'
import ReaderWordPopover from '@renderer/components/reader/ReaderWordPopover.vue'
import TranslateControlBar from '@renderer/components/reader/TranslateControlBar.vue'
import { buildAiAnnotationPrompt } from '@renderer/core/annotations'
import { subscribeSharedPdf } from '@renderer/composables/usePdfDocumentRenderer'
import { usePdfPageRotation } from '@renderer/composables/usePdfPageRotation'
import { useReaderAnnotations } from '@renderer/composables/useReaderAnnotations'
import { useReaderDocument } from '@renderer/composables/useReaderDocument'
import { useReaderNavigation } from '@renderer/composables/useReaderNavigation'
import { useReaderSelectionAsk } from '@renderer/composables/useReaderSelectionAsk'
import { createReaderShortcutHandlers } from '@renderer/composables/useReaderShortcuts'
import { useReaderTourScene } from '@renderer/composables/useReaderTourScene'
import { useReaderWordLookup } from '@renderer/composables/useReaderWordLookup'
import { useReaderZoom } from '@renderer/composables/useReaderZoom'
import { isSampleDocId } from '@renderer/core/sampleReaderSandbox'
import { commercialState, openAuthModal, openSettingsPage, store, ui } from '@renderer/stores/app'
import {
  closeSamplePreview,
  maybeStartReaderTour,
  onboardingState,
  startOnboardingByStepId
} from '@renderer/stores/onboarding'
import { prefs } from '@renderer/stores/preferences'
import { platform } from '@renderer/utils/platform'

const toolbarRef = ref<InstanceType<typeof ReaderToolbar> | null>(null)
const textPanesRef = ref<InstanceType<typeof ReaderTextPanes> | null>(null)
const pdfCanvasRef = ref<InstanceType<typeof ReaderPdfCanvas> | null>(null)
const tocDrawerRef = ref<InstanceType<typeof ReaderTocDrawer> | null>(null)
const selectionAskRef = ref<InstanceType<typeof SelectionAskFloat> | null>(null)
const annotationPopoverRef = ref<InstanceType<typeof ReaderAnnotationPopover> | null>(null)
const findBarRef = ref<InstanceType<typeof ReaderFindBar> | null>(null)
const focusDocNoteSeq = ref(0)

const activePdfPairId = ref('')
const linkedIdx = ref(-1)
/** 句子级联动：段落下标 + 句下标（-1 = 整段联动） */
const linkedSent = ref(-1)
const showExportModal = ref(false)
const showGlossaryModal = ref(false)

const {
  doc,
  pairs,
  profile,
  viewMode,
  isPdf,
  isSampleDoc,
  canInplace,
  pdfLoadError,
  initialPdfPage,
  currentPdfPage,
  totalPdfPages,
  pct,
  activeIdx,
  retranslating,
  liveProgress,
  isLiveTranslating,
  suppressSync,
  scheduleDualMeasure,
  scrollToPara,
  recordPdfVisiblePages,
  reportPdfLoadError,
  continueTranslate,
  reloadDoc,
  retranslate
} = useReaderDocument({
  getTextPanes: () => ({
    paneEn: textPanesRef.value?.getPaneEn() ?? null,
    paneZh: textPanesRef.value?.getPaneZh() ?? null
  })
})

const {
  annotations,
  noteMode,
  activePenColor,
  annotationsOpen,
  flashAnnotationId,
  popover: annotationPopover,
  activePopoverAnnotation,
  isArmedForTyping,
  canUndo: canUndoAnnotation,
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
  closePopover: closeAnnotationPopover,
  copyAnnotationBilingual,
  openDrawerWithFocus,
  closeDrawer: closeAnnotationsDrawer,
  reloadAnnotations,
  triggerFlash,
  cleanup: cleanupAnnotations
} = useReaderAnnotations({
  doc,
  pairs,
  activeIdx,
  onOpenDrawer: () => {
    tocOpen.value = false
  },
  onFlushPopover: () => {
    annotationPopoverRef.value?.flushDraft()
  }
})

const {
  previewRotations,
  applyingPage: rotationApplyingPage,
  pendingPage: pendingRotationPage,
  rotateCurrentPage,
  resetPreview: resetRotationPreview,
  applyPreview: applyRotationPreview
} = usePdfPageRotation({
  doc,
  isPdf,
  currentPdfPage,
  isLiveTranslating,
  getBaseRotation: (page) => pdfCanvasRef.value?.getBasePageRotation(page),
  onDocUpdated: (updated) => {
    doc.value = updated
    pairs.value = updated.pairs
    profile.value = updated.profile
    if (updated.pdfPages?.length) totalPdfPages.value = updated.pdfPages.length
    if (activePdfPairId.value && !updated.pairs.some((p) => p.id === activePdfPairId.value)) {
      activePdfPairId.value = ''
    }
    void reloadAnnotations()
  }
})

watch(pendingRotationPage, (page) => {
  if (page !== null && annotationPopover.open) {
    annotationPopoverRef.value?.flushDraft()
    closeAnnotationPopover()
  }
})

const {
  bookmarks,
  tocOpen,
  findOpen,
  findQuery,
  findHits,
  findIndex,
  outlineItems,
  profileOutlineItems,
  pageOverviews,
  jumpToPdfPage,
  jumpToPara,
  jumpToAnnotation,
  toggleToc,
  openTocJump,
  addCurrentBookmark,
  onDeleteBookmark,
  onRenameBookmark,
  openFind,
  advanceFind
} = useReaderNavigation({
  doc,
  pairs,
  isPdf,
  totalPdfPages,
  scrollToPara,
  recordPdfVisiblePages,
  linkPara,
  triggerAnnotationFlash: triggerFlash,
  closeAnnotationsDrawer,
  getPdfCanvas: () => pdfCanvasRef.value,
  getTextPanes: () => textPanesRef.value,
  focusTocJump: () => tocDrawerRef.value?.focusJumpInput(),
  focusFindBar: () => findBarRef.value?.focus(),
  subscribePdf: subscribeSharedPdf
})

const {
  leftZoom,
  rightZoom,
  activeSide: activeZoomSide,
  isDualView,
  singleSide,
  toolbarZoomLabel,
  canZoomIn,
  canZoomOut,
  setActiveSide: setActiveZoomSide,
  setZoom,
  zoomIn,
  zoomOut,
  resetZoom,
  resetAllZoom,
  handleWheelZoom
} = useReaderZoom({
  getDocId: () => doc.value?.id ?? ui.currentDocId,
  isPdf,
  viewMode
})

const activePdfPair = computed(() =>
  isPdf.value && activePdfPairId.value
    ? pairs.value.find((p) => p.id === activePdfPairId.value) ?? null
    : null
)

const paneEn = computed(() => textPanesRef.value?.getPaneEn() ?? null)
const pdfSingle = computed(() => pdfCanvasRef.value?.getPdfSingle() ?? null)
const pdfEn = computed(() => pdfCanvasRef.value?.getPdfEn() ?? null)
const pdfZh = computed(() => pdfCanvasRef.value?.getPdfZh() ?? null)

const {
  pop,
  pdfWordTokens,
  currentDocWordSet,
  matchedWordbooks,
  vocabLabel,
  currentFolderPath,
  lookupWord,
  lookupWordInPane,
  addCurrentToBook,
  addManualFallback,
  undoWord,
  closePop,
  onPdfWordClick,
  onEnDblClick,
  onEnAltClick,
  onEnForceDown
} = useReaderWordLookup({
  doc,
  profile,
  activePdfPair,
  getPaneEn: () => paneEn.value,
  onBeforeOpenPop: () => {
    selectionBar.show = false
  }
})

/* ============ 选中联动高亮（句子级优先，回退段落级） ============ */
function paraOf(node: Node | null): HTMLElement | null {
  const el = node && (node.nodeType === 3 ? node.parentElement : (node as HTMLElement))
  return el && el.closest ? el.closest<HTMLElement>('.para') : null
}

function sentOf(node: Node | null): HTMLElement | null {
  const el = node && (node.nodeType === 3 ? node.parentElement : (node as HTMLElement))
  return el && el.closest ? el.closest<HTMLElement>('.sent') : null
}

const {
  askFloatOpen,
  askSelectionAnchor,
  selectionBar,
  suppressScrollHide,
  hideSelectionBar,
  onReaderMouseUp,
  onSelectionChange,
  openSelectionAsk,
  openAskFromSelectionBar,
  lookupFromSelectionBar,
  openAskFromWordPop,
  openAskFromPdfBar,
  toggleAskFloatFromToolbar,
  cleanup: cleanupSelectionAsk
} = useReaderSelectionAsk({
  isPdf,
  pairs,
  activePdfPair,
  currentPdfPage,
  activeIdx,
  paneEn,
  pdfSingle,
  pdfEn,
  pdfZh,
  isWordPopOpen: () => pop.show,
  closeWordPop: closePop,
  lookupWord,
  paraOf,
  isNoteAutoHighlightActive,
  onNoteAutoSelection: (captured) => {
    void handleNoteModeAutoSelection(captured)
  }
})

watch(
  () => doc.value?.id,
  (id) => {
    if (!id) return
    if (isSampleDocId(id)) return
    // 从书架点击文档笔记角标直达时，自动打开笔记模式与侧边工作台
    if (ui.openAnnotationsOnReaderLoad) {
      ui.openAnnotationsOnReaderLoad = false
      noteMode.value = true
      openDrawerWithFocus()
      return
    }
    void nextTick(() => {
      maybeStartReaderTour()
    })
  },
  { immediate: true }
)

useReaderTourScene({
  doc,
  noteMode,
  annotationsOpen,
  tocOpen,
  scrollToPara,
  linkPara,
  clearLink: () => {
    linkedIdx.value = -1
    linkedSent.value = -1
  },
  lookupWordInPane,
  closeWordPop: closePop,
  closeSelectionBar: () => {
    selectionBar.show = false
  },
  closeAnnotationPopover,
  closeFind: () => {
    findOpen.value = false
  },
  closeGlossaryModal: () => {
    showGlossaryModal.value = false
  },
  closeExportModal: () => {
    showExportModal.value = false
  },
  closeToolbarPopovers: () => {
    toolbarRef.value?.dismissOnEscape()
  },
  exitNoteMode,
  openDemoAsk: (preview) => {
    askFloatOpen.value = true
    void nextTick(() => {
      selectionAskRef.value?.loadDemoPreview(preview)
    })
  },
  closeDemoAsk: () => {
    askFloatOpen.value = false
    selectionAskRef.value?.clearConversation()
  }
})

watch([viewMode, isPdf], () => {
  selectionBar.show = false
  annotationPopoverRef.value?.flushDraft()
  closeAnnotationPopover()
})

function onSelectionBarHighlight(color: AnnotationColor): void {
  const ctx = selectionBar.pendingContext
  const anchor = selectionBar.pendingAnchor
  const rect = selectionBar.anchorRect
  selectionBar.show = false
  void addSelectionAnnotation({ context: ctx, anchor, rect, color, withNote: false })
}

function onSelectionBarNote(): void {
  const ctx = selectionBar.pendingContext
  const anchor = selectionBar.pendingAnchor
  const rect = selectionBar.anchorRect
  selectionBar.show = false
  void addSelectionAnnotation({ context: ctx, anchor, rect, withNote: true })
}

function onCanvasAnnotationClick(payload: {
  annotation: ReaderAnnotation
  rect: { left: number; top: number; right: number; bottom: number }
}): void {
  selectionBar.show = false
  openPopoverForAnnotation(payload.annotation, payload.rect, 'view')
}

function onNewDocNoteFromBar(): void {
  openDrawerWithFocus()
  focusDocNoteSeq.value++
}

function toggleAnnotationsDrawer(): void {
  if (annotationsOpen.value) closeAnnotationsDrawer()
  else openDrawerWithFocus()
}

function askAiAboutAnnotation(annotation: ReaderAnnotation): void {
  annotationPopoverRef.value?.flushDraft()
  closeAnnotationPopover()
  const quote = annotation.quote.trim()
  const targetPage =
    annotation.pageNumber ?? (annotation.paraIdx >= 0 ? pairs.value[annotation.paraIdx]?.bbox?.page : undefined)
  openSelectionAsk({
    selectedText: quote || annotation.note.slice(0, 400),
    sourceSide: annotation.side,
    ...(targetPage ? { pageNumber: targetPage } : {}),
    ...(annotation.paraIdx >= 0 ? { paraIdx: annotation.paraIdx } : {})
  })
}

async function runAiAnnotationTask(mode: 'summary' | 'questions'): Promise<void> {
  if (!doc.value?.id) return
  const prompt = buildAiAnnotationPrompt(mode, annotations.value)
  if (!prompt) return
  openSelectionAsk({
    selectedText: '',
    sourceSide: 'zh',
    ...(isPdf.value ? { pageNumber: currentPdfPage.value } : { paraIdx: activeIdx.value })
  })
  await nextTick()
  void selectionAskRef.value?.sendQuestion(prompt)
}

function linkPara(idx: number, sentIdx = -1): void {
  linkedIdx.value = idx
  linkedSent.value = sentIdx
  suppressSync(260)
  suppressScrollHide(220)
  textPanesRef.value?.scrollZhParaIntoView(idx)
}

function onEnMouseUp(): void {
  setTimeout(() => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || !sel.toString().trim()) return
    const p = paraOf(sel.anchorNode)
    if (!p) return
    const pIdx = Number(p.dataset.p)
    const sentEl = sentOf(sel.anchorNode)
    const sentIdx = sentEl && sentEl.dataset.s !== undefined ? Number(sentEl.dataset.s) : -1
    linkPara(pIdx, sentIdx)
  }, 0)
}

function onZhClick(e: MouseEvent): void {
  const sent = sentOf(e.target as HTMLElement)
  if (sent && sent.dataset.s !== undefined) {
    const p = paraOf(sent)
    if (p) linkPara(Number(p.dataset.p), Number(sent.dataset.s))
    return
  }
  const p = paraOf(e.target as HTMLElement)
  if (p) linkPara(Number(p.dataset.p))
}

function openAiSettings(): void {
  askFloatOpen.value = false
  closePop()
  if (commercialState.aiMode === 'hosted' && !commercialState.loggedIn) {
    openAuthModal('login')
    return
  }
  openSettingsPage(commercialState.aiMode === 'hosted' ? 'account' : 'llm')
}

function openVocabFromReader(): void {
  const bestBook = matchedWordbooks.value[0]
  ui.activeWordbookId = bestBook ? bestBook.id : ALL_WORDBOOK_ID
  ui.activeView = 'vocab'
}

function back(): void {
  if (isSampleDoc.value) {
    closeSamplePreview()
    return
  }
  ui.activeView = 'shelf'
}

const { onGlobalKeyDown, onGlobalMouseDown } = createReaderShortcutHandlers({
  os: platform.os,
  isNoteMode: () => noteMode.value,
  setPenColor,
  canUndoAnnotation: () => canUndoAnnotation.value,
  undoAnnotation: undoLastAction,
  isFindOpen: () => findOpen.value,
  openFind,
  closeFind: () => {
    findOpen.value = false
  },
  canOpenTocJump: () =>
    (isPdf.value && totalPdfPages.value > 0) || (!isPdf.value && pairs.value.length > 0),
  openTocJump,
  zoomIn,
  zoomOut,
  resetZoom,
  isSelectionBarOpen: () => selectionBar.show,
  closeSelectionBar: () => {
    selectionBar.show = false
  },
  isWordPopOpen: () => pop.show,
  closeWordPop: closePop,
  dismissToolbarOnEscape: () => Boolean(toolbarRef.value?.dismissOnEscape()),
  handleToolbarOutsideMouseDown: (target) => {
    toolbarRef.value?.handleOutsideMouseDown(target)
  },
  isAnnotationPopoverOpen: () => annotationPopover.open,
  flushAndCloseAnnotationPopover: () => {
    annotationPopoverRef.value?.flushDraft()
    closeAnnotationPopover()
  },
  isExportModalOpen: () => showExportModal.value,
  closeExportModal: () => {
    showExportModal.value = false
  },
  isGlossaryModalOpen: () => showGlossaryModal.value,
  closeGlossaryModal: () => {
    showGlossaryModal.value = false
  },
  isAnnotationsDrawerOpen: () => annotationsOpen.value,
  closeAnnotationsDrawer,
  isTocOpen: () => tocOpen.value,
  closeToc: () => {
    tocOpen.value = false
  },
  exitNoteMode,
  isAskFloatOpen: () => askFloatOpen.value,
  closeAskFloat: () => {
    askFloatOpen.value = false
  }
})

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeyDown)
  window.addEventListener('mousedown', onGlobalMouseDown)
  window.addEventListener('mouseup', onReaderMouseUp)
  document.addEventListener('selectionchange', onSelectionChange)
})

onBeforeUnmount(() => {
  cleanupAnnotations()
  cleanupSelectionAsk()
  window.removeEventListener('keydown', onGlobalKeyDown)
  window.removeEventListener('mousedown', onGlobalMouseDown)
  window.removeEventListener('mouseup', onReaderMouseUp)
  document.removeEventListener('selectionchange', onSelectionChange)
})
</script>

<template>
  <div class="reader-view" @scroll.capture="hideSelectionBar">
    <div class="reader-body">
      <ReaderToolbar
        ref="toolbarRef"
        :doc-name="doc?.name ?? '—'"
        :domain="profile?.domain ?? ''"
        :translated-count="doc?.translatedCount ?? 0"
        :pairs-count="doc?.pairsCount ?? 0"
        :translating="isLiveTranslating"
        :translate-pct="liveProgress?.pct"
        :translate-message="liveProgress?.message"
        :pct="pct"
        :is-pdf="isPdf"
        :can-inplace="canInplace"
        :orig-label="doc?.sourceFormat === 'pdf' ? '原版 PDF' : '原文页面'"
        :view-mode="viewMode"
        :ask-float-open="askFloatOpen"
        :vocab-label="vocabLabel"
        :doc-word-count="currentDocWordSet.size"
        :total-word-count="store.words.length"
        :is-dual-view="isDualView"
        :single-side="singleSide"
        :left-zoom="leftZoom"
        :right-zoom="rightZoom"
        :active-zoom-side="activeZoomSide"
        :toolbar-zoom-label="toolbarZoomLabel"
        :can-zoom-in="canZoomIn"
        :can-zoom-out="canZoomOut"
        :toc-open="tocOpen"
        :current-pdf-page="currentPdfPage"
        :total-pdf-pages="totalPdfPages"
        :bookmark-count="bookmarks.length"
        :annotation-count="annotations.length"
        :note-mode="noteMode"
        :rotation-applying="rotationApplyingPage !== null"
        @open-toc="toggleToc"
        @open-annotations="toggleNoteMode"
        @open-glossary="showGlossaryModal = true"
        @open-search="openFind"
        @back="back"
        @continue-translate="continueTranslate"
        @update:view-mode="viewMode = $event"
        @open-export="showExportModal = true"
        @quick-lookup="lookupWord($event.word, $event.rect)"
        @toggle-ask="toggleAskFloatFromToolbar"
        @open-vocab="openVocabFromReader"
        @zoom-in="zoomIn($event)"
        @zoom-out="zoomOut($event)"
        @set-zoom="setZoom($event.target, $event.zoom)"
        @reset-zoom="resetZoom($event)"
        @reset-all-zoom="resetAllZoom"
        @rotate-page="rotateCurrentPage"
      />

      <ReaderSampleBanner
        :show="isSampleDoc && !onboardingState.active"
        @replay-tour="startOnboardingByStepId('reader-bilingual')"
        @exit="back"
      />

      <MotionCollapse :open="pendingRotationPage !== null" unmount-on-close>
        <PdfRotationConfirmBar
          v-if="pendingRotationPage !== null"
          :page="pendingRotationPage"
          :applying="rotationApplyingPage !== null"
          @apply="void applyRotationPreview()"
          @reset="resetRotationPreview()"
        />
      </MotionCollapse>

      <TranslateControlBar
        v-if="doc && doc.pairsCount > 0 && (doc.translatedCount < doc.pairsCount || isLiveTranslating)"
        :doc-id="doc.id"
        :translated-count="doc.translatedCount"
        :total-count="doc.pairsCount"
        :status="isLiveTranslating ? 'running' : doc.translationStatus"
        @refreshed="reloadDoc"
        @translated="reloadDoc"
      />

      <!-- 翻译中断提示（仅非翻译中且异常时出现） -->
      <MotionCollapse :open="Boolean(!isLiveTranslating && doc?.translationError && doc.translatedCount < doc.pairsCount)" unmount-on-close>
        <div class="translation-warning">
          <AppIcon name="alert" :size="14" />
          <span>{{ doc?.translationError }}</span>
          <button
            v-if="doc?.translationErrorCode === 'CREDITS_EXHAUSTED'"
            class="mini-btn"
            @click="ui.rechargeOpen = true"
          >
            充值积分
          </button>
          <button
            v-else-if="doc?.translationErrorCode === 'AUTH_REQUIRED'"
            class="mini-btn"
            @click="openAuthModal('login')"
          >
            去登录
          </button>
          <button class="mini-btn" @click="continueTranslate">继续翻译 →</button>
        </div>
      </MotionCollapse>

      <!-- 原 PDF 文件丢失或损坏时自动切换至双栏纯文本模式 -->
      <MotionCollapse :open="Boolean(pdfLoadError && pairs.length > 0)" unmount-on-close>
        <div class="translation-warning">
          <AppIcon name="alert" :size="14" />
          <span>{{ pdfLoadError }}，已自动切换为双栏文字对照模式以便继续阅读</span>
        </div>
      </MotionCollapse>

      <div class="reader-content">
        <div class="reader-stage">
          <!-- 笔记模式横向悬浮栏（悬浮于画布正上方，自动避开顶部控制横幅） -->
          <ReaderNoteModeBar
            :open="noteMode"
            :active-color="activePenColor"
            :armed-for-typing="isArmedForTyping"
            :annotation-count="annotations.length"
            :drawer-open="annotationsOpen"
            :can-undo="canUndoAnnotation"
            @select-color="setPenColor"
            @undo="void undoLastAction()"
            @new-doc-note="onNewDocNoteFromBar"
            @toggle-drawer="toggleAnnotationsDrawer"
            @exit="exitNoteMode"
          />

          <ReaderPdfCanvas
            v-if="isPdf && doc"
            ref="pdfCanvasRef"
            :doc="doc"
            :view-mode="viewMode"
            :active-pair-id="activePdfPairId"
            :annotations="annotations"
            :active-annotation-id="annotationPopover.open ? annotationPopover.annotationId : ''"
            :flash-annotation-id="flashAnnotationId"
            :should-suppress-pair-click="shouldSuppressPdfPairClick"
            :initial-page="initialPdfPage"
            :left-zoom="leftZoom"
            :right-zoom="rightZoom"
            :dual-sync-zoom="prefs.dualSyncZoom"
            :preview-rotations="previewRotations"
            @page-visible="recordPdfVisiblePages"
            @pair-select="activePdfPairId = $event"
            @annotation-click="onCanvasAnnotationClick"
            @load-error="reportPdfLoadError"
            @pane-interact="setActiveZoomSide"
            @pane-wheel-zoom="handleWheelZoom($event.side, $event.deltaY, $event.deltaMode)"
            @pane-zoom-in="zoomIn($event)"
            @pane-zoom-out="zoomOut($event)"
            @pane-zoom-reset="resetZoom($event)"
          />

          <ReaderTextPanes
            v-else-if="viewMode === 'dual'"
            ref="textPanesRef"
            :pairs="pairs"
            :linked-idx="linkedIdx"
            :linked-sent="linkedSent"
            :retranslating="retranslating"
            :is-live-translating="isLiveTranslating"
            :left-zoom="leftZoom"
            :right-zoom="rightZoom"
            :dual-sync-zoom="prefs.dualSyncZoom"
            :annotations="annotations"
            :active-annotation-id="annotationPopover.open ? annotationPopover.annotationId : ''"
            :flash-annotation-id="flashAnnotationId"
            :find-para-idx="findOpen ? (findHits[findIndex]?.paraIdx ?? -1) : -1"
            @annotation-click="onCanvasAnnotationClick"
            @en-mouseup="onEnMouseUp"
            @en-dblclick="onEnDblClick"
            @en-alt-click="onEnAltClick"
            @en-force-down="onEnForceDown"
            @zh-click="onZhClick"
            @retranslate="retranslate"
            @pane-interact="setActiveZoomSide"
            @pane-wheel-zoom="handleWheelZoom($event.side, $event.deltaY, $event.deltaMode)"
            @pane-zoom-in="zoomIn($event)"
            @pane-zoom-out="zoomOut($event)"
            @pane-zoom-reset="resetZoom($event)"
            @before-zoom-layout="suppressSync(260)"
            @after-zoom-layout="scheduleDualMeasure"
          />
        </div>

        <ReaderAnnotationsDrawer
          v-if="doc"
          :open="annotationsOpen"
          :doc="doc"
          :annotations="annotations"
          :outline="outlineItems"
          :focus-doc-note-seq="focusDocNoteSeq"
          @close="closeAnnotationsDrawer"
          @jump="jumpToAnnotation"
          @update="void updateNoteById($event.id, $event.patch)"
          @delete="void deleteById($event)"
          @add-doc-note="void addDocNote($event.note, $event.color)"
          @ask-ai="askAiAboutAnnotation"
          @summarize-ai="void runAiAnnotationTask($event)"
        />

        <ReaderTocDrawer
          v-if="doc"
          ref="tocDrawerRef"
          :open="tocOpen"
          :is-pdf="isPdf"
          :outline="outlineItems"
          :profile-outline="profileOutlineItems"
          :doc-summary="profile?.summary"
          :page-overviews="pageOverviews"
          :bookmarks="bookmarks"
          :current-para="activeIdx"
          :total-paras="pairs.length"
          :current-page="isPdf ? currentPdfPage : 0"
          :total-pages="isPdf ? totalPdfPages : 0"
          @close="tocOpen = false"
          @jump="jumpToPara($event.paraIdx, $event.pageNumber)"
          @jump-page="jumpToPdfPage"
          @add-bookmark="addCurrentBookmark"
          @delete-bookmark="onDeleteBookmark"
          @rename-bookmark="onRenameBookmark"
        />
      </div>

      <Transition name="tray-slide-up">
        <ReaderPdfWordTray
          v-if="isPdf && activePdfPair && pdfWordTokens.length > 0"
          :tokens="pdfWordTokens"
          :saved-words="currentDocWordSet"
          :folder-path="currentFolderPath"
          @word-click="onPdfWordClick($event.token, $event.event)"
          @ask-para="openAskFromPdfBar"
          @close="activePdfPairId = ''"
        />
      </Transition>
    </div>

    <ReaderFindBar
      ref="findBarRef"
      :open="findOpen"
      :query="findQuery"
      :hits="findHits"
      :active-index="findIndex"
      @update:query="findQuery = $event"
      @close="findOpen = false"
      @next="advanceFind"
    />
    <ReaderSelectionBar
      :show="selectionBar.show"
      :x="selectionBar.x"
      :y="selectionBar.y"
      :below="selectionBar.below"
      :single-word="selectionBar.singleWord"
      @ask="openAskFromSelectionBar"
      @lookup="lookupFromSelectionBar"
      @highlight="onSelectionBarHighlight"
      @note="onSelectionBarNote"
    />

    <ReaderAnnotationPopover
      ref="annotationPopoverRef"
      :open="annotationPopover.open"
      :mode="annotationPopover.mode"
      :annotation="activePopoverAnnotation"
      :anchor-rect="annotationPopover.anchorRect"
      @close="closeAnnotationPopover"
      @update:mode="annotationPopover.mode = $event"
      @save-note="void updateNoteById($event.id, { note: $event.note })"
      @recolor="void updateNoteById($event.id, { color: $event.color })"
      @toggle-resolved="void updateNoteById($event.id, { resolved: $event.resolved })"
      @delete="void deleteById($event)"
      @ask-ai="askAiAboutAnnotation"
      @copy-bilingual="copyAnnotationBilingual"
    />

    <SelectionAskFloat
      v-if="doc"
      ref="selectionAskRef"
      :open="askFloatOpen"
      :doc="doc"
      :selection="askSelectionAnchor"
      @close="askFloatOpen = false"
      @open-settings="openAiSettings"
      @open-recharge="ui.rechargeOpen = true"
      @save-note="void saveSelectionAskReply($event)"
    />

    <DocExportModal
      v-if="doc"
      :open="showExportModal"
      :doc="doc"
      @close="showExportModal = false"
    />

    <GlossaryEditorModal
      v-if="doc"
      :open="showGlossaryModal"
      :doc-id="doc.id"
      :key-terms="profile?.keyTerms ?? []"
      :pairs="pairs"
      :read-only="isSampleDoc"
      @close="showGlossaryModal = false"
      @saved="reloadDoc"
    />

    <ReaderWordPopover
      :pop="pop"
      :auto-add-vocab="prefs.autoAddVocab"
      :ai-mode="commercialState.aiMode"
      @close="closePop"
      @add="addCurrentToBook"
      @undo="undoWord"
      @manual-add="addManualFallback"
      @ask="openAskFromWordPop(pop.word, pop.x, pop.y)"
      @open-recharge="closePop(); ui.rechargeOpen = true"
      @open-settings="openAiSettings"
    />
  </div>
</template>

<style scoped>
.reader-view {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-reader);
}

/* Error Notice */
.translation-warning {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--amber-soft);
  border-bottom: 1px solid var(--amber-border);
  color: var(--amber);
  font-size: var(--text-sm);
  line-height: var(--leading-snug);
  padding: 8px 18px;
  flex-shrink: 0;
}

.reader-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.reader-content {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.reader-stage {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
}
</style>
