<script setup lang="ts">
import { computed, ref } from 'vue'
import type { AiProviderMode } from '@shared/commercial'
import type { AssistantMode, AssistantScope } from '@shared/ipc'
import type { DocMeta, Folder } from '@shared/types'
import { formatAssistantScopeValue, parseAssistantScopeValue } from '@renderer/core/assistantPrompts'
import { useSlidingIndicator } from '@renderer/composables/useSlidingIndicator'
import AppIcon, { type IconName } from '@renderer/components/AppIcon.vue'
import MotionCollapse from '@renderer/components/common/MotionCollapse.vue'

const props = defineProps<{
  scope: AssistantScope
  mode: AssistantMode
  canClear: boolean
  llmReady: boolean | null
  aiMode?: AiProviderMode
  folders: Folder[]
  docs: DocMeta[]
  activeFolderId: string
}>()

const emit = defineEmits<{
  clearChat: []
  selectScope: [scope: AssistantScope]
  'update:mode': [mode: AssistantMode]
  openSettings: []
}>()

const scopeIcon = computed<IconName>(() => {
  if (props.scope.type === 'doc') return 'doc'
  if (props.scope.type === 'folder') return 'folder-open'
  return 'layers'
})

const scopeBadgeLabel = computed(() => {
  if (props.scope.type === 'doc') {
    return props.mode === 'tutor' ? '逐节导读' : '单文档'
  }
  return '跨文档'
})

const folderDocCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const d of props.docs) {
    if (!d.folderId) continue
    counts.set(d.folderId, (counts.get(d.folderId) ?? 0) + 1)
  }
  return counts
})

const activeFolderObj = computed(() =>
  props.activeFolderId && props.activeFolderId !== 'all'
    ? props.folders.find((f) => f.id === props.activeFolderId) ?? null
    : null
)

const canFollowActiveFolder = computed(
  () =>
    Boolean(activeFolderObj.value) &&
    (props.scope.type !== 'folder' || props.scope.folderId !== activeFolderObj.value!.id)
)

const scopeSelectValue = computed({
  get(): string {
    return formatAssistantScopeValue(props.scope)
  },
  set(val: string) {
    const parsed = parseAssistantScopeValue(val)
    if (parsed) emit('selectScope', parsed)
  }
})

function followActiveFolder(): void {
  if (activeFolderObj.value) {
    emit('selectScope', { type: 'folder', folderId: activeFolderObj.value.id })
  }
}

const modeTrackRef = ref<HTMLElement | null>(null)
const {
  indicatorStyle: modeIndicatorStyle,
  indicatorVisible: modeIndicatorVisible,
  indicatorAnimated: modeIndicatorAnimated
} = useSlidingIndicator({
  containerRef: modeTrackRef,
  activeSelector: 'button.active',
  mode: 'pill',
  deps: () => [props.mode, props.scope.type]
})
</script>

<template>
  <!-- 顶栏 -->
  <header class="assistant-head">
    <div class="head-title">
      <span class="assistant-emblem" aria-hidden="true">
        <AppIcon name="sparkle" :size="14" />
      </span>
      <span class="title-text">知识库助手</span>
      <span
        class="head-badge"
        :class="{ tutor: scope.type === 'doc' && mode === 'tutor' }"
      >
        {{ scopeBadgeLabel }}
      </span>
    </div>

    <div class="head-ops">
      <button
        v-if="canClear"
        type="button"
        class="btn btn-ghost btn-icon clear-btn"
        title="清空当前对话"
        aria-label="清空当前对话"
        @click="emit('clearChat')"
      >
        <AppIcon name="trash" :size="14" />
      </button>
    </div>
  </header>

  <!-- 作用范围 & 模式选择栏 -->
  <div class="scope-bar">
    <div class="scope-select-wrap">
      <AppIcon :name="scopeIcon" :size="13" class="scope-lead-icon" />
      <select
        v-model="scopeSelectValue"
        class="scope-select"
        aria-label="选择知识库助手作用范围"
        title="选择知识库助手作用范围"
      >
        <option value="all">全部知识库（{{ docs.length }} 篇）</option>
        <optgroup v-if="folders.length > 0" label="按文件夹">
          <option v-for="f in folders" :key="f.id" :value="'folder:' + f.id">
            {{ f.name }}（{{ folderDocCounts.get(f.id) ?? 0 }} 篇）
          </option>
        </optgroup>
        <optgroup v-if="docs.length > 0" label="按单篇文档">
          <option v-for="d in docs" :key="d.id" :value="'doc:' + d.id">
            {{ d.name }}
          </option>
        </optgroup>
      </select>
      <AppIcon name="chevron-down" :size="13" class="scope-chevron" />
    </div>

    <div
      v-if="scope.type === 'doc'"
      ref="modeTrackRef"
      class="mode-switch motion-seg-track"
      :class="{ 'has-indicator': modeIndicatorVisible }"
      role="tablist"
      aria-label="单文档交互模式"
      title="切换单文档交互模式"
    >
      <span
        class="motion-seg-indicator"
        :class="{ 'no-animate': !modeIndicatorAnimated }"
        :style="modeIndicatorStyle"
        aria-hidden="true"
      />
      <button
        type="button"
        role="tab"
        :aria-selected="mode === 'qa'"
        :class="{ active: mode === 'qa' }"
        @click="emit('update:mode', 'qa')"
      >
        问答
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="mode === 'tutor'"
        :class="{ active: mode === 'tutor' }"
        @click="emit('update:mode', 'tutor')"
      >
        导读
      </button>
    </div>
    <button
      v-else-if="canFollowActiveFolder && activeFolderObj"
      type="button"
      class="btn btn-subtle btn-sm folder-sync-btn"
      :title="`切换至当前文件夹「${activeFolderObj.name}」`"
      @click="followActiveFolder"
    >
      <AppIcon name="folder" :size="12" />
      <span>当前目录</span>
    </button>
  </div>

  <!-- AI 未配置/未登录提示 -->
  <MotionCollapse :open="llmReady === false" unmount-on-close>
    <div class="config-banner">
      <AppIcon name="alert" :size="14" class="banner-icon" />
      <span class="banner-text">
        {{ aiMode === 'hosted' ? '登录后即可使用原页 AI 服务（首次登录赠 300 体验积分）' : '尚未配置 AI 模型，完成配置后即可对话' }}
      </span>
      <button type="button" class="banner-btn" @click="emit('openSettings')">
        <span>{{ aiMode === 'hosted' ? '去登录' : '去设置' }}</span>
        <AppIcon name="arrow-right" :size="12" />
      </button>
    </div>
  </MotionCollapse>
</template>

<style scoped>
/* Header aligns with ShelfView .library-head (62px) */
.assistant-head {
  height: 62px;
  padding: 0 14px 0 16px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-shrink: 0;
}

.head-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.assistant-emblem {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--accent-soft);
  color: var(--accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.title-text {
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-snug);
  letter-spacing: var(--tracking-snug);
  color: var(--ink-primary);
  white-space: nowrap;
}

.head-badge {
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  color: var(--ink-muted);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  padding: 1px 7px;
  border-radius: 999px;
  line-height: var(--leading-snug);
  flex-shrink: 0;
}

.head-badge.tutor {
  color: var(--accent-ink);
  background: var(--accent-soft);
  border-color: var(--accent-ring);
}

.head-ops {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.clear-btn:hover {
  color: var(--danger);
  background: var(--danger-soft);
}

/* Scope & Mode Controls */
.scope-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.scope-select-wrap {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
}

.scope-lead-icon {
  position: absolute;
  left: 10px;
  color: var(--accent);
  pointer-events: none;
}

.scope-chevron {
  position: absolute;
  right: 9px;
  color: var(--ink-muted);
  pointer-events: none;
}

.scope-select {
  width: 100%;
  height: 32px;
  padding: 0 26px 0 30px;
  appearance: none;
  -webkit-appearance: none;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--ink-primary);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  outline: none;
  cursor: pointer;
  box-shadow: var(--shadow-xs);
  text-overflow: ellipsis;
  transition: border-color 0.16s var(--ease-out), box-shadow 0.16s var(--ease-out);
}

.scope-select:hover {
  border-color: var(--border-strong);
}

.scope-select:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.scope-select option,
.scope-select optgroup {
  background: var(--bg-elevated);
  color: var(--ink-primary);
}

/* Segmented Mode Control (matches App / ReaderToolbar / SettingsView) */
.mode-switch {
  display: inline-flex;
  align-items: center;
  height: 32px;
  padding: 2px;
  border-radius: var(--radius-sm);
  background: var(--bg-recessed);
  border: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.mode-switch button {
  border: none;
  background: transparent;
  height: 26px;
  padding: 0 10px;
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

.mode-switch button:hover:not(.active) {
  color: var(--ink-primary);
}

.mode-switch button:active {
  transform: scale(0.95);
  transition-duration: var(--dur-press);
}

.mode-switch button.active {
  background: var(--bg-elevated);
  color: var(--ink-primary);
  font-weight: var(--weight-semibold);
  box-shadow: var(--shadow-xs);
}

.folder-sync-btn {
  height: 32px;
  padding: 0 10px;
  flex-shrink: 0;
}

/* LLM Unconfigured Notice */
.config-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 14px;
  background: var(--amber-soft);
  border-bottom: 1px solid var(--amber-border);
  color: var(--amber);
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  flex-shrink: 0;
}

.banner-icon {
  flex-shrink: 0;
}

.banner-text {
  flex: 1;
  min-width: 0;
}

.banner-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: 1px solid var(--amber-border);
  background: var(--bg-elevated);
  color: var(--amber);
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  padding: 3px 9px;
  border-radius: 6px;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.15s var(--ease-out), border-color 0.15s var(--ease-out);
}

.banner-btn:hover {
  background: var(--amber-soft);
  border-color: var(--amber);
}
</style>
