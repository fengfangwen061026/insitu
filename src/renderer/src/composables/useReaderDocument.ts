import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { hasPdfVisualSupport } from '@shared/formats'
import type { ImportProgressEvent } from '@shared/ipc'
import type { DocData, DocProfile, ParaPair } from '@shared/types'
import { PDF_LAYOUT_VERSION } from '@shared/types'
import {
  createDualSyncScroll,
  type DualSyncScrollController
} from '@renderer/composables/useDualSyncScroll'
import { applyLiveTranslationEvent, isImportActive } from '@renderer/core/liveTranslation'
import {
  clampPdfPage,
  computePdfReadingProgress,
  resolveResumePdfPage
} from '@renderer/core/pdfInplaceHelpers'
import { resolveInitialPdfViewMode } from '@renderer/core/preferences'
import { computeResumeParaIndex } from '@renderer/core/readerHelpers'
import { createSampleDocClone, isSampleDocId } from '@renderer/core/sampleReaderSandbox'
import type { ParaAnchor } from '@renderer/core/syncScroll'
import {
  cleanIpcError,
  importProgress,
  refreshDocs,
  setAssistantScope,
  store,
  subscribeImportProgress,
  ui
} from '@renderer/stores/app'
import { fontRevision, prefs } from '@renderer/stores/preferences'
import { toast } from '@renderer/utils/toast'

interface UseReaderDocumentOptions {
  getTextPanes: () => { paneEn: HTMLElement | null; paneZh: HTMLElement | null }
}

interface ReadingProgressPayload {
  id: string
  pct: number
  lastParaIdx: number
  lastParaId: string
  offsetRatio: number
  readMask: number[]
  lastPdfPage?: number
}

/**
 * 阅读器文档生命周期、实时流式翻译订阅、文本/PDF 阅读进度持久化与双栏同步滚动。
 */
export function useReaderDocument(options: UseReaderDocumentOptions) {
  const doc = ref<DocData | null>(null)
  /** 视图模式：inplace = 原位译文；orig = 原文页面；dual = 双栏对照 */
  const viewMode = ref<'inplace' | 'orig' | 'dual'>('dual')
  const pdfLoadError = ref('')
  const pdfFallbackText = ref(false)
  const isPdf = computed(() => Boolean(doc.value && hasPdfVisualSupport(doc.value) && !pdfFallbackText.value))
  const isSampleDoc = computed(() => isSampleDocId(doc.value?.id ?? ui.currentDocId))
  const canInplace = computed(() => isPdf.value)
  const pairs = ref<ParaPair[]>([])
  const profile = ref<DocProfile | null>(null)
  const activeIdx = ref(-1)
  const initialPdfPage = ref(1)
  const currentPdfPage = ref(1)
  const totalPdfPages = ref(0)
  const pct = ref(0)
  const retranslating = ref<Set<number>>(new Set())

  const liveProgress = computed(() => (doc.value ? importProgress[doc.value.id] ?? null : null))
  const isLiveTranslating = computed(() => isImportActive(liveProgress.value))

  const readSet = new Set<number>()
  let dualSync: DualSyncScrollController | null = null
  let unsubscribeLiveProgress: (() => void) | null = null
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let pendingPdfMeta: Omit<ReadingProgressPayload, 'readMask'> | null = null
  let textProgressDirty = false
  let unmounted = false

  watch(
    [
      () => prefs.readerFontSize,
      () => prefs.readerLeading,
      () => prefs.readerFontStyle,
      () => prefs.readerWidth,
      fontRevision
    ],
    () => {
      void nextTick(() => dualSync?.scheduleMeasure())
    }
  )

  watch(viewMode, (mode) => {
    if (isPdf.value) {
      initialPdfPage.value = currentPdfPage.value
      prefs.lastPdfViewMode = mode
    }
  })

  function suppressSync(durationMs = 260): void {
    dualSync?.suppressSync(durationMs)
  }

  function scheduleDualMeasure(): void {
    dualSync?.scheduleMeasure()
  }

  function scrollToPara(idx: number, offsetRatio = 0): void {
    dualSync?.scrollToPara(idx, offsetRatio)
  }

  function buildTextProgressPayload(): ReadingProgressPayload | null {
    const { paneEn } = options.getTextPanes()
    if (!doc.value || !paneEn) return null
    const anchor = dualSync?.getParaAnchor('left', activeIdx.value)
    const ratio = anchor && anchor.height > 0
      ? Math.max(0, Math.min(1, (paneEn.scrollTop + paneEn.clientHeight * 0.5 - anchor.top) / anchor.height))
      : 0
    return {
      id: doc.value.id,
      pct: pct.value,
      lastParaIdx: activeIdx.value,
      lastParaId: pairs.value[activeIdx.value]?.id ?? '',
      offsetRatio: ratio,
      readMask: [...readSet].sort((a, b) => a - b)
    }
  }

  function commitProgressSave(payload: ReadingProgressPayload): void {
    if (isSampleDocId(payload.id)) return
    const { id, lastPdfPage, ...progress } = payload
    const fields = lastPdfPage === undefined ? progress : { ...progress, lastPdfPage }
    if (doc.value?.id === id) Object.assign(doc.value, fields)
    void window.electronAPI.docsSaveReadingProgress(payload).then(() => {
      const meta = store.docs.find((item) => item.id === id)
      if (meta) Object.assign(meta, fields)
    }).catch((err) => {
      console.warn('[reader] 保存阅读进度失败:', err)
    })
  }

  function resolvePendingProgressPayload(): ReadingProgressPayload | null {
    if (textProgressDirty && !isPdf.value) {
      return buildTextProgressPayload()
    }
    if (pendingPdfMeta) {
      return {
        ...pendingPdfMeta,
        readMask: [...readSet].sort((a, b) => a - b)
      }
    }
    return null
  }

  function flushProgressSave(): void {
    const hasPending = saveTimer !== null || textProgressDirty || pendingPdfMeta !== null
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (!hasPending) return
    const payload = resolvePendingProgressPayload()
    textProgressDirty = false
    pendingPdfMeta = null
    if (payload) {
      commitProgressSave(payload)
    }
  }

  function scheduleTextProgressSave(): void {
    textProgressDirty = true
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = null
      const payload = resolvePendingProgressPayload()
      textProgressDirty = false
      if (payload) {
        commitProgressSave(payload)
      }
    }, 800)
  }

  function recordVisibleProgress(startPos: number, endPos: number, anchors: ParaAnchor[]): void {
    for (let i = startPos; i <= endPos; i++) {
      readSet.add(anchors[i].idx)
    }
    const nextPct = Math.round((readSet.size / Math.max(1, pairs.value.length)) * 100)
    if (nextPct !== pct.value) pct.value = nextPct
    scheduleTextProgressSave()
  }

  function recordPdfVisiblePages(page: number, visiblePages: number[], totalPages: number): void {
    if (!doc.value || !isPdf.value) return
    const safeTotal = Math.max(1, totalPages || doc.value.pdfPages?.length || 1)
    const safePage = clampPdfPage(page, safeTotal)
    totalPdfPages.value = safeTotal
    currentPdfPage.value = safePage

    const visibleSet = new Set<number>(visiblePages)
    visibleSet.add(safePage)
    let readMaskChanged = false
    for (let i = 0; i < pairs.value.length; i++) {
      const pairPage = pairs.value[i].bbox?.page
      if (pairPage !== undefined && visibleSet.has(pairPage) && !readSet.has(i)) {
        readSet.add(i)
        readMaskChanged = true
      }
    }

    const snapshot = computePdfReadingProgress({
      currentPage: safePage,
      visiblePages,
      totalPages: safeTotal,
      pairs: pairs.value,
      prevPct: pct.value
    })

    const changed =
      snapshot.pct !== doc.value.pct ||
      snapshot.lastPdfPage !== doc.value.lastPdfPage ||
      snapshot.lastParaIdx !== doc.value.lastParaIdx ||
      readMaskChanged

    pct.value = snapshot.pct
    activeIdx.value = snapshot.lastParaIdx

    if (!changed && pendingPdfMeta === null) return
    pendingPdfMeta = {
      id: doc.value.id,
      pct: snapshot.pct,
      lastParaIdx: snapshot.lastParaIdx,
      lastParaId: snapshot.lastParaId,
      offsetRatio: 0,
      lastPdfPage: snapshot.lastPdfPage
    }
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = null
      const payload = resolvePendingProgressPayload()
      pendingPdfMeta = null
      if (payload) {
        commitProgressSave(payload)
      }
    }, 800)
  }

  function initTextDualSync(
    resumeData: Pick<DocData, 'lastParaIdx' | 'pct' | 'offsetRatio'>,
    showResumeToast: boolean
  ): void {
    if (unmounted || isPdf.value) return
    const { paneEn, paneZh } = options.getTextPanes()
    if (!paneEn || !paneZh) return
    dualSync?.destroy()
    dualSync = createDualSyncScroll({
      leftPane: paneEn,
      rightPane: paneZh,
      isSyncEnabled: () => prefs.dualSyncScroll,
      onActiveChange: (idx) => {
        activeIdx.value = idx
      },
      onVisibleRange: (startPos, endPos, anchors) => {
        recordVisibleProgress(startPos, endPos, anchors)
      }
    })

    if (pairs.value.length > 0) {
      const safeResumeIdx = computeResumeParaIndex(pairs.value.length, resumeData.lastParaIdx, resumeData.pct)
      dualSync.scrollToPara(safeResumeIdx, resumeData.offsetRatio ?? 0)
      if (showResumeToast) {
        toast(`已恢复上次阅读位置（第 ${safeResumeIdx + 1} / ${pairs.value.length} 段）`)
      }
    }
  }

  async function reportPdfLoadError(message: string): Promise<void> {
    if (unmounted || pdfLoadError.value) return
    pdfLoadError.value = message
    if (!doc.value || pairs.value.length === 0) return
    pdfFallbackText.value = true
    viewMode.value = 'dual'
    await nextTick()
    if (unmounted || !doc.value) return
    initTextDualSync(doc.value, false)
  }

  function applyIncomingProgress(e: ImportProgressEvent): void {
    if (!doc.value || e.docId !== doc.value.id) return
    const res = applyLiveTranslationEvent(doc.value, e)
    if (!res.matched) return
    if (res.profileUpdated) {
      profile.value = doc.value.profile
    }
    if (res.changedPairs > 0) {
      void nextTick(() => dualSync?.scheduleMeasure())
    }
    if (res.finished) {
      toast('全文翻译已完成')
    }
  }

  async function continueTranslate(): Promise<void> {
    if (!doc.value) return
    if (isSampleDoc.value) {
      toast('内置样例全文已完成译文对照')
      return
    }
    if (isLiveTranslating.value) {
      toast('正在后台翻译中，译文会实时刷新')
      return
    }
    const targetDocId = doc.value.id
    toast('已开始继续翻译，译文将实时更新…')
    try {
      await window.electronAPI.docsContinue(targetDocId)
    } catch (e) {
      toast(cleanIpcError(e), { tone: 'error' })
      return
    }
    if (unmounted || doc.value?.id !== targetDocId) return
    // 兜底对齐磁盘状态（若最后一批事件已被实时合入，则不再整篇替换以免界面跳动）
    const latest = await window.electronAPI.docGet(targetDocId)
    if (latest && !unmounted && doc.value?.id === targetDocId) {
      if (latest.translatedCount !== doc.value.translatedCount || latest.pairs.length !== doc.value.pairs.length) {
        doc.value = latest
        pairs.value = doc.value.pairs
        profile.value = doc.value.profile
        void nextTick(() => dualSync?.scheduleMeasure())
      } else {
        doc.value.translationStatus = latest.translationStatus
        doc.value.translationError = latest.translationError
        doc.value.translationErrorCode = latest.translationErrorCode
      }
      if (latest.translationStatus !== 'done' && latest.translationError) {
        toast(latest.translationError, { tone: 'error' })
      }
    }
    void refreshDocs()
  }

  async function reloadDoc(): Promise<void> {
    const id = doc.value?.id
    if (!id || isSampleDocId(id)) return
    const latest = await window.electronAPI.docGet(id)
    if (latest && !unmounted && doc.value?.id === id) {
      doc.value = latest
      pairs.value = latest.pairs
      profile.value = latest.profile
      if (latest.pdfPages?.length) totalPdfPages.value = latest.pdfPages.length
      void nextTick(() => dualSync?.scheduleMeasure())
    }
    void refreshDocs()
  }

  async function retranslate(i: number): Promise<void> {
    if (!doc.value) return
    if (isSampleDoc.value) {
      toast('内置样例仅供阅读演示，导入文档后可单段重译')
      return
    }
    retranslating.value.add(i)
    try {
      const pair = await window.electronAPI.docsRetranslatePara({ id: doc.value.id, paraIdx: i })
      pairs.value[i] = pair
      if (doc.value) doc.value.translatedCount = pairs.value.filter((p) => p.zhStatus === 'done').length
      void nextTick(() => dualSync?.scheduleMeasure())
      toast('已重新翻译本段')
    } catch (e) {
      toast(cleanIpcError(e), { tone: 'error' })
    } finally {
      retranslating.value.delete(i)
    }
  }

  onMounted(async () => {
    const id = ui.currentDocId
    if (!id) {
      ui.activeView = 'shelf'
      return
    }
    if (isSampleDocId(id)) {
      const sample = createSampleDocClone()
      doc.value = sample
      pairs.value = sample.pairs
      profile.value = sample.profile
      pct.value = 0
      viewMode.value = 'dual'
      await nextTick()
      if (unmounted) return
      initTextDualSync(sample, false)
      return
    }
    ui.lastDocId = id
    void setAssistantScope({ type: 'doc', docId: id }) // AI 助手绑定当前文档

    // 先挂载实时翻译订阅并缓存 docGet 返回前到达的增量，避免打开瞬间漏掉首批译文
    const bufferedEvents: ImportProgressEvent[] = []
    let readyForLive = false
    unsubscribeLiveProgress = subscribeImportProgress((e) => {
      if (e.docId !== id) return
      if (!readyForLive) {
        bufferedEvents.push(e)
        return
      }
      applyIncomingProgress(e)
    })

    let data = await window.electronAPI.docGet(id)
    if (unmounted) return
    if (!data) {
      toast('文档不存在')
      ui.activeView = 'shelf'
      return
    }
    if (hasPdfVisualSupport(data) && data.layoutVersion !== PDF_LAYOUT_VERSION) {
      toast('正在更新 PDF 排版信息…')
      try {
        const rebuilt = await window.electronAPI.docsRebuildLayout(id)
        if (unmounted) return
        if (rebuilt) {
          data = rebuilt
        } else {
          toast('PDF 排版更新失败，将继续显示原有内容', { tone: 'error' })
        }
      } catch (err) {
        if (unmounted) return
        console.warn('[reader] rebuild layout failed:', err)
        toast('PDF 排版更新失败，将继续显示原有内容', { tone: 'error' })
      }
    }

    for (const i of data.readMask ?? []) {
      readSet.add(i)
    }

    const pdfVisual = hasPdfVisualSupport(data)
    if (pdfVisual) {
      const cachedPages = data.pdfPages?.length ?? 0
      let inferredPages = cachedPages
      if (inferredPages === 0) {
        inferredPages = Math.max(1, data.lastPdfPage ?? 1)
        for (const p of data.pairs) {
          if (p.bbox?.page && p.bbox.page > inferredPages) inferredPages = p.bbox.page
        }
      }
      const resumePage = resolveResumePdfPage(data, inferredPages)
      totalPdfPages.value = inferredPages
      initialPdfPage.value = resumePage
      currentPdfPage.value = resumePage
      if (resumePage > 1) {
        toast(
          cachedPages > 1
            ? `已恢复上次阅读位置（第 ${resumePage} / ${cachedPages} 页）`
            : `已恢复上次阅读位置（第 ${resumePage} 页）`
        )
      }
    }

    doc.value = data
    pairs.value = doc.value.pairs
    profile.value = doc.value.profile
    pct.value = data.pct
    viewMode.value = pdfVisual
      ? resolveInitialPdfViewMode(prefs.defaultPdfViewMode, prefs.lastPdfViewMode)
      : 'dual'

    readyForLive = true
    for (const buffered of bufferedEvents.splice(0)) {
      applyIncomingProgress(buffered)
    }

    await nextTick()
    if (unmounted) return
    if (!isPdf.value) {
      initTextDualSync(data, true)
    }
  })

  onBeforeUnmount(() => {
    flushProgressSave()
    unmounted = true
    unsubscribeLiveProgress?.()
    unsubscribeLiveProgress = null
    dualSync?.destroy()
    dualSync = null
  })

  return {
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
  }
}
