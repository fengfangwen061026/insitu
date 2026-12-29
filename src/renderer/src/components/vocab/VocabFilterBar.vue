<script setup lang="ts">
import type { FlatFolderItem } from '@shared/wordbooks'
import AppIcon from '@renderer/components/AppIcon.vue'

export interface FolderFilterOption extends FlatFolderItem {
  relDepth: number
}

defineProps<{
  query: string
  folderFilter: string
  sourceFilter: string
  knownFilter: 'all' | 'known' | 'unknown'
  folderFilterOptions: FolderFilterOption[]
  sources: string[]
  hasActiveFilters: boolean
  filteredCount: number
  totalCount: number
}>()

const emit = defineEmits<{
  'update:query': [value: string]
  'update:folderFilter': [value: string]
  'update:sourceFilter': [value: string]
  'update:knownFilter': [value: 'all' | 'known' | 'unknown']
  resetFilters: []
}>()
</script>

<template>
  <div class="vocab-filters">
    <div class="filter-search">
      <AppIcon name="search" :size="14" class="filter-search-icon" />
      <input
        :value="query"
        placeholder="搜索单词、释义、例句、来源或文件夹…"
        @input="emit('update:query', ($event.target as HTMLInputElement).value)"
      />
      <Transition name="chip-pop">
        <button
          v-if="query"
          type="button"
          class="filter-search-clear"
          title="清空搜索"
          aria-label="清空搜索"
          @click="emit('update:query', '')"
        >
          <AppIcon name="close" :size="11" />
        </button>
      </Transition>
    </div>

    <div class="filter-controls">
      <div v-if="folderFilterOptions.length > 1" class="filter-select-wrap select-folder">
        <select
          :value="folderFilter"
          class="filter-select"
          aria-label="按文件夹筛选"
          :title="folderFilter === 'all' ? '全部文件夹' : (folderFilterOptions.find((item) => item.folder.id === folderFilter)?.folder.name ?? '')"
          @change="emit('update:folderFilter', ($event.target as HTMLSelectElement).value)"
        >
          <option value="all">全部文件夹</option>
          <option v-for="item in folderFilterOptions" :key="item.folder.id" :value="item.folder.id">
            {{ '　'.repeat(item.relDepth) }}{{ item.relDepth > 0 ? '└ ' : '' }}{{ item.folder.name }}
          </option>
        </select>
        <AppIcon name="chevron-down" :size="12" class="select-chevron" />
      </div>

      <div class="filter-select-wrap select-source">
        <select
          :value="sourceFilter"
          class="filter-select"
          aria-label="按来源文档筛选"
          :title="sourceFilter === 'all' ? '全部来源' : sourceFilter"
          @change="emit('update:sourceFilter', ($event.target as HTMLSelectElement).value)"
        >
          <option value="all">全部来源</option>
          <option v-for="s in sources" :key="s" :value="s">{{ s }}</option>
        </select>
        <AppIcon name="chevron-down" :size="12" class="select-chevron" />
      </div>

      <div class="filter-select-wrap select-status">
        <select
          :value="knownFilter"
          class="filter-select"
          aria-label="按掌握状态筛选"
          @change="emit('update:knownFilter', ($event.target as HTMLSelectElement).value as 'all' | 'known' | 'unknown')"
        >
          <option value="all">全部状态</option>
          <option value="unknown">待复习</option>
          <option value="known">已掌握</option>
        </select>
        <AppIcon name="chevron-down" :size="12" class="select-chevron" />
      </div>
    </div>

    <div class="filter-meta">
      <Transition name="chip-pop">
        <button v-if="hasActiveFilters" type="button" class="mini-btn" @click="emit('resetFilters')">重置</button>
      </Transition>
      <span class="filter-count">{{ filteredCount }} / {{ totalCount }}</span>
    </div>
  </div>
</template>

<style scoped>
.vocab-filters {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 11px 24px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  flex-wrap: wrap;
  flex-shrink: 0;
}

.filter-search {
  position: relative;
  flex: 1 1 220px;
  min-width: 190px;
  max-width: 380px;
  display: flex;
  align-items: center;
}

.filter-search-icon {
  position: absolute;
  left: 10px;
  color: var(--ink-muted);
  pointer-events: none;
}

.filter-search input {
  width: 100%;
  height: 32px;
  padding: 0 28px 0 32px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  color: var(--ink-primary);
  font-size: var(--text-sm);
  outline: none;
  transition: background 0.16s, border-color 0.16s, box-shadow 0.16s;
}

.filter-search input::placeholder {
  color: var(--ink-faint);
}

.filter-search input:focus {
  background: var(--bg-elevated);
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.filter-search-clear {
  position: absolute;
  right: 6px;
  border: none;
  background: transparent;
  color: var(--ink-muted);
  width: 18px;
  height: 18px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.filter-search-clear:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.filter-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.filter-select-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 0;
}

.filter-select-wrap.select-folder {
  width: 136px;
}

.filter-select-wrap.select-source {
  width: 176px;
}

.filter-select-wrap.select-status {
  width: 102px;
}

.filter-select {
  width: 100%;
  height: 32px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 0 26px 0 10px;
  font-size: var(--text-sm);
  background: var(--bg-subtle);
  color: var(--ink-secondary);
  cursor: pointer;
  outline: none;
  appearance: none;
  -webkit-appearance: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: background 0.16s, border-color 0.16s, color 0.16s;
}

.filter-select:hover {
  border-color: var(--border-default);
  color: var(--ink-primary);
}

.filter-select:focus {
  border-color: var(--accent);
  background: var(--bg-elevated);
  color: var(--ink-primary);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.select-chevron {
  position: absolute;
  right: 9px;
  color: var(--ink-muted);
  pointer-events: none;
}

.filter-meta {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.filter-count {
  color: var(--ink-muted);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}
</style>
