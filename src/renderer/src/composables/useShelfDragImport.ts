import { computed, ref, type ComputedRef } from 'vue'
import type { DocMeta } from '@shared/types'
import { ROOT_FOLDER } from '@shared/types'
import { cleanShelfErrorMessage } from '@renderer/core/shelfHelpers'
import { refreshDocs, store, ui } from '@renderer/stores/app'
import { toast } from '@renderer/utils/toast'

interface UseShelfDragImportOptions {
  selectedDocIdSet: ComputedRef<Set<string>>
  selectedVisibleDocs: ComputedRef<DocMeta[]>
  moveDocsToFolder: (docIds: string[], folderId: string) => Promise<boolean>
  removeDocFromSelection: (docId: string) => void
}

/** 书架文件导入（文件选择器 + 外部拖入）与内部文档拖拽归类到文件夹 */
export function useShelfDragImport(options: UseShelfDragImportOptions) {
  const importing = ref(false)
  const externalFileDragOver = ref(false)
  const draggingDocIds = ref<string[]>([])
  const dragOverFolderId = ref<string | null>(null)
  const draggingDocIdSet = computed(() => new Set(draggingDocIds.value))

  let externalDragDepth = 0
  let pickingFiles = false

  async function importFilePaths(paths: string[]): Promise<void> {
    if (!paths.length || importing.value) return
    importing.value = true
    try {
      const folderId = ui.activeFolder === 'all' ? ROOT_FOLDER : ui.activeFolder
      const metas = await window.electronAPI.docsImport({ paths, folderId })
      for (const meta of metas) {
        const existing = store.docs.findIndex((doc) => doc.id === meta.id)
        if (existing < 0) store.docs.unshift(meta)
      }
      const skippedAutoTranslate = metas.length > 0 && metas.every((m) => m.translationStatus === 'pending')
      toast(
        skippedAutoTranslate
          ? metas.length === 1
            ? `已导入「${metas[0].name}」（未开启自动翻译，稍后可按需点击翻译）`
            : `已导入 ${metas.length} 个文件（未开启自动翻译，稍后可按需点击翻译）`
          : metas.length === 1
            ? `已导入「${metas[0].name}」，正在翻译中，可直接打开边翻边看`
            : `已导入 ${metas.length} 个文件，正在翻译中，可直接打开边翻边看`
      )
    } catch (e) {
      toast(cleanShelfErrorMessage(e, '导入失败，请重试'), { tone: 'error' })
      await refreshDocs()
    } finally {
      importing.value = false
    }
  }

  async function importFiles(): Promise<void> {
    if (importing.value || pickingFiles) return
    pickingFiles = true
    try {
      const paths = await window.electronAPI.pickFiles()
      if (!paths.length) return
      await importFilePaths(paths)
    } catch (e) {
      toast(cleanShelfErrorMessage(e, '选择文件失败，请重试'), { tone: 'error' })
    } finally {
      pickingFiles = false
    }
  }

  function isExternalFileDrag(e: DragEvent): boolean {
    if (draggingDocIds.value.length > 0) return false
    const types = e.dataTransfer?.types
    return Boolean(types && Array.from(types).includes('Files'))
  }

  function onShelfDragEnter(e: DragEvent): void {
    if (!isExternalFileDrag(e)) return
    e.preventDefault()
    externalDragDepth++
    externalFileDragOver.value = true
  }

  function onShelfDragOver(e: DragEvent): void {
    if (!isExternalFileDrag(e)) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    externalFileDragOver.value = true
  }

  function onShelfDragLeave(e: DragEvent): void {
    if (!externalFileDragOver.value) return
    e.preventDefault()
    externalDragDepth = Math.max(0, externalDragDepth - 1)
    if (externalDragDepth === 0) externalFileDragOver.value = false
  }

  async function onShelfFileDrop(e: DragEvent): Promise<void> {
    if (!isExternalFileDrag(e)) return
    e.preventDefault()
    externalDragDepth = 0
    externalFileDragOver.value = false
    const files = Array.from(e.dataTransfer?.files ?? [])
    const paths = files
      .map((file) => {
        try {
          return window.electronAPI.getPathForFile(file)
        } catch {
          return ''
        }
      })
      .filter((p): p is string => Boolean(p))
    if (paths.length === 0) return
    await importFilePaths(paths)
  }

  async function moveDoc(id: string, folderId: string): Promise<boolean> {
    const doc = store.docs.find((d) => d.id === id)
    if (doc && doc.folderId === folderId) return true
    try {
      await window.electronAPI.docsMove({ id, folderId })
      await refreshDocs()
      const targetName = store.folders.find((f) => f.id === folderId)?.name ?? '未分类'
      toast(`已移至「${targetName}」`)
      return true
    } catch (e) {
      toast(cleanShelfErrorMessage(e, '移动文件失败'), { tone: 'error' })
      await refreshDocs()
      return false
    }
  }

  function onDocDragStart(e: DragEvent, docId: string): void {
    const target = e.target as HTMLElement | null
    if (target?.closest('button, input')) {
      e.preventDefault()
      return
    }
    if (options.selectedDocIdSet.value.has(docId) && options.selectedVisibleDocs.value.length > 1) {
      draggingDocIds.value = options.selectedVisibleDocs.value.map((d) => d.id)
    } else {
      draggingDocIds.value = [docId]
    }
    if (e.dataTransfer) {
      e.dataTransfer.setData('text/plain', draggingDocIds.value.join(','))
      e.dataTransfer.effectAllowed = 'move'
    }
  }

  function onDocDragEnd(): void {
    draggingDocIds.value = []
    dragOverFolderId.value = null
  }

  function onFolderDragOver(e: DragEvent, folderId: string): void {
    if (folderId === 'all' || draggingDocIds.value.length === 0) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    dragOverFolderId.value = folderId
  }

  function onFolderDragLeave(e: DragEvent, folderId: string): void {
    if (dragOverFolderId.value !== folderId) return
    const current = e.currentTarget as HTMLElement | null
    const related = e.relatedTarget as Node | null
    if (current && related && current.contains(related)) return
    dragOverFolderId.value = null
  }

  async function onFolderDrop(e: DragEvent, folderId: string): Promise<void> {
    if (folderId === 'all' || draggingDocIds.value.length === 0) return
    const ids = draggingDocIds.value
    e.preventDefault()
    e.stopPropagation()
    draggingDocIds.value = []
    dragOverFolderId.value = null
    if (ids.length === 1) {
      const moved = await moveDoc(ids[0], folderId)
      if (moved) {
        options.removeDocFromSelection(ids[0])
      }
      return
    }
    await options.moveDocsToFolder(ids, folderId)
  }

  return {
    importing,
    externalFileDragOver,
    draggingDocIds,
    draggingDocIdSet,
    dragOverFolderId,
    importFiles,
    onShelfDragEnter,
    onShelfDragOver,
    onShelfDragLeave,
    onShelfFileDrop,
    onDocDragStart,
    onDocDragEnd,
    onFolderDragOver,
    onFolderDragLeave,
    onFolderDrop
  }
}
