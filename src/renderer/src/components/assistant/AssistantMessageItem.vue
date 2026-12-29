<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { isAiConfigOrAuthErrorCode } from '@shared/appErrors'
import type { AssistantMessage, AssistantScope } from '@shared/ipc'
import AppIcon from '@renderer/components/AppIcon.vue'
import AssistantReasoningBlock from '@renderer/components/assistant/AssistantReasoningBlock.vue'
import MarkdownContent from '@renderer/components/common/MarkdownContent.vue'

const props = defineProps<{
  message: AssistantMessage
  scopeType: AssistantScope['type']
  canRetry?: boolean
  canSaveNote?: boolean
}>()

const emit = defineEmits<{
  retry: []
  openSettings: []
  openRecharge: []
  openDoc: [docId: string]
  switchToDoc: [docId: string]
  saveNote: [content: string]
}>()

const copied = ref(false)
const savedNote = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null

function saveToNote(): void {
  emit('saveNote', props.message.content)
  savedNote.value = true
}

function copyMessage(): void {
  window.electronAPI.writeClipboard(props.message.content)
  copied.value = true
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => {
    copied.value = false
    copyTimer = null
  }, 1400)
}

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer)
})
</script>

<template>
  <article
    class="msg"
    :class="[message.role === 'user' ? 'me' : 'bot', { error: message.isError }]"
  >
    <template v-if="message.role === 'user'">
      <div class="user-text">{{ message.content }}</div>
    </template>
    <template v-else-if="message.isError">
      <div class="err-head">
        <AppIcon name="alert" :size="15" class="err-icon" />
        <div class="err-text">{{ message.content }}</div>
      </div>
      <div v-if="canRetry || isAiConfigOrAuthErrorCode(message.errorCode) || message.errorCode === 'CREDITS_EXHAUSTED'" class="err-actions">
        <button v-if="canRetry" type="button" class="err-btn" @click="emit('retry')">
          <AppIcon name="refresh" :size="12" />
          <span>重试</span>
        </button>
        <button
          v-if="message.errorCode === 'CREDITS_EXHAUSTED'"
          type="button"
          class="err-btn secondary"
          @click="emit('openRecharge')"
        >
          <AppIcon name="award" :size="12" />
          <span>充值积分</span>
        </button>
        <button
          v-else-if="isAiConfigOrAuthErrorCode(message.errorCode)"
          type="button"
          class="err-btn secondary"
          @click="emit('openSettings')"
        >
          <AppIcon name="settings" :size="12" />
          <span>前往设置</span>
        </button>
      </div>
    </template>
    <template v-else>
      <AssistantReasoningBlock v-if="message.reasoning" :reasoning="message.reasoning" />
      <MarkdownContent :content="message.content" />
      <div class="msg-foot">
        <span v-if="message.aborted" class="aborted-tag">已停止</span>
        <span v-if="message.sourceSummary" class="src">
          <AppIcon name="compass" :size="11" class="src-icon" />
          <span>{{ message.sourceSummary }}</span>
        </span>
        <button
          v-if="canSaveNote && scopeType === 'doc'"
          type="button"
          class="copy-btn"
          :class="{ copied: savedNote }"
          :title="savedNote ? '已存入当前文档笔记' : '存入当前文档精读笔记'"
          @click="saveToNote"
        >
          <AppIcon :name="savedNote ? 'check' : 'edit'" :size="12" />
          <span>{{ savedNote ? '已存笔记' : '存笔记' }}</span>
        </button>
        <button
          type="button"
          class="copy-btn"
          :class="{ copied }"
          :title="copied ? '已复制' : '复制回答'"
          @click="copyMessage"
        >
          <AppIcon :name="copied ? 'check' : 'copy'" :size="12" />
          <span>{{ copied ? '已复制' : '复制' }}</span>
        </button>
      </div>
      <div
        v-if="message.citations && message.citations.length > 0 && scopeType !== 'doc'"
        class="citation-row"
      >
        <button
          v-for="c in message.citations.slice(0, 4)"
          :key="c.docId"
          type="button"
          class="cite-chip"
          :title="`点击在阅读器中打开《${c.docName}》；右键切换助手到此文档`"
          @click="emit('openDoc', c.docId)"
          @contextmenu.prevent="emit('switchToDoc', c.docId)"
        >
          <AppIcon name="doc" :size="11" class="cite-icon" />
          <span class="cite-name">{{ c.docName }}</span>
        </button>
      </div>
    </template>
  </article>
</template>

<style scoped>
.msg {
  max-width: 96%;
  font-size: var(--text-base);
  line-height: var(--leading-relaxed);
  word-break: break-word;
  animation: motion-spring-up 0.34s var(--ease-spring-gentle);
}

.msg.bot {
  align-self: flex-start;
  padding: 12px 14px;
  border-radius: 13px 13px 13px 4px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--ink-primary);
  box-shadow: var(--shadow-xs);
}

.msg.bot.error {
  background: var(--danger-soft);
  border-color: var(--danger-border);
  color: var(--danger);
  box-shadow: none;
}

.msg.me {
  align-self: flex-end;
  max-width: 88%;
  padding: 9px 13px;
  border-radius: 13px 13px 4px 13px;
  background: var(--accent);
  color: var(--ink-inverse);
  box-shadow: var(--shadow-xs);
}

.user-text {
  white-space: pre-wrap;
}

.err-head {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.err-icon {
  flex-shrink: 0;
  margin-top: 2px;
}

.err-text {
  white-space: pre-wrap;
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
}

.err-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}

.err-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--danger-border);
  background: var(--bg-elevated);
  color: var(--danger);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  padding: 4px 10px;
  border-radius: 7px;
  cursor: pointer;
  transition: background 0.15s var(--ease-out), border-color 0.15s var(--ease-out);
}

.err-btn:hover {
  background: var(--danger-soft);
  border-color: var(--danger);
}

.err-btn.secondary {
  border-color: var(--border-default);
  color: var(--ink-secondary);
}

.err-btn.secondary:hover {
  background: var(--bg-subtle);
  border-color: var(--border-strong);
  color: var(--ink-primary);
}

.msg-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 9px;
  padding-top: 7px;
  border-top: 1px solid var(--border-subtle);
}

.aborted-tag {
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  color: var(--amber);
  background: var(--amber-soft);
  border: 1px solid var(--amber-border);
  padding: 1px 6px;
  border-radius: 999px;
  flex-shrink: 0;
}

.src {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: flex-start;
  gap: 4px;
  font-size: var(--text-xs);
  color: var(--ink-muted);
  line-height: var(--leading-snug);
}

.src-icon {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--ink-faint);
}

.copy-btn {
  margin-left: auto;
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
  flex-shrink: 0;
  transition: background 0.14s var(--ease-out), color 0.14s var(--ease-out);
}

.copy-btn:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.copy-btn.copied {
  color: var(--sage);
}

.citation-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 8px;
}

.cite-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--accent-ink);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  padding: 3px 8px;
  border-radius: 6px;
  cursor: pointer;
  max-width: 100%;
  transition:
    background-color 0.18s var(--ease-decel),
    border-color 0.18s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.cite-chip:hover {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  transform: translateY(-0.5px);
}

.cite-chip:active {
  transform: scale(0.95);
  transition-duration: var(--dur-press);
}

.cite-icon {
  flex-shrink: 0;
  opacity: 0.8;
}

.cite-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
