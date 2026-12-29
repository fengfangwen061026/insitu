<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { Folder } from '@shared/types'
import { ROOT_FOLDER } from '@shared/types'
import AppIcon from '@renderer/components/AppIcon.vue'
import AssistantPanel from '@renderer/components/assistant/AssistantPanel.vue'
import ConfirmDialog, { type ConfirmDialogPayload } from '@renderer/components/common/ConfirmDialog.vue'
import MotionCollapse from '@renderer/components/common/MotionCollapse.vue'
import ShelfGettingStartedBar from '@renderer/components/onboarding/ShelfGettingStartedBar.vue'
import ShelfBulkBar from '@renderer/components/shelf/ShelfBulkBar.vue'
import ShelfDocList from '@renderer/components/shelf/ShelfDocList.vue'
import ShelfFolderSidebar from '@renderer/components/shelf/ShelfFolderSidebar.vue'
import ShelfHeader from '@renderer/components/shelf/ShelfHeader.vue'
import ShelfNotesModal from '@renderer/components/shelf/ShelfNotesModal.vue'
import { useShelfDragImport } from '@renderer/composables/useShelfDragImport'
import { useShelfSelection } from '@renderer/composables/useShelfSelection'
import {
  cleanShelfErrorMessage,
  filterShelfDocs,
  isEditableTarget,
  resolveContinueTranslateError,
  resolveDocFolderId
} from '@renderer/core/shelfHelpers'
import {
  assistantState,
  handleDocDeleted,
  importProgress,
  loadAll,
  openSettingsPage,
  refreshDocs,
  setAssistantScope,
  store,
  ui,
  validateAssistantScope
} from '@renderer/stores/app'
import { dismissSampleEntry, onboardingState, openSamplePreview } from '@renderer/stores/onboarding'
import { prefs } from '@renderer/stores/preferences'
import { isPrimaryMod } from '@renderer/utils/platform'
import { toast } from '@renderer/utils/toast'

interface ConfirmDialogState extends ConfirmDialogPayload {
  onConfirm: () => Promise<void>
}

const docSearch = ref('')
const assistantPanel = ref<InstanceType<typeof AssistantPanel> | null>(null)
const sidebarRef = ref<{ cancelEditors: () => void } | null>(null)
const bulkBarRef = ref<{ cancelCreate: () => void; dismissOnEscape: () => boolean } | null>(null)
const confirmDialog = ref<ConfirmDialogState | null>(null)
const confirmBusy = ref(false)
const notesModalOpen = ref(false)
const totalAnnotationsCount = computed(() =>
  store.docs.reduce((sum, item) => sum + (item.annotationCount ?? 0), 0)
)

const folderTree = computed(() => [{ id: 'all', name: '全部文件' }, ...store.folders])
const folderIdSet = computed(() => new Set(store.folders.map((f) => f.id)))

function docFolderId(doc: { folderId?: string }): string {
  return resolveDocFolderId(doc, folderIdSet.value)
}

const activeFolderName = computed(() => {
  if (ui.activeFolder === 'all') return '全部文件'
  return store.folders.find((f) => f.id === ui.activeFolder)?.name ?? '全部文件'
})

const filteredDocs = computed(() =>
  filterShelfDocs(store.docs, ui.activeFolder, folderIdSet.value, docSearch.value)
)
const folderDocs = computed(() => filteredDocs.value.folderDocs)
const visibleDocs = computed(() => filteredDocs.value.visibleDocs)

const activeImports = computed(() =>
  Object.entries(importProgress).filter(([, v]) => v.phase !== 'done' && v.phase !== 'error')
)

const boundDocId = computed(() =>
  assistantState.scope.type === 'doc' ? assistantState.scope.docId : null
)

/** 一键加入目标文件夹：自定义文件夹优先，「未分类」置后 */
const quickTargetFolders = computed<Folder[]>(() => {
  const custom = store.folders.filter((f) => f.id !== ROOT_FOLDER)
  const root = store.folders.find((f) => f.id === ROOT_FOLDER)
  return root ? [...custom, root] : custom
})

function folderCount(id: string): number {
  return id === 'all' ? store.docs.length : store.docs.filter((d) => docFolderId(d) === id).length
}

const {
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
} = useShelfSelection({
  visibleDocs,
  docFolderId,
  onCancelBulkCreate: () => bulkBarRef.value?.cancelCreate()
})

const {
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
} = useShelfDragImport({
  selectedDocIdSet,
  selectedVisibleDocs,
  moveDocsToFolder,
  removeDocFromSelection
})

function handleGlobalKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    if (confirmDialog.value) return
    if (bulkBarRef.value?.dismissOnEscape()) {
      return
    }
    if (isSelecting.value && !batchMoving.value && !isEditableTarget(e.target)) {
      exitSelectionMode()
    }
    return
  }

  if (isPrimaryMod(e) && e.key.toLowerCase() === 'a') {
    if (isSelecting.value && !batchMoving.value && !confirmDialog.value && !isEditableTarget(e.target)) {
      e.preventDefault()
      selectAllVisible()
    }
  }
}

function onFileCardClick(docId: string, event: MouseEvent): void {
  const target = event.target as HTMLElement | null
  if (target?.closest('button, input, .doc-actions, .doc-lead')) return
  if (isSelecting.value || isPrimaryMod(event) || event.shiftKey) {
    toggleDocSelection(docId, event)
    return
  }
  openDoc(docId)
}

function removeFolder(id: string, name: string): void {
  const count = folderCount(id)
  confirmDialog.value = {
    title: '删除文件夹',
    message:
      count > 0
        ? `文件夹「${name}」内还有 ${count} 个文件。删除后，这些文件会保留并自动移回「未分类」，是否继续？`
        : `确认删除文件夹「${name}」？`,
    confirmText: count > 0 ? '移回未分类并删除' : '删除',
    danger: true,
    onConfirm: async () => {
      store.folders = await window.electronAPI.foldersRemove({ id, moveDocsToRoot: count > 0 })
      validateAssistantScope()
      await refreshDocs()
      if (ui.activeFolder === id) ui.activeFolder = 'all'
      toast(count > 0 ? `已删除文件夹，${count} 个文件已移回「未分类」` : '已删除文件夹')
    }
  }
}

function removeDoc(id: string, name: string): void {
  confirmDialog.value = {
    title: '删除文档',
    message: `确认删除「${name}」？（包含译文与阅读进度，删除后不可恢复）`,
    confirmText: '删除',
    danger: true,
    onConfirm: async () => {
      await window.electronAPI.docsDelete(id)
      handleDocDeleted(id)
      await refreshDocs()
      toast('已删除')
    }
  }
}

async function runConfirmDialog(): Promise<void> {
  if (!confirmDialog.value || confirmBusy.value) return
  const action = confirmDialog.value.onConfirm
  confirmBusy.value = true
  try {
    await action()
    confirmDialog.value = null
  } catch (e) {
    toast(cleanShelfErrorMessage(e, '操作失败'), { tone: 'error' })
  } finally {
    confirmBusy.value = false
  }
}

function closeConfirmDialog(): void {
  if (confirmBusy.value) return
  confirmDialog.value = null
}

async function continueTranslate(id: string): Promise<void> {
  try {
    const updated = await window.electronAPI.docsContinue(id)
    await refreshDocs()
    const latest = updated ?? store.docs.find((d) => d.id === id)
    const errMsg = resolveContinueTranslateError(latest, importProgress[id])
    if (errMsg) {
      toast(errMsg, { tone: 'error' })
    }
  } catch (e) {
    toast(cleanShelfErrorMessage(e, '继续翻译失败，请检查网络连接或 AI 服务设置后重试'), { tone: 'error' })
    await refreshDocs()
  }
}

async function askDoc(id: string): Promise<void> {
  await setAssistantScope({ type: 'doc', docId: id })
  prefs.assistantOpen = true
  await nextTick()
  assistantPanel.value?.focusInput()
}

function openDoc(id: string): void {
  ui.openAnnotationsOnReaderLoad = false
  ui.currentDocId = id
  ui.activeView = 'reader'
}

function openDocWithNotes(id: string): void {
  ui.openAnnotationsOnReaderLoad = true
  ui.currentDocId = id
  ui.activeView = 'reader'
}

async function saveShelfAssistantNote(payload: { content: string; question?: string }): Promise<void> {
  if (assistantState.scope.type !== 'doc') return
  const docId = assistantState.scope.docId
  const noteBody = payload.question?.trim()
    ? `**问**：${payload.question.trim()}\n\n${payload.content.trim()}`
    : payload.content.trim()
  if (!noteBody) return
  try {
    const list = await window.electronAPI.annotationsUpsert({
      docId,
      kind: 'doc-note',
      source: 'assistant',
      color: 'green',
      quote: '',
      note: noteBody,
      paraIdx: -1,
      side: 'zh'
    })
    const meta = store.docs.find((d) => d.id === docId)
    if (meta) meta.annotationCount = list.length
    toast('已存入文档精读笔记')
  } catch (err) {
    toast(cleanShelfErrorMessage(err, '保存笔记失败'), { tone: 'error' })
  }
}

onMounted(async () => {
  window.addEventListener('keydown', handleGlobalKeydown)
  if (!store.loaded) await loadAll()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeydown)
})
</script>

<template>
  <div
    class="view shelf-view"
    @dragenter="onShelfDragEnter"
    @dragover="onShelfDragOver"
    @dragleave="onShelfDragLeave"
    @drop="onShelfFileDrop"
  >
    <ShelfFolderSidebar
      ref="sidebarRef"
      :folder-tree="folderTree"
      :active-folder="ui.activeFolder"
      :is-selecting="isSelecting"
      :selected-count="selectedCount"
      :batch-moving="batchMoving"
      :dragging-doc-count="draggingDocIds.length"
      :drag-over-folder-id="dragOverFolderId"
      :folder-count="folderCount"
      :already-all-in-folder="alreadyAllInFolder"
      :target-folder-title="targetFolderTitle"
      @select="ui.activeFolder = $event"
      @remove="removeFolder($event.id, $event.name)"
      @quick-add="moveSelectedToFolder"
      @drag-over="onFolderDragOver($event.event, $event.folderId)"
      @drag-leave="onFolderDragLeave($event.event, $event.folderId)"
      @drop="onFolderDrop($event.event, $event.folderId)"
    />

    <!-- 中间：书架主工作区 -->
    <section class="library-main" :class="{ 'file-drop-active': externalFileDragOver }">
      <Transition name="overlay-fade">
        <div v-if="externalFileDragOver" class="file-drop-overlay" aria-hidden="true">
          <div class="file-drop-card">
            <span class="file-drop-icon">
              <AppIcon name="plus" :size="22" />
            </span>
            <div class="file-drop-title">松开即可导入文档</div>
            <div class="file-drop-sub">支持 PDF、Word、PPT、EPUB、Markdown、网页、表格、纯文本与图片</div>
          </div>
        </div>
      </Transition>

      <ShelfHeader
        v-model:search="docSearch"
        :title="activeFolderName"
        :doc-count="visibleDocs.length"
        :importing="importing"
        :assistant-open="prefs.assistantOpen"
        :total-annotations="totalAnnotationsCount"
        @import-files="importFiles"
        @toggle-assistant="prefs.assistantOpen = !prefs.assistantOpen"
        @open-notes="notesModalOpen = true"
      />

      <ShelfGettingStartedBar
        :total-annotations="totalAnnotationsCount"
        @import-files="importFiles"
        @open-doc-notes="openDocWithNotes"
      />

      <MotionCollapse :open="isSelecting && visibleDocs.length > 0" unmount-on-close>
        <ShelfBulkBar
          ref="bulkBarRef"
          :visible-count="visibleDocs.length"
          :selected-count="selectedCount"
          :all-visible-selected="allVisibleSelected"
          :some-visible-selected="someVisibleSelected"
          :batch-moving="batchMoving"
          :quick-target-folders="quickTargetFolders"
          :already-all-in-folder="alreadyAllInFolder"
          :is-target-folder-disabled="isTargetFolderDisabled"
          :target-folder-title="targetFolderTitle"
          @toggle-select-all="toggleSelectAll"
          @clear-selection="clearSelection"
          @exit-selection="exitSelectionMode"
          @move-to-folder="moveSelectedToFolder"
          @created-and-move="handleBatchCreatedFolder"
          @start-create="sidebarRef?.cancelEditors()"
        />
      </MotionCollapse>

      <ShelfDocList
        :folder-docs-count="folderDocs.length"
        :visible-docs="visibleDocs"
        :active-imports="activeImports"
        :import-progress="importProgress"
        :importing="importing"
        :is-selecting="isSelecting"
        :selected-doc-id-set="selectedDocIdSet"
        :dragging-doc-id-set="draggingDocIdSet"
        :bound-doc-id="boundDocId"
        :show-sample-entry="!onboardingState.persisted.sampleDismissed"
        @import-files="importFiles"
        @clear-search="docSearch = ''"
        @card-click="onFileCardClick($event.docId, $event.event)"
        @toggle-select="toggleDocSelection($event.docId, $event.event)"
        @drag-start="onDocDragStart($event.event, $event.docId)"
        @drag-end="onDocDragEnd"
        @ask-doc="askDoc"
        @open-doc="openDoc"
        @open-doc-notes="openDocWithNotes"
        @continue-translate="continueTranslate"
        @remove-doc="removeDoc($event.id, $event.name)"
        @open-sample="openSamplePreview"
        @dismiss-sample="dismissSampleEntry"
        @open-recharge="ui.rechargeOpen = true"
        @open-account="openSettingsPage('account')"
      />
    </section>

    <Transition name="drawer-right">
      <AssistantPanel
        v-if="prefs.assistantOpen"
        ref="assistantPanel"
        can-save-note
        :active-folder-id="ui.activeFolder"
        @open-doc="openDoc"
        @save-note="void saveShelfAssistantNote($event)"
      />
    </Transition>

    <ShelfNotesModal
      :open="notesModalOpen"
      :docs="store.docs"
      @close="notesModalOpen = false"
      @open-doc-notes="openDocWithNotes"
    />

    <ConfirmDialog
      :dialog="confirmDialog"
      :busy="confirmBusy"
      @close="closeConfirmDialog"
      @confirm="runConfirmDialog"
    />
  </div>
</template>

<style scoped>
.shelf-view {
  background: var(--bg-surface);
  overflow: hidden;
}

.library-main {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
}

.file-drop-overlay {
  position: absolute;
  inset: 12px;
  z-index: 30;
  border-radius: var(--radius-lg);
  border: 2px dashed var(--accent);
  background: color-mix(in srgb, var(--bg-surface) 88%, var(--accent-soft));
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  backdrop-filter: blur(5px);
  animation: motion-breath-glow var(--dur-breath) var(--ease-breath) infinite;
}

.file-drop-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 24px 32px;
  text-align: center;
  color: var(--accent-ink);
  animation: motion-spring-up 0.34s var(--ease-spring-snappy);
}

.file-drop-icon {
  width: 44px;
  height: 44px;
  border-radius: 13px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-ring);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  animation: motion-breath-float 2.4s var(--ease-breath) infinite;
}

.file-drop-title {
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: var(--weight-semibold);
}

.file-drop-sub {
  font-size: var(--text-sm);
  color: var(--ink-muted);
  max-width: 420px;
  line-height: var(--leading-relaxed);
}
</style>
