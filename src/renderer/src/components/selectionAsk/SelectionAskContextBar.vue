<script setup lang="ts">
import type { ResolvedSelectionContext } from '@shared/selectionAsk'
import AppIcon from '@renderer/components/AppIcon.vue'
import MotionCollapse from '@renderer/components/common/MotionCollapse.vue'

defineProps<{
  resolvedCtx: ResolvedSelectionContext
  showDetail: boolean
}>()

const emit = defineEmits<{
  'update:showDetail': [value: boolean]
}>()
</script>

<template>
  <div class="ask-ctx-strip">
    <div class="ctx-chips">
      <span class="ctx-chip" :title="'领域：' + resolvedCtx.domain">
        <AppIcon name="compass" :size="11" class="ctx-chip-icon" />
        <span class="ctx-chip-text">{{ resolvedCtx.domain }}</span>
      </span>
      <span
        v-if="resolvedCtx.style && resolvedCtx.style !== '未标注'"
        class="ctx-chip"
        :title="'内容类型：' + resolvedCtx.style"
      >
        <AppIcon name="tag" :size="11" class="ctx-chip-icon" />
        <span class="ctx-chip-text">{{ resolvedCtx.style }}</span>
      </span>
      <span class="ctx-chip page" :title="resolvedCtx.pageLabel">
        <AppIcon name="doc" :size="11" class="ctx-chip-icon" />
        <span class="ctx-chip-text">{{ resolvedCtx.pageLabel }}</span>
      </span>
    </div>
    <button
      type="button"
      class="ctx-toggle"
      :aria-expanded="showDetail"
      @click="emit('update:showDetail', !showDetail)"
    >
      <span>{{ showDetail ? '收起参考内容' : '查看参考内容' }}</span>
      <AppIcon name="chevron-down" :size="12" class="ctx-chevron" :class="{ open: showDetail }" />
    </button>
  </div>

  <MotionCollapse :open="showDetail">
    <div class="ask-ctx-drawer">
      <div class="ctx-row">
        <span class="ctx-label">文件简介</span>
        <span class="ctx-val">{{ resolvedCtx.summary || '暂无文档简介，将结合本页正文为你解答' }}</span>
      </div>
      <div class="ctx-row">
        <span class="ctx-label">主题领域</span>
        <span class="ctx-val">
          {{ resolvedCtx.domain }} · {{ resolvedCtx.style }}
          <template v-if="resolvedCtx.audience"> · 面向 {{ resolvedCtx.audience }}</template>
          · {{ resolvedCtx.formatLabel }}
        </span>
      </div>
      <div class="ctx-row page-preview-row">
        <span class="ctx-label">本页正文参考（{{ resolvedCtx.pageLabel }}，{{ resolvedCtx.pageCharCount }} 字）</span>
        <div class="ctx-page-preview">{{ resolvedCtx.pageText || '（当前页暂无文字内容）' }}</div>
      </div>
    </div>
  </MotionCollapse>
</template>

<style scoped>
.ask-ctx-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 14px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.ctx-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  flex-wrap: wrap;
}

.ctx-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--ink-secondary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  border-radius: 999px;
  padding: 0 8px;
  max-width: 156px;
}

.ctx-chip-icon {
  color: var(--ink-muted);
  flex-shrink: 0;
}

.ctx-chip-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ctx-chip.page {
  color: var(--accent-ink);
  background: var(--accent-soft);
  border-color: var(--accent-ring);
}

.ctx-chip.page .ctx-chip-icon {
  color: var(--accent);
}

.ctx-toggle {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  border: none;
  background: transparent;
  color: var(--accent-ink);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 6px;
  transition: background-color 0.16s var(--ease-decel), color 0.16s var(--ease-decel);
}

.ctx-toggle:hover {
  background: var(--accent-soft);
}

.ctx-chevron {
  transition: transform var(--dur-spring) var(--ease-spring-snappy);
}

.ctx-chevron.open {
  transform: rotate(180deg);
}

.ask-ctx-drawer {
  padding: 10px 14px;
  background: var(--bg-subtle);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: var(--text-xs);
  flex-shrink: 0;
}

.ctx-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ctx-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  letter-spacing: var(--tracking-wide);
  color: var(--ink-muted);
}

.ctx-val {
  color: var(--ink-secondary);
  line-height: var(--leading-normal);
}

.ctx-page-preview {
  max-height: 92px;
  overflow-y: auto;
  padding: 6px 8px;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  color: var(--ink-secondary);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
