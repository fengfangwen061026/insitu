<script setup lang="ts">
import {
  ANNOTATION_COLORS,
  ANNOTATION_COLOR_META,
  type AnnotationColor
} from '@shared/annotations'
import type { AnnotationKindFilter } from '@renderer/core/annotations'
import AppIcon from '@renderer/components/AppIcon.vue'

defineProps<{
  searchQuery: string
  colorFilter: AnnotationColor | 'all'
  kindFilter: AnnotationKindFilter
  tagFilter: string
  sortOrder: 'position' | 'recent'
  groupByChapter: boolean
  hasOutlineChapters: boolean
  allTags: string[]
  unresolvedQuestionsCount: number
}>()

const emit = defineEmits<{
  'update:searchQuery': [value: string]
  'update:colorFilter': [value: AnnotationColor | 'all']
  'update:kindFilter': [value: AnnotationKindFilter]
  'update:tagFilter': [value: string]
  'update:sortOrder': [value: 'position' | 'recent']
  'update:groupByChapter': [value: boolean]
  'summarize-ai': [mode: 'summary' | 'questions']
}>()
</script>

<template>
  <section class="drawer-filters">
    <div class="search-box">
      <AppIcon name="search" :size="13" class="search-ico" />
      <input
        :value="searchQuery"
        type="search"
        placeholder="搜索摘录、对照译文、批注或 #标签"
        aria-label="搜索精读笔记"
        @input="emit('update:searchQuery', ($event.target as HTMLInputElement).value)"
      />
      <button
        v-if="searchQuery"
        type="button"
        class="clear-btn"
        title="清空搜索"
        @click="emit('update:searchQuery', '')"
      >
        <AppIcon name="close" :size="11" />
      </button>
    </div>

    <div class="filter-row">
      <div class="color-filters" role="group" aria-label="按颜色筛选">
        <button
          type="button"
          class="color-all"
          :class="{ active: colorFilter === 'all' }"
          @click="emit('update:colorFilter', 'all')"
        >
          全部
        </button>
        <button
          v-for="color in ANNOTATION_COLORS"
          :key="color"
          type="button"
          class="color-dot"
          :class="[color, { active: colorFilter === color }]"
          :title="`${ANNOTATION_COLOR_META[color].label}（${ANNOTATION_COLOR_META[color].meaning}）`"
          @click="emit('update:colorFilter', colorFilter === color ? 'all' : color)"
        />
      </div>

      <div class="view-toggles">
        <button
          v-if="hasOutlineChapters"
          type="button"
          class="mini-toggle"
          :class="{ active: groupByChapter && sortOrder === 'position' }"
          title="按文档章节目录分组展示"
          @click="emit('update:sortOrder', 'position'); emit('update:groupByChapter', !groupByChapter)"
        >
          按章节
        </button>
        <button
          type="button"
          class="mini-toggle"
          :title="sortOrder === 'position' ? '当前按正文顺序，点击切换按最近更新' : '当前按最近更新，点击切换按正文顺序'"
          @click="emit('update:sortOrder', sortOrder === 'position' ? 'recent' : 'position')"
        >
          {{ sortOrder === 'position' ? '按正文' : '按最近' }}
        </button>
      </div>
    </div>

    <div class="kind-pills">
      <button type="button" class="pill" :class="{ active: kindFilter === 'all' }" @click="emit('update:kindFilter', 'all')">全部</button>
      <button type="button" class="pill" :class="{ active: kindFilter === 'noted' }" @click="emit('update:kindFilter', 'noted')">有批注</button>
      <button type="button" class="pill" :class="{ active: kindFilter === 'highlight-only' }" @click="emit('update:kindFilter', 'highlight-only')">纯高亮</button>
      <button type="button" class="pill" :class="{ active: kindFilter === 'ai' }" @click="emit('update:kindFilter', 'ai')">来自 AI</button>
      <button type="button" class="pill" :class="{ active: kindFilter === 'doc-note' }" @click="emit('update:kindFilter', 'doc-note')">全文笔记</button>
      <button
        v-if="unresolvedQuestionsCount > 0"
        type="button"
        class="pill question-pill"
        :class="{ active: kindFilter === 'questions' }"
        @click="emit('update:kindFilter', kindFilter === 'questions' ? 'all' : 'questions')"
      >
        待查 {{ unresolvedQuestionsCount }}
      </button>
    </div>

    <div v-if="allTags.length > 0" class="tag-pills">
      <button
        v-for="tag in allTags"
        :key="tag"
        type="button"
        class="tag-chip"
        :class="{ active: tagFilter === tag }"
        @click="emit('update:tagFilter', tagFilter === tag ? '' : tag)"
      >
        #{{ tag }}
      </button>
    </div>

    <div v-if="unresolvedQuestionsCount > 0" class="questions-banner">
      <span>还有 {{ unresolvedQuestionsCount }} 条「疑问/待查」标注</span>
      <button type="button" class="banner-action" @click="emit('summarize-ai', 'questions')">
        让 AI 逐一解答 →
      </button>
    </div>
  </section>
</template>

<style scoped>
.drawer-filters {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.search-box {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border: 1px solid var(--border-default);
  border-radius: 8px;
  background: var(--bg-elevated);
}

.search-box:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-ring);
}

.search-ico {
  color: var(--ink-muted);
  flex-shrink: 0;
}

.search-box input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--ink-primary);
  font-size: var(--text-xs);
}

.clear-btn {
  border: 0;
  background: transparent;
  color: var(--ink-muted);
  cursor: pointer;
  padding: 2px;
  display: inline-flex;
}

.filter-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.color-filters {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.color-all {
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-elevated);
  color: var(--ink-secondary);
  font-size: var(--text-2xs);
  cursor: pointer;
}

.color-all.active {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
  font-weight: var(--weight-medium);
}

.color-dot {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1.5px solid rgba(0, 0, 0, 0.14);
  background: var(--hl-amber-solid);
  cursor: pointer;
  padding: 0;
  transition: transform 0.14s var(--ease-out);
}

.color-dot.green { background: var(--hl-green-solid); }
.color-dot.blue { background: var(--hl-blue-solid); }
.color-dot.rose { background: var(--hl-rose-solid); }
.color-dot:hover { transform: scale(1.12); }
.color-dot.active { box-shadow: 0 0 0 2px var(--bg-surface), 0 0 0 3.5px var(--ink-primary); }

.view-toggles {
  display: inline-flex;
  gap: 4px;
}

.mini-toggle {
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--ink-secondary);
  font-size: var(--text-2xs);
  cursor: pointer;
}

.mini-toggle.active {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
}

.kind-pills,
.tag-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.pill {
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--ink-secondary);
  font-size: var(--text-2xs);
  cursor: pointer;
}

.pill.active {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
  font-weight: var(--weight-medium);
}

.pill.question-pill {
  color: var(--hl-blue-solid);
  border-color: var(--hl-blue-border);
}

.tag-chip {
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--ink-secondary);
  font-size: var(--text-2xs);
  padding: 1px 7px;
  border-radius: 999px;
  cursor: pointer;
}

.tag-chip.active {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
}

.questions-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 8px;
  background: var(--hl-blue-bg);
  border: 1px solid var(--hl-blue-border);
  font-size: var(--text-2xs);
  color: var(--ink-primary);
}

.banner-action {
  border: 0;
  background: transparent;
  color: var(--accent-ink);
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  cursor: pointer;
  white-space: nowrap;
}

.banner-action:hover {
  text-decoration: underline;
}
</style>
