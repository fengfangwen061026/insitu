<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { AiProviderMode } from '@shared/commercial'
import type { AssistantMode, AssistantScope } from '@shared/ipc'
import type { AssistantQuickPrompt } from '@renderer/core/assistantPrompts'
import AppIcon from '@renderer/components/AppIcon.vue'

const props = defineProps<{
  quickPrompts: AssistantQuickPrompt[]
  loading: boolean
  isStreamingHere: boolean
  scopeType: AssistantScope['type']
  mode: AssistantMode
  thinking: boolean
  aiMode?: AiProviderMode
}>()

const emit = defineEmits<{
  submit: [text: string]
  stop: []
  quickClick: [item: AssistantQuickPrompt]
  'update:thinking': [value: boolean]
}>()

const isTutorMode = computed(() => props.scopeType === 'doc' && props.mode === 'tutor')

const thinkingTooltip = computed(() => {
  if (props.aiMode === 'hosted') {
    return props.thinking
      ? '已开启深度思考，将按实际思考与回复用量消耗积分，点击关闭'
      : '开启深度思考，分析更深入，将按实际思考与回复用量消耗积分'
  }
  return props.thinking
    ? '已开启深度思考，点击关闭'
    : '开启深度思考，需当前所选模型支持深度思考'
})

const composerHint = computed(() => {
  if (props.loading) return '正在生成回复…'
  if (isTutorMode.value) {
    if (props.thinking) return props.aiMode === 'hosted' ? '按用量计积分' : '深度思考已开启'
    return 'Enter 发送'
  }
  return 'Enter 发送 · Shift+Enter 换行'
})

const inputEl = ref<HTMLTextAreaElement | null>(null)
const chatInput = ref('')

function resizeTextarea(): void {
  const el = inputEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(116, Math.max(36, el.scrollHeight))}px`
}

watch(chatInput, () => {
  void nextTick(resizeTextarea)
})

function focusInput(): void {
  void nextTick(() => inputEl.value?.focus())
}

async function clearInput(): Promise<void> {
  chatInput.value = ''
  await nextTick()
  resizeTextarea()
}

function onSendClick(): void {
  if (props.loading) {
    emit('stop')
    return
  }
  emit('submit', chatInput.value)
}

function onInputKeydown(e: KeyboardEvent): void {
  // 严格放行中文/日文等 IME 输入法选词回车
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    emit('submit', chatInput.value)
  }
}

defineExpose({ focusInput, clearInput })
</script>

<template>
  <div class="composer-dock">
    <!-- 自适应快捷指令 -->
    <div class="quick-row">
      <button
        v-for="item in quickPrompts"
        :key="item.label"
        type="button"
        class="quick-chip"
        :disabled="loading"
        @click="emit('quickClick', item)"
      >
        {{ item.label }}
      </button>
    </div>

    <!-- 统一编辑输入盒（多行输入 + 操作栏） -->
    <div class="composer-box" :class="{ disabled: loading }">
      <textarea
        ref="inputEl"
        v-model="chatInput"
        class="composer-textarea"
        rows="1"
        :disabled="loading"
        :placeholder="
          loading && !isStreamingHere
            ? '另一会话正在生成中，点击右侧「停止」可中止…'
            : scopeType === 'doc'
              ? '围绕本文档提问…'
              : '检索知识库或跨文档提问…'
        "
        @keydown="onInputKeydown"
      />

      <div class="composer-bar">
        <div class="composer-meta">
          <button
            v-if="isTutorMode"
            type="button"
            class="thinking-toggle"
            :class="{ active: thinking }"
            :disabled="loading"
            :aria-pressed="thinking"
            aria-label="切换导读深度思考"
            :title="thinkingTooltip"
            @click="emit('update:thinking', !thinking)"
          >
            <AppIcon name="bulb" :size="12" class="thinking-icon" />
            <span>深度思考</span>
          </button>
          <span class="composer-hint">
            {{ composerHint }}
          </span>
        </div>
        <button
          type="button"
          class="send-btn"
          :class="{ stop: loading }"
          :disabled="!loading && !chatInput.trim()"
          @click="onSendClick"
        >
          <AppIcon :name="loading ? 'stop' : 'send'" :size="12" />
          <span>{{ loading ? '停止' : '发送' }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.composer-dock {
  flex-shrink: 0;
  background: var(--bg-sidebar);
  border-top: 1px solid var(--border-subtle);
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.quick-row {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}

.quick-chip {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  border: 1px solid var(--border-subtle);
  color: var(--ink-secondary);
  background: var(--bg-elevated);
  padding: 4px 10px;
  border-radius: 999px;
  cursor: pointer;
  box-shadow: var(--shadow-xs);
  transition:
    background-color 0.18s var(--ease-decel),
    border-color 0.18s var(--ease-decel),
    color 0.18s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.quick-chip:hover:not(:disabled) {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
  transform: translateY(-1px);
}

.quick-chip:active:not(:disabled) {
  transform: scale(0.95);
  transition-duration: var(--dur-press);
}

.quick-chip:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.composer-box {
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  padding: 8px 9px 7px 11px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  box-shadow: var(--shadow-xs);
  transition: border-color 0.16s var(--ease-out), box-shadow 0.16s var(--ease-out), background 0.16s var(--ease-out);
}

.composer-box:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.composer-box.disabled {
  background: var(--bg-subtle);
}

.composer-textarea {
  width: 100%;
  border: none;
  background: transparent;
  color: var(--ink-primary);
  font-size: var(--text-sm);
  font-family: inherit;
  line-height: var(--leading-normal);
  outline: none;
  resize: none;
  min-height: 36px;
  max-height: 116px;
  overflow-y: auto;
}

.composer-textarea::placeholder {
  color: var(--ink-faint);
}

.composer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.composer-meta {
  min-width: 0;
  flex: 1;
  display: flex;
  align-items: center;
  gap: 7px;
}

.thinking-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 25px;
  padding: 0 9px;
  border: 1px solid var(--border-subtle);
  border-radius: 999px;
  background: var(--bg-subtle);
  color: var(--ink-secondary);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
  flex-shrink: 0;
  transition:
    background-color 0.16s var(--ease-decel),
    border-color 0.16s var(--ease-decel),
    color 0.16s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.thinking-toggle:hover:not(:disabled) {
  border-color: var(--border-strong);
  color: var(--ink-primary);
}

.thinking-toggle:active:not(:disabled) {
  transform: scale(0.95);
  transition-duration: var(--dur-press);
}

.thinking-toggle.active {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
  font-weight: var(--weight-semibold);
}

.thinking-toggle.active .thinking-icon {
  color: var(--accent);
}

.thinking-toggle:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.composer-hint {
  min-width: 0;
  font-size: var(--text-xs);
  color: var(--ink-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.send-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 29px;
  padding: 0 11px;
  border: none;
  border-radius: 7px;
  background: var(--accent);
  color: var(--ink-inverse);
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  cursor: pointer;
  flex-shrink: 0;
  transition:
    background-color 0.18s var(--ease-decel),
    opacity 0.18s var(--ease-decel),
    box-shadow 0.2s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.send-btn:hover:not(:disabled) {
  background: var(--accent-hover);
  transform: translateY(-0.5px);
}

.send-btn:active:not(:disabled) {
  transform: scale(0.94);
  transition-duration: var(--dur-press);
}

.send-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.send-btn.stop {
  background: var(--danger);
  color: #fff;
}

.send-btn.stop:hover:not(:disabled) {
  background: var(--danger-hover);
}
</style>
