<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import AppIcon from '@renderer/components/AppIcon.vue'
import ReaderBookmarksTab from '@renderer/components/reader/ReaderBookmarksTab.vue'
import ReaderNavJumpPanel from '@renderer/components/reader/ReaderNavJumpPanel.vue'
import ReaderOutlineTab from '@renderer/components/reader/ReaderOutlineTab.vue'
import ReaderPageOverviewTab from '@renderer/components/reader/ReaderPageOverviewTab.vue'
import {
  defaultBookmarkTitle,
  findActiveOutlineId,
  findBookmarkAtPosition,
  type DocOutlineItem,
  type DocPageOverviewItem,
  type ReaderBookmark
} from '@renderer/core/docOutline'
import { clampPdfPage } from '@renderer/core/pdfInplaceHelpers'
import { toast } from '@renderer/utils/toast'

type NavTab = 'outline' | 'pages' | 'bookmarks'

const props = defineProps<{
  open: boolean
  isPdf: boolean
  outline: DocOutlineItem[]
  profileOutline: DocOutlineItem[]
  docSummary?: string
  pageOverviews: DocPageOverviewItem[]
  bookmarks: ReaderBookmark[]
  currentPara: number
  totalParas: number
  currentPage: number
  totalPages: number
}>()

const emit = defineEmits<{
  close: []
  jump: [target: { paraIdx: number; pageNumber?: number }]
  jumpPage: [page: number]
  addBookmark: [payload: { title: string; paraIdx: number; pageNumber?: number; excerpt?: string }]
  deleteBookmark: [id: string]
  renameBookmark: [id: string, title: string]
}>()

const drawerRef = ref<HTMLElement | null>(null)
const jumpPanelRef = ref<InstanceType<typeof ReaderNavJumpPanel> | null>(null)
const activeTab = ref<NavTab>('outline')

const jumpTotal = computed(() => (props.isPdf ? props.totalPages : props.totalParas))
const jumpCurrent = computed(() => {
  if (jumpTotal.value <= 0) return 0
  return props.isPdf
    ? clampPdfPage(props.currentPage || 1, jumpTotal.value)
    : clampPdfPage((props.currentPara >= 0 ? props.currentPara : 0) + 1, jumpTotal.value)
})

const activeOutlineId = computed(() =>
  findActiveOutlineId(props.outline, props.currentPara, props.currentPage, props.isPdf)
)

const currentPositionBookmark = computed(() =>
  findBookmarkAtPosition(props.bookmarks, props.currentPara, props.currentPage, props.isPdf)
)

const currentContextText = computed(() => {
  const activeItem = props.outline.find((item) => item.id === activeOutlineId.value)
  if (props.isPdf && props.currentPage > 0) {
    if (activeItem && activeItem.page === props.currentPage) return activeItem.title
    const pageItem = props.pageOverviews.find((p) => p.page === props.currentPage)
    if (pageItem && pageItem.preview !== '图片或插图页') return pageItem.preview
  }
  return activeItem?.title ?? ''
})

const suggestedBookmarkTitle = computed(() =>
  defaultBookmarkTitle(props.currentPara, props.isPdf ? props.currentPage : 0, currentContextText.value)
)

const canBookmarkCurrent = computed(() => (props.isPdf ? props.currentPage > 0 : props.currentPara >= 0))

watch(
  () => props.isPdf,
  (isPdf) => {
    if (!isPdf && activeTab.value === 'pages') activeTab.value = 'outline'
  }
)

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) {
      jumpPanelRef.value?.resetTransient()
      return
    }
    if (props.isPdf && props.outline.length === 0 && props.pageOverviews.length > 0 && activeTab.value === 'outline') {
      activeTab.value = 'pages'
    }
    void scrollActiveItemIntoView()
  }
)

watch(activeTab, () => {
  if (props.open) void scrollActiveItemIntoView()
})

async function scrollActiveItemIntoView(): Promise<void> {
  await nextTick()
  drawerRef.value?.querySelector<HTMLElement>('.nav-item.active')?.scrollIntoView({ block: 'nearest' })
}

function performJumpPosition(position: number): void {
  if (props.isPdf) emit('jumpPage', position)
  else emit('jump', { paraIdx: position - 1 })
}

function quickBookmarkCurrent(): void {
  if (!canBookmarkCurrent.value) return
  if (currentPositionBookmark.value) {
    activeTab.value = 'bookmarks'
    return
  }
  emit('addBookmark', {
    title: suggestedBookmarkTitle.value,
    paraIdx: props.currentPara,
    pageNumber: props.isPdf ? props.currentPage : undefined,
    excerpt: currentContextText.value || undefined
  })
  toast(props.isPdf ? `已收藏第 ${props.currentPage} 页` : `已收藏第 ${props.currentPara + 1} 段`)
}

function onAddBookmarkFromTab(customTitle: string): void {
  emit('addBookmark', {
    title: customTitle || suggestedBookmarkTitle.value,
    paraIdx: props.currentPara,
    pageNumber: props.isPdf ? props.currentPage : undefined,
    excerpt: currentContextText.value || undefined
  })
}

function togglePageBookmark(item: DocPageOverviewItem): void {
  const existing = props.bookmarks.find((b) => b.pageNumber === item.page)
  if (existing) {
    emit('deleteBookmark', existing.id)
    toast(`已移除第 ${item.page} 页书签`)
    return
  }
  const hint = item.preview !== '图片或插图页' ? item.preview : ''
  emit('addBookmark', {
    title: defaultBookmarkTitle(item.paraIdx, item.page, hint),
    paraIdx: item.paraIdx,
    pageNumber: item.page,
    excerpt: hint || undefined
  })
  toast(`已收藏第 ${item.page} 页`)
}

defineExpose({ focusJumpInput: () => jumpPanelRef.value?.focusInput() })
</script>

<template>
  <Transition name="drawer-right">
    <aside v-if="open" ref="drawerRef" class="reader-drawer nav-drawer" data-tour="reader-toc-drawer" aria-label="阅读导航：页码跳转、目录与书签">
      <header class="drawer-header">
        <div class="header-title-group">
          <AppIcon name="list" :size="15" class="header-icon" />
          <strong>阅读导航</strong>
          <span v-if="jumpTotal > 0" class="position-pill">
            {{ isPdf ? `P${jumpCurrent}/${jumpTotal}` : `第 ${jumpCurrent}/${jumpTotal} 段` }}
          </span>
        </div>
        <button type="button" class="btn btn-ghost btn-icon" title="关闭（Esc）" @click="emit('close')">
          <AppIcon name="close" :size="14" />
        </button>
      </header>

      <ReaderNavJumpPanel
        v-if="jumpTotal > 0"
        ref="jumpPanelRef"
        :is-pdf="isPdf"
        :current="jumpCurrent"
        :total="jumpTotal"
        :is-bookmarked="Boolean(currentPositionBookmark)"
        :can-bookmark="canBookmarkCurrent"
        @jump="performJumpPosition"
        @bookmark-current="quickBookmarkCurrent"
      />

      <div class="nav-tabs-wrap">
        <div class="nav-tabs" role="tablist" aria-label="导航视图切换">
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'outline'"
            :class="{ active: activeTab === 'outline' }"
            @click="activeTab = 'outline'"
          >
            <span>目录</span>
            <span v-if="outline.length" class="tab-count">{{ outline.length }}</span>
          </button>
          <button
            v-if="isPdf && pageOverviews.length > 0"
            type="button"
            role="tab"
            :aria-selected="activeTab === 'pages'"
            :class="{ active: activeTab === 'pages' }"
            @click="activeTab = 'pages'"
          >
            <span>页面</span>
            <span class="tab-count">{{ pageOverviews.length }}</span>
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'bookmarks'"
            :class="{ active: activeTab === 'bookmarks' }"
            @click="activeTab = 'bookmarks'"
          >
            <span>书签</span>
            <span v-if="bookmarks.length" class="tab-count">{{ bookmarks.length }}</span>
          </button>
        </div>
      </div>

      <ReaderOutlineTab
        v-if="activeTab === 'outline'"
        :outline="outline"
        :profile-outline="profileOutline"
        :doc-summary="docSummary"
        :active-outline-id="activeOutlineId"
        :is-pdf="isPdf"
        :has-page-overviews="pageOverviews.length > 0"
        @jump="emit('jump', $event)"
        @switch-to-pages="activeTab = 'pages'"
      />

      <ReaderPageOverviewTab
        v-else-if="activeTab === 'pages'"
        :page-overviews="pageOverviews"
        :current-page="currentPage"
        :bookmarks="bookmarks"
        @jump-page="emit('jumpPage', $event)"
        @toggle-bookmark="togglePageBookmark"
      />

      <ReaderBookmarksTab
        v-else
        :bookmarks="bookmarks"
        :is-pdf="isPdf"
        :current-para="currentPara"
        :current-page="currentPage"
        :suggested-title="suggestedBookmarkTitle"
        :can-bookmark="canBookmarkCurrent"
        :has-current-bookmark="Boolean(currentPositionBookmark)"
        @jump="emit('jump', $event)"
        @add-bookmark="onAddBookmarkFromTab"
        @delete-bookmark="emit('deleteBookmark', $event)"
        @rename-bookmark="(id, title) => emit('renameBookmark', id, title)"
      />
    </aside>
  </Transition>
</template>

<style scoped>
.nav-drawer {
  position: absolute;
  right: 0;
  top: 0;
  bottom: 0;
  width: 348px;
  max-width: 92vw;
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
  border-left: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-md);
  z-index: 22;
}

.drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px 10px 14px;
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.header-title-group {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.header-icon {
  color: var(--ink-secondary);
}

.drawer-header strong {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
}

.position-pill {
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  color: var(--accent-ink);
  background: var(--accent-soft);
  padding: 1px 7px;
  border-radius: 999px;
}

.nav-tabs-wrap {
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.nav-tabs {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 3px;
  padding: 2px;
  border-radius: 8px;
  background: var(--bg-recessed);
}

.nav-tabs button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--ink-secondary);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
  transition: background-color 0.16s, color 0.16s, box-shadow 0.16s;
}

.nav-tabs button:hover:not(.active) { color: var(--ink-primary); }

.nav-tabs button.active {
  background: var(--bg-elevated);
  color: var(--ink-primary);
  font-weight: var(--weight-semibold);
  box-shadow: var(--shadow-xs);
}

.tab-count {
  font-family: var(--font-mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--ink-muted);
}
</style>
