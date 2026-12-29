<script setup lang="ts">
import AppIcon from '@renderer/components/AppIcon.vue'

defineProps<{
  title: string
  docCount: number
  search: string
  importing: boolean
  assistantOpen: boolean
  totalAnnotations?: number
}>()

const emit = defineEmits<{
  'update:search': [value: string]
  importFiles: []
  toggleAssistant: []
  openNotes: []
}>()
</script>

<template>
  <div class="library-head">
    <div class="library-title-group">
      <h1 class="library-title">{{ title }}</h1>
      <span class="library-count">{{ docCount }} 篇</span>
    </div>

    <div class="library-controls" data-tour="shelf-actions">
      <div class="search-field">
        <AppIcon name="search" :size="14" class="search-icon" />
        <input
          :value="search"
          class="search-input"
          type="text"
          placeholder="搜索标题、领域或摘要…"
          @input="emit('update:search', ($event.target as HTMLInputElement).value)"
        />
        <Transition name="chip-pop">
          <button
            v-if="search"
            type="button"
            class="search-clear"
            title="清空搜索"
            @click="emit('update:search', '')"
          >
            <AppIcon name="close" :size="12" />
          </button>
        </Transition>
      </div>

      <button
        class="btn btn-subtle"
        type="button"
        title="查看并搜索全部文档的精读笔记"
        @click="emit('openNotes')"
      >
        <AppIcon name="edit" :size="13" />
        <span>笔记库</span>
        <span v-if="totalAnnotations" class="notes-badge">{{ totalAnnotations }}</span>
      </button>

      <button class="btn btn-primary" type="button" :disabled="importing" @click="emit('importFiles')">
        <AppIcon name="plus" :size="14" />
        <span>{{ importing ? '导入中…' : '导入文档' }}</span>
      </button>

      <button
        class="btn btn-ghost btn-icon"
        :class="{ 'rail-active': assistantOpen }"
        type="button"
        :title="assistantOpen ? '收起知识库助手' : '展开知识库助手'"
        @click="emit('toggleAssistant')"
      >
        <AppIcon name="panel-right" :size="15" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.library-head {
  height: 62px;
  padding: 0 24px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-shrink: 0;
}

.library-title-group {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

.library-title {
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-tight);
  letter-spacing: var(--tracking-snug);
  color: var(--ink-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.library-count {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  color: var(--ink-muted);
  flex-shrink: 0;
}

.library-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.search-field {
  position: relative;
  display: flex;
  align-items: center;
  width: 210px;
  transition: width 0.34s var(--ease-spring-gentle);
}

.search-field:focus-within {
  width: 238px;
}

.search-icon {
  position: absolute;
  left: 10px;
  color: var(--ink-muted);
  pointer-events: none;
  transition: color 0.18s var(--ease-decel);
}

.search-field:focus-within .search-icon {
  color: var(--accent);
}

.search-input {
  width: 100%;
  height: 32px;
  padding: 0 26px 0 30px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  color: var(--ink-primary);
  font-size: var(--text-sm);
  outline: none;
  transition:
    background-color 0.2s var(--ease-decel),
    border-color 0.2s var(--ease-decel),
    box-shadow 0.24s var(--ease-decel);
}

.search-input::placeholder {
  color: var(--ink-faint);
}

.search-input:focus {
  background: var(--bg-elevated);
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.search-clear {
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

.search-clear:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.rail-active {
  background: var(--accent-soft);
  color: var(--accent-ink);
}

.notes-badge {
  font-size: var(--text-2xs);
  font-variant-numeric: tabular-nums;
  color: var(--ink-muted);
}
</style>
