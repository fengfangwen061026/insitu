import { computed, ref, watch, type ComputedRef } from 'vue'
import type { DocMeta, Folder } from '@shared/types'
import {
  cleanShelfErrorMessage,
  computeNextSelection,
  formatBatchMoveToast
} from '@renderer/core/shelfHelpers'
import { refreshDocs, store, ui } from '@renderer/stores/app'
import { toast } from '@renderer/utils/toast'

interface UseShelfSelectionOptions {
  visibleDocs: ComputedRef<DocMeta[]>
  docFolderId: (doc: { folderId?: string }) => string
  onCancelBulkCreate: () => void
}

/** 书架多选状态、Shift 区间连选与批量移入文件夹逻辑 */
export function useShelfSelection(options: UseShelfSelectionOptions) {
  const selectionMode = ref(false)
  const selectedDocIds = ref<string[]>([])
  const lastSelectedDocId = ref<string | null>(null)
  const batchMoving = ref(false)

  const selectedDocIdSet = computed(() => new Set(selectedDocIds.value))
  const selectedVisibleDocs = computed(() =>
    options.visibleDocs.value.filter((d) => selectedDocIdSet.value.has(d.id))
  )
  const selectedCount = computed(() => selectedVisibleDocs.value.length)
  const isSelecting = computed(() => selectionMode.value || selectedCount.value > 0)
  const allVisibleSelected = computed(
    () => options.visibleDocs.value.length > 0 && selectedCount.value === options.visibleDocs.value.length
  )
  const someVisibleSelected = computed(
    () => selectedCount.value > 0 && selectedCount.value < options.visibleDocs.value.length
  )

  function clearSelection(): void {
    if (batchMoving.value) return
    selectedDocIds.value = []
    lastSelectedDocId.value = null
    options.onCancelBulkCreate()
  }

  function exitSelectionMode(): void {
    selectionMode.value = false
    selectedDocIds.value = []
    lastSelectedDocId.value = null
    options.onCancelBulkCreate()
  }

  watch(
    () => ui.activeFolder,
    () => {
      exitSelectionMode()
    }
  )

  watch(options.visibleDocs, (docs) => {
    if (selectedDocIds.value.length > 0) {
      const valid = new Set(docs.map((d) => d.id))
      const next = selectedDocIds.value.filter((id) => valid.has(id))
      if (next.length !== selectedDocIds.value.length) {
        selectedDocIds.value = next
      }
    }
    if (lastSelectedDocId.value && !docs.some((d) => d.id === lastSelectedDocId.value)) {
      lastSelectedDocId.value = null
    }
    if (docs.length === 0 && selectionMode.value) {
      exitSelectionMode()
    }
  })

  function alreadyAllInFolder(folderId: string): boolean {
    return selectedCount.value > 0 && selectedVisibleDocs.value.every((d) => options.docFolderId(d) === folderId)
  }

  function movableCountForFolder(folderId: string): number {
    return selectedVisibleDocs.value.filter((d) => options.docFolderId(d) !== folderId).length
  }

  function isTargetFolderDisabled(folderId: string): boolean {
    return batchMoving.value || selectedCount.value === 0 || alreadyAllInFolder(folderId)
  }

  function targetFolderTitle(folder: { id: string; name: string }): string {
    if (selectedCount.value === 0) return '请先勾选要加入文件夹的文件'
    if (alreadyAllInFolder(folder.id)) return `所选文件已在「${folder.name}」中`
    const movable = movableCountForFolder(folder.id)
    return movable < selectedCount.value
      ? `一键将 ${movable} 个文件加入「${folder.name}」（其余已在目标文件夹）`
      : `一键将 ${selectedCount.value} 个文件加入「${folder.name}」`
  }

  function selectAllVisible(): void {
    const docs = options.visibleDocs.value
    selectedDocIds.value = docs.map((d) => d.id)
    lastSelectedDocId.value = docs[docs.length - 1]?.id ?? null
  }

  function toggleSelectAll(): void {
    if (batchMoving.value) return
    if (allVisibleSelected.value) {
      selectedDocIds.value = []
      lastSelectedDocId.value = null
    } else {
      selectAllVisible()
    }
  }

  function toggleDocSelection(docId: string, event?: MouseEvent): void {
    if (batchMoving.value) return
    selectionMode.value = true
    selectedDocIds.value = computeNextSelection(
      options.visibleDocs.value.map((d) => d.id),
      selectedDocIds.value,
      lastSelectedDocId.value,
      docId,
      Boolean(event?.shiftKey)
    )
    lastSelectedDocId.value = docId
  }

  function removeDocFromSelection(docId: string): void {
    if (!selectedDocIdSet.value.has(docId)) return
    const remaining = selectedDocIds.value.filter((id) => id !== docId)
    if (remaining.length === 0) {
      exitSelectionMode()
    } else {
      selectedDocIds.value = remaining
    }
  }

  async function moveDocsToFolder(
    docIds: string[],
    folderId: string,
    moveOpts?: { clearSelectionOnMove?: boolean; createdFolderName?: string }
  ): Promise<boolean> {
    const uniqueIds = [...new Set(docIds)]
    if (uniqueIds.length === 0 || batchMoving.value) return false
    batchMoving.value = true
    try {
      const res = await window.electronAPI.docsMoveBatch({ ids: uniqueIds, folderId })
      await refreshDocs()
      const targetName =
        moveOpts?.createdFolderName ?? store.folders.find((f) => f.id === folderId)?.name ?? '未分类'
      toast(formatBatchMoveToast(res, targetName, moveOpts?.createdFolderName))

      if (moveOpts?.clearSelectionOnMove !== false && (res.movedIds.length > 0 || res.skippedIds.length === 0)) {
        exitSelectionMode()
      }
      return res.movedIds.length > 0
    } catch (e) {
      toast(cleanShelfErrorMessage(e, '批量加入文件夹失败'))
      await refreshDocs()
      return false
    } finally {
      batchMoving.value = false
    }
  }

  async function moveSelectedToFolder(folderId: string): Promise<void> {
    if (selectedCount.value === 0 || batchMoving.value) return
    const ids = selectedVisibleDocs.value.map((d) => d.id)
    await moveDocsToFolder(ids, folderId)
  }

  async function handleBatchCreatedFolder(folder: Folder): Promise<void> {
    const ids = selectedVisibleDocs.value.map((d) => d.id)
    await moveDocsToFolder(ids, folder.id, { createdFolderName: folder.name })
  }

  return {
    batchMoving,
    selectedDocIdSet,
    selectedVisibleDocs,
    selectedCount,
    isSelecting,
    allVisibleSelected,
    someVisibleSelected,
    alreadyAllInFolder,
    isTargetFolderDisabled,
    targetFolderTitle,
    clearSelection,
    exitSelectionMode,
    selectAllVisible,
    toggleSelectAll,
    toggleDocSelection,
    removeDocFromSelection,
    moveDocsToFolder,
    moveSelectedToFolder,
    handleBatchCreatedFolder
  }
}
