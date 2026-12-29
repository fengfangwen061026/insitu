<script setup lang="ts">
import { computed, ref } from 'vue'
import AppIcon from '@renderer/components/AppIcon.vue'
import {
  filterPageOverviews,
  type DocPageOverviewItem,
  type ReaderBookmark
} from '@renderer/core/docOutline'

const props = defineProps<{
  pageOverviews: DocPageOverviewItem[]
  currentPage: number
  bookmarks: ReaderBookmark[]
}>()

const emit = defineEmits<{
  'jump-page': [page: number]
  'toggle-bookmark': [item: DocPageOverviewItem]
}>()

const pageFilter = ref('')

const filteredPages = computed(() => filterPageOverviews(props.pageOverviews, pageFilter.value))

const bookmarkedPagesSet = computed(() => {
  const set = new Set<number>()
  for (const item of props.bookmarks) {
    if (item.pageNumber && item.pageNumber > 0) set.add(item.pageNumber)
  }
  return set
})
</script>

<template>
  <div class="drawer-body">
    <div v-if="pageOverviews.length > 12" class="filter-box">
      <AppIcon name="search" :size="13" class="filter-icon" />
      <input v-model="pageFilter" type="text" placeholder="搜页码或页面摘要关键词" aria-label="筛选页面" />
      <button v-if="pageFilter" type="button" class="filter-clear" title="清空筛选" @click="pageFilter = ''">
        <AppIcon name="close" :size="12" />
      </button>
    </div>

    <div v-if="filteredPages.length > 0" class="nav-list">
      <div v-for="item in filteredPages" :key="item.page" class="nav-item row-item" :class="{ active: item.page === currentPage }">
        <button type="button" class="row-main" :title="`跳转到第 ${item.page} 页`" @click="emit('jump-page', item.page)">
          <span class="page-badge" :class="{ active: item.page === currentPage }">P{{ item.page }}</span>
          <span class="outline-text">
            <span class="outline-title" :class="{ 'is-empty-page': item.paraCount === 0 }">{{ item.preview }}</span>
            <span v-if="item.secondary" class="outline-sub">{{ item.secondary }}</span>
          </span>
        </button>
        <button
          type="button"
          class="page-bm-btn"
          :class="{ saved: bookmarkedPagesSet.has(item.page) }"
          :title="bookmarkedPagesSet.has(item.page) ? '移除该页书签' : '收藏该页为书签'"
          @click.stop="emit('toggle-bookmark', item)"
        >
          <AppIcon name="bookmark" :size="13" />
        </button>
      </div>
    </div>

    <div v-else class="empty-state">
      <p>没有匹配「{{ pageFilter }}」的页面</p>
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

.filter-box {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 9px;
  height: 30px;
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.filter-box:focus-within { border-color: var(--accent); background: var(--bg-elevated); }
.filter-icon { color: var(--ink-muted); flex-shrink: 0; }

.filter-box input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--ink-primary);
  font-size: var(--text-xs);
  outline: none;
}

.filter-clear {
  border: none;
  background: transparent;
  color: var(--ink-muted);
  padding: 2px;
  cursor: pointer;
  display: inline-flex;
}

.filter-clear:hover { color: var(--ink-primary); }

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

.outline-title.is-empty-page { color: var(--ink-muted); font-style: italic; }

.outline-sub {
  font-size: var(--text-2xs);
  line-height: var(--leading-tight);
  color: var(--ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.page-bm-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--ink-faint);
  opacity: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: opacity 0.14s, color 0.14s, background-color 0.14s;
}

.row-item:hover .page-bm-btn,
.page-bm-btn:focus-visible,
.page-bm-btn.saved { opacity: 1; }
.page-bm-btn:hover { background: var(--bg-hover); color: var(--ink-primary); }
.page-bm-btn.saved { color: var(--accent); }
.page-bm-btn.saved :deep(svg path) { fill: currentColor; }

.empty-state {
  padding: 36px 18px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: var(--ink-muted);
}
</style>
