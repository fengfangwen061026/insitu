<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { isAiConfigOrAuthErrorCode, parseIpcError } from '@shared/appErrors'
import type { SelectionAskContextInput } from '@shared/ipc'
import { normalizeSelectedText, resolveSelectionContext } from '@shared/selectionAsk'
import type { DocData } from '@shared/types'
import {
  buildSelectionApiHistory,
  mergeSelectionSessionContext,
  toPlainSelectionContext
} from '@renderer/core/selectionAskHelpers'
import {
  buildSampleAskReply,
  isSampleDocId,
  type SampleDemoAskPreview
} from '@renderer/core/sampleReaderSandbox'
import { toast } from '@renderer/utils/toast'
import AppIcon from '@renderer/components/AppIcon.vue'
import SelectionAskContextBar from '@renderer/components/selectionAsk/SelectionAskContextBar.vue'
import SelectionAskMessages, {
  type SelectionAskDisplayMessage
} from '@renderer/components/selectionAsk/SelectionAskMessages.vue'
import SelectionAskComposer from '@renderer/components/selectionAsk/SelectionAskComposer.vue'

export interface ReaderSelectionAnchor {
  seq: number
  context: Omit<SelectionAskContextInput, 'docId'>
  anchorRect?: { left: number; top: number; right: number; bottom: number }
}

const QUOTE_QUICK_PROMPTS = [
  '解释这段选中的内容',
  '结合本页内容分析它在讲什么',
  '拆解其中的专业术语或长难句',
  '用通俗例子帮我理解'
]

const PAGE_QUICK_PROMPTS = [
  '概括本页核心内容',
  '梳理本页关键概念与逻辑',
  '解释本页最难理解的部分',
  '列出本页值得关注的术语'
]

const props = defineProps<{
  open: boolean
  doc: DocData
  selection: ReaderSelectionAnchor | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'open-settings'): void
  (e: 'open-recharge'): void
  (
    e: 'save-note',
    payload: {
      context: Omit<SelectionAskContextInput, 'docId'>
      reply: string
      question?: string
    }
  ): void
}>()

const expanded = ref(false)
const showContextDetail = ref(false)
const loading = ref(false)
const draftQuote = ref('')
const draftInput = ref('')
const messages = ref<SelectionAskDisplayMessage[]>([])
const activeContext = ref<Omit<SelectionAskContextInput, 'docId'>>({
  selectedText: '',
  sourceSide: 'en'
})

const messagesRef = ref<InstanceType<typeof SelectionAskMessages> | null>(null)
const composerRef = ref<InstanceType<typeof SelectionAskComposer> | null>(null)

const pos = reactive({ x: 0, y: 72 })
const dragging = ref(false)
let hasPositioned = false
let dragOffsetX = 0
let dragOffsetY = 0
let sessionEpoch = 0
const lastFailedUserInput = ref<{ content: string; quote: string } | null>(null)

const panelWidth = computed(() => (expanded.value ? 560 : 432))
const panelHeight = computed(() => (expanded.value ? 620 : 536))

const quickPrompts = computed(() => (draftQuote.value ? QUOTE_QUICK_PROMPTS : PAGE_QUICK_PROMPTS))

const resolvedCtx = computed(() =>
  resolveSelectionContext(props.doc, {
    ...activeContext.value,
    selectedText: draftQuote.value || activeContext.value.selectedText
  })
)

const quoteSourceBadge = computed(() => {
  const side = activeContext.value.sourceSide === 'zh' ? '译文' : '原文'
  const shortPage = resolvedCtx.value.pageLabel.replace(/\s*\/\s*共.*$/, '')
  return `${shortPage} · ${side}`
})

function clampPosition(): void {
  const w = Math.min(panelWidth.value, window.innerWidth - 24)
  const h = Math.min(panelHeight.value, window.innerHeight - 68)
  pos.x = Math.min(Math.max(12, pos.x), Math.max(12, window.innerWidth - w - 12))
  pos.y = Math.min(Math.max(58, pos.y), Math.max(58, window.innerHeight - h - 12))
}

function placeNearAnchor(rect?: { left: number; top: number; right: number; bottom: number }): void {
  const w = Math.min(panelWidth.value, window.innerWidth - 24)
  const h = Math.min(panelHeight.value, window.innerHeight - 68)
  if (!rect) {
    pos.x = Math.max(12, window.innerWidth - w - 24)
    pos.y = Math.max(68, Math.round((window.innerHeight - h) * 0.4))
    clampPosition()
    return
  }
  // 优先放在选中文字右侧，不遮挡正在阅读的句子；右侧放不下时改放左侧或右下角
  const gap = 18
  if (rect.right + gap + w <= window.innerWidth - 12) {
    pos.x = rect.right + gap
    pos.y = Math.max(64, rect.top - 40)
  } else if (rect.left - gap - w >= 12) {
    pos.x = rect.left - gap - w
    pos.y = Math.max(64, rect.top - 40)
  } else {
    pos.x = Math.max(12, window.innerWidth - w - 20)
    pos.y = rect.bottom + gap + h <= window.innerHeight - 12
      ? rect.bottom + gap
      : Math.max(64, window.innerHeight - h - 20)
  }
  clampPosition()
}

function focusInput(): void {
  void nextTick(() => {
    composerRef.value?.focusInput()
  })
}

function scrollToBottom(): void {
  messagesRef.value?.scrollToBottom()
}

function formatIpcError(err: unknown): { message: string; needSettings: boolean; needRecharge: boolean } {
  const { code, message } = parseIpcError(err, 'AI 请求失败，请稍后重试')
  const needRecharge = code === 'CREDITS_EXHAUSTED'
  const needSettings = !needRecharge && isAiConfigOrAuthErrorCode(code)
  return { message, needSettings, needRecharge }
}

async function sendQuestion(questionText: string, overrideQuote?: string): Promise<void> {
  const question = questionText.trim()
  if (!question || loading.value) return

  const quote = normalizeSelectedText(overrideQuote ?? draftQuote.value)
  const epoch = sessionEpoch
  const userMsgId = `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  messages.value.push({
    id: userMsgId,
    role: 'user',
    content: question,
    ...(quote ? { quote } : {})
  })
  lastFailedUserInput.value = null
  draftInput.value = ''
  if (overrideQuote === undefined) {
    draftQuote.value = ''
  }
  await nextTick()
  scrollToBottom()

  loading.value = true
  try {
    if (isSampleDocId(props.doc.id)) {
      const reply = buildSampleAskReply(question, quote, activeContext.value.paraIdx)
      if (epoch !== sessionEpoch) return
      messages.value.push({
        id: `a_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        content: reply
      })
      return
    }
    const contextToSend = toPlainSelectionContext(activeContext.value, props.doc.id, quote)
    const res = await window.electronAPI.askSelection({
      context: contextToSend,
      messages: buildSelectionApiHistory(messages.value)
    })
    if (epoch !== sessionEpoch) return
    messages.value.push({
      id: `a_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'assistant',
      content: res.reply
    })
  } catch (err) {
    if (epoch !== sessionEpoch) return
    const { message, needSettings, needRecharge } = formatIpcError(err)
    lastFailedUserInput.value = { content: question, quote }
    messages.value.push({
      id: `e_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'assistant',
      content: message,
      error: true,
      needSettings,
      needRecharge
    })
  } finally {
    if (epoch === sessionEpoch) {
      loading.value = false
      scrollToBottom()
      focusInput()
    }
  }
}

function submit(): void {
  void sendQuestion(draftInput.value)
}

function sendQuick(prompt: string): void {
  void sendQuestion(prompt)
}

function loadDemoPreview(preview: SampleDemoAskPreview): void {
  sessionEpoch++
  loading.value = false
  lastFailedUserInput.value = null
  showContextDetail.value = false
  activeContext.value = {
    selectedText: preview.selectedText,
    sourceSide: preview.sourceSide,
    paraIdx: preview.paraIdx
  }
  draftQuote.value = ''
  draftInput.value = ''
  messages.value = [
    {
      id: 'sample-demo-q',
      role: 'user',
      content: preview.question,
      quote: preview.selectedText
    },
    {
      id: 'sample-demo-a',
      role: 'assistant',
      content: preview.reply
    }
  ]
  const w = Math.min(panelWidth.value, window.innerWidth - 24)
  pos.x = Math.max(12, window.innerWidth - w - 24)
  pos.y = 108
  hasPositioned = true
  clampPosition()
  void nextTick(() => {
    scrollToBottom()
    ;(document.activeElement as HTMLElement | null)?.blur?.()
  })
}

defineExpose({ sendQuestion, loadDemoPreview, clearConversation })

function retryLast(): void {
  if (!lastFailedUserInput.value || loading.value) return
  // 移除末尾错误提示及对应的那条用户消息，再重新提交
  if (messages.value.length > 0 && messages.value[messages.value.length - 1].error) {
    messages.value.pop()
  }
  if (messages.value.length > 0 && messages.value[messages.value.length - 1].role === 'user') {
    messages.value.pop()
  }
  const { content, quote } = lastFailedUserInput.value
  void sendQuestion(content, quote)
}

function clearConversation(): void {
  sessionEpoch++
  loading.value = false
  messages.value = []
  lastFailedUserInput.value = null
  focusInput()
}

function clearDraftQuote(): void {
  draftQuote.value = ''
  if (activeContext.value.selectedText) {
    activeContext.value = { ...activeContext.value, selectedText: '' }
  }
  focusInput()
}

function copyReply(text: string): void {
  window.electronAPI.writeClipboard(text)
  toast('已复制 AI 回复')
}

function saveReplyAsNote(payload: { content: string; question?: string; quote?: string }): void {
  const quote = normalizeSelectedText(payload.quote || draftQuote.value || activeContext.value.selectedText)
  emit('save-note', {
    context: {
      ...activeContext.value,
      selectedText: quote
    },
    reply: payload.content,
    question: payload.question
  })
}

function toggleExpand(): void {
  expanded.value = !expanded.value
  clampPosition()
}

/* ============ 悬浮窗拖拽 ============ */
function onHeaderMouseDown(e: MouseEvent): void {
  if (e.button !== 0) return
  dragging.value = true
  dragOffsetX = e.clientX - pos.x
  dragOffsetY = e.clientY - pos.y
  window.addEventListener('mousemove', onDragMove)
  window.addEventListener('mouseup', onDragEnd)
}

function onDragMove(e: MouseEvent): void {
  if (!dragging.value) return
  pos.x = e.clientX - dragOffsetX
  pos.y = e.clientY - dragOffsetY
  clampPosition()
}

function onDragEnd(): void {
  dragging.value = false
  window.removeEventListener('mousemove', onDragMove)
  window.removeEventListener('mouseup', onDragEnd)
}

function onWindowResize(): void {
  if (props.open) clampPosition()
}

watch(
  () => props.selection?.seq,
  () => {
    const sel = props.selection
    if (!sel) return
    const hasConversation = messages.value.some((m) => !m.error)
    activeContext.value = mergeSelectionSessionContext(activeContext.value, sel.context, hasConversation)
    const normalized = normalizeSelectedText(sel.context.selectedText ?? '')
    if (normalized) {
      draftQuote.value = normalized
    }
    if (!hasPositioned) {
      placeNearAnchor(sel.anchorRect)
      hasPositioned = true
    } else {
      clampPosition()
    }
    if (props.open) focusInput()
  },
  { immediate: true }
)

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      if (!hasPositioned) {
        placeNearAnchor(props.selection?.anchorRect)
        hasPositioned = true
      } else {
        clampPosition()
      }
      focusInput()
    }
  }
)

watch(
  () => props.doc.id,
  () => {
    sessionEpoch++
    loading.value = false
    messages.value = []
    draftQuote.value = ''
    draftInput.value = ''
    lastFailedUserInput.value = null
    showContextDetail.value = false
    hasPositioned = false
  }
)

onMounted(() => {
  window.addEventListener('resize', onWindowResize)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onWindowResize)
  onDragEnd()
})
</script>

<template>
  <Teleport to="body">
    <Transition name="float-spring">
      <section
        v-if="open"
        class="ask-float"
        data-tour="selection-ask-float"
        :class="{ expanded, dragging }"
        :style="{
          left: pos.x + 'px',
          top: pos.y + 'px',
          width: panelWidth + 'px',
          height: panelHeight + 'px'
        }"
        role="dialog"
        aria-label="划词问 AI 悬浮窗"
        @mousedown.stop
        @click.stop
      >
      <header class="ask-header" @mousedown="onHeaderMouseDown">
        <div class="ask-title-wrap">
          <span class="ask-emblem" aria-hidden="true">
            <AppIcon name="sparkle" :size="13" />
          </span>
          <span class="ask-title">划词问 AI</span>
          <span class="ask-doc-name" :title="resolvedCtx.docTitle">{{ resolvedCtx.docTitle }}</span>
        </div>
        <div class="ask-head-ops" @mousedown.stop>
          <button
            v-if="messages.length > 0"
            type="button"
            class="head-icon-btn clear-btn"
            title="清空当前对话"
            aria-label="清空当前对话"
            @click="clearConversation"
          >
            <AppIcon name="trash" :size="14" />
          </button>
          <button
            type="button"
            class="head-icon-btn"
            :title="expanded ? '恢复默认尺寸' : '放大悬浮窗'"
            :aria-label="expanded ? '恢复默认尺寸' : '放大悬浮窗'"
            @click="toggleExpand"
          >
            <AppIcon :name="expanded ? 'minimize' : 'maximize'" :size="14" />
          </button>
          <button
            type="button"
            class="head-icon-btn"
            title="关闭悬浮窗（Esc）"
            aria-label="关闭悬浮窗"
            @click="emit('close')"
          >
            <AppIcon name="close" :size="14" />
          </button>
        </div>
      </header>

      <SelectionAskContextBar
        v-model:show-detail="showContextDetail"
        :resolved-ctx="resolvedCtx"
      />

      <SelectionAskMessages
        ref="messagesRef"
        :messages="messages"
        :quick-prompts="quickPrompts"
        :page-label="resolvedCtx.pageLabel"
        :loading="loading"
        :can-retry-last="Boolean(lastFailedUserInput)"
        @send-quick="sendQuick"
        @retry="retryLast"
        @open-settings="emit('open-settings')"
        @open-recharge="emit('open-recharge')"
        @copy="copyReply"
        @save-note="saveReplyAsNote"
      />

      <SelectionAskComposer
        ref="composerRef"
        v-model="draftInput"
        :draft-quote="draftQuote"
        :quote-source-badge="quoteSourceBadge"
        :loading="loading"
        @clear-quote="clearDraftQuote"
        @submit="submit"
      />
      </section>
    </Transition>
  </Teleport>
</template>

<style scoped>
.ask-float {
  position: fixed;
  z-index: 110;
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - 68px);
  min-height: 360px;
  background: var(--bg-surface);
  color: var(--ink-primary);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transition:
    width var(--dur-spring-gentle) var(--ease-spring-gentle),
    height var(--dur-spring-gentle) var(--ease-spring-gentle),
    left var(--dur-spring-gentle) var(--ease-spring-gentle),
    top var(--dur-spring-gentle) var(--ease-spring-gentle);
}

.ask-float.dragging {
  user-select: none;
  transition: none;
}

.ask-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 14px;
  background: var(--bg-subtle);
  border-bottom: 1px solid var(--border-subtle);
  cursor: grab;
  flex-shrink: 0;
  user-select: none;
}

.ask-float.dragging .ask-header {
  cursor: grabbing;
}

.ask-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ask-emblem {
  width: 24px;
  height: 24px;
  border-radius: 7px;
  background: var(--accent-soft);
  color: var(--accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.ask-title {
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--tracking-snug);
  color: var(--ink-primary);
  flex-shrink: 0;
}

.ask-doc-name {
  font-size: var(--text-xs);
  color: var(--ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ask-head-ops {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.head-icon-btn {
  width: 26px;
  height: 26px;
  border: none;
  background: transparent;
  color: var(--ink-muted);
  border-radius: 6px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition:
    background-color 0.16s var(--ease-decel),
    color 0.16s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.head-icon-btn:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.head-icon-btn.clear-btn:hover {
  background: var(--danger-soft);
  color: var(--danger);
}

.head-icon-btn:active {
  transform: scale(0.9);
  transition-duration: var(--dur-press);
}
</style>
