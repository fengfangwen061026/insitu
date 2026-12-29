<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { formatReaderLookupHint, formatReaderPageJumpHint, formatReaderZoomHint } from '@shared/platform'
import AppIcon from '@renderer/components/AppIcon.vue'
import { openSettingsPage } from '@renderer/stores/app'
import { startReaderTour } from '@renderer/stores/onboarding'
import { platform } from '@renderer/utils/platform'

const props = defineProps<{
  open: boolean
  isPdf: boolean
  vocabLabel: string
  docWordCount: number
  totalWordCount: number
}>()

const emit = defineEmits<{
  toggle: []
  close: []
  quickLookup: [payload: { word: string; rect: DOMRect }]
  openGlossary: []
  openExport: []
  openVocab: []
}>()

const triggerBtn = ref<HTMLElement | null>(null)
const quickLookupText = ref('')
const showingGuide = ref(false)
const popoverStyle = ref<Record<string, string>>({})

const lookupHintText = formatReaderLookupHint(platform.os)
const zoomHintText = formatReaderZoomHint(platform.os)
const pageJumpHintText = formatReaderPageJumpHint(platform.os)
const noteShortcutHint = platform.os === 'darwin' ? 'Option+1~4 切色、⌘Z 撤销' : 'Alt+1~4 切色、Ctrl+Z 撤销'

function updatePopoverPosition(): void {
  const rect = triggerBtn.value?.getBoundingClientRect()
  if (!rect) return
  popoverStyle.value = {
    top: `${Math.round(rect.bottom + 8)}px`,
    right: `${Math.max(12, Math.round(window.innerWidth - rect.right))}px`
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      updatePopoverPosition()
      window.addEventListener('resize', updatePopoverPosition)
    } else {
      showingGuide.value = false
      window.removeEventListener('resize', updatePopoverPosition)
    }
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  window.removeEventListener('resize', updatePopoverPosition)
})

function submitQuickLookup(): void {
  const raw = quickLookupText.value.trim()
  if (!raw) return
  const rect =
    triggerBtn.value?.getBoundingClientRect() ?? new DOMRect(window.innerWidth - 360, 102, 1, 1)
  quickLookupText.value = ''
  emit('close')
  emit('quickLookup', { word: raw, rect })
}

function triggerMenuAction(action: () => void): void {
  emit('close')
  action()
}
</script>

<template>
  <div class="popover-anchor popover-anchor-more">
    <button
      ref="triggerBtn"
      type="button"
      class="btn btn-icon"
      :class="open ? 'btn-subtle' : 'btn-ghost'"
      title="更多工具"
      aria-label="更多工具"
      aria-haspopup="true"
      :aria-expanded="open"
      @click="emit('toggle')"
    >
      <AppIcon name="more" :size="15" />
    </button>

    <Teleport to="body">
      <Transition name="popover-spring">
        <div
          v-if="open"
          class="reader-popover more-popover"
          :class="{ 'is-guide': showingGuide }"
          :style="popoverStyle"
          @click.stop
        >
        <template v-if="!showingGuide">
          <div class="more-lookup">
            <AppIcon name="search" :size="13" class="lookup-icon" />
            <input
              v-model="quickLookupText"
              type="text"
              placeholder="输入英文单词回车查词"
              aria-label="手动输入英文单词查词"
              @keydown.enter="submitQuickLookup"
            />
            <button
              type="button"
              class="mini-btn"
              :disabled="!quickLookupText.trim()"
              @click="submitQuickLookup"
            >
              查词
            </button>
          </div>

          <div class="more-divider" />

          <div class="more-group">
            <button
              type="button"
              class="more-item"
              @click="triggerMenuAction(() => emit('openGlossary'))"
            >
              <AppIcon name="book-open" :size="14" class="more-icon" />
              <span class="more-label">术语表与局部重译</span>
            </button>

            <button
              type="button"
              class="more-item"
              @click="triggerMenuAction(() => emit('openExport'))"
            >
              <AppIcon name="export" :size="14" class="more-icon" />
              <span class="more-label">导出双语文档</span>
            </button>

            <button
              type="button"
              class="more-item"
              @click="triggerMenuAction(() => emit('openVocab'))"
            >
              <AppIcon name="vocab" :size="14" class="more-icon" />
              <span class="more-label">{{ vocabLabel }}</span>
              <span class="more-meta">{{ docWordCount }}/{{ totalWordCount }}</span>
            </button>
          </div>

          <div class="more-divider" />

          <div class="more-group">
            <button
              type="button"
              class="more-item"
              @click="triggerMenuAction(() => openSettingsPage('appearance'))"
            >
              <AppIcon name="sliders" :size="14" class="more-icon" />
              <span class="more-label">外观与排版设置</span>
              <span class="more-meta">{{ isPdf ? '字体 · 护眼' : '字体 · 栏宽' }}</span>
            </button>

            <button
              type="button"
              class="more-item"
              @click="showingGuide = true"
            >
              <AppIcon name="help" :size="14" class="more-icon" />
              <span class="more-label">{{ isPdf ? 'PDF 阅读指南' : '双栏精读指南' }}</span>
              <AppIcon name="arrow-right" :size="12" class="more-meta" />
            </button>
          </div>
        </template>

        <div v-else class="guide-view">
          <div class="guide-head">
            <button
              type="button"
              class="btn btn-ghost btn-icon guide-back"
              title="返回更多工具"
              aria-label="返回更多工具"
              @click="showingGuide = false"
            >
              <AppIcon name="arrow-left" :size="13" />
            </button>
            <span class="guide-title">{{ isPdf ? 'PDF 双语阅读指南' : '双栏精读手势指南' }}</span>
          </div>
          <ul v-if="isPdf" class="guide-list">
            <li><b>笔记模式：</b>点击顶栏「笔记」展开悬浮选色栏，选色后划选文本直接荧光笔高亮，直接打字即可写入批注（支持 {{ noteShortcutHint }}）。</li>
            <li><b>划词问 AI：</b>划选任意原文或译文即可弹出「问 AI」悬浮窗，自动结合文档简介与当前页内容解答，回复可一键存入精读笔记。</li>
            <li><b>原位排版：</b>完整保留原 PDF 的插图与版式，扫描版页面也能智能识别并在原位置显示译文。</li>
            <li><b>选段取词：</b>点击页面中任意段落，底部会展开英文原段，点击单词即可语境查词并收录。</li>
            <li><b>同步滚屏：</b>双栏模式下滚动任一侧，另一侧自动对齐。</li>
            <li><b>阅读导航：</b>点击顶栏「导航」或按 {{ pageJumpHintText }}，一站式完成页码跳转、双语目录浏览、按页速览与书签收藏。</li>
            <li><b>缩放视图：</b>支持顶栏缩放按钮或 {{ zoomHintText }}，可在设置中切换双栏同步或独立缩放。</li>
          </ul>
          <ul v-else class="guide-list">
            <li><b>笔记模式：</b>点击顶栏「笔记」展开悬浮选色栏，选色后划选直接高亮，敲字立即写入批注（支持 Markdown、公式与 #标签）。</li>
            <li><b>划词问 AI：</b>划选任意文字弹出「问 AI」悬浮窗，自动结合文档简介与当前页内容解答，回复可一键存入精读笔记。</li>
            <li><b>语境查词：</b>{{ lookupHintText }}</li>
            <li><b>逐句联动：</b>在左栏划选句子，右栏对应句自动柔和强调。</li>
            <li><b>双栏同步：</b>滚动任意一栏，另一栏自动对齐当前阅读位置。</li>
            <li><b>阅读导航：</b>点击顶栏「导航」或按 {{ pageJumpHintText }}，可快速跳转到指定段落、浏览双语目录与收藏书签。</li>
            <li><b>缩放阅读：</b>支持顶栏缩放按钮或 {{ zoomHintText }}，可在设置中切换双栏同步或独立缩放。</li>
            <li><b>单段重译：</b>悬停左栏段落右上角可单独重新翻译该段。</li>
          </ul>
          <div class="guide-foot">
            <button
              type="button"
              class="btn btn-subtle btn-sm guide-tour-btn"
              @click="triggerMenuAction(() => startReaderTour())"
            >
              <AppIcon name="compass" :size="13" />
              <span>重看阅读器 3 步导览</span>
            </button>
          </div>
        </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.popover-anchor {
  position: relative;
}

.reader-popover {
  position: fixed;
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  z-index: 355;
}

.more-popover {
  width: 260px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.more-popover.is-guide {
  width: 320px;
  padding: 14px 16px 16px;
}

.more-lookup {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 4px 4px 9px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  transition: border-color 0.16s var(--ease-decel), box-shadow 0.16s var(--ease-decel);
}

.more-lookup:focus-within {
  background: var(--bg-elevated);
  border-color: var(--accent);
  box-shadow: 0 0 0 2.5px var(--accent-ring);
}

.lookup-icon {
  color: var(--ink-muted);
  flex-shrink: 0;
}

.more-lookup input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  font-size: var(--text-xs);
  color: var(--ink-primary);
  outline: none;
}

.more-lookup input::placeholder {
  color: var(--ink-faint);
}

.more-lookup .mini-btn:disabled {
  cursor: default;
}

.more-divider {
  height: 1px;
  margin: 2px 6px;
  background: var(--border-subtle);
}

.more-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.more-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 9px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--ink-primary);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  text-align: left;
  cursor: pointer;
  transition:
    background-color 0.14s var(--ease-decel),
    color 0.14s var(--ease-decel);
}

.more-item:hover {
  background: var(--bg-hover);
}

.more-icon {
  color: var(--ink-secondary);
  flex-shrink: 0;
}

.more-item:hover .more-icon {
  color: var(--ink-primary);
}

.more-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.more-meta {
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  color: var(--ink-muted);
  flex-shrink: 0;
}

.guide-view {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.guide-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: -4px;
}

.guide-back {
  width: 24px;
  height: 24px;
}

.guide-title {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-snug);
  color: var(--ink-primary);
}

.guide-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  color: var(--ink-secondary);
}

.guide-list b {
  color: var(--ink-primary);
  font-weight: var(--weight-semibold);
}

.guide-foot {
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}

.guide-tour-btn {
  width: 100%;
  justify-content: center;
}
</style>
