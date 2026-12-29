<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { AssistantMode, AssistantScope } from '@shared/ipc'
import {
  assistantScopeKey,
  assistantState,
  cleanIpcError,
  clearAssistantSession,
  commercialState,
  docMeta,
  getCurrentAssistantMessages,
  getCurrentAssistantProgress,
  initAssistant,
  openAuthModal,
  openSettingsPage,
  removeAssistantQuestion,
  resetAssistantProgress,
  retryLastAssistantMessage,
  sendAssistantMessage,
  setAssistantScope,
  stopAssistantMessage,
  store,
  ui
} from '@renderer/stores/app'
import { getAssistantQuickPrompts, type AssistantQuickPrompt } from '@renderer/core/assistantPrompts'
import { prefs } from '@renderer/stores/preferences'
import { usePanelResize } from '@renderer/composables/usePanelResize'
import { toast } from '@renderer/utils/toast'
import AssistantComposer from '@renderer/components/assistant/AssistantComposer.vue'
import AssistantHeader from '@renderer/components/assistant/AssistantHeader.vue'
import AssistantMessageList from '@renderer/components/assistant/AssistantMessageList.vue'
import AssistantProgressDrawer from '@renderer/components/assistant/AssistantProgressDrawer.vue'
import ConfirmDialog, { type ConfirmDialogPayload } from '@renderer/components/common/ConfirmDialog.vue'

interface ConfirmAction extends ConfirmDialogPayload {
  onConfirm: () => Promise<void>
}

const props = withDefaults(
  defineProps<{
    /** 书架当前选中的文件夹（可选，用于快捷展示） */
    activeFolderId?: string
    /** 是否支持拖拽左边缘调整宽度 */
    resizable?: boolean
    /** 允许将单文档回答一键存入精读笔记 */
    canSaveNote?: boolean
  }>(),
  {
    activeFolderId: 'all',
    resizable: true,
    canSaveNote: false
  }
)

const emit = defineEmits<{
  'open-doc': [docId: string]
  'save-note': [payload: { content: string; question?: string }]
}>()

const messageListRef = ref<InstanceType<typeof AssistantMessageList> | null>(null)
const composerRef = ref<InstanceType<typeof AssistantComposer> | null>(null)
const showProgressDrawer = ref(false)
const confirmDialog = ref<ConfirmAction | null>(null)
const confirmBusy = ref(false)

const { isResizing, onResizeStart } = usePanelResize({
  enabled: () => props.resizable,
  getWidth: () => assistantState.panelWidth,
  setWidth: (width) => {
    assistantState.panelWidth = width
  }
})

const currentScopeKey = computed(() => assistantScopeKey(assistantState.scope))
const messages = computed(() => getCurrentAssistantMessages())
const progress = computed(() => getCurrentAssistantProgress())
const isStreamingHere = computed(
  () => assistantState.loading && assistantState.loadingScopeKey === currentScopeKey.value
)

const boundDoc = computed(() =>
  assistantState.scope.type === 'doc' ? docMeta(assistantState.scope.docId) ?? null : null
)

const scopeDocsCount = computed(() => {
  if (assistantState.scope.type === 'doc') return boundDoc.value ? 1 : 0
  if (assistantState.scope.type === 'folder') {
    const folderId = assistantState.scope.folderId
    return store.docs.filter((d) => d.folderId === folderId).length
  }
  return store.docs.length
})

const quickPrompts = computed<AssistantQuickPrompt[]>(() =>
  getAssistantQuickPrompts(assistantState.scope.type, Boolean(progress.value?.nextStart))
)

watch(currentScopeKey, () => {
  messageListRef.value?.scrollChat(true)
})

function focusInput(): void {
  composerRef.value?.focusInput()
}

defineExpose({ focusInput })

function onSelectScope(scope: AssistantScope): void {
  void setAssistantScope(scope)
  showProgressDrawer.value = false
}

async function submitText(raw: string, forceMode?: AssistantMode): Promise<void> {
  const trimmed = raw.trim()
  if (!trimmed || assistantState.loading) return

  await composerRef.value?.clearInput()
  messageListRef.value?.scrollChat(true)
  await sendAssistantMessage(trimmed, forceMode ? { forceMode } : undefined)
  messageListRef.value?.scrollChat(true)
}

function onQuickClick(item: AssistantQuickPrompt): void {
  if (item.mode && assistantState.scope.type === 'doc') {
    assistantState.mode = item.mode
  }
  void submitText(item.prompt, item.mode)
}

function askQuestionItem(q: string): void {
  showProgressDrawer.value = false
  void submitText(`请帮我详细解答这个疑问：${q}`)
}

async function resolveQuestionItem(q: string): Promise<void> {
  await removeAssistantQuestion(q)
  toast('已标记该疑问为已解决')
}

function onClearChat(): void {
  if (messages.value.length === 0) return
  confirmDialog.value = {
    title: '清空当前对话',
    message: '清空当前范围的对话记录？单文档的导读进度与疑问清单会保留。',
    confirmText: '清空对话',
    danger: true,
    onConfirm: async () => {
      await clearAssistantSession()
      toast('已清空当前对话')
    }
  }
}

function onResetProgress(): void {
  confirmDialog.value = {
    title: '重置导读进度',
    message: '确认重置当前文档的导读进度（已读章节、疑问清单、下次起点）？',
    confirmText: '重置进度',
    danger: true,
    onConfirm: async () => {
      await resetAssistantProgress()
      showProgressDrawer.value = false
      toast('已重置导读进度')
    }
  }
}

function closeConfirmDialog(): void {
  if (confirmBusy.value) return
  confirmDialog.value = null
}

async function runConfirmDialog(): Promise<void> {
  if (!confirmDialog.value || confirmBusy.value) return
  const action = confirmDialog.value.onConfirm
  confirmBusy.value = true
  try {
    await action()
    confirmDialog.value = null
  } catch (err) {
    toast(cleanIpcError(err))
  } finally {
    confirmBusy.value = false
  }
}

function openSettings(): void {
  if (commercialState.aiMode === 'hosted') {
    if (!commercialState.loggedIn) {
      openAuthModal('login')
      return
    }
    openSettingsPage('account')
    return
  }
  openSettingsPage('llm')
}

function openCitationDoc(docId: string): void {
  if (!docMeta(docId)) return
  emit('open-doc', docId)
}

function switchToCitationDoc(docId: string): void {
  if (!docMeta(docId)) return
  void setAssistantScope({ type: 'doc', docId })
}

onMounted(async () => {
  try {
    await initAssistant()
    messageListRef.value?.scrollChat(true)
  } catch (err) {
    console.error('[assistant] initAssistant failed:', err)
  }
})
</script>

<template>
  <aside
    class="assistant-panel"
    data-tour="assistant-panel"
    :class="{ resizing: isResizing }"
    :style="
      resizable
        ? {
            width: assistantState.panelWidth + 'px',
            '--panel-w': assistantState.panelWidth + 'px'
          }
        : undefined
    "
  >
    <div v-if="resizable" class="resize-handle" title="拖拽调整宽度" @mousedown="onResizeStart" />

    <AssistantHeader
      :scope="assistantState.scope"
      :mode="assistantState.mode"
      :can-clear="messages.length > 0"
      :llm-ready="assistantState.llmReady"
      :ai-mode="commercialState.aiMode"
      :folders="store.folders"
      :docs="store.docs"
      :active-folder-id="activeFolderId"
      @clear-chat="onClearChat"
      @select-scope="onSelectScope"
      @update:mode="assistantState.mode = $event"
      @open-settings="openSettings"
    />

    <!-- 单文档导读进度栏 -->
    <AssistantProgressDrawer
      v-if="assistantState.scope.type === 'doc' && progress"
      v-model:open="showProgressDrawer"
      :progress="progress"
      @ask-question="askQuestionItem"
      @resolve-question="resolveQuestionItem"
      @reset-progress="onResetProgress"
    />

    <!-- 对话主区域 -->
    <AssistantMessageList
      ref="messageListRef"
      :messages="messages"
      :is-streaming-here="isStreamingHere"
      :is-streaming-thinking="assistantState.loadingThinking"
      :streaming-text="assistantState.streamingText"
      :streaming-reasoning="assistantState.streamingReasoning"
      :scope-type="assistantState.scope.type"
      :bound-doc="boundDoc"
      :total-docs-count="store.docs.length"
      :scope-docs-count="scopeDocsCount"
      :can-save-note="canSaveNote"
      @retry="retryLastAssistantMessage"
      @open-settings="openSettings"
      @open-recharge="ui.rechargeOpen = true"
      @open-doc="openCitationDoc"
      @switch-to-doc="switchToCitationDoc"
      @save-note="emit('save-note', $event)"
    />

    <!-- 快捷指令与输入框 -->
    <AssistantComposer
      ref="composerRef"
      :quick-prompts="quickPrompts"
      :loading="assistantState.loading"
      :is-streaming-here="isStreamingHere"
      :scope-type="assistantState.scope.type"
      :mode="assistantState.mode"
      :thinking="prefs.tutorThinking"
      :ai-mode="commercialState.aiMode"
      @submit="submitText"
      @stop="stopAssistantMessage"
      @quick-click="onQuickClick"
      @update:thinking="prefs.tutorThinking = $event"
    />

    <ConfirmDialog
      :dialog="confirmDialog"
      :busy="confirmBusy"
      @close="closeConfirmDialog"
      @confirm="runConfirmDialog"
    />
  </aside>
</template>

<style scoped>
.assistant-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  width: 360px;
  min-width: 300px;
  min-height: 0;
  flex-shrink: 0;
  background: var(--bg-sidebar);
  border-left: 1px solid var(--border-subtle);
  color: var(--ink-primary);
}

.resize-handle {
  position: absolute;
  left: -3px;
  top: 0;
  bottom: 0;
  width: 6px;
  cursor: col-resize;
  z-index: 10;
}

.resize-handle::after {
  content: '';
  position: absolute;
  left: 2px;
  top: 0;
  bottom: 0;
  width: 2px;
  background: transparent;
  transition: background 0.16s var(--ease-out);
}

.resize-handle:hover::after,
.assistant-panel.resizing .resize-handle::after {
  background: var(--accent);
}
</style>
