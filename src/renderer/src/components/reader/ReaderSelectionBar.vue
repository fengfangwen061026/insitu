<script setup lang="ts">
import { ANNOTATION_COLORS, ANNOTATION_COLOR_META, type AnnotationColor } from '@shared/annotations'
import AppIcon from '@renderer/components/AppIcon.vue'

defineProps<{
  show: boolean
  x: number
  y: number
  below: boolean
  singleWord: string
}>()

const emit = defineEmits<{
  ask: []
  lookup: []
  highlight: [color: AnnotationColor]
  note: []
}>()
</script>

<template>
  <Teleport to="body">
    <Transition :name="below ? 'selection-pop-below' : 'selection-pop'">
      <div
        v-if="show"
        class="selection-bar"
        :class="{ below }"
        :style="{ left: x + 'px', top: y + 'px' }"
        role="toolbar"
        aria-label="划词快捷操作"
        @mousedown.prevent.stop
        @click.stop
      >
        <div class="selection-bar-inner">
          <button type="button" class="sel-btn sel-btn-ask" @click="emit('ask')">
            <AppIcon name="sparkle" :size="13" class="sel-icon" />
            <span>问 AI</span>
          </button>
          <template v-if="singleWord">
            <span class="sel-divider" aria-hidden="true" />
            <button type="button" class="sel-btn sel-btn-lookup" @click="emit('lookup')">
              <AppIcon name="search" :size="13" class="sel-icon" />
              <span>查词</span>
            </button>
          </template>
          <span class="sel-divider" aria-hidden="true" />
          <div class="sel-swatches" role="group" aria-label="快捷高亮颜色">
            <button
              v-for="color in ANNOTATION_COLORS"
              :key="color"
              type="button"
              class="sel-swatch"
              :class="color"
              :title="`高亮 · ${ANNOTATION_COLOR_META[color].label}（${ANNOTATION_COLOR_META[color].meaning}）`"
              @click="emit('highlight', color)"
            />
          </div>
          <button type="button" class="sel-btn sel-btn-lookup" @click="emit('note')">
            <AppIcon name="edit" :size="13" class="sel-icon" />
            <span>记笔记</span>
          </button>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.selection-bar {
  position: fixed;
  z-index: 105;
  transform: translate(-50%, -100%);
}

.selection-bar.below {
  transform: translate(-50%, 0);
}

.selection-bar-inner {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
}

.sel-divider {
  width: 1px;
  height: 15px;
  margin: 0 2px;
  background: var(--border-subtle);
  flex-shrink: 0;
}

.sel-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--ink-primary);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  line-height: var(--leading-tight);
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.16s var(--ease-decel),
    color 0.16s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.sel-btn:active {
  transform: scale(0.94);
  transition-duration: var(--dur-press);
}

.sel-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--accent-ring);
}

.sel-btn-ask {
  color: var(--accent-ink);
  font-weight: var(--weight-semibold);
}

.sel-btn-ask .sel-icon {
  color: var(--accent);
}

.sel-btn-ask:hover {
  background: var(--accent-soft);
}

.sel-btn-ask:active {
  background: var(--accent-soft-strong);
}

.sel-btn-lookup {
  color: var(--ink-primary);
}

.sel-btn-lookup .sel-icon {
  color: var(--ink-secondary);
}

.sel-btn-lookup:hover {
  background: var(--bg-hover);
}

.sel-btn-lookup:hover .sel-icon {
  color: var(--ink-primary);
}

.sel-swatches {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 5px;
}

.sel-swatch {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 1.5px solid rgba(0, 0, 0, 0.14);
  background: var(--hl-amber-solid);
  cursor: pointer;
  padding: 0;
  transition: transform var(--dur-spring) var(--ease-spring-snappy);
}

.sel-swatch.green { background: var(--hl-green-solid); }
.sel-swatch.blue { background: var(--hl-blue-solid); }
.sel-swatch.rose { background: var(--hl-rose-solid); }

.sel-swatch:hover {
  transform: scale(1.2);
}

.sel-swatch:active {
  transform: scale(0.92);
}
</style>
