<script setup lang="ts">
import AppIcon from '@renderer/components/AppIcon.vue'

defineProps<{
  page: number
  applying: boolean
}>()

const emit = defineEmits<{
  apply: []
  reset: []
}>()
</script>

<template>
  <div class="rotation-confirm-bar" role="status" aria-live="polite">
    <div class="rotation-info">
      <AppIcon name="rotate-cw" :size="14" class="rotation-icon" />
      <span v-if="applying">正在按当前方向重新识别并翻译第 {{ page }} 页…</span>
      <span v-else>第 {{ page }} 页方向已调整</span>
    </div>
    <span v-if="!applying" class="rotation-sep" aria-hidden="true">·</span>
    <div class="rotation-actions">
      <button
        type="button"
        class="btn btn-primary btn-sm"
        :disabled="applying"
        @click="emit('apply')"
      >
        {{ applying ? '处理中…' : '按当前方向重新识别并翻译' }}
      </button>
      <button
        type="button"
        class="btn btn-ghost btn-sm"
        :disabled="applying"
        @click="emit('reset')"
      >
        还原
      </button>
    </div>
  </div>
</template>

<style scoped>
.rotation-confirm-bar {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 7px 16px;
  background: var(--accent-soft);
  border-bottom: 1px solid var(--accent-ring);
  color: var(--ink-primary);
  font-size: var(--text-xs);
  flex-shrink: 0;
}

.rotation-info {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: var(--weight-medium);
}

.rotation-icon {
  color: var(--accent-ink);
  flex-shrink: 0;
}

.rotation-sep {
  color: var(--ink-muted);
}

.rotation-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
</style>
