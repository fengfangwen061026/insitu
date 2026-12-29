<script setup lang="ts">
import { computed } from 'vue'
import {
  ANNOTATION_COLORS,
  ANNOTATION_COLOR_META,
  type AnnotationColor
} from '@shared/annotations'
import { platform } from '@renderer/utils/platform'
import AppIcon from '@renderer/components/AppIcon.vue'

const props = defineProps<{
  open: boolean
  activeColor: AnnotationColor | null
  armedForTyping: boolean
  annotationCount: number
  drawerOpen: boolean
  canUndo: boolean
}>()

const emit = defineEmits<{
  'select-color': [color: AnnotationColor | null]
  undo: []
  'new-doc-note': []
  'toggle-drawer': []
  exit: []
}>()

const altKey = computed(() => (platform.os === 'darwin' ? 'Option' : 'Alt'))
const undoShortcut = computed(() => (platform.os === 'darwin' ? '⌘Z' : 'Ctrl+Z'))

const statusHint = computed(() => {
  if (props.armedForTyping) return '已标注 · 直接打字即可写入笔记'
  if (!props.activeColor) return '普通浏览 · 选字不自动标色'
  const meta = ANNOTATION_COLOR_META[props.activeColor]
  return `划选即标「${meta.shortLabel}」`
})

function onColorClick(color: AnnotationColor): void {
  emit('select-color', props.activeColor === color ? null : color)
}
</script>

<template>
  <Transition name="note-bar-drop">
    <div
      v-if="open"
      class="note-mode-bar"
      data-tour="reader-note-bar"
      role="toolbar"
      aria-label="笔记模式悬浮栏"
      @mousedown.prevent.stop
      @click.stop
    >
      <div class="bar-badge">
        <span class="bar-dot" :class="activeColor ?? 'idle'" />
        <span>笔记模式</span>
      </div>

      <span class="bar-sep" aria-hidden="true" />

      <div class="color-group" role="radiogroup" aria-label="选择荧光笔颜色">
        <button
          type="button"
          class="pointer-btn"
          :class="{ active: activeColor === null }"
          title="临时切换为普通浏览（选中文字不自动标色）"
          @click="emit('select-color', null)"
        >
          浏览
        </button>

        <button
          v-for="(color, idx) in ANNOTATION_COLORS"
          :key="color"
          type="button"
          class="pen-swatch"
          :class="[color, { active: activeColor === color }]"
          role="radio"
          :aria-checked="activeColor === color"
          :aria-label="`${ANNOTATION_COLOR_META[color].label}：${ANNOTATION_COLOR_META[color].meaning}`"
          :title="`${ANNOTATION_COLOR_META[color].label} · ${ANNOTATION_COLOR_META[color].meaning}（${altKey}+${idx + 1}）`"
          @click="onColorClick(color)"
        >
          <span class="swatch-core" />
        </button>
      </div>

      <span class="bar-hint" :class="{ armed: armedForTyping }">{{ statusHint }}</span>

      <span class="bar-sep" aria-hidden="true" />

      <div class="bar-ops">
        <button
          v-if="canUndo"
          type="button"
          class="bar-btn"
          :title="`撤销上一次标注操作（${undoShortcut}）`"
          @click="emit('undo')"
        >
          <AppIcon name="rotate" :size="13" />
          <span>撤销</span>
        </button>

        <button
          type="button"
          class="bar-btn"
          title="无需划词，直接记录整篇读后感或章节笔记"
          @click="emit('new-doc-note')"
        >
          <AppIcon name="plus" :size="13" />
          <span>自由笔记</span>
        </button>

        <button
          type="button"
          class="bar-btn"
          :class="{ active: drawerOpen }"
          title="展开或收起右侧精读笔记工作台"
          @click="emit('toggle-drawer')"
        >
          <AppIcon name="panel-right" :size="13" />
          <span>列表</span>
          <span v-if="annotationCount > 0" class="bar-count">{{ annotationCount }}</span>
        </button>

        <button
          type="button"
          class="bar-close"
          title="退出笔记模式（Esc）"
          aria-label="退出笔记模式"
          @click="emit('exit')"
        >
          <AppIcon name="close" :size="13" />
        </button>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.note-mode-bar {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 35;
  max-width: calc(100% - 28px);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px 6px 12px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg-elevated) 92%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid var(--border-default);
  box-shadow: var(--shadow-md);
  color: var(--ink-primary);
  user-select: none;
}

.bar-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
  white-space: nowrap;
}

.bar-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--hl-amber-solid);
  transition: background-color 0.16s var(--ease-out);
}

.bar-dot.green { background: var(--hl-green-solid); }
.bar-dot.blue { background: var(--hl-blue-solid); }
.bar-dot.rose { background: var(--hl-rose-solid); }
.bar-dot.idle { background: var(--ink-muted); }

.bar-sep {
  width: 1px;
  height: 16px;
  background: var(--border-subtle);
  flex-shrink: 0;
}

.color-group {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.pointer-btn {
  height: 24px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--ink-secondary);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s var(--ease-out), border-color 0.15s var(--ease-out), color 0.15s var(--ease-out);
}

.pointer-btn:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.pointer-btn.active {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
}

.pen-swatch {
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 50%;
  border: 1.5px solid transparent;
  background: transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition:
    transform var(--dur-spring) var(--ease-spring-snappy),
    border-color 0.16s var(--ease-out),
    box-shadow 0.16s var(--ease-out);
}

.pen-swatch:hover {
  transform: scale(1.12);
}

.pen-swatch:active {
  transform: scale(0.94);
}

.swatch-core {
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: var(--hl-amber-solid);
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.12);
}

.pen-swatch.green .swatch-core { background: var(--hl-green-solid); }
.pen-swatch.blue .swatch-core { background: var(--hl-blue-solid); }
.pen-swatch.rose .swatch-core { background: var(--hl-rose-solid); }

.pen-swatch.active {
  border-color: var(--ink-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--ink-primary) 14%, transparent);
}

.bar-hint {
  font-size: var(--text-xs);
  color: var(--ink-muted);
  white-space: nowrap;
  padding: 0 2px;
  transition: color 0.16s var(--ease-out);
}

.bar-hint.armed {
  color: var(--accent-ink);
  font-weight: var(--weight-medium);
}

.bar-ops {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.bar-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--ink-secondary);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.15s var(--ease-out), border-color 0.15s var(--ease-out), color 0.15s var(--ease-out);
}

.bar-btn:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.bar-btn.active {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
}

.bar-count {
  font-size: var(--text-2xs);
  font-variant-numeric: tabular-nums;
  opacity: 0.85;
}

.bar-close {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--ink-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 0.15s var(--ease-out), color 0.15s var(--ease-out);
}

.bar-close:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.note-bar-drop-enter-active,
.note-bar-drop-leave-active {
  transition: opacity 0.18s var(--ease-out), transform 0.22s var(--ease-out);
}

.note-bar-drop-enter-from,
.note-bar-drop-leave-to {
  opacity: 0;
  transform: translate(-50%, -10px) scale(0.97);
}

@media (max-width: 900px) {
  .bar-hint {
    display: none;
  }
}
</style>
