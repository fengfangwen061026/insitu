<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import type { Folder } from '@shared/types'
import { ROOT_FOLDER } from '@shared/types'
import { buildFolderTree, type FolderTreeNode } from '@shared/wordbooks'
import { useSlidingIndicator } from '@renderer/composables/useSlidingIndicator'
import { refreshFolders, store } from '@renderer/stores/app'
import { toast } from '@renderer/utils/toast'
import AppIcon from '@renderer/components/AppIcon.vue'
import SidebarAccountDock from '@renderer/components/commercial/SidebarAccountDock.vue'
import MotionCollapse from '@renderer/components/common/MotionCollapse.vue'
import UrlImportModal from '@renderer/components/shelf/UrlImportModal.vue'

interface FolderNavItem {
  id: string
  name: string
  parentId?: string | null
  order?: number
  depth?: number
}

const props = defineProps<{
  folderTree: FolderNavItem[]
  activeFolder: string
  isSelecting: boolean
  selectedCount: number
  batchMoving: boolean
  draggingDocCount: number
  dragOverFolderId: string | null
  folderCount: (id: string) => number
  alreadyAllInFolder: (folderId: string) => boolean
  targetFolderTitle: (folder: FolderNavItem) => string
}>()

const emit = defineEmits<{
  select: [id: string]
  remove: [payload: { id: string; name: string }]
  quickAdd: [folderId: string]
  dragOver: [payload: { event: DragEvent; folderId: string }]
  dragLeave: [payload: { event: DragEvent; folderId: string }]
  drop: [payload: { event: DragEvent; folderId: string }]
}>()

const expandedFolders = ref(new Set<string>())
const createParentId = ref<string | null>(null)
const showUrlImport = ref(false)

const folderRows = computed<FolderNavItem[]>(() => {
  const custom = props.folderTree.filter((folder) => folder.id !== 'all') as Folder[]
  const rows: FolderNavItem[] = [{ id: 'all', name: '全部文件', depth: 0 }]
  const visit = (nodes: FolderTreeNode[]): void => {
    for (const node of nodes) {
      rows.push({ ...node.folder, depth: node.depth })
      if (expandedFolders.value.has(node.folder.id)) visit(node.children)
    }
  }
  visit(buildFolderTree(custom))
  return rows
})

const creatingFolder = ref(false)
const createFolderName = ref('')
const createFolderError = ref('')
const createInputRef = ref<HTMLInputElement | null>(null)
const renamingFolderId = ref<string | null>(null)
const renameFolderName = ref('')
const renameFolderError = ref('')
const folderSubmitting = ref(false)
const folderListRef = ref<HTMLElement | null>(null)

const {
  indicatorStyle: railStyle,
  indicatorAnimated: railAnimated
} = useSlidingIndicator({
  containerRef: folderListRef,
  activeSelector: '.folder-item.active',
  mode: 'rail',
  deps: () => [props.activeFolder, props.folderTree.length, renamingFolderId.value, creatingFolder.value]
})

let renameInputEl: HTMLInputElement | null = null

function setRenameInputRef(el: unknown): void {
  renameInputEl = el instanceof HTMLInputElement ? el : null
}

function errorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error) || !err.message) return fallback
  const cleaned = err.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '').trim()
  return cleaned || fallback
}

function isCustomFolder(id: string): boolean {
  return id !== 'all' && id !== ROOT_FOLDER
}

function toggleFolder(id: string): void {
  const next = new Set(expandedFolders.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedFolders.value = next
}

function hasChildren(id: string): boolean {
  return props.folderTree.some((folder) => folder.parentId === id)
}

function onSelectFolder(id: string): void {
  if (renamingFolderId.value === id || props.batchMoving) return
  emit('select', id)
}

async function startCreateFolder(parentId: string | null = null): Promise<void> {
  cancelRenameFolder()
  createParentId.value = parentId
  if (!creatingFolder.value) {
    creatingFolder.value = true
    createFolderName.value = ''
    createFolderError.value = ''
  }
  await nextTick()
  createInputRef.value?.focus()
  createInputRef.value?.scrollIntoView({ block: 'nearest' })
}

function cancelCreateFolder(): void {
  creatingFolder.value = false
  createFolderName.value = ''
  createFolderError.value = ''
}

async function submitCreateFolder(): Promise<void> {
  if (folderSubmitting.value) return
  const trimmed = createFolderName.value.trim()
  if (!trimmed) {
    createFolderError.value = '请输入文件夹名称'
    await nextTick()
    createInputRef.value?.focus()
    return
  }
  folderSubmitting.value = true
  createFolderError.value = ''
  try {
    const created = await window.electronAPI.foldersCreate({ name: trimmed, parentId: createParentId.value })
    await refreshFolders()
    cancelCreateFolder()
    toast(`已创建文件夹「${created.name}」`)
  } catch (e) {
    createFolderError.value = errorMessage(e, '创建文件夹失败')
    await nextTick()
    createInputRef.value?.focus()
  } finally {
    folderSubmitting.value = false
  }
}

function onCreateKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    cancelCreateFolder()
  } else if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault()
    void submitCreateFolder()
  }
}

async function startRenameFolder(id: string, oldName: string): Promise<void> {
  if (!isCustomFolder(id)) return
  cancelCreateFolder()
  renamingFolderId.value = id
  renameFolderName.value = oldName
  renameFolderError.value = ''
  await nextTick()
  renameInputEl?.focus()
  renameInputEl?.select()
}

function cancelRenameFolder(): void {
  renamingFolderId.value = null
  renameFolderName.value = ''
  renameFolderError.value = ''
}

async function submitRenameFolder(): Promise<void> {
  const id = renamingFolderId.value
  if (!id || folderSubmitting.value) return
  const trimmed = renameFolderName.value.trim()
  if (!trimmed) {
    renameFolderError.value = '请输入文件夹名称'
    await nextTick()
    renameInputEl?.focus()
    return
  }
  const current = store.folders.find((f) => f.id === id)
  if (current && current.name === trimmed) {
    cancelRenameFolder()
    return
  }
  folderSubmitting.value = true
  renameFolderError.value = ''
  try {
    store.folders = await window.electronAPI.foldersRename({ id, name: trimmed })
    cancelRenameFolder()
    toast('已重命名文件夹')
  } catch (e) {
    renameFolderError.value = errorMessage(e, '重命名失败')
    await nextTick()
    renameInputEl?.focus()
  } finally {
    folderSubmitting.value = false
  }
}

function onRenameKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    cancelRenameFolder()
  } else if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault()
    void submitRenameFolder()
  }
}

function onRemoveFolder(id: string, name: string): void {
  if (!isCustomFolder(id)) return
  cancelEditors()
  emit('remove', { id, name })
}

function cancelEditors(): void {
  cancelCreateFolder()
  cancelRenameFolder()
}

defineExpose({ cancelEditors })
</script>

<template>
  <aside class="folders-sidebar">
    <div class="sidebar-folders" data-tour="shelf-sidebar">
    <div class="sidebar-head">
      <span class="sidebar-label">文库目录</span>
      <div class="sidebar-actions">
        <button class="btn btn-ghost btn-sm sidebar-add-btn" type="button" title="从网页或论文链接导入" @click="showUrlImport = true"><AppIcon name="download" :size="14" /></button>
        <button
          class="btn btn-ghost btn-sm sidebar-add-btn"
          type="button"
          title="新建文件夹"
          :disabled="folderSubmitting"
          @click="startCreateFolder(null)"
        >
          <AppIcon name="folder-plus" :size="14" />
          <span>新建</span>
        </button>
      </div>
    </div>

    <div ref="folderListRef" class="folder-list motion-rail-list">
      <span
        class="motion-rail-indicator"
        :class="{ 'no-animate': !railAnimated }"
        :style="railStyle"
        aria-hidden="true"
      />
      <div
        v-for="f in folderRows"
        :key="f.id"
        class="folder-item"
        :style="{ paddingLeft: `${10 + (f.depth ?? 0) * 18}px` }"
        :class="{
          active: activeFolder === f.id,
          custom: isCustomFolder(f.id),
          'no-ops': isSelecting,
          editing: renamingFolderId === f.id,
          'drop-target': dragOverFolderId === f.id
        }"
        @click="onSelectFolder(f.id)"
        @dblclick="isCustomFolder(f.id) && startRenameFolder(f.id, f.name)"
        @dragover="emit('dragOver', { event: $event, folderId: f.id })"
        @dragleave="emit('dragLeave', { event: $event, folderId: f.id })"
        @drop="emit('drop', { event: $event, folderId: f.id })"
      >
        <template v-if="renamingFolderId === f.id">
          <div class="folder-editor" @click.stop>
            <div class="folder-editor-row">
              <input
                :ref="setRenameInputRef"
                v-model="renameFolderName"
                class="folder-input"
                maxlength="60"
                :disabled="folderSubmitting"
                placeholder="文件夹名称"
                @input="renameFolderError = ''"
                @keydown="onRenameKeydown"
              />
              <button
                type="button"
                class="icon-btn ok"
                title="保存"
                :disabled="folderSubmitting"
                @mousedown.prevent
                @click.stop="submitRenameFolder"
              >
                <AppIcon name="check" :size="13" />
              </button>
              <button
                type="button"
                class="icon-btn"
                title="取消"
                :disabled="folderSubmitting"
                @mousedown.prevent
                @click.stop="cancelRenameFolder"
              >
                <AppIcon name="close" :size="13" />
              </button>
            </div>
            <div v-if="renameFolderError" class="folder-error">{{ renameFolderError }}</div>
          </div>
        </template>
        <template v-else>
          <button v-if="hasChildren(f.id)" type="button" class="folder-toggle" :title="expandedFolders.has(f.id) ? '折叠' : '展开'" @click.stop="toggleFolder(f.id)"><AppIcon :name="expandedFolders.has(f.id) ? 'chevron-down' : 'arrow-right'" :size="12" /></button>
          <span v-else class="folder-toggle-spacer" />
          <span class="folder-icon">
            <AppIcon :name="f.id === 'all' ? 'layers' : (activeFolder === f.id ? 'folder-open' : 'folder')" :size="15" />
          </span>
          <span class="folder-name" :title="f.name">{{ f.name }}</span>
          <span v-if="dragOverFolderId === f.id && draggingDocCount > 1" class="drop-count">
            移入 {{ draggingDocCount }} 个
          </span>
          <button
            v-else-if="selectedCount > 0 && f.id !== 'all' && !alreadyAllInFolder(f.id)"
            type="button"
            class="folder-quick-add"
            :disabled="batchMoving"
            :title="targetFolderTitle(f)"
            @click.stop="emit('quickAdd', f.id)"
          >
            ＋加入
          </button>
          <template v-else>
            <span class="cnt">{{ folderCount(f.id) }}</span>
            <span v-if="isCustomFolder(f.id) && !isSelecting" class="folder-ops">
              <button v-if="isCustomFolder(f.id)" type="button" title="新建子文件夹" @click.stop="startCreateFolder(f.id)"><AppIcon name="folder-plus" :size="12" /></button>
              <button type="button" title="重命名" @click.stop="startRenameFolder(f.id, f.name)">
                <AppIcon name="edit" :size="12" />
              </button>
              <button type="button" title="删除" @click.stop="onRemoveFolder(f.id, f.name)">
                <AppIcon name="trash" :size="12" />
              </button>
            </span>
          </template>
        </template>
      </div>

      <MotionCollapse :open="creatingFolder" unmount-on-close>
        <div class="folder-item editing create-row">
          <div class="folder-editor" @click.stop>
            <div class="folder-editor-row">
              <input
                ref="createInputRef"
                v-model="createFolderName"
                class="folder-input"
                maxlength="60"
                :disabled="folderSubmitting"
                placeholder="输入新文件夹名称…"
                @input="createFolderError = ''"
                @keydown="onCreateKeydown"
              />
              <button
                type="button"
                class="icon-btn ok"
                title="创建"
                :disabled="folderSubmitting"
                @mousedown.prevent
                @click.stop="submitCreateFolder"
              >
                <AppIcon name="check" :size="13" />
              </button>
              <button
                type="button"
                class="icon-btn"
                title="取消"
                :disabled="folderSubmitting"
                @mousedown.prevent
                @click.stop="cancelCreateFolder"
              >
                <AppIcon name="close" :size="13" />
              </button>
            </div>
            <div v-if="createFolderError" class="folder-error">{{ createFolderError }}</div>
          </div>
        </div>
      </MotionCollapse>
    </div>
    </div>

    <div class="sidebar-foot">
      <span class="sidebar-tip">拖拽右侧文档可移动至文件夹</span>
    </div>
    <SidebarAccountDock />
    <UrlImportModal :open="showUrlImport" :folder-id="activeFolder !== 'all' ? activeFolder : undefined" @close="showUrlImport = false" />
  </aside>
</template>

<style scoped>
.folders-sidebar {
  width: 236px;
  flex-shrink: 0;
  background: var(--bg-sidebar);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.sidebar-folders {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.sidebar-head {
  height: 56px;
  padding: 0 14px 0 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}

.sidebar-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.folder-toggle, .folder-toggle-spacer {
  width: 14px;
  height: 18px;
  flex: 0 0 14px;
  display: inline-grid;
  place-items: center;
}

.folder-toggle {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--ink-muted);
  cursor: pointer;
}

.folder-toggle:hover { color: var(--ink-primary); }

.sidebar-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  letter-spacing: var(--tracking-wider);
  text-transform: uppercase;
  color: var(--ink-muted);
}

.sidebar-add-btn {
  padding: 4px 8px;
  font-size: var(--text-xs);
  color: var(--ink-secondary);
}

.folder-list {
  flex: 1;
  min-height: 0;
  padding: 2px 10px 12px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.folder-item {
  position: relative;
  padding: 8px 10px 8px 12px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  font-size: var(--text-sm);
  line-height: var(--leading-snug);
  display: flex;
  align-items: center;
  gap: 9px;
  color: var(--ink-secondary);
  user-select: none;
  border: 1px solid transparent;
  transition:
    background-color 0.2s var(--ease-decel),
    color 0.18s var(--ease-decel),
    border-color 0.2s var(--ease-decel),
    box-shadow 0.22s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.folder-item:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.folder-item:not(.editing):active {
  transform: scale(0.982);
  transition-duration: var(--dur-press);
}

.folder-item.active {
  background: var(--bg-elevated);
  color: var(--ink-primary);
  font-weight: var(--weight-semibold);
  border-color: var(--border-subtle);
  box-shadow: var(--shadow-xs);
}

.folder-item.active .folder-icon {
  color: var(--accent);
}

.folder-item.editing {
  background: var(--bg-elevated);
  border-color: var(--border-default);
  cursor: default;
  padding: 6px 8px;
}

.folder-item.drop-target {
  background: var(--accent-soft-strong);
  border-color: var(--accent);
  border-style: dashed;
  color: var(--accent-ink);
  transform: scale(1.015);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.folder-icon {
  display: inline-flex;
  color: var(--ink-muted);
  flex-shrink: 0;
}

.folder-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.folder-item .cnt {
  margin-left: auto;
  flex-shrink: 0;
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  color: var(--ink-muted);
  font-weight: var(--weight-medium);
}

.folder-ops {
  display: none;
  margin-left: auto;
  flex-shrink: 0;
  gap: 2px;
}

.folder-item.custom:not(.no-ops):hover .cnt,
.folder-item.custom:not(.no-ops):focus-within .cnt {
  display: none;
}

.folder-item.custom:not(.no-ops):hover .folder-ops,
.folder-item.custom:not(.no-ops):focus-within .folder-ops {
  display: inline-flex;
}

.folder-quick-add {
  margin-left: auto;
  flex-shrink: 0;
  border: 1px solid var(--accent-ring);
  background: var(--accent-soft);
  color: var(--accent-ink);
  border-radius: 999px;
  padding: 2px 8px;
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
  line-height: var(--leading-snug);
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}

.folder-quick-add:hover:not(:disabled) {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--ink-inverse);
}

.folder-quick-add:disabled {
  opacity: 0.55;
  cursor: default;
}

.drop-count {
  margin-left: auto;
  flex-shrink: 0;
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--accent-ink);
  background: var(--bg-elevated);
  border: 1px solid var(--accent-ring);
  border-radius: 999px;
  padding: 1px 7px;
}

.folder-ops button {
  border: none;
  background: transparent;
  cursor: pointer;
  color: var(--ink-muted);
  width: 22px;
  height: 22px;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background 0.14s, color 0.14s;
}

.folder-ops button:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.folder-editor {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.folder-editor-row {
  display: flex;
  align-items: center;
  gap: 4px;
}

.folder-input {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--accent);
  border-radius: 6px;
  padding: 4px 8px;
  font-size: var(--text-sm);
  color: var(--ink-primary);
  background: var(--bg-surface);
  outline: none;
  box-shadow: 0 0 0 2px var(--accent-ring);
}

.icon-btn {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--ink-secondary);
  border-radius: 6px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.icon-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.icon-btn.ok {
  border-color: transparent;
  background: var(--accent);
  color: var(--ink-inverse);
}

.icon-btn.ok:hover:not(:disabled) {
  background: var(--accent-hover);
}

.icon-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.folder-error {
  font-size: var(--text-xs);
  color: var(--danger);
  padding: 0 2px;
}

.sidebar-foot {
  padding: 10px 16px;
  border-top: 1px solid var(--border-subtle);
}

.sidebar-tip {
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  color: var(--ink-faint);
}
</style>
