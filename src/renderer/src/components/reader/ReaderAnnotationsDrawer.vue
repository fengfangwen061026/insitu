<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  ANNOTATION_COLORS,
  ANNOTATION_COLOR_META,
  formatAnnotationsMarkdown,
  type AnnotationColor,
  type AnnotationExportTemplate,
  type AnnotationUpdatePatch,
  type ReaderAnnotation
} from '@shared/annotations'
import { isPrimaryModifierEvent } from '@shared/platform'
import type { DocData } from '@shared/types'
import AppIcon from '@renderer/components/AppIcon.vue'
import ReaderAnnotationCard from '@renderer/components/reader/ReaderAnnotationCard.vue'
import ReaderAnnotationsFilterBar from '@renderer/components/reader/ReaderAnnotationsFilterBar.vue'
import {
  collectAnnotationTags,
  copyAnnotationsMarkdown,
  filterAnnotations,
  groupAnnotationsByChapter,
  type AnnotationKindFilter
} from '@renderer/core/annotations'
import type { DocOutlineItem } from '@renderer/core/docOutline'
import { isSampleDocId } from '@renderer/core/sampleReaderSandbox'
import { platform } from '@renderer/utils/platform'
import { toast } from '@renderer/utils/toast'

const props = defineProps<{
  open: boolean
  doc: DocData
  annotations: ReaderAnnotation[]
  outline?: DocOutlineItem[]
  focusDocNoteSeq?: number
}>()

const emit = defineEmits<{
  close: []
  jump: [annotation: ReaderAnnotation]
  update: [payload: { id: string; patch: AnnotationUpdatePatch }]
  delete: [id: string]
  'add-doc-note': [payload: { note: string; color: AnnotationColor }]
  'ask-ai': [annotation: ReaderAnnotation]
  'summarize-ai': [mode: 'summary' | 'questions']
}>()

const docNoteInputRef = ref<HTMLTextAreaElement | null>(null)
const colorFilter = ref<AnnotationColor | 'all'>('all')
const kindFilter = ref<AnnotationKindFilter>('all')
const tagFilter = ref('')
const searchQuery = ref('')
const sortOrder = ref<'position' | 'recent'>('position')
const groupByChapter = ref(false)
const editingId = ref('')
const expandedPairedIds = ref<Set<string>>(new Set())
const docNoteOpen = ref(false)
const docNoteDraft = ref('')
const docNoteColor = ref<AnnotationColor>('amber')

const unresolvedQuestionsCount = computed(
  () => props.annotations.filter((item) => item.color === 'blue' && !item.resolved).length
)

const allTags = computed(() => collectAnnotationTags(props.annotations))

const hasOutlineChapters = computed(
  () => (props.outline ?? []).some((item) => item.paraIdx >= 0)
)

const filtered = computed(() =>
  filterAnnotations(props.annotations, {
    color: colorFilter.value,
    kind: kindFilter.value,
    tag: tagFilter.value,
    query: searchQuery.value,
    sortOrder: sortOrder.value
  })
)

const groupedItems = computed(() =>
  groupAnnotationsByChapter(
    filtered.value,
    props.outline ?? [],
    groupByChapter.value && hasOutlineChapters.value,
    sortOrder.value
  )
)

watch([() => props.open, () => props.doc.id], () => {
  editingId.value = ''
})

watch(
  () => props.focusDocNoteSeq,
  (seq) => {
    if (!seq) return
    docNoteOpen.value = true
    void nextTick(() => docNoteInputRef.value?.focus())
  }
)

function submitDocNote(): void {
  const text = docNoteDraft.value.trim()
  if (!text) return
  emit('add-doc-note', { note: text, color: docNoteColor.value })
  docNoteDraft.value = ''
  docNoteOpen.value = false
  toast('已保存全文笔记')
}

function onDocNoteKeyDown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && !e.isComposing) {
    e.preventDefault()
    e.stopPropagation()
    docNoteOpen.value = false
    return
  }
  if (isPrimaryModifierEvent(e, platform.os) && e.key === 'Enter') {
    e.preventDefault()
    submitDocNote()
  }
}

function togglePaired(id: string): void {
  const next = new Set(expandedPairedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedPairedIds.value = next
}

async function copyMarkdown(): Promise<void> {
  const markdown = formatAnnotationsMarkdown(props.doc, props.annotations, { template: 'standard', includeTerms: true })
  try {
    await copyAnnotationsMarkdown(markdown)
    toast(`已复制精读笔记 Markdown（共 ${props.annotations.length} 条）`)
  } catch {
    toast('复制失败，请使用导出文件功能', { tone: 'error' })
  }
}

async function exportFile(template: AnnotationExportTemplate): Promise<void> {
  if (isSampleDocId(props.doc.id)) {
    const markdown = formatAnnotationsMarkdown(props.doc, props.annotations, { template, includeTerms: true })
    try {
      await copyAnnotationsMarkdown(markdown)
      toast(`内置案例演示：已将 ${template === 'obsidian' ? 'Obsidian' : 'Markdown'} 笔记复制到剪贴板`)
    } catch {
      toast('内置案例暂不支持写入本地文件，导入文档后可导出文件')
    }
    return
  }
  try {
    const res = await window.electronAPI.annotationsExportFile({ docId: props.doc.id, template })
    if (!res.canceled) {
      toast(`已导出：${res.fileName ?? '精读笔记.md'}`)
    }
  } catch (err) {
    toast(err instanceof Error ? err.message : '导出笔记失败', { tone: 'error' })
  }
}
</script>

<template>
  <Transition name="drawer-right">
    <aside v-if="open" class="annotations-drawer" data-tour="reader-annotations-drawer" aria-label="精读笔记工作台">
      <header class="drawer-head">
        <div class="head-title">
          <strong>精读笔记</strong>
          <span class="head-count">{{ annotations.length }}</span>
        </div>
        <div class="head-ops">
          <button
            v-if="annotations.length > 0"
            type="button"
            class="btn btn-subtle btn-sm ai-op-btn"
            title="让 AI 助手基于当前高亮与批注生成结构化精读总结"
            @click="emit('summarize-ai', 'summary')"
          >
            <AppIcon name="sparkle" :size="12" />
            <span>AI 总结</span>
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-icon"
            title="收起笔记工作台（Esc）"
            @click="emit('close')"
          >
            <AppIcon name="close" :size="14" />
          </button>
        </div>
      </header>

      <!-- 全文自由笔记快捷录入 -->
      <section class="doc-note-composer">
        <button
          v-if="!docNoteOpen"
          type="button"
          class="doc-note-trigger"
          @click="docNoteOpen = true; nextTick(() => docNoteInputRef?.focus())"
        >
          <AppIcon name="plus" :size="13" />
          <span>写一条全文笔记 / 读后感（无需划词）…</span>
        </button>
        <div v-else class="doc-note-box">
          <textarea
            ref="docNoteInputRef"
            v-model="docNoteDraft"
            rows="3"
            placeholder="记录整篇总结、核心观点或 #标签（支持 Markdown 与公式）…"
            @keydown="onDocNoteKeyDown"
          />
          <div class="doc-note-foot">
            <div class="mini-swatches">
              <button
                v-for="color in ANNOTATION_COLORS"
                :key="color"
                type="button"
                class="color-dot"
                :class="[color, { active: docNoteColor === color }]"
                :title="`${ANNOTATION_COLOR_META[color].label} · ${ANNOTATION_COLOR_META[color].meaning}`"
                @click="docNoteColor = color"
              />
            </div>
            <div class="doc-note-btns">
              <button type="button" class="btn btn-ghost btn-sm" @click="docNoteOpen = false">取消</button>
              <button
                type="button"
                class="btn btn-primary btn-sm"
                :disabled="!docNoteDraft.trim()"
                @click="submitDocNote"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      </section>

      <ReaderAnnotationsFilterBar
        v-model:search-query="searchQuery"
        v-model:color-filter="colorFilter"
        v-model:kind-filter="kindFilter"
        v-model:tag-filter="tagFilter"
        v-model:sort-order="sortOrder"
        v-model:group-by-chapter="groupByChapter"
        :has-outline-chapters="hasOutlineChapters"
        :all-tags="allTags"
        :unresolved-questions-count="unresolvedQuestionsCount"
        @summarize-ai="emit('summarize-ai', $event)"
      />

      <div class="annotation-list">
        <template v-for="group in groupedItems" :key="group.key">
          <h4 v-if="group.title" class="chapter-heading">{{ group.title }}</h4>
          <ReaderAnnotationCard
            v-for="item in group.items"
            :key="item.id"
            :item="item"
            :editing="editingId === item.id"
            :paired-expanded="expandedPairedIds.has(item.id)"
            @jump="emit('jump', $event)"
            @update="emit('update', $event)"
            @delete="emit('delete', $event)"
            @ask-ai="emit('ask-ai', $event)"
            @toggle-tag="tagFilter = tagFilter === $event ? '' : $event"
            @toggle-paired="togglePaired"
            @start-edit="editingId = $event"
            @cancel-edit="editingId = ''"
          />
        </template>

        <div v-if="filtered.length === 0" class="empty-stage">
          <p v-if="annotations.length === 0">
            还没有精读笔记。<br />
            开启顶部「笔记」模式，选好颜色后划选文字即可直接标注，打字就能实时写批注。
          </p>
          <p v-else>当前筛选条件下没有匹配的笔记。</p>
        </div>
      </div>

      <footer class="drawer-export">
        <button
          type="button"
          class="btn btn-sm"
          :disabled="annotations.length === 0"
          title="复制完整 Markdown 笔记到剪贴板"
          @click="copyMarkdown"
        >
          <AppIcon name="copy" :size="12" />
          <span>复制 Markdown</span>
        </button>
        <button
          type="button"
          class="btn btn-sm"
          :disabled="annotations.length === 0"
          title="导出为标准 Markdown 文件"
          @click="exportFile('standard')"
        >
          <AppIcon name="download" :size="12" />
          <span>导出 Markdown</span>
        </button>
        <button
          type="button"
          class="btn btn-sm"
          :disabled="annotations.length === 0"
          title="导出为适配 Obsidian 的笔记文件"
          @click="exportFile('obsidian')"
        >
          <AppIcon name="export" :size="12" />
          <span>Obsidian</span>
        </button>
      </footer>
    </aside>
  </Transition>
</template>

<style scoped>
.annotations-drawer {
  width: 372px;
  min-width: 320px;
  max-width: 44vw;
  height: 100%;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-sidebar);
  border-left: 1px solid var(--border-subtle);
  color: var(--ink-primary);
  overflow: hidden;
}

.drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 11px 12px 11px 14px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  flex-shrink: 0;
}

.head-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.head-title strong {
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
}

.head-count {
  font-size: var(--text-2xs);
  font-variant-numeric: tabular-nums;
  color: var(--ink-muted);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  border-radius: 999px;
  padding: 1px 7px;
}

.head-ops {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ai-op-btn {
  color: var(--accent-ink);
  border-color: var(--accent-ring);
}

.doc-note-composer {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  flex-shrink: 0;
}

.doc-note-trigger {
  width: 100%;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border: 1px dashed var(--border-default);
  border-radius: 8px;
  background: var(--bg-subtle);
  color: var(--ink-muted);
  font-size: var(--text-xs);
  cursor: pointer;
  text-align: left;
  transition: border-color 0.15s var(--ease-out), color 0.15s var(--ease-out), background-color 0.15s var(--ease-out);
}

.doc-note-trigger:hover {
  border-color: var(--accent-ring);
  color: var(--accent-ink);
  background: var(--accent-soft);
}

.doc-note-box textarea {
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

.doc-note-box textarea:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-ring);
}

.doc-note-foot {
  margin-top: 7px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.mini-swatches {
  display: inline-flex;
  align-items: center;
  gap: 5px;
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

.doc-note-btns {
  display: inline-flex;
  gap: 4px;
}

.annotation-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.chapter-heading {
  margin: 6px 2px 0;
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  color: var(--ink-muted);
  letter-spacing: var(--tracking-wide);
}

.empty-stage {
  margin: 28px 8px;
  padding: 18px 14px;
  border: 1px dashed var(--border-default);
  border-radius: 10px;
  text-align: center;
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
  color: var(--ink-muted);
}

.drawer-export {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 12px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  flex-shrink: 0;
}

.drawer-export .btn {
  flex: 1;
  justify-content: center;
}
</style>
