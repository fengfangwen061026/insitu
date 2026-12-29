<script setup lang="ts">
import { computed } from 'vue'
import { renderMarkdown } from '@renderer/utils/markdown'
import { renderMarkdownWithMath } from '@renderer/core/mathRender'

const props = defineProps<{
  content: string
}>()

const renderedHtml = computed(() => renderMarkdownWithMath(props.content, renderMarkdown))
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -->
  <div class="md-body" v-html="renderedHtml" />
</template>

<style scoped>
/* Markdown 渲染样式（适配 宣纸 / 羊皮 / 墨夜 三主题） */
.md-body :deep(.math-formula) { font-family: Georgia, 'Times New Roman', serif; color: var(--ink-primary); }
.md-body :deep(.math-inline) { white-space: nowrap; padding: 0 2px; }
.md-body :deep(.math-block) { display: block; text-align: center; margin: 10px 0; font-size: 1.08em; }
.md-body :deep(.math-frac) { display: inline-flex; flex-direction: column; vertical-align: middle; text-align: center; line-height: 1.15; padding: 0 2px; }
.md-body :deep(.math-num) { border-bottom: 1px solid currentColor; padding: 0 3px 2px; }
.md-body :deep(.math-den) { padding: 2px 3px 0; }
.md-body :deep(.math-sqrt) { display: inline-flex; align-items: center; }
.md-body :deep(.math-radicand) { border-top: 1px solid currentColor; padding: 0 2px; }
.md-body :deep(.math-text) { font-family: var(--font-sans); }
.md-body :deep(.math-bold) { font-weight: 700; }
.md-body :deep(.math-roman) { font-style: normal; }
.md-body :deep(h1),
.md-body :deep(h2) {
  font-family: var(--font-display);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--tracking-snug);
  color: var(--ink-primary);
  margin: 10px 0 5px;
  line-height: var(--leading-snug);
}

.md-body :deep(h1) {
  font-size: var(--text-lg);
}

.md-body :deep(h2) {
  font-size: var(--text-md);
}

.md-body :deep(h3),
.md-body :deep(h4) {
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
  margin: 8px 0 4px;
  line-height: var(--leading-snug);
}

.md-body :deep(h3) {
  font-size: var(--text-base);
}

.md-body :deep(h4) {
  font-size: var(--text-sm);
}

.md-body :deep(h1:first-child),
.md-body :deep(h2:first-child),
.md-body :deep(h3:first-child),
.md-body :deep(h4:first-child) {
  margin-top: 0;
}

.md-body :deep(p) {
  margin: 0 0 7px;
}

.md-body :deep(p:last-child) {
  margin-bottom: 0;
}

.md-body :deep(strong) {
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
}

.md-body :deep(ul),
.md-body :deep(ol) {
  margin: 5px 0 7px 18px;
  padding: 0;
}

.md-body :deep(li) {
  margin-bottom: 3px;
}

.md-body :deep(blockquote) {
  margin: 7px 0;
  padding: 6px 11px;
  border-left: 2.5px solid var(--accent);
  background: var(--bg-subtle);
  border-radius: 0 var(--radius-xs) var(--radius-xs) 0;
  color: var(--ink-secondary);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
}

.md-body :deep(code) {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  color: var(--ink-primary);
  padding: 1px 5px;
  border-radius: 5px;
}

.md-body :deep(pre.md-pre) {
  position: relative;
  margin: 7px 0;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-recessed);
  border: 1px solid var(--border-subtle);
  color: var(--ink-primary);
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
}

.md-body :deep(pre.md-pre code) {
  background: none;
  border: none;
  padding: 0;
  color: inherit;
  font-size: inherit;
}

.md-body :deep(.md-code-lang) {
  display: block;
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  letter-spacing: var(--tracking-wider);
  color: var(--ink-muted);
  margin-bottom: 5px;
  text-transform: uppercase;
}

.md-body :deep(hr) {
  border: none;
  border-top: 1px solid var(--border-subtle);
  margin: 9px 0;
}

.md-body :deep(.md-table-wrap) {
  overflow-x: auto;
  margin: 7px 0;
  border-radius: var(--radius-xs);
  border: 1px solid var(--border-subtle);
}

.md-body :deep(table) {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  background: var(--bg-surface);
}

.md-body :deep(th),
.md-body :deep(td) {
  border-bottom: 1px solid var(--border-subtle);
  border-right: 1px solid var(--border-subtle);
  padding: 5px 8px;
  text-align: left;
}

.md-body :deep(th:last-child),
.md-body :deep(td:last-child) {
  border-right: none;
}

.md-body :deep(tbody tr:last-child td) {
  border-bottom: none;
}

.md-body :deep(th) {
  background: var(--bg-subtle);
  font-weight: var(--weight-semibold);
  color: var(--ink-secondary);
}

.md-body :deep(.md-ref) {
  display: inline-block;
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  color: var(--accent-ink);
  background: var(--accent-soft);
  padding: 0 5px;
  border-radius: 4px;
  margin: 0 1px;
}

.md-body :deep(a) {
  color: var(--accent-ink);
  text-decoration: underline;
  text-underline-offset: 2px;
}
</style>
