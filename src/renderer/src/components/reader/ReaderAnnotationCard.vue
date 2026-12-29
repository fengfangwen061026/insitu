<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import {
  ANNOTATION_COLORS,
  ANNOTATION_COLOR_META,
  type AnnotationUpdatePatch,
  type ReaderAnnotation
} from '@shared/annotations'
import { isPrimaryModifierEvent } from '@shared/platform'
import MarkdownContent from '@renderer/components/common/MarkdownContent.vue'
import { formatAnnotationLocation } from '@renderer/core/annotations'
import { platform } from '@renderer/utils/platform'

const props = defineProps<{
  item: ReaderAnnotation
  editing: boolean
  pairedExpanded: boolean
}>()

const emit = defineEmits<{
  jump: [annotation: ReaderAnnotation]
  update: [payload: { id: string; patch: AnnotationUpdatePatch }]
  delete: [id: string]
  'ask-ai': [annotation: ReaderAnnotation]
  'toggle-tag': [tag: string]
  'toggle-paired': [id: string]
  'start-edit': [id: string]
  'cancel-edit': []
}>()

const editorRef = ref<HTMLTextAreaElement | null>(null)
const editNote = ref('')

watch(
  () => props.editing,
  (isEditing) => {
    if (!isEditing) {
      editNote.value = ''
      return
    }
    editNote.value = props.item.note
    void nextTick(() => editorRef.value?.focus())
  },
  { immediate: true }
)

function sourceLabel(item: ReaderAnnotation): string {
  if (item.source === 'selection-ask') return 'AI 问答'
  if (item.source === 'assistant') return '来自助手'
  return ''
}

function save(): void {
  emit('update', { id: props.item.id, patch: { note: editNote.value } })
  emit('cancel-edit')
}

function onEditKeyDown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && !e.isComposing) {
    e.preventDefault()
    e.stopPropagation()
    emit('cancel-edit')
    return
  }
  if (isPrimaryModifierEvent(e, platform.os) && e.key === 'Enter') {
    e.preventDefault()
    save()
  }
}
</script>

<template>
  <article
    class="annotation-card"
    :class="[item.color, { 'is-doc-note': item.kind === 'doc-note', 'is-resolved': item.resolved }]"
  >
    <div class="card-top">
      <button
        type="button"
        class="loc-btn"
        :disabled="item.kind === 'doc-note'"
        @click="item.kind !== 'doc-note' && emit('jump', item)"
      >
        <span>{{ formatAnnotationLocation(item) }}</span>
      </button>
      <span class="meaning-badge">{{ ANNOTATION_COLOR_META[item.color].shortLabel }}</span>
      <span v-if="sourceLabel(item)" class="source-badge">{{ sourceLabel(item) }}</span>
      <button
        v-if="item.color === 'blue'"
        type="button"
        class="resolve-chip"
        :class="{ done: item.resolved }"
        @click="emit('update', { id: item.id, patch: { resolved: !item.resolved } })"
      >
        {{ item.resolved ? '已解决' : '待查' }}
      </button>
    </div>

    <div v-if="item.quote" class="quote-section">
      <button type="button" class="annotation-quote" @click="emit('jump', item)">
        <blockquote>{{ item.quote }}</blockquote>
      </button>
      <button
        v-if="item.pairedQuote"
        type="button"
        class="paired-btn"
        @click="emit('toggle-paired', item.id)"
      >
        {{ pairedExpanded ? '收起对照' : item.side === 'en' ? '展开对应译文' : '展开对应原文' }}
      </button>
      <p v-if="item.pairedQuote && pairedExpanded" class="paired-text">
        {{ item.pairedQuote }}
      </p>
    </div>

    <div v-if="editing" class="card-editor">
      <textarea
        ref="editorRef"
        v-model="editNote"
        rows="4"
        aria-label="编辑笔记"
        placeholder="支持 Markdown、公式与 #标签…"
        @keydown="onEditKeyDown"
      />
      <div class="editor-actions">
        <span class="shortcut-tip">{{ platform.os === 'darwin' ? '⌘' : 'Ctrl' }}+↵ 保存</span>
        <button type="button" class="btn btn-ghost btn-sm" @click="emit('cancel-edit')">取消</button>
        <button type="button" class="btn btn-primary btn-sm" @click="save">保存</button>
      </div>
    </div>

    <div v-else-if="item.note.trim()" class="card-note-md" @dblclick="emit('start-edit', item.id)">
      <MarkdownContent :content="item.note" />
    </div>
    <p v-else class="empty-note" @click="emit('start-edit', item.id)">点击补充批注…</p>

    <div v-if="item.tags && item.tags.length > 0" class="card-tags">
      <button
        v-for="tag in item.tags"
        :key="tag"
        type="button"
        class="tag-chip tiny"
        @click="emit('toggle-tag', tag)"
      >
        #{{ tag }}
      </button>
    </div>

    <footer class="card-foot">
      <div class="mini-swatches">
        <button
          v-for="color in ANNOTATION_COLORS"
          :key="color"
          type="button"
          class="color-dot small"
          :class="[color, { active: item.color === color }]"
          :title="`设为${ANNOTATION_COLOR_META[color].label}（${ANNOTATION_COLOR_META[color].meaning}）`"
          @click="emit('update', { id: item.id, patch: { color } })"
        />
      </div>
      <div class="card-ops">
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          title="结合当前内容向 AI 追问这条笔记"
          @click="emit('ask-ai', item)"
        >
          问 AI
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="editing ? save() : emit('start-edit', item.id)">
          {{ editing ? '保存' : '编辑' }}
        </button>
        <button type="button" class="btn btn-ghost btn-sm danger-text" @click="emit('delete', item.id)">
          删除
        </button>
      </div>
    </footer>
  </article>
</template>

<style scoped>
.annotation-card {
  --hl-solid: var(--hl-amber-solid);
  --hl-bg: var(--hl-amber-bg);
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  border-left: 3.5px solid var(--hl-solid);
  background: var(--bg-elevated);
  padding: 10px 11px;
  box-shadow: var(--shadow-xs);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.annotation-card.green { --hl-solid: var(--hl-green-solid); --hl-bg: var(--hl-green-bg); }
.annotation-card.blue { --hl-solid: var(--hl-blue-solid); --hl-bg: var(--hl-blue-bg); }
.annotation-card.rose { --hl-solid: var(--hl-rose-solid); --hl-bg: var(--hl-rose-bg); }

.annotation-card.is-resolved {
  opacity: 0.78;
}

.card-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.loc-btn {
  border: 0;
  background: transparent;
  padding: 0;
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  color: var(--ink-muted);
  cursor: pointer;
}

.loc-btn:not(:disabled):hover {
  color: var(--accent-ink);
  text-decoration: underline;
}

.loc-btn:disabled {
  cursor: default;
}

.meaning-badge,
.source-badge {
  font-size: 10px;
  font-weight: var(--weight-medium);
  padding: 1px 6px;
  border-radius: 999px;
}

.meaning-badge {
  background: color-mix(in srgb, var(--hl-bg) 70%, var(--bg-subtle));
  color: var(--ink-primary);
}

.source-badge {
  background: var(--accent-soft);
  color: var(--accent-ink);
}

.resolve-chip {
  margin-left: auto;
  border: 1px solid var(--hl-blue-border);
  background: transparent;
  color: var(--hl-blue-solid);
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  cursor: pointer;
}

.resolve-chip.done {
  border-color: var(--sage-border);
  background: var(--sage-soft);
  color: var(--sage);
}

.quote-section {
  background: color-mix(in srgb, var(--hl-bg) 26%, var(--bg-subtle));
  border-radius: 7px;
  padding: 7px 9px;
}

.annotation-quote {
  border: 0;
  background: transparent;
  padding: 0;
  width: 100%;
  text-align: left;
  color: var(--ink-primary);
  cursor: pointer;
}

blockquote {
  margin: 0;
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.paired-btn {
  margin-top: 5px;
  border: 0;
  background: transparent;
  padding: 0;
  font-size: 11px;
  color: var(--accent-ink);
  cursor: pointer;
}

.paired-btn:hover {
  text-decoration: underline;
}

.paired-text {
  margin: 5px 0 0;
  padding-top: 5px;
  border-top: 1px dashed var(--border-subtle);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-muted);
}

.card-editor textarea {
  width: 100%;
  border: 1px solid var(--border-default);
  border-radius: 7px;
  background: var(--bg-elevated);
  color: var(--ink-primary);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  padding: 8px 9px;
  resize: vertical;
  outline: none;
}

.card-editor textarea:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-ring);
}

.card-note-md {
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  color: var(--ink-primary);
}

.empty-note {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--ink-muted);
  cursor: text;
}

.editor-actions {
  margin-top: 6px;
  display: flex;
  align-items: center;
  gap: 6px;
}

.shortcut-tip {
  margin-right: auto;
  font-size: 11px;
  color: var(--ink-muted);
}

.card-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.tag-chip.tiny {
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--ink-secondary);
  font-size: 11px;
  padding: 0 6px;
  border-radius: 999px;
  cursor: pointer;
}

.card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--border-subtle);
}

.mini-swatches {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.color-dot {
  width: 14px;
  height: 14px;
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

.card-ops {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.danger-text:hover {
  color: var(--danger);
}
</style>
