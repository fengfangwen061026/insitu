<script setup lang="ts">
import { ref } from 'vue'
import { formatReaderPageJumpHint } from '@shared/platform'
import { useSlidingIndicator } from '@renderer/composables/useSlidingIndicator'
import AppIcon from '@renderer/components/AppIcon.vue'
import ReaderMorePopover from '@renderer/components/reader/ReaderMorePopover.vue'
import ReaderZoomPopover from '@renderer/components/reader/ReaderZoomPopover.vue'
import type { ZoomPaneSide, ZoomTarget } from '@renderer/core/readerZoom'
import { platform } from '@renderer/utils/platform'

const props = defineProps<{
  docName: string
  domain: string
  translatedCount: number
  pairsCount: number
  translating?: boolean
  translatePct?: number
  translateMessage?: string
  pct: number
  isPdf: boolean
  canInplace: boolean
  origLabel?: string
  viewMode: 'inplace' | 'orig' | 'dual'
  askFloatOpen: boolean
  vocabLabel: string
  docWordCount: number
  totalWordCount: number
  isDualView: boolean
  singleSide: ZoomPaneSide
  leftZoom: number
  rightZoom: number
  activeZoomSide: ZoomPaneSide
  toolbarZoomLabel: string
  canZoomIn: boolean
  canZoomOut: boolean
  tocOpen?: boolean
  currentPdfPage?: number
  totalPdfPages?: number
  bookmarkCount?: number
  annotationCount?: number
  noteMode?: boolean
  rotationApplying?: boolean
}>()

const emit = defineEmits<{
  back: []
  continueTranslate: []
  'update:viewMode': [mode: 'inplace' | 'orig' | 'dual']
  openExport: []
  quickLookup: [payload: { word: string; rect: DOMRect }]
  toggleAsk: []
  openVocab: []
  zoomIn: [target?: ZoomTarget]
  zoomOut: [target?: ZoomTarget]
  setZoom: [payload: { target: ZoomTarget; zoom: number }]
  resetZoom: [target?: ZoomTarget]
  resetAllZoom: []
  rotatePage: [delta: 90 | 270]
  openToc: []
  openAnnotations: []
  openGlossary: []
  openSearch: []
}>()

const zoomOpen = ref(false)
const moreOpen = ref(false)
const modeTrackRef = ref<HTMLElement | null>(null)
const searchShortcut = platform.os === 'darwin' ? '⌘F' : 'Ctrl+F'
const pageJumpHintText = formatReaderPageJumpHint(platform.os)

const {
  indicatorStyle: modeIndicatorStyle,
  indicatorVisible: modeIndicatorVisible,
  indicatorAnimated: modeIndicatorAnimated
} = useSlidingIndicator({
  containerRef: modeTrackRef,
  activeSelector: 'button.on',
  mode: 'pill',
  deps: () => [props.viewMode, props.canInplace, props.origLabel]
})

function toggleZoom(): void {
  moreOpen.value = false
  zoomOpen.value = !zoomOpen.value
}

function toggleMore(): void {
  zoomOpen.value = false
  moreOpen.value = !moreOpen.value
}

function dismissOnEscape(): boolean {
  if (zoomOpen.value || moreOpen.value) {
    zoomOpen.value = false
    moreOpen.value = false
    return true
  }
  return false
}

function handleOutsideMouseDown(target: HTMLElement | null): void {
  if (zoomOpen.value && !target?.closest('.popover-anchor-zoom')) {
    zoomOpen.value = false
  }
  if (moreOpen.value && !target?.closest('.popover-anchor-more, .more-popover')) {
    moreOpen.value = false
  }
}

defineExpose({ dismissOnEscape, handleOutsideMouseDown })
</script>

<template>
  <div class="reader-top">
    <div class="reader-top-left">
      <button
        type="button"
        class="btn btn-ghost btn-icon back-btn"
        title="返回书架"
        aria-label="返回书架"
        @click="emit('back')"
      >
        <AppIcon name="arrow-left" :size="15" />
      </button>

      <span class="top-divider" />

      <span class="reader-title" :title="docName">{{ docName }}</span>
      <span v-if="domain" class="domain-chip">
        <AppIcon name="compass" :size="11" />
        <span>{{ domain }}</span>
      </span>
      <span
        v-if="translating"
        class="live-translating-tag"
        :title="translateMessage || '正在后台翻译，新译文会实时显示'"
      >
        <span class="live-dot" />
        <span>
          {{
            translatedCount > 0 || pairsCount > 0
              ? `翻译中 ${translatedCount}/${pairsCount}`
              : '准备翻译'
          }}
        </span>
        <span v-if="translatePct !== undefined" class="live-pct">{{ translatePct }}%</span>
      </span>
      <span v-else-if="pairsCount > 0 && translatedCount < pairsCount" class="pending-tag">
        译文 {{ translatedCount }}/{{ pairsCount }}
      </span>
      <span class="reader-pct">{{ pct }}%</span>
    </div>

    <div class="reader-actions">
      <button
        v-if="!translating && pairsCount > 0 && translatedCount < pairsCount"
        type="button"
        class="btn btn-sm warn-pill"
        @click="emit('continueTranslate')"
      >
        <AppIcon name="refresh" :size="12" />
        <span>继续翻译</span>
      </button>

      <div
        v-if="canInplace"
        ref="modeTrackRef"
        class="mode-switch motion-seg-track"
        :class="{ 'has-indicator': modeIndicatorVisible }"
        role="tablist"
        aria-label="文档视图模式"
      >
        <span
          class="motion-seg-indicator"
          :class="{ 'no-animate': !modeIndicatorAnimated }"
          :style="modeIndicatorStyle"
          aria-hidden="true"
        />
        <button type="button" role="tab" :aria-selected="viewMode === 'dual'" :class="{ on: viewMode === 'dual' }" @click="emit('update:viewMode', 'dual')">双栏对照</button>
        <button type="button" role="tab" :aria-selected="viewMode === 'inplace'" :class="{ on: viewMode === 'inplace' }" @click="emit('update:viewMode', 'inplace')">原位译文</button>
        <button type="button" role="tab" :aria-selected="viewMode === 'orig'" :class="{ on: viewMode === 'orig' }" @click="emit('update:viewMode', 'orig')">{{ origLabel ?? '原版 PDF' }}</button>
      </div>

      <ReaderZoomPopover
        :open="zoomOpen"
        :is-dual-view="isDualView"
        :single-side="singleSide"
        :left-zoom="leftZoom"
        :right-zoom="rightZoom"
        :active-side="activeZoomSide"
        :toolbar-label="toolbarZoomLabel"
        :can-zoom-in="canZoomIn"
        :can-zoom-out="canZoomOut"
        @toggle="toggleZoom"
        @zoom-in="emit('zoomIn', $event)"
        @zoom-out="emit('zoomOut', $event)"
        @set-zoom="emit('setZoom', $event)"
        @reset="emit('resetZoom', $event)"
        @reset-all="emit('resetAllZoom')"
      />

      <div
        v-if="isPdf && totalPdfPages"
        class="rotate-icon-group"
        role="group"
        aria-label="旋转当前 PDF 页"
      >
        <button
          type="button"
          class="btn btn-ghost btn-icon"
          :disabled="rotationApplying"
          :title="`第 ${currentPdfPage ?? 1} 页向左旋转 90°（即时预览，确认后再重识别）`"
          aria-label="当前页向左旋转 90 度"
          @click="emit('rotatePage', 270)"
        >
          <AppIcon name="rotate" :size="14" />
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-icon"
          :disabled="rotationApplying"
          :title="`第 ${currentPdfPage ?? 1} 页向右旋转 90°（即时预览，确认后再重识别）`"
          aria-label="当前页向右旋转 90 度"
          @click="emit('rotatePage', 90)"
        >
          <AppIcon name="rotate-cw" :size="14" />
        </button>
      </div>

      <span class="action-divider" aria-hidden="true" />

      <div class="tool-icon-group" role="group" aria-label="文档导航与检索">
        <div class="nav-tour-group" data-tour="reader-nav-group">
          <button
            type="button"
            class="btn btn-ghost btn-icon"
            :title="`搜索全文（${searchShortcut}）`"
            aria-label="搜索全文"
            @click="emit('openSearch')"
          >
            <AppIcon name="search" :size="14" />
          </button>

          <button
            type="button"
            class="btn btn-sm"
            :class="tocOpen ? 'btn-subtle' : 'btn-ghost'"
            :title="`阅读导航：目录、书签与${isPdf ? '页码' : '段落'}跳转（${pageJumpHintText}）`"
            :aria-pressed="tocOpen"
            @click="emit('openToc')"
          >
            <AppIcon name="list" :size="13" />
            <span>导航</span>
            <span v-if="isPdf && totalPdfPages" class="tool-count">{{ currentPdfPage }}/{{ totalPdfPages }}</span>
            <span v-else-if="bookmarkCount" class="tool-count">{{ bookmarkCount }}</span>
          </button>
        </div>

        <button
          type="button"
          class="btn btn-sm"
          data-tour="reader-note-btn"
          :class="noteMode ? 'btn-note-active' : 'btn-ghost'"
          :title="noteMode ? '退出笔记模式（Esc）' : '进入笔记模式：选色后划选即标色，直接打字即可写入笔记'"
          :aria-pressed="noteMode"
          @click="emit('openAnnotations')"
        >
          <span v-if="noteMode" class="note-mode-dot" aria-hidden="true" />
          <AppIcon v-else name="edit" :size="13" />
          <span>笔记</span>
          <span v-if="annotationCount" class="tool-count">{{ annotationCount }}</span>
        </button>
      </div>

      <span class="action-divider" aria-hidden="true" />

      <div class="ai-more-group" data-tour="reader-more-group">
        <button
          type="button"
          class="btn btn-sm"
          :class="askFloatOpen ? 'btn-subtle' : 'btn-ghost'"
          title="划词问 AI（自动结合当前文档简介与本页内容解答）"
          :aria-pressed="askFloatOpen"
          @mousedown.prevent
          @click="emit('toggleAsk')"
        >
          <AppIcon name="sparkle" :size="13" />
          <span>问 AI</span>
        </button>

        <ReaderMorePopover
          :open="moreOpen"
          :is-pdf="isPdf"
          :vocab-label="vocabLabel"
          :doc-word-count="docWordCount"
          :total-word-count="totalWordCount"
          @toggle="toggleMore"
          @close="moreOpen = false"
          @quick-lookup="emit('quickLookup', $event)"
          @open-glossary="emit('openGlossary')"
          @open-export="emit('openExport')"
          @open-vocab="emit('openVocab')"
        />
      </div>
    </div>

    <!-- 极细阅读进度线 -->
    <div class="reading-rail">
      <div class="reading-rail-fill" :class="{ 'progress-shimmer': translating }" :style="{ transform: `scaleX(${Math.max(0, Math.min(1, pct / 100))})` }" />
    </div>
  </div>
</template>

<style scoped>
.reader-top {
  position: relative;
  height: 48px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 14px;
  gap: 12px;
  flex-shrink: 0;
  z-index: 30;
}

.reader-top-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.back-btn {
  color: var(--ink-secondary);
  flex-shrink: 0;
}

.back-btn :deep(svg) {
  transition: transform var(--dur-spring) var(--ease-spring-snappy);
}

.back-btn:hover :deep(svg) {
  transform: translateX(-2px);
}

.top-divider,
.action-divider {
  width: 1px;
  height: 16px;
  background: var(--border-subtle);
  flex-shrink: 0;
}

.action-divider {
  margin: 0 2px;
}

.reader-title {
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--tracking-snug);
  color: var(--ink-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.domain-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--accent-ink);
  background: var(--accent-soft);
  padding: 2px 8px;
  border-radius: 999px;
  flex-shrink: 0;
}

.pending-tag {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  color: var(--amber);
  background: var(--amber-soft);
  border-radius: 999px;
  padding: 2px 8px;
  flex-shrink: 0;
}

.live-translating-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  color: var(--accent-ink);
  background: var(--accent-soft);
  border: 1px solid var(--accent-ring);
  border-radius: 999px;
  padding: 2px 9px;
  flex-shrink: 0;
}

.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  animation: motion-breath-dot 2s var(--ease-breath) infinite;
  flex-shrink: 0;
}

.live-pct {
  font-weight: var(--weight-semibold);
  opacity: 0.9;
}

.reader-pct {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  color: var(--ink-muted);
  flex-shrink: 0;
}

.reader-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.tool-icon-group,
.nav-tour-group,
.rotate-icon-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.ai-more-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.tool-count {
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  color: var(--ink-muted);
}

.warn-pill {
  color: var(--amber);
  background: var(--amber-soft);
  border-color: var(--amber-border);
}

.btn-note-active {
  background: var(--hl-amber-bg);
  border-color: var(--hl-amber-border);
  color: var(--ink-primary);
  font-weight: var(--weight-semibold);
}

.note-mode-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--hl-amber-solid);
  flex-shrink: 0;
}

/* Hairline Progress Rail */
.reading-rail {
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  background: transparent;
  pointer-events: none;
}

.reading-rail-fill {
  width: 100%;
  height: 100%;
  background: var(--accent);
  opacity: 0.7;
  transform-origin: left center;
  transition: transform 0.38s var(--ease-spring-gentle);
}

/* PDF Segmented Mode Control */
.mode-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  background: var(--bg-recessed);
  border: 1px solid var(--border-subtle);
}

.mode-switch button {
  border: none;
  background: transparent;
  padding: 4px 10px;
  border-radius: 6px;
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--ink-secondary);
  cursor: pointer;
  transition:
    background-color 0.18s var(--ease-decel),
    color 0.18s var(--ease-decel),
    box-shadow 0.18s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.mode-switch button:hover:not(.on) {
  color: var(--ink-primary);
}

.mode-switch button:active {
  transform: scale(0.95);
  transition-duration: var(--dur-press);
}

.mode-switch button.on {
  background: var(--bg-elevated);
  color: var(--ink-primary);
  font-weight: var(--weight-semibold);
  box-shadow: var(--shadow-xs);
}

@media (max-width: 1180px) {
  .reader-top {
    padding: 0 12px;
    gap: 8px;
  }

  .domain-chip {
    display: none;
  }

  .reader-actions {
    gap: 4px;
  }
}
</style>
