<script setup lang="ts">
import {
  formatBadgeText,
  formatBadgeTone,
  formatDisplayLabel
} from '@shared/formats'
import type { DocMeta } from '@shared/types'
import AppIcon from '@renderer/components/AppIcon.vue'
import MotionCollapse from '@renderer/components/common/MotionCollapse.vue'
import { isImportActive } from '@renderer/core/liveTranslation'

interface ImportProgressEntry {
  phase: string
  pct: number
  message: string
  translatedCount: number
  totalCount: number
}

const props = defineProps<{
  folderDocsCount: number
  visibleDocs: DocMeta[]
  activeImports: [string, ImportProgressEntry][]
  importProgress: Record<string, ImportProgressEntry>
  importing: boolean
  isSelecting: boolean
  selectedDocIdSet: Set<string>
  draggingDocIdSet: Set<string>
  boundDocId: string | null
  showSampleEntry: boolean
}>()

const emit = defineEmits<{
  importFiles: []
  clearSearch: []
  cardClick: [payload: { docId: string; event: MouseEvent }]
  toggleSelect: [payload: { docId: string; event: MouseEvent }]
  dragStart: [payload: { event: DragEvent; docId: string }]
  dragEnd: []
  askDoc: [docId: string]
  openDoc: [docId: string]
  openDocNotes: [docId: string]
  continueTranslate: [docId: string]
  removeDoc: [payload: { id: string; name: string }]
  openSample: []
  dismissSample: []
  openRecharge: []
  openAccount: []
}>()

function formatBadgeLabel(format: DocMeta['sourceFormat']): string {
  return formatBadgeText(format)
}

function formatSpineClass(format: DocMeta['sourceFormat']): string {
  return 'fmt-' + formatBadgeTone(format)
}

function formatSpineTitle(doc: DocMeta): string {
  const base = formatDisplayLabel(doc.sourceFormat)
  return doc.convertedPdfPath ? `${base} · 已生成版面视图` : base
}

function hasTranslationError(doc: DocMeta): boolean {
  return (
    !isImportActive(props.importProgress[doc.id]) &&
    doc.translationStatus !== 'done' &&
    Boolean(doc.translationError?.trim())
  )
}
</script>

<template>
  <!-- 导入进度条 -->
  <MotionCollapse :open="activeImports.length > 0" unmount-on-close>
    <div class="import-bars">
      <div v-for="([docId, p]) in activeImports" :key="docId" class="import-card">
        <div class="import-card-top">
          <span class="import-dot" />
          <span class="ib-phase">{{ p.message }}</span>
          <span v-if="p.totalCount" class="ib-count">{{ p.translatedCount }}/{{ p.totalCount }}</span>
          <span class="ib-pct">{{ p.pct }}%</span>
          <button
            v-if="p.totalCount > 0"
            type="button"
            class="ib-read-btn"
            @click="emit('openDoc', docId)"
          >
            边翻边看 →
          </button>
        </div>
        <div class="ib-track"><div class="ib-fill progress-shimmer" :style="{ width: p.pct + '%' }" /></div>
      </div>
    </div>
  </MotionCollapse>

  <!-- 文档列表 -->
  <div class="file-list">
    <div v-if="folderDocsCount === 0" class="empty-stage">
      <div class="empty-emblem">
        <AppIcon name="book-open" :size="28" :stroke-width="1.35" />
      </div>
      <h2 class="empty-title">此目录暂无藏书</h2>
      <p class="empty-desc">
        支持导入 PDF、Word、PPT、EPUB、Markdown、网页、表格、纯文本与图片等常见文档，导入后自动排版并生成双语对照，也可直接拖入文件。
      </p>
      <button class="btn btn-primary" type="button" :disabled="importing" @click="emit('importFiles')">
        <AppIcon name="plus" :size="14" />
        <span>导入第一篇文档</span>
      </button>
      <button
        v-if="showSampleEntry"
        class="btn btn-subtle sample-entry"
        type="button"
        @click="emit('openSample')"
      >
        <AppIcon name="book-open" :size="14" />
        <span>一键体验双语精读样例</span>
      </button>
    </div>

    <div v-else-if="visibleDocs.length === 0" class="empty-stage compact">
      <div class="empty-emblem small">
        <AppIcon name="search" :size="20" :stroke-width="1.5" />
      </div>
      <h2 class="empty-title">未找到匹配的文档</h2>
      <p class="empty-desc">换个关键词试试，或清空当前筛选条件。</p>
      <button class="btn" type="button" @click="emit('clearSearch')">清空筛选</button>
    </div>

    <div v-else class="doc-stack">
      <div v-if="showSampleEntry" class="sample-inline-entry">
        <button type="button" class="sample-inline-trigger" @click="emit('openSample')">
          <AppIcon name="book-open" :size="14" />
          <span>先读一篇双语精读样例</span>
          <span class="sample-inline-note">3D 高斯泼溅 · 不消耗积分</span>
        </button>
        <button
          type="button"
          class="sample-inline-close"
          title="关闭样例入口"
          aria-label="关闭样例入口"
          @click="emit('dismissSample')"
        >
          <AppIcon name="close" :size="13" />
        </button>
      </div>
      <article
        v-for="d in visibleDocs"
        :key="d.id"
        class="doc-row"
        :class="{
          'assistant-bound': boundDocId === d.id,
          dragging: draggingDocIdSet.has(d.id),
          selected: selectedDocIdSet.has(d.id),
          selecting: isSelecting
        }"
        draggable="true"
        @dragstart="emit('dragStart', { event: $event, docId: d.id })"
        @dragend="emit('dragEnd')"
        @click="emit('cardClick', { docId: d.id, event: $event })"
      >
        <span
          class="doc-lead"
          :class="{ checked: selectedDocIdSet.has(d.id), visible: isSelecting }"
          @click.stop="emit('toggleSelect', { docId: d.id, event: $event })"
        >
          <input
            type="checkbox"
            class="file-checkbox"
            :checked="selectedDocIdSet.has(d.id)"
            :aria-label="`选择文件 ${d.name}`"
            @click.stop.prevent="emit('toggleSelect', { docId: d.id, event: $event })"
          />
        </span>
        <div class="fmt-spine" :class="formatSpineClass(d.sourceFormat)" :title="formatSpineTitle(d)">
          <span class="fmt-label" :class="{ compact: formatBadgeLabel(d.sourceFormat).length >= 4 }">{{
            formatBadgeLabel(d.sourceFormat)
          }}</span>
        </div>

        <div class="doc-body">
          <div class="doc-head-line">
            <span class="doc-name" :title="d.name">{{ d.name }}</span>
            <span v-if="boundDocId === d.id" class="bound-tag">当前问答文档</span>
            <span v-if="d.profile?.domain" class="domain-tag">{{ d.profile.domain }}</span>
            <button
              v-if="d.annotationCount"
              type="button"
              class="notes-tag"
              title="打开本文档并查看精读笔记"
              @click.stop="emit('openDocNotes', d.id)"
            >
              <AppIcon name="edit" :size="10" />
              <span>{{ d.annotationCount }} 条笔记</span>
            </button>
            <span
              v-if="isImportActive(importProgress[d.id]) || d.translatedCount < d.pairsCount"
              class="translating-tag"
              :class="{
                'is-error': hasTranslationError(d),
                'is-active': isImportActive(importProgress[d.id])
              }"
            >
              {{
                isImportActive(importProgress[d.id])
                  ? '翻译中'
                  : hasTranslationError(d)
                    ? '翻译暂停'
                    : '译文'
              }}
              {{ importProgress[d.id]?.translatedCount ?? d.translatedCount }}/{{ importProgress[d.id]?.totalCount || d.pairsCount }}
            </span>
          </div>

          <p v-if="d.profile?.summary" class="doc-summary">{{ d.profile.summary }}</p>
          <p v-else class="doc-summary dim">暂无内容摘要</p>
          <p
            v-if="hasTranslationError(d)"
            class="doc-error"
            :title="d.translationError"
          >
            <AppIcon name="alert" :size="12" class="doc-error-icon" />
            <span class="doc-error-text">{{ d.translationError }}</span>
            <button
              v-if="d.translationErrorCode === 'CREDITS_EXHAUSTED'"
              type="button"
              class="mini-btn doc-error-action"
              @click.stop="emit('openRecharge')"
            >
              充值积分
            </button>
            <button
              v-else-if="d.translationErrorCode === 'AUTH_REQUIRED'"
              type="button"
              class="mini-btn doc-error-action"
              @click.stop="emit('openAccount')"
            >
              去登录
            </button>
          </p>
        </div>

        <div class="doc-aside">
          <div class="doc-progress">
            <span class="pct-label">{{ d.pct }}%</span>
            <div class="progress-track">
              <div class="progress-fill" :style="{ width: d.pct + '%' }" />
            </div>
          </div>

          <div class="doc-actions" @click.stop>
            <button
              type="button"
              class="btn btn-sm doc-action-btn"
              :class="boundDocId === d.id ? 'btn-subtle' : 'btn-ghost'"
              title="向助手提问"
              @click="emit('askDoc', d.id)"
            >
              <AppIcon name="sparkle" :size="12" />
              <span>{{ boundDocId === d.id ? '已关联' : '提问' }}</span>
            </button>
            <button
              v-if="d.translatedCount < d.pairsCount && !isImportActive(importProgress[d.id])"
              type="button"
              class="btn btn-sm doc-action-btn warn"
              :title="d.translatedCount > 0 ? '继续翻译未完成段落' : '开始翻译本文档'"
              @click="emit('continueTranslate', d.id)"
            >
              <AppIcon name="refresh" :size="12" />
              <span>{{ d.translatedCount > 0 ? '继续翻译' : '开始翻译' }}</span>
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-icon doc-del-btn"
              title="删除文档"
              @click="emit('removeDoc', { id: d.id, name: d.name })"
            >
              <AppIcon name="trash" :size="14" />
            </button>
          </div>
        </div>
      </article>
    </div>
  </div>
</template>

<style scoped>
/* Import Progress */
.import-bars {
  padding: 12px 24px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.import-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.import-card-top {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-sm);
  color: var(--ink-secondary);
}

.import-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  animation: motion-breath-dot 2s var(--ease-breath) infinite;
  flex-shrink: 0;
}

.ib-phase {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-count {
  font-variant-numeric: tabular-nums;
  color: var(--ink-muted);
  font-size: var(--text-xs);
}

.ib-pct {
  color: var(--accent-ink);
  font-weight: var(--weight-semibold);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.ib-read-btn {
  border: 1px solid var(--accent-ring);
  background: var(--accent-soft);
  color: var(--accent-ink);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  padding: 2px 9px;
  border-radius: 999px;
  cursor: pointer;
  flex-shrink: 0;
  transition:
    background-color 0.18s var(--ease-decel),
    border-color 0.18s var(--ease-decel),
    color 0.18s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.ib-read-btn:hover {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--ink-inverse);
  transform: translateY(-0.5px);
}

.ib-read-btn:active {
  transform: scale(0.95);
  transition-duration: var(--dur-press);
}

.ib-track {
  width: 100%;
  height: 4px;
  background: var(--bg-recessed);
  border-radius: 999px;
  overflow: hidden;
}

.ib-fill {
  height: 100%;
  background: var(--accent);
  border-radius: 999px;
  transition: width 0.4s var(--ease-spring-gentle);
}

/* Document Stack */
.file-list {
  flex: 1;
  overflow-y: auto;
  padding: 16px 24px 36px;
}

.doc-stack {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.doc-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 16px;
  border-radius: var(--radius-md);
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
  user-select: none;
  transition:
    background-color 0.2s var(--ease-decel),
    border-color 0.2s var(--ease-decel),
    box-shadow 0.24s var(--ease-decel),
    opacity 0.2s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.doc-row:hover {
  background: var(--bg-elevated);
  border-color: var(--border-subtle);
  box-shadow: var(--shadow-sm);
  transform: translateY(-1.5px);
}

.doc-row:active {
  transform: scale(0.992) translateY(0);
  transition-duration: var(--dur-press);
}

.doc-row.selected {
  background: var(--accent-soft);
  border-color: var(--accent);
}

.doc-row.assistant-bound:not(.selected) {
  background: var(--bg-elevated);
  border-color: var(--border-default);
}

.doc-row.dragging {
  opacity: 0.45;
}

.doc-lead {
  width: 0;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  opacity: 0;
  transition: width 0.14s var(--ease-out), opacity 0.14s var(--ease-out);
}

.doc-row:hover .doc-lead,
.doc-row:focus-within .doc-lead,
.doc-lead.visible,
.doc-lead.checked {
  width: 20px;
  opacity: 1;
}

.file-checkbox {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
  cursor: pointer;
}

.bound-tag {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--accent-ink);
  background: var(--accent-soft);
  padding: 1px 7px;
  border-radius: 999px;
  flex-shrink: 0;
}

/* Miniature Book-Spine Emblem */
.fmt-spine {
  position: relative;
  width: 40px;
  height: 48px;
  border-radius: 4px 7px 7px 4px;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding-bottom: 7px;
  flex-shrink: 0;
  box-shadow: inset 3px 0 0 rgba(0, 0, 0, 0.12), var(--shadow-xs);
  transition:
    transform var(--dur-spring) var(--ease-spring-snappy),
    box-shadow 0.24s var(--ease-decel);
}

.doc-row:hover .fmt-spine {
  transform: translateY(-2px) rotate(-2deg);
  box-shadow: inset 3px 0 0 rgba(0, 0, 0, 0.14), var(--shadow-sm);
}

.fmt-spine::before {
  content: '';
  position: absolute;
  top: 7px;
  left: 9px;
  right: 7px;
  height: 2px;
  border-radius: 2px;
  background: currentColor;
  opacity: 0.25;
  box-shadow: 0 5px 0 currentColor;
}

.fmt-label {
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  font-weight: var(--weight-bold);
  letter-spacing: var(--tracking-wide);
  line-height: var(--leading-none);
}

.fmt-label.compact {
  font-size: 9px;
  letter-spacing: 0;
}

.fmt-pdf {
  background: var(--fmt-pdf-bg);
  color: var(--fmt-pdf-fg);
}

.fmt-word {
  background: var(--fmt-word-bg);
  color: var(--fmt-word-fg);
}

.fmt-slide {
  background: var(--fmt-slide-bg);
  color: var(--fmt-slide-fg);
}

.fmt-sheet {
  background: var(--fmt-sheet-bg);
  color: var(--fmt-sheet-fg);
}

.fmt-epub {
  background: var(--fmt-epub-bg);
  color: var(--fmt-epub-fg);
}

.fmt-md {
  background: var(--fmt-md-bg);
  color: var(--fmt-md-fg);
}

.fmt-web {
  background: var(--fmt-web-bg);
  color: var(--fmt-web-fg);
}

.fmt-image {
  background: var(--fmt-image-bg);
  color: var(--fmt-image-fg);
}

.fmt-txt {
  background: var(--fmt-txt-bg);
  color: var(--fmt-txt-fg);
}

.doc-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.doc-head-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.doc-name {
  font-size: var(--text-md);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-snug);
  color: var(--ink-primary);
  letter-spacing: var(--tracking-snug);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.domain-tag {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--accent-ink);
  background: var(--accent-soft);
  padding: 2px 8px;
  border-radius: 999px;
  flex-shrink: 0;
}

.notes-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: 1px solid var(--hl-amber-border);
  background: var(--hl-amber-bg);
  color: var(--ink-primary);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  padding: 1px 7px;
  border-radius: 999px;
  cursor: pointer;
  flex-shrink: 0;
}

.notes-tag:hover {
  background: var(--hl-amber-bg-strong);
}

.translating-tag {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  color: var(--amber);
  background: var(--amber-soft);
  padding: 2px 8px;
  border-radius: 999px;
  flex-shrink: 0;
}

.translating-tag.is-active {
  color: var(--accent-ink);
  background: var(--accent-soft);
  animation: motion-breath-fade 2.2s var(--ease-breath) infinite;
}

.translating-tag.is-error {
  color: var(--danger);
  background: var(--danger-soft);
}

.doc-summary {
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  color: var(--ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-summary.dim {
  color: var(--ink-faint);
  font-style: italic;
}

.doc-error {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  color: var(--danger);
}

.doc-error-icon {
  flex-shrink: 0;
}

.doc-error-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-error-action {
  flex-shrink: 0;
}

.doc-aside {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-shrink: 0;
}

.doc-progress {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 5px;
  min-width: 66px;
}

.pct-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  color: var(--ink-muted);
}

.progress-track {
  width: 66px;
  height: 4px;
  background: var(--bg-recessed);
  border-radius: 999px;
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  background: var(--accent);
  border-radius: 999px;
  transition: width 0.25s var(--ease-out);
}

.doc-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  opacity: 0.35;
  transition: opacity 0.16s var(--ease-out);
}

.doc-row:hover .doc-actions,
.doc-row:focus-within .doc-actions {
  opacity: 1;
}

.doc-action-btn.warn {
  color: var(--amber);
  background: var(--amber-soft);
  border-color: var(--amber-border);
}

.doc-del-btn:hover {
  color: var(--danger);
  background: var(--danger-soft);
}

/* Empty Stage */
.empty-stage {
  margin: 56px auto 0;
  max-width: 390px;
  padding: 36px 28px;
  border-radius: var(--radius-lg);
  border: 1px dashed var(--border-default);
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 12px;
}

.empty-stage.compact {
  margin-top: 40px;
  padding: 28px 24px;
}

.empty-emblem {
  width: 56px;
  height: 56px;
  border-radius: 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--shadow-xs);
  animation: motion-breath-float var(--dur-breath-slow) var(--ease-breath) infinite;
}

.empty-emblem.small {
  width: 44px;
  height: 44px;
  border-radius: 12px;
}

.empty-title {
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-snug);
  color: var(--ink-primary);
}

.empty-desc {
  font-size: var(--text-sm);
  line-height: var(--leading-relaxed);
  color: var(--ink-muted);
  margin-bottom: 4px;
}
.sample-entry {
  margin-top: 10px;
  border-color: var(--accent-ring);
  color: var(--accent-ink);
}

.sample-inline-entry {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  margin-bottom: 8px;
  border: 1px solid var(--accent-ring);
  border-radius: 6px;
  background: var(--accent-soft);
  color: var(--accent-ink);
  transition: border-color 0.16s var(--ease-out);
}

.sample-inline-entry:hover {
  border-color: var(--accent);
}

.sample-inline-trigger {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 6px 10px 12px;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: var(--text-sm);
  text-align: left;
  cursor: pointer;
}

.sample-inline-note {
  margin-left: auto;
  color: var(--ink-muted);
  font-size: var(--text-xs);
  white-space: nowrap;
}

.sample-inline-close {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  margin-right: 6px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--ink-muted);
  cursor: pointer;
  transition: background-color 0.14s var(--ease-out), color 0.14s var(--ease-out);
}

.sample-inline-close:hover {
  background: var(--accent-ring);
  color: var(--accent-ink);
}
</style>
