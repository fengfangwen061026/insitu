<script setup lang="ts">
import { computed } from 'vue'
import {
  DEFAULT_READER_ZOOM,
  formatZoomPercent,
  MAX_READER_ZOOM,
  MIN_READER_ZOOM
} from '@renderer/core/readerZoom'
import AppIcon from '@renderer/components/AppIcon.vue'

const props = defineProps<{
  label: string
  zoom: number
}>()

const emit = defineEmits<{
  zoomOut: []
  zoomIn: []
  reset: []
}>()

const isDefault = computed(() => Math.abs(props.zoom - DEFAULT_READER_ZOOM) < 0.005)
const zoomText = computed(() => formatZoomPercent(props.zoom))
</script>

<template>
  <div
    class="pane-zoom-pill"
    :class="{ modified: !isDefault }"
    role="group"
    :aria-label="`${label}独立缩放`"
    @mousedown.stop
    @click.stop
  >
    <span class="pill-label">{{ label }}</span>
    <button
      type="button"
      class="pill-step"
      :disabled="zoom <= MIN_READER_ZOOM"
      :title="`缩小${label}`"
      :aria-label="`缩小${label}`"
      @click="emit('zoomOut')"
    >
      <AppIcon name="minus" :size="11" />
    </button>
    <button
      type="button"
      class="pill-pct"
      :title="isDefault ? `${label}当前 100%` : `点击将${label}重置为 100%`"
      @click="emit('reset')"
    >
      {{ zoomText }}
    </button>
    <button
      type="button"
      class="pill-step"
      :disabled="zoom >= MAX_READER_ZOOM"
      :title="`放大${label}`"
      :aria-label="`放大${label}`"
      @click="emit('zoomIn')"
    >
      <AppIcon name="plus" :size="11" />
    </button>
  </div>
</template>

<style scoped>
.pane-zoom-pill {
  position: absolute;
  top: 10px;
  right: 16px;
  z-index: 15;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 26px;
  padding: 2px 3px 2px 8px;
  border-radius: 999px;
  background: var(--bg-header);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border: 1px solid var(--border-default);
  box-shadow: var(--shadow-xs);
  opacity: 0.78;
  user-select: none;
  transition:
    opacity 0.18s var(--ease-decel),
    border-color 0.18s var(--ease-decel),
    box-shadow 0.18s var(--ease-decel);
}

.pane-zoom-pill:hover,
.pane-zoom-pill:focus-within,
.pane-zoom-pill.modified {
  opacity: 1;
}

.pane-zoom-pill.modified {
  border-color: var(--accent-ring);
  box-shadow: var(--shadow-sm);
}

.pill-label {
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  color: var(--ink-muted);
  margin-right: 3px;
}

.pill-step,
.pill-pct {
  border: none;
  background: transparent;
  color: var(--ink-primary);
  border-radius: 999px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition:
    background-color 0.14s var(--ease-decel),
    color 0.14s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.pill-step {
  width: 20px;
  height: 20px;
  color: var(--ink-secondary);
}

.pill-step:hover:not(:disabled),
.pill-pct:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.pill-step:active:not(:disabled),
.pill-pct:active {
  transform: scale(0.9);
  transition-duration: var(--dur-press);
}

.pill-step:disabled {
  opacity: 0.35;
  cursor: default;
}

.pill-pct {
  min-width: 38px;
  height: 20px;
  padding: 0 4px;
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  font-variant-numeric: tabular-nums;
}

.pane-zoom-pill.modified .pill-pct {
  color: var(--accent-ink);
}
</style>
