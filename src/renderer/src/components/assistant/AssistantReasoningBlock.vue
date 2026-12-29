<script setup lang="ts">
import AppIcon from '@renderer/components/AppIcon.vue'

withDefaults(
  defineProps<{
    reasoning: string
    streaming?: boolean
  }>(),
  {
    streaming: false
  }
)
</script>

<template>
  <div v-if="streaming" class="reasoning-box live">
    <div class="reasoning-head">
      <span class="breath-dots" aria-hidden="true"><span /><span /><span /></span>
      <span>深度思考中…</span>
    </div>
    <div class="reasoning-body">{{ reasoning }}</div>
  </div>
  <details v-else class="reasoning-box">
    <summary class="reasoning-summary">
      <AppIcon name="bulb" :size="12" class="reasoning-icon" />
      <span>深度思考过程</span>
      <AppIcon name="chevron-down" :size="12" class="reasoning-caret" />
    </summary>
    <div class="reasoning-body">{{ reasoning }}</div>
  </details>
</template>

<style scoped>
.reasoning-box {
  margin-bottom: 9px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  overflow: hidden;
}

.reasoning-head,
.reasoning-summary {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--ink-muted);
  user-select: none;
}

.reasoning-summary {
  cursor: pointer;
  list-style: none;
  transition: background 0.14s var(--ease-out), color 0.14s var(--ease-out);
}

.reasoning-summary::-webkit-details-marker {
  display: none;
}

.reasoning-summary:hover {
  background: var(--bg-hover);
  color: var(--ink-secondary);
}

.reasoning-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.reasoning-caret {
  margin-left: auto;
  color: var(--ink-faint);
  transition: transform var(--dur-spring) var(--ease-spring-snappy);
}

.reasoning-box[open] > .reasoning-summary .reasoning-caret {
  transform: rotate(180deg);
}

.reasoning-body {
  padding: 7px 10px 9px;
  border-top: 1px solid var(--border-subtle);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-muted);
  white-space: pre-wrap;
  max-height: 200px;
  overflow-y: auto;
}
</style>
