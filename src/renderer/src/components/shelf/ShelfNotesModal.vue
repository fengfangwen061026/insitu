<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  ANNOTATION_COLORS,
  ANNOTATION_COLOR_META,
  type AnnotationColor,
  type ReaderAnnotation
} from '@shared/annotations'
import type { DocMeta } from '@shared/types'
import AppIcon from '@renderer/components/AppIcon.vue'
import MarkdownContent from '@renderer/components/common/MarkdownContent.vue'
import { formatAnnotationLocation } from '@renderer/core/annotations'

const props = defineProps<{
  open: boolean
  docs: DocMeta[]
}>()

const emit = defineEmits<{
  close: []
  'open-doc-notes': [docId: string]
}>()

const loading = ref(false)
const items = ref<ReaderAnnotation[]>([])
const query = ref('')
const colorFilter = ref<AnnotationColor | 'all'>('all')
const onlyNoted = ref(false)

const docNameMap = computed(() => {
  const map = new Map<string, DocMeta>()
  for (const d of props.docs) map.set(d.id, d)
  return map
})

const visibleItems = computed(() => {
  const q = query.value.trim().toLowerCase()
  return items.value.filter((item) => {
    const doc = docNameMap.value.get(item.docId)
    if (!doc) return false
    if (colorFilter.value !== 'all' && item.color !== colorFilter.value) return false
    if (onlyNoted.value && !item.note.trim()) return false
    if (q) {
      const hay = `${doc.name}\n${doc.title}\n${item.quote}\n${item.pairedQuote ?? ''}\n${item.note}\n${(item.tags ?? []).join(' ')}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
})

async function loadAllAnnotations(): Promise<void> {
  loading.value = true
  try {
    items.value = await window.electronAPI.annotationsListAll()
  } catch (err) {
    console.error('[shelf-notes] 读取全部笔记失败:', err)
    items.value = []
  } finally {
    loading.value = false
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      void loadAllAnnotations()
    }
  },
  { immediate: true }
)
</script>

<template>
  <Teleport to="body">
    <Transition name="modal-spring">
      <div v-if="open" class="notes-backdrop" @click.self="emit('close')">
        <section class="notes-modal" role="dialog" aria-modal="true" aria-label="全部精读笔记">
          <header class="notes-head">
            <div>
              <h2>精读笔记库</h2>
              <p>搜索全部文档的高亮摘录、批注与 AI 笔记（共 {{ visibleItems.length }} 条）</p>
            </div>
            <button type="button" class="btn btn-ghost btn-icon" title="关闭" @click="emit('close')">
              <AppIcon name="close" :size="15" />
            </button>
          </header>

          <div class="notes-toolbar">
            <div class="search-wrap">
              <AppIcon name="search" :size="13" class="search-ico" />
              <input
                v-model="query"
                type="search"
                placeholder="搜索文档名、摘录原文、批注或 #标签…"
                autofocus
              />
            </div>

            <div class="color-group">
              <button
                type="button"
                class="pill"
                :class="{ active: colorFilter === 'all' }"
                @click="colorFilter = 'all'"
              >
                全部
              </button>
              <button
                v-for="color in ANNOTATION_COLORS"
                :key="color"
                type="button"
                class="color-dot"
                :class="[color, { active: colorFilter === color }]"
                :title="`${ANNOTATION_COLOR_META[color].label} · ${ANNOTATION_COLOR_META[color].meaning}`"
                @click="colorFilter = colorFilter === color ? 'all' : color"
              />
              <button
                type="button"
                class="pill"
                :class="{ active: onlyNoted }"
                @click="onlyNoted = !onlyNoted"
              >
                仅看有批注
              </button>
            </div>
          </div>

          <div class="notes-body">
            <div v-if="loading" class="empty-tip">正在加载精读笔记…</div>
            <div v-else-if="visibleItems.length === 0" class="empty-tip">
              {{ items.length === 0 ? '还没有精读笔记，打开任意文档点击顶栏「笔记」开始标注。' : '没有符合条件的笔记。' }}
            </div>
            <article
              v-for="item in visibleItems"
              :key="item.id"
              class="note-row"
              :class="item.color"
            >
              <div class="row-head">
                <button
                  type="button"
                  class="doc-jump-btn"
                  @click="emit('open-doc-notes', item.docId); emit('close')"
                >
                  <AppIcon name="doc" :size="12" />
                  <span>{{ docNameMap.get(item.docId)?.name ?? '未知文档' }}</span>
                </button>
                <span class="row-loc">{{ formatAnnotationLocation(item, false) }}</span>
                <span class="row-meaning">{{ ANNOTATION_COLOR_META[item.color].shortLabel }}</span>
              </div>

              <blockquote v-if="item.quote" class="row-quote">{{ item.quote }}</blockquote>
              <p v-if="item.pairedQuote" class="row-paired">{{ item.pairedQuote }}</p>
              <div v-if="item.note.trim()" class="row-note">
                <MarkdownContent :content="item.note" />
              </div>
              <div v-if="item.tags && item.tags.length > 0" class="row-tags">
                <span v-for="tag in item.tags" :key="tag" class="tag">#{{ tag }}</span>
              </div>
            </article>
          </div>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.notes-backdrop {
  position: fixed;
  inset: 0;
  z-index: 95;
  display: grid;
  place-items: center;
  padding: 20px;
  background: var(--bg-backdrop);
}

.notes-modal {
  width: min(760px, 100%);
  height: min(680px, calc(100vh - 44px));
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  color: var(--ink-primary);
  overflow: hidden;
}

.notes-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--border-subtle);
}

.notes-head h2 {
  margin: 0;
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: var(--weight-semibold);
}

.notes-head p {
  margin: 4px 0 0;
  font-size: var(--text-xs);
  color: var(--ink-muted);
}

.notes-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
}

.search-wrap {
  flex: 1;
  min-width: 220px;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-default);
  background: var(--bg-elevated);
}

.search-wrap:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-ring);
}

.search-ico {
  color: var(--ink-muted);
  flex-shrink: 0;
}

.search-wrap input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--ink-primary);
  font-size: var(--text-sm);
}

.color-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.pill {
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-elevated);
  color: var(--ink-secondary);
  font-size: var(--text-xs);
  cursor: pointer;
}

.pill.active {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
}

.color-dot {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1.5px solid rgba(0, 0, 0, 0.14);
  background: var(--hl-amber-solid);
  cursor: pointer;
  padding: 0;
}

.color-dot.green { background: var(--hl-green-solid); }
.color-dot.blue { background: var(--hl-blue-solid); }
.color-dot.rose { background: var(--hl-rose-solid); }
.color-dot.active { box-shadow: 0 0 0 2px var(--bg-subtle), 0 0 0 3.5px var(--ink-primary); }

.notes-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.empty-tip {
  margin: 48px auto;
  color: var(--ink-muted);
  font-size: var(--text-sm);
  text-align: center;
}

.note-row {
  --hl-solid: var(--hl-amber-solid);
  --hl-bg: var(--hl-amber-bg);
  border: 1px solid var(--border-subtle);
  border-left: 3.5px solid var(--hl-solid);
  border-radius: 10px;
  background: var(--bg-elevated);
  padding: 11px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.note-row.green { --hl-solid: var(--hl-green-solid); --hl-bg: var(--hl-green-bg); }
.note-row.blue { --hl-solid: var(--hl-blue-solid); --hl-bg: var(--hl-blue-bg); }
.note-row.rose { --hl-solid: var(--hl-rose-solid); --hl-bg: var(--hl-rose-bg); }

.row-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.doc-jump-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 0;
  background: transparent;
  padding: 0;
  color: var(--accent-ink);
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  cursor: pointer;
}

.doc-jump-btn:hover {
  text-decoration: underline;
}

.row-loc {
  font-size: var(--text-2xs);
  color: var(--ink-muted);
}

.row-meaning {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--hl-bg) 65%, var(--bg-subtle));
  color: var(--ink-primary);
}

.row-quote {
  margin: 0;
  padding: 6px 9px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--hl-bg) 24%, var(--bg-subtle));
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-secondary);
}

.row-paired {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--ink-muted);
  line-height: var(--leading-normal);
}

.row-note {
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
}

.row-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.tag {
  font-size: 11px;
  color: var(--ink-muted);
  background: var(--bg-subtle);
  padding: 1px 6px;
  border-radius: 999px;
}
</style>
