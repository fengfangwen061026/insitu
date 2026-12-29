<script setup lang="ts">
import { ref } from 'vue'
import type { WordItem, Wordbook } from '@shared/types'
import { useLexiconOverflow } from '@renderer/composables/useLexiconOverflow'
import VocabEmptyState from '@renderer/components/vocab/VocabEmptyState.vue'
import VocabFilterBar, { type FolderFilterOption } from '@renderer/components/vocab/VocabFilterBar.vue'
import VocabLexiconRow from '@renderer/components/vocab/VocabLexiconRow.vue'

const props = defineProps<{
  query: string
  folderFilter: string
  sourceFilter: string
  knownFilter: 'all' | 'known' | 'unknown'
  folderFilterOptions: FolderFilterOption[]
  sources: string[]
  hasActiveFilters: boolean
  filteredWords: WordItem[]
  totalActiveCount: number
  activeWordbook: Wordbook | null
  hasCurrentDoc: boolean
  enrichingIds: Set<string>
  wordFolderPath: (word: WordItem) => string
}>()

const emit = defineEmits<{
  'update:query': [value: string]
  'update:folderFilter': [value: string]
  'update:sourceFilter': [value: string]
  'update:knownFilter': [value: 'all' | 'known' | 'unknown']
  resetFilters: []
  toggleKnown: [item: WordItem]
  enrich: [item: WordItem]
  edit: [item: WordItem]
  remove: [id: string]
  addWord: []
  goRead: []
}>()

const listRef = ref<HTMLElement | null>(null)
const { setRowHandle, isExpanded, shouldShowToggle, toggleExpand } = useLexiconOverflow(
  listRef,
  () => props.filteredWords
)
</script>

<template>
  <div class="vocab-table-wrap">
    <VocabFilterBar
      :query="query"
      :folder-filter="folderFilter"
      :source-filter="sourceFilter"
      :known-filter="knownFilter"
      :folder-filter-options="folderFilterOptions"
      :sources="sources"
      :has-active-filters="hasActiveFilters"
      :filtered-count="filteredWords.length"
      :total-count="totalActiveCount"
      @update:query="emit('update:query', $event)"
      @update:folder-filter="emit('update:folderFilter', $event)"
      @update:source-filter="emit('update:sourceFilter', $event)"
      @update:known-filter="emit('update:knownFilter', $event)"
      @reset-filters="emit('resetFilters')"
    />

    <div class="lexicon-scroll">
      <div v-if="filteredWords.length > 0" ref="listRef" class="lexicon-list" role="table" aria-label="单词列表">
        <div class="lexicon-head" role="row">
          <div class="lexicon-th" role="columnheader">单词</div>
          <div class="lexicon-th" role="columnheader">释义与例句</div>
          <div class="lexicon-th" role="columnheader">来源与收录</div>
          <div class="lexicon-th" role="columnheader">状态</div>
          <div class="lexicon-th" role="columnheader" aria-label="操作" />
        </div>

        <div class="lexicon-body" role="rowgroup">
          <VocabLexiconRow
            v-for="v in filteredWords"
            :key="v.id"
            :ref="(handle) => setRowHandle(v.id, handle)"
            :item="v"
            :expanded="isExpanded(v.id)"
            :show-toggle="shouldShowToggle(v.id)"
            :enriching="enrichingIds.has(v.id)"
            :folder-path="wordFolderPath(v)"
            @toggle-expand="toggleExpand(v.id)"
            @toggle-known="emit('toggleKnown', v)"
            @enrich="emit('enrich', v)"
            @edit="emit('edit', v)"
            @remove="emit('remove', v.id)"
          />
        </div>
      </div>

      <VocabEmptyState
        v-else
        :is-empty-lexicon="totalActiveCount === 0"
        :active-wordbook="activeWordbook"
        :has-current-doc="hasCurrentDoc"
        @add-word="emit('addWord')"
        @go-read="emit('goRead')"
        @reset-filters="emit('resetFilters')"
      />
    </div>
  </div>
</template>

<style scoped>
.vocab-table-wrap {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.lexicon-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  container-type: inline-size;
}

/* ============ 平衡五栏词表（CSS Grid，供子行继承列宽变量） ============ */
.lexicon-list {
  --lexicon-cols: minmax(168px, 212px) minmax(0, 2fr) minmax(180px, 1fr) 82px 62px;
  --lexicon-gap: 20px;
  width: 100%;
}

.lexicon-head {
  display: grid;
  grid-template-columns: var(--lexicon-cols);
  column-gap: var(--lexicon-gap);
  align-items: center;
  padding: 9px 24px;
  border-bottom: 1px solid var(--border-subtle);
  position: sticky;
  top: 0;
  background: var(--bg-surface);
  z-index: 2;
}

.lexicon-th {
  color: var(--ink-muted);
  font-weight: var(--weight-medium);
  font-size: var(--text-xs);
  letter-spacing: var(--tracking-wide);
  user-select: none;
}

.lexicon-body {
  display: flex;
  flex-direction: column;
}

/* 容器响应式：中窄窗口下保持各栏平衡不溢出 */
@container (max-width: 940px) {
  .lexicon-list {
    --lexicon-cols: minmax(144px, 176px) minmax(0, 1.9fr) minmax(150px, 1fr) 76px 58px;
    --lexicon-gap: 14px;
  }
}

@container (max-width: 740px) {
  .lexicon-head {
    display: none;
  }
}
</style>
