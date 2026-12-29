<script setup lang="ts">
import { ref } from 'vue'
import type { WordItem } from '@shared/types'
import { formatWordTime } from '@shared/wordbooks'
import AppIcon from '@renderer/components/AppIcon.vue'
import { isTtsSupported, speakPreferredEnglish } from '@renderer/utils/tts'

const canSpeak = isTtsSupported()

defineProps<{
  item: WordItem
  expanded: boolean
  showToggle: boolean
  enriching: boolean
  folderPath: string
}>()

const emit = defineEmits<{
  toggleExpand: []
  toggleKnown: []
  enrich: []
  edit: []
  remove: []
}>()

const defEl = ref<HTMLElement | null>(null)
const egEl = ref<HTMLElement | null>(null)

function hasOverflow(): boolean {
  const defOverflow = Boolean(defEl.value && defEl.value.scrollHeight > defEl.value.clientHeight + 1)
  const egOverflow = Boolean(egEl.value && egEl.value.scrollHeight > egEl.value.clientHeight + 1)
  return defOverflow || egOverflow
}

defineExpose({ hasOverflow })
</script>

<template>
  <article
    class="lexicon-row"
    :class="{ 'row-known': item.known }"
    role="row"
  >
    <div class="col-word" role="cell">
      <div class="word-cell-main">
        <span class="word-head" lang="en">{{ item.word }}</span>
        <button v-if="canSpeak" type="button" class="btn btn-ghost btn-sm" @click="speakPreferredEnglish(item.word)">发音</button>
        <span v-if="item.pos" class="pos-tag">{{ item.pos }}</span>
      </div>
      <span v-if="item.phon" class="phon-text">{{ item.phon }}</span>
    </div>

    <div class="col-def" role="cell">
      <div class="def-content">
        <p
          v-if="item.def"
          ref="defEl"
          class="def-text"
          :class="{ clamped: !expanded }"
          :title="!expanded ? item.def : undefined"
        >
          {{ item.def }}
        </p>
        <div v-else class="missing-def">
          <span>待补充释义</span>
          <button
            type="button"
            class="btn btn-subtle btn-sm enrich-btn"
            :disabled="enriching"
            @click="emit('enrich')"
          >
            <AppIcon name="sparkle" :size="11" />
            <span>{{ enriching ? '查询中…' : 'AI 补全' }}</span>
          </button>
        </div>

        <p
          v-if="item.eg"
          ref="egEl"
          class="eg-text"
          :class="{ clamped: !expanded }"
          :title="!expanded ? item.eg : undefined"
        >
          {{ item.eg }}
        </p>

        <button
          v-if="showToggle"
          type="button"
          class="def-toggle-btn"
          :aria-expanded="expanded"
          @click="emit('toggleExpand')"
        >
          <span>{{ expanded ? '收起' : '展开全文' }}</span>
          <AppIcon name="chevron-down" :size="11" class="def-toggle-icon" :class="{ rotated: expanded }" />
        </button>
      </div>
    </div>

    <div class="col-src" role="cell">
      <div class="src-doc" :title="item.src">{{ item.src || '手动添加' }}</div>
      <div class="src-meta">
        <span v-if="folderPath" class="src-folder" :title="folderPath">
          <AppIcon name="folder" :size="11" />
          <span class="src-folder-name">{{ folderPath }}</span>
        </span>
        <span v-if="folderPath" class="src-sep" aria-hidden="true">·</span>
        <span class="src-time">{{ formatWordTime(item.createdAt, item.time) }}</span>
      </div>
    </div>

    <div class="col-status" role="cell">
      <button
        type="button"
        class="status-pill"
        :class="item.known ? 'known' : 'unknown'"
        :title="item.known ? '点击改为待复习' : '点击标记为已掌握'"
        @click="emit('toggleKnown')"
      >
        <AppIcon v-if="item.known" name="check" :size="11" />
        <span>{{ item.known ? '已掌握' : '待复习' }}</span>
      </button>
    </div>

    <div class="col-ops" role="cell">
      <button type="button" class="row-op-btn" title="编辑词条" @click="emit('edit')">
        <AppIcon name="edit" :size="13" />
      </button>
      <button type="button" class="row-op-btn danger" title="删除词条" @click="emit('remove')">
        <AppIcon name="trash" :size="13" />
      </button>
    </div>
  </article>
</template>

<style scoped>
.lexicon-row {
  display: grid;
  grid-template-columns: var(--lexicon-cols);
  column-gap: var(--lexicon-gap);
  align-items: start;
  padding: 14px 24px;
  border-bottom: 1px solid var(--border-subtle);
  transition: background 0.14s var(--ease-out);
}

.lexicon-row:hover {
  background: var(--bg-hover);
}

.lexicon-row.row-known {
  opacity: 0.72;
}

.lexicon-row.row-known:hover {
  opacity: 0.92;
}

/* 1. 单词列 */
.col-word {
  min-width: 0;
}

.word-cell-main {
  display: flex;
  align-items: baseline;
  gap: 6px;
  flex-wrap: wrap;
}

.word-head {
  font-family: var(--font-en-serif);
  font-size: var(--text-lg);
  font-weight: var(--weight-bold);
  line-height: var(--leading-tight);
  color: var(--ink-primary);
  word-break: break-word;
}

.pos-tag {
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  letter-spacing: var(--tracking-wide);
  color: var(--accent-ink);
  background: var(--accent-soft);
  border-radius: 4px;
  padding: 1px 6px;
  flex-shrink: 0;
}

.phon-text {
  display: block;
  margin-top: 3px;
  font-family: var(--font-phonetic);
  color: var(--ink-muted);
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  word-break: break-word;
}

/* 2. 释义与例句列（控制行宽与篇幅） */
.col-def {
  min-width: 0;
}

.def-content {
  max-width: 560px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}

.def-text {
  width: 100%;
  font-size: var(--text-base);
  line-height: var(--leading-normal);
  color: var(--ink-primary);
  word-break: break-word;
}

.def-text.clamped {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.missing-def {
  color: var(--ink-muted);
  font-size: var(--text-sm);
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.enrich-btn {
  padding: 3px 8px;
  font-size: var(--text-xs);
}

.eg-text {
  width: 100%;
  margin-top: 6px;
  padding-left: 9px;
  border-left: 2px solid var(--border-default);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-muted);
  word-break: break-word;
}

.eg-text.clamped {
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.def-toggle-btn {
  margin-top: 5px;
  padding: 1px 0;
  border: none;
  background: transparent;
  color: var(--accent-ink);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  line-height: var(--leading-tight);
  display: inline-flex;
  align-items: center;
  gap: 3px;
  cursor: pointer;
  opacity: 0.85;
  transition: opacity 0.14s, color 0.14s;
}

.def-toggle-btn:hover {
  opacity: 1;
  color: var(--accent);
}

.def-toggle-icon {
  transition: transform var(--dur-spring) var(--ease-spring-snappy);
}

.def-toggle-icon.rotated {
  transform: rotate(180deg);
}

/* 3. 来源与收录列 */
.col-src {
  min-width: 0;
  padding-top: 1px;
}

.src-doc {
  color: var(--ink-secondary);
  font-size: var(--text-sm);
  line-height: var(--leading-snug);
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.src-meta {
  margin-top: 5px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px 6px;
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  color: var(--ink-muted);
}

.src-folder {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--accent-ink);
  min-width: 0;
  max-width: 140px;
}

.src-folder-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.src-sep {
  color: var(--ink-faint);
}

.src-time {
  color: var(--ink-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* 4. 状态列 */
.col-status {
  display: flex;
  align-items: center;
  padding-top: 1px;
}

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid transparent;
  border-radius: 999px;
  padding: 3px 9px;
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  line-height: var(--leading-tight);
  cursor: pointer;
  white-space: nowrap;
  transition:
    transform var(--dur-spring) var(--ease-spring-snappy),
    background-color 0.2s var(--ease-decel),
    border-color 0.2s var(--ease-decel),
    color 0.2s var(--ease-decel);
}

.status-pill:hover {
  transform: translateY(-0.5px);
}

.status-pill:active {
  transform: scale(0.93);
  transition-duration: var(--dur-press);
}

.status-pill.known {
  background: var(--sage-soft);
  color: var(--sage);
  border-color: var(--sage-border);
}

.status-pill.unknown {
  background: var(--amber-soft);
  color: var(--amber);
  border-color: var(--amber-border);
}

/* 5. 操作列 */
.col-ops {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  margin-top: -2px;
}

.row-op-btn {
  border: none;
  background: transparent;
  color: var(--ink-muted);
  width: 28px;
  height: 28px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0.55;
  transition:
    opacity 0.18s var(--ease-decel),
    background-color 0.16s var(--ease-decel),
    color 0.16s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.row-op-btn:active {
  transform: scale(0.9);
  transition-duration: var(--dur-press);
}

.lexicon-row:hover .row-op-btn,
.lexicon-row:focus-within .row-op-btn {
  opacity: 1;
}

.row-op-btn:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.row-op-btn.danger:hover {
  background: var(--danger-soft);
  color: var(--danger);
}

/* 窄容器下切换为双列卡片排布 */
@container (max-width: 740px) {
  .lexicon-row {
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: 8px;
    column-gap: 12px;
  }

  .col-word {
    grid-column: 1;
    grid-row: 1;
  }

  .col-status {
    grid-column: 2;
    grid-row: 1;
    justify-content: flex-end;
  }

  .col-def {
    grid-column: 1 / -1;
    grid-row: 2;
  }

  .col-src {
    grid-column: 1;
    grid-row: 3;
  }

  .col-ops {
    grid-column: 2;
    grid-row: 3;
    align-self: end;
    margin-top: 0;
  }
}
</style>
