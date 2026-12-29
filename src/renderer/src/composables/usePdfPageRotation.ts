import { computed, reactive, ref, watch, type Ref } from 'vue'
import { normalizePdfRotation, type DocData, type PdfPageRotation } from '@shared/types'
import { cleanIpcError, refreshDocs } from '@renderer/stores/app'
import { toast } from '@renderer/utils/toast'

interface UsePdfPageRotationOptions {
  doc: Ref<DocData | null>
  isPdf: Ref<boolean>
  currentPdfPage: Ref<number>
  isLiveTranslating: Ref<boolean>
  /** 从当前已加载 PDF 渲染器获取实际基准旋转角（兼容缺失 rotation 的旧文档） */
  getBaseRotation?: (page: number) => PdfPageRotation | undefined
  onDocUpdated: (updated: DocData) => void
}

/**
 * PDF 单页手动旋转预览与定向重识别状态管理：
 * - 点击向左/向右旋转 90° 时仅更新前端预览角（毫秒级重绘，不触发 OCR/LLM）；
 * - 确认后通过 IPC `docs:rotatePdfPage` 仅重建目标单页并增量补翻。
 */
export function usePdfPageRotation(options: UsePdfPageRotationOptions) {
  const previewRotations = reactive<Record<number, PdfPageRotation>>({})
  const applyingPage = ref<number | null>(null)

  watch(
    () => options.doc.value?.id,
    () => {
      for (const key of Object.keys(previewRotations)) delete previewRotations[Number(key)]
      applyingPage.value = null
    }
  )

  function getPersistedRotation(page: number): PdfPageRotation {
    const renderedBase = options.getBaseRotation?.(page)
    if (renderedBase !== undefined) return renderedBase
    const info = options.doc.value?.pdfPages?.find((item) => item.page === page)
    return normalizePdfRotation(info?.rotation ?? 0)
  }

  function rotateCurrentPage(delta: 90 | 270): void {
    if (!options.isPdf.value || !options.doc.value || applyingPage.value !== null) return
    const page = options.currentPdfPage.value
    if (!Number.isInteger(page) || page < 1) return
    const persisted = getPersistedRotation(page)
    const current = previewRotations[page] ?? persisted
    const next = normalizePdfRotation(current + delta)
    if (next === persisted) {
      delete previewRotations[page]
    } else {
      previewRotations[page] = next
    }
  }

  const pendingPage = computed<number | null>(() => {
    const cur = options.currentPdfPage.value
    if (previewRotations[cur] !== undefined) return cur
    const keys = Object.keys(previewRotations)
      .map(Number)
      .filter((n) => Number.isInteger(n) && n >= 1)
      .sort((a, b) => a - b)
    return keys[0] ?? null
  })

  function resetPreview(page?: number): void {
    if (applyingPage.value !== null) return
    const target = page ?? pendingPage.value
    if (target === null) return
    delete previewRotations[target]
  }

  async function applyPreview(page?: number): Promise<void> {
    const targetDoc = options.doc.value
    const targetPage = page ?? pendingPage.value
    if (!targetDoc || targetPage === null || applyingPage.value !== null) return
    const targetRotation = previewRotations[targetPage]
    if (targetRotation === undefined) return
    if (options.isLiveTranslating.value) {
      toast('文档正在翻译中，请先暂停或等待翻译完成后再调整页面方向', { tone: 'error' })
      return
    }

    const docId = targetDoc.id
    applyingPage.value = targetPage
    try {
      const updated = await window.electronAPI.docsRotatePdfPage({
        docId,
        page: targetPage,
        rotation: targetRotation
      })
      if (options.doc.value?.id !== docId) return
      delete previewRotations[targetPage]
      if (updated) {
        options.onDocUpdated(updated)
        void refreshDocs()
        if (updated.translationError) {
          toast(`第 ${targetPage} 页方向已保存，但补翻暂停：${updated.translationError}`, { tone: 'error' })
        } else {
          toast(`第 ${targetPage} 页已按新方向重新识别并更新译文`)
        }
      }
    } catch (err) {
      toast(cleanIpcError(err), { tone: 'error' })
    } finally {
      if (applyingPage.value === targetPage) applyingPage.value = null
    }
  }

  return {
    previewRotations,
    applyingPage,
    pendingPage,
    rotateCurrentPage,
    resetPreview,
    applyPreview
  }
}
