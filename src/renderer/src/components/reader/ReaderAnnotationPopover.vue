<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  ANNOTATION_COLORS,
  ANNOTATION_COLOR_META,
  type AnnotationColor,
  type ReaderAnnotation
} from '@shared/annotations'
import { isPrimaryModifierEvent } from '@shared/platform'
import AppIcon from '@renderer/components/AppIcon.vue'
import MarkdownContent from '@renderer/components/common/MarkdownContent.vue'
import { platform } from '@renderer/utils/platform'

export type PopoverMode = 'capture' | 'view' | 'editing'

const props = defineProps<{
  open: boolean
  mode: PopoverMode
  annotation: ReaderAnnotation | null
  anchorRect: { left: number; top: number; right: number; bottom: number } | null
}>()

const emit = defineEmits<{
  close: []
  'update:mode': [mode: PopoverMode]
  'save-note': [payload: { id: string; note: string }]
  recolor: [payload: { id: string; color: AnnotationColor }]
  'toggle-resolved': [payload: { id: string; resolved: boolean }]
  delete: [id: string]
  'ask-ai': [annotation: ReaderAnnotation]
  'copy-bilingual': [annotation: ReaderAnnotation]
}>()

const textareaRef = ref<HTMLTextAreaElement | null>(null)
const draft = ref('')
const showPaired = ref(false)
const isComposing = ref(false)

const POPOVER_W = 348
const POPOVER_EST_H = 250

const cardStyle = computed(() => {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const r = props.anchorRect
  if (!r) {
    return {
      left: `${Math.max(12, Math.round((vw - POPOVER_W) / 2))}px`,
      top: '108px'
    }
  }
  const centerX = r.left + (r.right - r.left) * 0.5
  const left = Math.min(Math.max(12, Math.round(centerX - POPOVER_W * 0.5)), Math.max(12, vw - POPOVER_W - 12))
  const inViewport = r.bottom >= 60 && r.top <= vh - 40
  if (!inViewport) {
    return { left: `${left}px`, top: '108px' }
  }
  const belowTop = r.bottom + 10
  const placeAbove = belowTop + POPOVER_EST_H > vh - 14 && r.top - POPOVER_EST_H - 10 > 62
  const top = placeAbove
    ? Math.max(66, Math.round(r.top - POPOVER_EST_H - 10))
    : Math.min(vh - 140, Math.max(66, Math.round(belowTop)))
  return { left: `${left}px`, top: `${top}px` }
})

const captureAnchorTop = computed(() => {
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const rawTop = props.anchorRect?.top ?? 120
  return `${Math.min(vh - 30, Math.max(64, Math.round(rawTop)))}px`
})

const colorMeta = computed(() =>
  props.annotation ? ANNOTATION_COLOR_META[props.annotation.color] : ANNOTATION_COLOR_META.amber
)

function focusTextarea(): void {
  void nextTick(() => {
    const el = textareaRef.value
    if (!el) return
    el.focus({ preventScroll: true })
    const len = el.value.length
    el.setSelectionRange(len, len)
  })
}

watch(
  [() => props.open, () => props.annotation?.id, () => props.mode],
  ([open, id, mode], [prevOpen, prevId]) => {
    if (!open || !id || !props.annotation) return
    if (!prevOpen || id !== prevId) {
      draft.value = props.annotation.note
      showPaired.value = false
      isComposing.value = false
    }
    if (mode === 'capture' || mode === 'editing') {
      focusTextarea()
    }
  },
  { immediate: true }
)

function commitDraft(closeAfter: boolean): void {
  if (!props.annotation) return
  const next = draft.value
  if (next !== props.annotation.note) {
    emit('save-note', { id: props.annotation.id, note: next })
  }
  if (closeAfter) emit('close')
}

function onCompositionStart(): void {
  isComposing.value = true
  if (props.mode === 'capture') {
    emit('update:mode', 'editing')
  }
}

function onCompositionEnd(): void {
  isComposing.value = false
}

function onTextareaInput(): void {
  if (props.mode === 'capture' && draft.value.length > 0) {
    emit('update:mode', 'editing')
  }
}

function onTextareaKeyDown(e: KeyboardEvent): void {
  // 折叠空捕获态：保留阅读器常用滚屏/全局快捷键，绝不误吞空格或快捷键
  if (props.mode === 'capture' && !draft.value && !isComposing.value) {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      emit('close')
      return
    }
    if (e.altKey || e.metaKey || e.ctrlKey) {
      // 交给 ReaderView 全局快捷键处理（Alt+1~4 切色、Cmd/Ctrl+Z/F/G/缩放）
      return
    }
    if (
      e.key === ' ' ||
      e.key === 'ArrowDown' ||
      e.key === 'ArrowUp' ||
      e.key === 'PageDown' ||
      e.key === 'PageUp' ||
      e.key === 'Home' ||
      e.key === 'End'
    ) {
      e.preventDefault()
      return
    }
    return
  }

  if (e.key === 'Escape' && !e.isComposing) {
    e.preventDefault()
    e.stopPropagation()
    commitDraft(true)
    return
  }
  if (isPrimaryModifierEvent(e, platform.os) && e.key === 'Enter') {
    e.preventDefault()
    commitDraft(true)
  }
}

function flushDraft(): void {
  if (props.open && props.annotation && draft.value !== props.annotation.note) {
    emit('save-note', { id: props.annotation.id, note: draft.value })
  }
}

defineExpose({ flushDraft })
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open && annotation"
      class="annotation-popover"
      :class="[annotation.color, { 'capture-armed': mode === 'capture' }]"
      :style="mode === 'capture' ? { left: '12px', top: captureAnchorTop } : cardStyle"
      role="dialog"
      aria-label="批注气泡"
      @mousedown.stop
      @click.stop
    >
      <template v-if="mode !== 'capture'">
        <header class="pop-head">
          <div class="pop-colors">
            <button
              v-for="color in ANNOTATION_COLORS"
              :key="color"
              type="button"
              class="pop-swatch"
              :class="[color, { active: annotation.color === color }]"
              :title="`设为${ANNOTATION_COLOR_META[color].label}（${ANNOTATION_COLOR_META[color].meaning}）`"
              @click="emit('recolor', { id: annotation.id, color })"
            />
          </div>
          <span class="pop-meaning">{{ colorMeta.shortLabel }}</span>

          <div class="pop-actions">
            <button
              v-if="annotation.color === 'blue'"
              type="button"
              class="pop-icon-btn"
              :class="{ active: annotation.resolved }"
              :title="annotation.resolved ? '已解决（点击恢复待查）' : '标记该疑问已解决'"
              @click="emit('toggle-resolved', { id: annotation.id, resolved: !annotation.resolved })"
            >
              <AppIcon name="check-circle" :size="13" />
            </button>
            <button
              type="button"
              class="pop-icon-btn"
              title="结合当前内容向 AI 追问"
              @click="emit('ask-ai', annotation)"
            >
              <AppIcon name="sparkle" :size="13" />
            </button>
            <button
              type="button"
              class="pop-icon-btn"
              title="复制双语摘录与批注"
              @click="emit('copy-bilingual', annotation)"
            >
              <AppIcon name="copy" :size="13" />
            </button>
            <button
              type="button"
              class="pop-icon-btn danger"
              title="删除标注（可撤销）"
              @click="emit('delete', annotation.id)"
            >
              <AppIcon name="trash" :size="13" />
            </button>
            <button
              type="button"
              class="pop-icon-btn"
              title="关闭（Esc）"
              @click="commitDraft(true)"
            >
              <AppIcon name="close" :size="13" />
            </button>
          </div>
        </header>

        <div v-if="annotation.quote" class="pop-quote-wrap">
          <blockquote class="pop-quote">{{ annotation.quote }}</blockquote>
          <button
            v-if="annotation.pairedQuote"
            type="button"
            class="paired-toggle"
            @click="showPaired = !showPaired"
          >
            {{ showPaired ? '收起对照' : annotation.side === 'en' ? '查看对应译文' : '查看对应原文' }}
          </button>
          <p v-if="showPaired && annotation.pairedQuote" class="pop-paired">{{ annotation.pairedQuote }}</p>
        </div>

        <div v-if="mode === 'view'" class="pop-view-body" @click="emit('update:mode', 'editing')">
          <MarkdownContent v-if="annotation.note.trim()" :content="annotation.note" />
          <p v-else class="pop-placeholder">点击补充批注（支持 Markdown、公式与 #标签）…</p>
          <div class="pop-view-foot">
            <button type="button" class="btn btn-subtle btn-sm" @click.stop="emit('update:mode', 'editing')">
              <AppIcon name="edit" :size="12" />
              <span>{{ annotation.note.trim() ? '编辑笔记' : '添加笔记' }}</span>
            </button>
          </div>
        </div>
      </template>

      <!-- 同一个 textarea 承担「折叠态零吞字 IME 捕获」与「可见态批注编辑」，保证中文输入法不断联 -->
      <div v-show="mode === 'capture' || mode === 'editing'" class="pop-editor">
        <textarea
          ref="textareaRef"
          v-model="draft"
          :data-note-capture="mode === 'capture' ? 'armed' : undefined"
          rows="4"
          class="pop-textarea"
          placeholder="写下你的思考、摘要或 #标签（支持 Markdown / 公式）…"
          aria-label="精读批注输入"
          @compositionstart="onCompositionStart"
          @compositionend="onCompositionEnd"
          @input="onTextareaInput"
          @keydown="onTextareaKeyDown"
        />
        <footer v-if="mode === 'editing'" class="pop-edit-foot">
          <span class="pop-shortcut">{{ platform.os === 'darwin' ? '⌘' : 'Ctrl' }}+↵ 保存 · 点击外部自动保存</span>
          <button type="button" class="btn btn-primary btn-sm" @click="commitDraft(true)">保存</button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.annotation-popover {
  --hl-solid: var(--hl-amber-solid);
  --hl-bg: var(--hl-amber-bg);
  position: fixed;
  z-index: 108;
  width: 348px;
  max-width: calc(100vw - 24px);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-top: 3px solid var(--hl-solid);
  box-shadow: var(--shadow-lg);
  color: var(--ink-primary);
  overflow: hidden;
}

.annotation-popover.green { --hl-solid: var(--hl-green-solid); --hl-bg: var(--hl-green-bg); }
.annotation-popover.blue { --hl-solid: var(--hl-blue-solid); --hl-bg: var(--hl-blue-bg); }
.annotation-popover.rose { --hl-solid: var(--hl-rose-solid); --hl-bg: var(--hl-rose-bg); }

/* 折叠捕获态：视觉隐身不遮挡正文，但保留原生 DOM 焦点让中文输入法零吞字 */
.annotation-popover.capture-armed {
  width: 1px;
  height: 1px;
  opacity: 0;
  border: 0;
  box-shadow: none;
  pointer-events: none;
  overflow: hidden;
}

.pop-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
}

.pop-colors {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.pop-swatch {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 1.5px solid transparent;
  background: var(--hl-amber-solid);
  cursor: pointer;
  padding: 0;
  transition: transform 0.14s var(--ease-out);
}

.pop-swatch.green { background: var(--hl-green-solid); }
.pop-swatch.blue { background: var(--hl-blue-solid); }
.pop-swatch.rose { background: var(--hl-rose-solid); }
.pop-swatch:hover { transform: scale(1.14); }
.pop-swatch.active { box-shadow: 0 0 0 2px var(--bg-elevated), 0 0 0 3.5px var(--ink-primary); }

.pop-meaning {
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  color: var(--ink-muted);
}

.pop-actions {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.pop-icon-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--ink-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 0.14s var(--ease-out), color 0.14s var(--ease-out);
}

.pop-icon-btn:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.pop-icon-btn.active {
  color: var(--sage);
  background: var(--sage-soft);
}

.pop-icon-btn.danger:hover {
  color: var(--danger);
  background: var(--danger-soft);
}

.pop-quote-wrap {
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-subtle);
  background: color-mix(in srgb, var(--hl-bg) 28%, var(--bg-surface));
}

.pop-quote {
  margin: 0;
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.paired-toggle {
  margin-top: 5px;
  border: none;
  background: transparent;
  padding: 0;
  font-size: var(--text-2xs);
  color: var(--accent-ink);
  cursor: pointer;
}

.paired-toggle:hover {
  text-decoration: underline;
}

.pop-paired {
  margin: 5px 0 0;
  padding-top: 5px;
  border-top: 1px dashed var(--border-subtle);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-muted);
  max-height: 90px;
  overflow-y: auto;
}

.pop-view-body {
  padding: 10px 12px;
  cursor: text;
  max-height: 220px;
  overflow-y: auto;
  font-size: var(--text-sm);
}

.pop-placeholder {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--ink-muted);
}

.pop-view-foot {
  margin-top: 10px;
  display: flex;
  justify-content: flex-end;
}

.pop-editor {
  padding: 10px 12px;
}

.pop-textarea {
  width: 100%;
  min-height: 82px;
  max-height: 220px;
  resize: vertical;
  border: 1px solid var(--border-default);
  border-radius: 7px;
  background: var(--bg-surface);
  color: var(--ink-primary);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  padding: 8px 10px;
  outline: none;
}

.pop-textarea:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-ring);
}

.pop-edit-foot {
  margin-top: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.pop-shortcut {
  font-size: var(--text-2xs);
  color: var(--ink-muted);
}
</style>
