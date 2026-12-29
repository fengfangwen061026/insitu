<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import AppIcon from '@renderer/components/AppIcon.vue'
import { sortReaderBookmarks, type ReaderBookmark } from '@renderer/core/docOutline'

const props = defineProps<{
  bookmarks: ReaderBookmark[]
  isPdf: boolean
  currentPara: number
  currentPage: number
  suggestedTitle: string
  canBookmark: boolean
  hasCurrentBookmark: boolean
}>()

const emit = defineEmits<{
  jump: [target: { paraIdx: number; pageNumber?: number }]
  'add-bookmark': [customTitle: string]
  'delete-bookmark': [id: string]
  'rename-bookmark': [id: string, title: string]
}>()

const newBookmarkTitle = ref('')
const editingBookmarkId = ref('')
const editBookmarkTitle = ref('')
const listRef = ref<HTMLElement | null>(null)

const sortedBookmarks = computed(() => sortReaderBookmarks(props.bookmarks, props.isPdf))

function submitBookmark(): void {
  if (!props.canBookmark) return
  const customTitle = newBookmarkTitle.value.trim()
  if (!customTitle && props.hasCurrentBookmark) return
  emit('add-bookmark', customTitle)
  newBookmarkTitle.value = ''
}

function startRename(item: ReaderBookmark): void {
  editingBookmarkId.value = item.id
  editBookmarkTitle.value = item.title
  void nextTick(() => {
    const input = listRef.value?.querySelector<HTMLInputElement>('.bookmark-edit-input')
    input?.focus()
    input?.select()
  })
}

function saveRename(id: string): void {
  const cleaned = editBookmarkTitle.value.trim()
  if (cleaned) emit('rename-bookmark', id, cleaned)
  editingBookmarkId.value = ''
}

function isBookmarkActive(item: ReaderBookmark): boolean {
  return props.isPdf && props.currentPage > 0
    ? item.pageNumber === props.currentPage
    : props.currentPara >= 0 && item.paraIdx === props.currentPara
}
</script>

<template>
  <div class="drawer-body">
    <form class="bookmark-composer" @submit.prevent="submitBookmark">
      <input
        v-model="newBookmarkTitle"
        type="text"
        class="bm-input"
        :placeholder="suggestedTitle"
        aria-label="书签名称（留空则使用默认名称）"
      />
      <button
        type="submit"
        class="btn btn-sm btn-primary"
        :disabled="!canBookmark || (!newBookmarkTitle.trim() && hasCurrentBookmark)"
      >
        {{ !newBookmarkTitle.trim() && hasCurrentBookmark ? '已收藏' : '收藏当前' }}
      </button>
    </form>

    <div v-if="sortedBookmarks.length > 0" ref="listRef" class="nav-list">
      <div v-for="item in sortedBookmarks" :key="item.id" class="nav-item row-item" :class="{ active: isBookmarkActive(item) }">
        <div v-if="editingBookmarkId === item.id" class="bookmark-edit-row">
          <input
            v-model="editBookmarkTitle"
            type="text"
            class="bm-input bookmark-edit-input"
            aria-label="修改书签名称"
            @keydown.enter.prevent="saveRename(item.id)"
            @keydown.esc.stop.prevent="editingBookmarkId = ''"
          />
          <button type="button" class="icon-action-btn confirm" title="保存" @click="saveRename(item.id)">
            <AppIcon name="check" :size="13" />
          </button>
          <button type="button" class="icon-action-btn" title="取消" @click="editingBookmarkId = ''">
            <AppIcon name="close" :size="13" />
          </button>
        </div>
        <template v-else>
          <button type="button" class="row-main" @click="emit('jump', { paraIdx: item.paraIdx, pageNumber: item.pageNumber })">
            <span class="page-badge" :class="{ active: isBookmarkActive(item) }">
              {{ item.pageNumber ? `P${item.pageNumber}` : `§${Math.max(0, item.paraIdx) + 1}` }}
            </span>
            <span class="outline-text">
              <span class="outline-title">{{ item.title }}</span>
              <span v-if="item.excerpt && !item.title.includes(item.excerpt.slice(0, 12))" class="outline-sub">{{ item.excerpt }}</span>
            </span>
          </button>
          <div class="bookmark-actions">
            <button type="button" class="icon-action-btn" title="重命名" @click.stop="startRename(item)">
              <AppIcon name="edit" :size="13" />
            </button>
            <button type="button" class="icon-action-btn danger" title="删除书签" @click.stop="emit('delete-bookmark', item.id)">
              <AppIcon name="trash" :size="13" />
            </button>
          </div>
        </template>
      </div>
    </div>

    <div v-else class="empty-state">
      <AppIcon name="bookmark" :size="22" class="empty-icon" />
      <p class="empty-title">还没有书签</p>
      <p class="empty-desc">点击上方书签按钮或填写名称，随时标记重要页面与段落。</p>
    </div>
  </div>
</template>

<style scoped>
.drawer-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 10px 18px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bookmark-composer { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }

.bm-input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--border-default);
  background: var(--bg-elevated);
  color: var(--ink-primary);
  font-size: var(--text-xs);
  outline: none;
}

.bm-input:focus { border-color: var(--accent); }

.nav-list { display: flex; flex-direction: column; gap: 2px; }

.nav-item {
  position: relative;
  border-radius: 8px;
  transition: background-color 0.14s var(--ease-decel);
}

.nav-item.active { background: var(--bg-active); }

.nav-item.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 6px;
  bottom: 6px;
  width: 2.5px;
  border-radius: 2px;
  background: var(--accent);
}

.row-item {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 4px 2px 0;
}

.row-item:hover { background: var(--bg-hover); }
.row-item.active:hover { background: var(--bg-active); }

.row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: flex-start;
  gap: 9px;
  border: none;
  background: transparent;
  padding: 6px 6px 6px 10px;
  text-align: left;
  cursor: pointer;
  color: var(--ink-primary);
}

.page-badge {
  min-width: 34px;
  height: 20px;
  padding: 0 6px;
  border-radius: 6px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  color: var(--ink-secondary);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 1px;
}

.page-badge.active { background: var(--accent); border-color: var(--accent); color: var(--ink-inverse); }

.outline-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.outline-title {
  font-size: var(--text-sm);
  line-height: var(--leading-snug);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.outline-sub {
  font-size: var(--text-2xs);
  line-height: var(--leading-tight);
  color: var(--ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bookmark-actions { display: inline-flex; align-items: center; gap: 2px; flex-shrink: 0; opacity: 0; transition: opacity 0.14s; }
.row-item:hover .bookmark-actions,
.row-item:focus-within .bookmark-actions { opacity: 1; }
.bookmark-edit-row { flex: 1; display: flex; align-items: center; gap: 4px; padding: 5px 4px 5px 10px; }

.icon-action-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--ink-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}

.icon-action-btn:hover { background: var(--bg-hover); color: var(--ink-primary); }
.icon-action-btn.confirm { color: var(--sage); }
.icon-action-btn.danger:hover { background: var(--danger-soft); color: var(--danger); }

.empty-state {
  padding: 36px 18px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: var(--ink-muted);
}

.empty-icon { color: var(--ink-faint); }
.empty-title { margin: 0; font-size: var(--text-sm); font-weight: var(--weight-medium); color: var(--ink-secondary); }
.empty-desc { margin: 0; font-size: var(--text-xs); line-height: var(--leading-normal); max-width: 240px; }
</style>
