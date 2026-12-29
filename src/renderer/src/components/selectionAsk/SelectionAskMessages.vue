<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import AppIcon from '@renderer/components/AppIcon.vue'
import MarkdownContent from '@renderer/components/common/MarkdownContent.vue'

export interface SelectionAskDisplayMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  quote?: string
  error?: boolean
  needSettings?: boolean
  needRecharge?: boolean
}

const props = defineProps<{
  messages: SelectionAskDisplayMessage[]
  quickPrompts: string[]
  pageLabel: string
  loading: boolean
  canRetryLast: boolean
}>()

const emit = defineEmits<{
  sendQuick: [prompt: string]
  retry: []
  openSettings: []
  openRecharge: []
  copy: [content: string]
  saveNote: [payload: { content: string; question?: string; quote?: string }]
}>()

const savedIds = ref<Set<string>>(new Set())

function onSaveNote(msg: SelectionAskDisplayMessage, idx: number): void {
  const prevUser = idx > 0 && props.messages[idx - 1]?.role === 'user' ? props.messages[idx - 1] : undefined
  emit('saveNote', {
    content: msg.content,
    question: prevUser?.content,
    quote: prevUser?.quote
  })
  const next = new Set(savedIds.value)
  next.add(msg.id)
  savedIds.value = next
}

const chatEl = ref<HTMLElement | null>(null)
const copiedId = ref<string | null>(null)
let copyTimer: ReturnType<typeof setTimeout> | null = null

function handleCopy(id: string, content: string): void {
  emit('copy', content)
  copiedId.value = id
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => {
    copiedId.value = null
    copyTimer = null
  }, 1400)
}

function scrollToBottom(): void {
  requestAnimationFrame(() => {
    if (chatEl.value) chatEl.value.scrollTop = chatEl.value.scrollHeight
  })
}

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer)
})

defineExpose({ scrollToBottom })
</script>

<template>
  <div ref="chatEl" class="ask-messages">
    <div v-if="messages.length === 0" class="ask-empty">
      <div class="empty-note">
        AI 会自动参考当前文档的<b>简介</b>、<b>主题领域</b>和<b>{{ pageLabel }}</b>的正文内容为你解答。
      </div>
      <div class="quick-list">
        <button
          v-for="q in quickPrompts"
          :key="q"
          type="button"
          class="quick-chip"
          :disabled="loading"
          @click="emit('sendQuick', q)"
        >
          {{ q }}
        </button>
      </div>
    </div>

    <div v-for="(m, idx) in messages" :key="m.id" class="msg-row" :class="m.role">
      <div class="msg-bubble" :class="[m.role, { err: m.error }]">
        <div v-if="m.quote" class="msg-quote">
          <span class="msg-quote-tag">
            <AppIcon name="quote" :size="10" />
            <span>引用</span>
          </span>
          <span class="msg-quote-text">{{ m.quote }}</span>
        </div>
        <MarkdownContent v-if="m.role === 'assistant' && !m.error" :content="m.content" />
        <div v-else-if="m.error" class="err-head">
          <AppIcon name="alert" :size="15" class="err-icon" />
          <div class="msg-content">{{ m.content }}</div>
        </div>
        <div v-else class="msg-content">{{ m.content }}</div>
        <div v-if="m.role === 'assistant'" class="msg-actions">
          <template v-if="m.error">
            <button
              v-if="idx === messages.length - 1 && canRetryLast"
              type="button"
              class="msg-act-btn"
              @click="emit('retry')"
            >
              <AppIcon name="refresh" :size="12" />
              <span>重试</span>
            </button>
            <button
              v-if="m.needRecharge"
              type="button"
              class="msg-act-btn primary"
              @click="emit('openRecharge')"
            >
              <AppIcon name="award" :size="12" />
              <span>充值积分</span>
            </button>
            <button
              v-else-if="m.needSettings"
              type="button"
              class="msg-act-btn primary"
              @click="emit('openSettings')"
            >
              <AppIcon name="settings" :size="12" />
              <span>前往设置 / 登录</span>
            </button>
          </template>
          <template v-else>
            <button
              type="button"
              class="msg-act-btn"
              :class="{ copied: copiedId === m.id }"
              @click="handleCopy(m.id, m.content)"
            >
              <AppIcon :name="copiedId === m.id ? 'check' : 'copy'" :size="12" />
              <span>{{ copiedId === m.id ? '已复制' : '复制' }}</span>
            </button>
            <button
              type="button"
              class="msg-act-btn"
              :class="{ saved: savedIds.has(m.id) }"
              title="将这段 AI 解析连同划词位置存入精读笔记"
              @click="onSaveNote(m, idx)"
            >
              <AppIcon :name="savedIds.has(m.id) ? 'check' : 'edit'" :size="12" />
              <span>{{ savedIds.has(m.id) ? '已存入笔记' : '存入笔记' }}</span>
            </button>
          </template>
        </div>
      </div>
    </div>

    <div v-if="loading" class="msg-row assistant">
      <div class="msg-bubble assistant thinking">
        <span class="breath-dots" aria-hidden="true"><span /><span /><span /></span>
        <span class="thinking-label">AI 正在结合本页内容思考…</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ask-messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: var(--bg-surface);
}

.ask-empty {
  margin: auto 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.empty-note {
  font-size: var(--text-sm);
  line-height: var(--leading-relaxed);
  color: var(--ink-secondary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 10px 12px;
}

.empty-note b {
  color: var(--ink-primary);
  font-weight: var(--weight-semibold);
}

.quick-list {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.quick-chip {
  border: 1px solid var(--border-default);
  background: var(--bg-elevated);
  color: var(--accent-ink);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  padding: 6px 11px;
  border-radius: 999px;
  cursor: pointer;
  transition:
    background-color 0.18s var(--ease-decel),
    border-color 0.18s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.quick-chip:hover:not(:disabled) {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  transform: translateY(-1px);
}

.quick-chip:active:not(:disabled) {
  transform: scale(0.95);
  transition-duration: var(--dur-press);
}

.quick-chip:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.msg-row {
  display: flex;
  animation: motion-spring-up 0.34s var(--ease-spring-gentle);
}

.msg-row.user {
  justify-content: flex-end;
}

.msg-row.assistant {
  justify-content: flex-start;
}

.msg-bubble {
  max-width: 90%;
  min-width: 0;
  border-radius: 12px;
  padding: 10px 12px;
  font-size: var(--text-base);
  line-height: var(--leading-relaxed);
  word-break: break-word;
}

.msg-bubble.user {
  background: var(--accent);
  color: var(--ink-inverse);
  border-bottom-right-radius: 4px;
  box-shadow: var(--shadow-xs);
}

.msg-bubble.assistant {
  background: var(--bg-elevated);
  color: var(--ink-primary);
  border: 1px solid var(--border-subtle);
  border-bottom-left-radius: 4px;
  box-shadow: var(--shadow-xs);
}

.msg-bubble.assistant.err {
  background: var(--danger-soft);
  border-color: var(--danger-border);
  color: var(--danger);
  box-shadow: none;
}

.msg-bubble.thinking {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  color: var(--accent-ink);
  font-size: var(--text-sm);
  animation: motion-breath-glow var(--dur-breath) var(--ease-breath) infinite;
}

.thinking-label {
  animation: motion-breath-fade 2.4s var(--ease-breath) infinite;
}

.msg-quote {
  margin-bottom: 7px;
  padding: 6px 8px;
  border-left: 2.5px solid color-mix(in srgb, currentColor 55%, transparent);
  background: color-mix(in srgb, currentColor 14%, transparent);
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.msg-quote-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-2xs);
  opacity: 0.86;
  font-weight: var(--weight-semibold);
  letter-spacing: var(--tracking-wide);
}

.msg-quote-text {
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  white-space: pre-wrap;
  max-height: 76px;
  overflow-y: auto;
}

.err-head {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.err-icon {
  flex-shrink: 0;
  margin-top: 3px;
}

.msg-content {
  white-space: pre-wrap;
}

.msg-actions {
  margin-top: 7px;
  display: flex;
  align-items: center;
  gap: 6px;
}

.msg-act-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  color: var(--ink-muted);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 5px;
  transition: background 0.15s var(--ease-out), color 0.15s var(--ease-out), border-color 0.15s var(--ease-out);
}

.msg-act-btn:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.msg-act-btn.copied {
  color: var(--sage);
}

.msg-bubble.assistant.err .msg-act-btn:not(.primary) {
  border: 1px solid var(--danger-border);
  background: var(--bg-elevated);
  color: var(--danger);
  padding: 3px 8px;
}

.msg-bubble.assistant.err .msg-act-btn:not(.primary):hover {
  background: var(--danger-soft);
  border-color: var(--danger);
}

.msg-act-btn.primary {
  border: 1px solid var(--accent-ring);
  color: var(--accent-ink);
  background: var(--bg-elevated);
  padding: 3px 8px;
}

.msg-act-btn.primary:hover {
  background: var(--accent-soft);
}

.msg-act-btn.saved {
  color: var(--sage);
}
</style>
