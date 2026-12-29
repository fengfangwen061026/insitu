<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import AppIcon from '@renderer/components/AppIcon.vue'
import MotionCollapse from '@renderer/components/common/MotionCollapse.vue'

const props = defineProps<{
  modelValue: string
  draftQuote: string
  quoteSourceBadge: string
  loading: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  clearQuote: []
  submit: []
}>()

const inputEl = ref<HTMLTextAreaElement | null>(null)

function focusInput(): void {
  inputEl.value?.focus()
}

function autoResizeTextarea(): void {
  const el = inputEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(120, Math.max(44, el.scrollHeight))}px`
}

watch(
  () => props.modelValue,
  () => {
    void nextTick(autoResizeTextarea)
  }
)

function onInput(e: Event): void {
  emit('update:modelValue', (e.target as HTMLTextAreaElement).value)
  autoResizeTextarea()
}

function onInputKeydown(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    emit('submit')
  }
}

defineExpose({ focusInput })
</script>

<template>
  <div class="ask-footer">
    <div class="ask-composer">
      <MotionCollapse :open="Boolean(draftQuote)" unmount-on-close>
        <div class="composer-quote">
          <div class="cq-head">
            <span class="cq-tag">
              <AppIcon name="quote" :size="11" class="cq-icon" />
              <span>引用</span>
            </span>
            <span class="cq-meta">{{ quoteSourceBadge }}</span>
            <button
              type="button"
              class="cq-clear"
              title="移除这条引用"
              aria-label="移除这条引用"
              @click="emit('clearQuote')"
            >
              <AppIcon name="close" :size="12" />
            </button>
          </div>
          <div class="cq-text">{{ draftQuote }}</div>
        </div>
      </MotionCollapse>

      <textarea
        ref="inputEl"
        :value="modelValue"
        class="composer-textarea"
        rows="2"
        :disabled="loading"
        :placeholder="
          draftQuote
            ? '针对上方引用输入你想问的问题…（Enter 发送，Shift+Enter 换行）'
            : '输入追问内容，或在阅读器中划选新文字加入引用…'
        "
        @input="onInput"
        @keydown="onInputKeydown"
      />

      <div class="composer-bar">
        <span class="composer-hint">已自动关联文档简介与本页内容</span>
        <button
          type="button"
          class="send-btn"
          :disabled="loading || !modelValue.trim()"
          @click="emit('submit')"
        >
          <AppIcon v-if="!loading" name="send" :size="12" />
          <span>{{ loading ? '思考中…' : '发送' }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ask-footer {
  padding: 10px 12px 12px;
  background: var(--bg-subtle);
  border-top: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

/* 统一输入盒：上方内嵌引用，下方输入询问内容 */
.ask-composer {
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  box-shadow: var(--shadow-xs);
  transition: border-color 0.15s var(--ease-out), box-shadow 0.15s var(--ease-out);
}

.ask-composer:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.composer-quote {
  background: var(--accent-soft);
  border-left: 3px solid var(--accent);
  border-radius: 7px;
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.cq-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-xs);
}

.cq-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--accent-ink);
  font-weight: var(--weight-semibold);
}

.cq-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.cq-meta {
  color: var(--ink-muted);
  font-size: var(--text-xs);
}

.cq-clear {
  margin-left: auto;
  width: 20px;
  height: 20px;
  border: none;
  background: transparent;
  color: var(--ink-muted);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 5px;
  transition: background 0.14s var(--ease-out), color 0.14s var(--ease-out);
}

.cq-clear:hover {
  color: var(--ink-primary);
  background: var(--bg-hover);
}

.cq-text {
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-primary);
  max-height: 76px;
  overflow-y: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

.composer-textarea {
  width: 100%;
  border: none;
  outline: none;
  resize: none;
  font-family: inherit;
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  color: var(--ink-primary);
  background: transparent;
  min-height: 44px;
  max-height: 120px;
}

.composer-textarea::placeholder {
  color: var(--ink-muted);
}

.composer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 2px;
}

.composer-hint {
  font-size: var(--text-xs);
  color: var(--ink-muted);
}

.send-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 29px;
  padding: 0 11px;
  border: none;
  background: var(--accent);
  color: var(--ink-inverse);
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  border-radius: 7px;
  cursor: pointer;
  flex-shrink: 0;
  transition:
    background-color 0.18s var(--ease-decel),
    opacity 0.18s var(--ease-decel),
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
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
