<script setup lang="ts">
import { ref, watch } from 'vue'
import type { AssistantMessage, AssistantScope } from '@shared/ipc'
import type { DocMeta } from '@shared/types'
import AssistantMessageItem from '@renderer/components/assistant/AssistantMessageItem.vue'
import AssistantReasoningBlock from '@renderer/components/assistant/AssistantReasoningBlock.vue'
import AssistantWelcomeCard from '@renderer/components/assistant/AssistantWelcomeCard.vue'
import MarkdownContent from '@renderer/components/common/MarkdownContent.vue'

const props = defineProps<{
  messages: AssistantMessage[]
  isStreamingHere: boolean
  isStreamingThinking: boolean
  streamingText: string
  streamingReasoning: string
  scopeType: AssistantScope['type']
  boundDoc: DocMeta | null
  totalDocsCount: number
  scopeDocsCount: number
  canSaveNote?: boolean
}>()

const emit = defineEmits<{
  retry: []
  openSettings: []
  openRecharge: []
  openDoc: [docId: string]
  switchToDoc: [docId: string]
  saveNote: [payload: { content: string; question?: string }]
}>()

const chatBox = ref<HTMLElement | null>(null)

function isNearBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 96
}

function scrollChat(force = false): void {
  requestAnimationFrame(() => {
    const el = chatBox.value
    if (!el) return
    if (force || isNearBottom(el)) {
      el.scrollTop = el.scrollHeight
    }
  })
}

watch(
  () => props.messages.length,
  () => scrollChat(true)
)

watch(
  () => [props.streamingText, props.streamingReasoning],
  () => scrollChat(false)
)

defineExpose({ scrollChat })
</script>

<template>
  <div ref="chatBox" class="chat">
    <AssistantWelcomeCard
      v-if="messages.length === 0 && !isStreamingHere"
      :scope-type="scopeType"
      :bound-doc="boundDoc"
      :total-docs-count="totalDocsCount"
      :scope-docs-count="scopeDocsCount"
    />

    <AssistantMessageItem
      v-for="(m, i) in messages"
      :key="m.id ?? i"
      :message="m"
      :scope-type="scopeType"
      :can-retry="i === messages.length - 1 && !isStreamingHere && i > 0 && messages[i - 1]?.role === 'user'"
      :can-save-note="canSaveNote"
      @retry="emit('retry')"
      @open-settings="emit('openSettings')"
      @open-recharge="emit('openRecharge')"
      @open-doc="emit('openDoc', $event)"
      @switch-to-doc="emit('switchToDoc', $event)"
      @save-note="emit('saveNote', { content: $event, question: i > 0 && messages[i - 1]?.role === 'user' ? messages[i - 1].content : undefined })"
    />

    <!-- 流式回复中 -->
    <article v-if="isStreamingHere" class="msg bot streaming">
      <AssistantReasoningBlock
        v-if="streamingReasoning"
        :reasoning="streamingReasoning"
        :streaming="!streamingText"
      />
      <template v-if="streamingText">
        <MarkdownContent :content="streamingText" />
        <span class="stream-cursor" aria-hidden="true" />
      </template>
      <div v-else-if="!streamingReasoning" class="thinking">
        <span class="breath-dots" aria-hidden="true"><span /><span /><span /></span>
        <span class="thinking-label">
          {{ isStreamingThinking ? '正在检索知识库并深度思考…' : '正在检索知识库并思考…' }}
        </span>
      </div>
    </article>
  </div>
</template>

<style scoped>
.chat {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.msg.bot.streaming {
  max-width: 96%;
  align-self: flex-start;
  padding: 12px 14px;
  border-radius: 13px 13px 13px 4px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--ink-primary);
  box-shadow: var(--shadow-xs);
  font-size: var(--text-base);
  line-height: var(--leading-relaxed);
  word-break: break-word;
  animation:
    motion-spring-up 0.34s var(--ease-spring-gentle),
    motion-breath-glow var(--dur-breath) var(--ease-breath) infinite;
}

.thinking {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  color: var(--ink-muted);
  font-size: var(--text-sm);
}

.thinking-label {
  animation: motion-breath-fade 2.4s var(--ease-breath) infinite;
}

.stream-cursor {
  display: inline-block;
  width: 6px;
  height: 13px;
  border-radius: 2px;
  background: var(--accent);
  vertical-align: -2px;
  margin-left: 3px;
  animation: motion-breath-fade 1.15s var(--ease-breath) infinite;
}
</style>
