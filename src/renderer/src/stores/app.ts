import { reactive } from 'vue'
import { isAiConfigOrAuthErrorCode, parseIpcError } from '@shared/appErrors'
import type { CommercialAccountState } from '@shared/commercial'
import type {
  AssistantMessage,
  AssistantMode,
  AssistantScope,
  ImportProgressEvent,
  ProgressSummary
} from '@shared/ipc'
import { scopeToKey } from '@shared/ipc'
import type { DocMeta, Folder, WordItem, Wordbook } from '@shared/types'
import { ALL_WORDBOOK_ID } from '@shared/types'
import {
  buildAssistantApiMessages,
  pruneTrailingAssistantErrors,
  toPlainAssistantScope
} from '@renderer/core/assistantHelpers'
import { clearLegacyAnnotations } from '@renderer/core/annotations'
import {
  DEFAULT_SETTINGS_PAGE,
  isLocalLlmBaseUrl,
  type SettingsPageId
} from '@renderer/core/settings'
import { prefs } from '@renderer/stores/preferences'

export type AuthModalMode = 'login' | 'byok' | 'profile'

export const ui = reactive({
  activeView: 'shelf' as 'shelf' | 'reader' | 'vocab' | 'settings',
  activeFolder: 'all' as string,
  currentDocId: null as string | null,
  /** 最近查看的文档 */
  lastDocId: null as string | null,
  /** 单词本页当前选中的单词本 ID（'all' 表示全部单词） */
  activeWordbookId: ALL_WORDBOOK_ID as string,
  /** 设置页当前选中的子页面 */
  activeSettingsPage: DEFAULT_SETTINGS_PAGE as SettingsPageId,
  /** 全局充值弹窗开关 */
  rechargeOpen: false,
  /** 中央账号/BYOK/资料浮窗模式 */
  authModalMode: null as AuthModalMode | null,
  /** 中央浮窗是否由首次引导结束触发 */
  authModalFromOnboarding: false,
  /** 从书架点击笔记角标打开阅读器时自动切入笔记模式并展开工作台 */
  openAnnotationsOnReaderLoad: false
})

export const commercialState = reactive<{
  loaded: boolean
  loggedIn: boolean
  email: string
  nickname: string
  avatar: string
  aiMode: CommercialAccountState['aiMode']
  availableCredits: number
}>({
  loaded: false,
  loggedIn: false,
  email: '',
  nickname: '',
  avatar: '',
  aiMode: 'hosted',
  availableCredits: 0
})

export function openAuthModal(mode: AuthModalMode = 'login', fromOnboarding = false): void {
  ui.authModalFromOnboarding = fromOnboarding
  ui.authModalMode = mode
}

export function closeAuthModal(): void {
  ui.authModalMode = null
  ui.authModalFromOnboarding = false
}

export function openSettingsPage(page?: SettingsPageId): void {
  if (page !== undefined) {
    ui.activeSettingsPage = page
  }
  ui.activeView = 'settings'
}

export const store = reactive({
  loaded: false,
  folders: [] as Folder[],
  docs: [] as DocMeta[],
  words: [] as WordItem[],
  wordbooks: [] as Wordbook[]
})

/** 导入进行中的状态（docId → 进度） */
export const importProgress = reactive<
  Record<string, { phase: string; pct: number; message: string; translatedCount: number; totalCount: number }>
>({})

type ImportProgressListener = (event: ImportProgressEvent) => void
const importProgressListeners = new Set<ImportProgressListener>()
const importClearTimers = new Map<string, ReturnType<typeof setTimeout>>()
let importProgressInitialized = false

function clearImportProgress(docId: string): void {
  const timer = importClearTimers.get(docId)
  if (timer) {
    clearTimeout(timer)
    importClearTimers.delete(docId)
  }
  delete importProgress[docId]
}

/** 订阅全局导入/翻译实时事件（跨书架与阅读器页面共享，组件卸载时调用返回的退订函数） */
export function subscribeImportProgress(listener: ImportProgressListener): () => void {
  importProgressListeners.add(listener)
  return () => {
    importProgressListeners.delete(listener)
  }
}

/** 应用级导入进度监听器（幂等，在 App 挂载时注册一次，切换视图不断线） */
export function initImportProgressListener(): void {
  if (importProgressInitialized) return
  importProgressInitialized = true
  window.electronAPI.onImportProgress((e: ImportProgressEvent) => {
    const prevTimer = importClearTimers.get(e.docId)
    if (prevTimer) {
      clearTimeout(prevTimer)
      importClearTimers.delete(e.docId)
    }

    importProgress[e.docId] = {
      phase: e.phase,
      pct: e.pct,
      message: e.message,
      translatedCount: e.translatedCount,
      totalCount: e.totalCount
    }

    const current = store.docs.find((doc) => doc.id === e.docId)
    if (current) {
      current.translatedCount = e.translatedCount
      current.pairsCount = e.totalCount || current.pairsCount
      if (e.profile) current.profile = e.profile
      current.translationStatus =
        e.phase === 'done'
          ? (current.pairsCount > 0 && current.translatedCount < current.pairsCount ? 'pending' : 'done')
          : e.phase === 'error'
            ? 'paused'
            : 'running'
      if (e.phase === 'done') {
        delete current.translationError
        delete current.translationErrorCode
      } else if (e.translationError) {
        current.translationError = e.translationError
        if (e.translationErrorCode) current.translationErrorCode = e.translationErrorCode
        else delete current.translationErrorCode
      } else if (e.phase === 'error') {
        current.translationError = e.message
        if (e.translationErrorCode) current.translationErrorCode = e.translationErrorCode
        else delete current.translationErrorCode
      } else {
        delete current.translationError
        delete current.translationErrorCode
      }
    } else if (e.totalCount > 0) {
      void refreshDocs()
    }

    for (const listener of importProgressListeners) {
      try {
        listener(e)
      } catch (err) {
        console.error('[importProgress] listener error:', err)
      }
    }

    if (e.phase === 'done' || e.phase === 'error') {
      const timer = setTimeout(() => {
        importClearTimers.delete(e.docId)
        delete importProgress[e.docId]
        void refreshDocs()
      }, 1500)
      importClearTimers.set(e.docId, timer)
    }
  })
}

let loadAllPromise: Promise<void> | null = null

function syncActiveFolder(): void {
  if (ui.activeFolder !== 'all' && !store.folders.some((f) => f.id === ui.activeFolder)) {
    ui.activeFolder = 'all'
  }
}

export async function loadAll(): Promise<void> {
  if (loadAllPromise) return loadAllPromise
  loadAllPromise = (async () => {
    const [folders, docs, words, wordbooks] = await Promise.all([
      window.electronAPI.foldersList(),
      window.electronAPI.docsList(),
      window.electronAPI.wordsList(),
      window.electronAPI.wordbooksList()
    ])
    store.folders = folders
    store.docs = docs
    store.words = words
    store.wordbooks = wordbooks
    syncActiveFolder()
    store.loaded = true
    // 若当前绑定的文档或文件夹已不存在，自动回退到全部知识库
    validateAssistantScope()
  })()
  try {
    await loadAllPromise
  } finally {
    loadAllPromise = null
  }
}

export async function refreshFolders(): Promise<void> {
  store.folders = await window.electronAPI.foldersList()
  syncActiveFolder()
  validateAssistantScope()
}

export async function refreshDocs(): Promise<void> {
  store.docs = await window.electronAPI.docsList()
  validateAssistantScope()
}

export async function refreshVocab(): Promise<void> {
  const [folders, docs, words, wordbooks] = await Promise.all([
    window.electronAPI.foldersList(),
    window.electronAPI.docsList(),
    window.electronAPI.wordsList(),
    window.electronAPI.wordbooksList()
  ])
  store.folders = folders
  store.docs = docs
  store.words = words
  store.wordbooks = wordbooks
}

export function docMeta(id: string | null): DocMeta | undefined {
  return store.docs.find((d) => d.id === id)
}

/* ============ AI 知识库助手全局状态（跨视图不丢失） ============ */

export const assistantScopeKey = scopeToKey

export function cleanIpcError(err: unknown, fallback = '请求失败'): string {
  return parseIpcError(err, fallback).message
}

export const assistantState = reactive({
  scope: { type: 'all' } as AssistantScope,
  mode: prefs.defaultAssistantMode as AssistantMode,
  /** 当前是否存在进行中的请求（向后兼容旧字段名） */
  loading: false,
  loadingScopeKey: null as string | null,
  loadingThinking: false,
  activeRequestId: null as string | null,
  streamingText: '',
  streamingReasoning: '',
  /** 按 scopeKey 缓存的完整会话记录 */
  sessions: {} as Record<string, AssistantMessage[]>,
  /** 按 scopeKey 缓存的导读进度 */
  progressByScope: {} as Record<string, ProgressSummary>,
  /** 是否已完成 LLM 基础配置（baseUrl / model / keySet） */
  llmReady: null as boolean | null,
  /** 书架侧栏宽度（用户可拖拽调节） */
  panelWidth: 360
})

let assistantStreamUnsubscribe: (() => void) | null = null
let commercialBalanceUnsubscribe: (() => void) | null = null
let llmReadySeq = 0

async function isByokLlmReady(): Promise<boolean> {
  const s = await window.electronAPI.getSettings()
  return Boolean(
    s.baseUrl.trim() &&
      s.model.trim() &&
      (s.keySet || isLocalLlmBaseUrl(s.baseUrl))
  )
}

async function syncLlmReadyFromCommercial(
  state: CommercialAccountState
): Promise<boolean> {
  const seq = ++llmReadySeq
  commercialState.loaded = true
  commercialState.loggedIn = state.loggedIn
  commercialState.email = state.email
  commercialState.nickname = state.nickname
  commercialState.avatar = state.avatar
  commercialState.aiMode = state.aiMode
  commercialState.availableCredits = state.availableCredits
  const ready = state.aiMode === 'hosted' ? state.loggedIn : await isByokLlmReady()
  if (seq === llmReadySeq) assistantState.llmReady = ready
  return ready
}

export async function refreshLlmReady(): Promise<boolean> {
  try {
    return await syncLlmReadyFromCommercial(await window.electronAPI.commercialStatus())
  } catch {
    return false
  }
}

export async function initAssistant(): Promise<void> {
  if (!assistantStreamUnsubscribe) {
    assistantStreamUnsubscribe = window.electronAPI.onAssistantStream((event) => {
      if (event.requestId !== assistantState.activeRequestId) return
      if (event.type === 'delta') {
        if (event.content !== undefined) assistantState.streamingText = event.content
        if (event.reasoning !== undefined) assistantState.streamingReasoning = event.reasoning
      }
    })
  }
  if (!commercialBalanceUnsubscribe) {
    commercialBalanceUnsubscribe = window.electronAPI.onCommercialBalanceChanged((state) => {
      void syncLlmReadyFromCommercial(state).catch(() => {})
    })
  }
  await Promise.all([refreshLlmReady(), loadAssistantSession(assistantState.scope)])
}

export function getCurrentAssistantMessages(): AssistantMessage[] {
  const key = assistantScopeKey(assistantState.scope)
  return assistantState.sessions[key] ?? []
}

export function getCurrentAssistantProgress(): ProgressSummary | null {
  const key = assistantScopeKey(assistantState.scope)
  return assistantState.progressByScope[key] ?? null
}

async function loadAssistantSession(scope: AssistantScope = assistantState.scope): Promise<void> {
  const plainScope = toPlainAssistantScope(scope)
  const key = assistantScopeKey(plainScope)
  const session = await window.electronAPI.assistantSession(plainScope)
  // 若该作用域正在进行中，保留内存里的临时用户消息，不覆盖
  if (assistantState.loadingScopeKey !== key) {
    assistantState.sessions[key] = session.messages
  }
  assistantState.progressByScope[key] = session.progress
}

export async function setAssistantScope(scope: AssistantScope): Promise<void> {
  const plainScope = toPlainAssistantScope(scope)
  const scopeChanged =
    assistantState.scope.type !== plainScope.type ||
    (plainScope.type === 'doc' &&
      assistantState.scope.type === 'doc' &&
      assistantState.scope.docId !== plainScope.docId)
  assistantState.scope = plainScope
  if (plainScope.type === 'doc') {
    ui.lastDocId = plainScope.docId
    if (scopeChanged) {
      assistantState.mode = prefs.defaultAssistantMode
    }
  } else {
    assistantState.mode = 'qa'
  }
  await loadAssistantSession(plainScope)
}

export function validateAssistantScope(): void {
  const scope = assistantState.scope
  if (scope.type === 'doc') {
    const exists = store.docs.some((d) => d.id === scope.docId)
    if (!exists) {
      if (ui.currentDocId === scope.docId) ui.currentDocId = null
      if (ui.lastDocId === scope.docId) ui.lastDocId = null
      void setAssistantScope({ type: 'all' })
    }
  } else if (scope.type === 'folder') {
    const exists = store.folders.some((f) => f.id === scope.folderId)
    if (!exists) {
      void setAssistantScope({ type: 'all' })
    }
  }
}

export function handleDocDeleted(docId: string): void {
  clearImportProgress(docId)
  clearLegacyAnnotations(docId)
  const key = assistantScopeKey({ type: 'doc', docId })
  if (assistantState.loadingScopeKey === key) {
    assistantState.loading = false
    assistantState.loadingScopeKey = null
    assistantState.loadingThinking = false
    assistantState.activeRequestId = null
    assistantState.streamingText = ''
    assistantState.streamingReasoning = ''
  }
  delete assistantState.sessions[key]
  delete assistantState.progressByScope[key]
  if (ui.currentDocId === docId) ui.currentDocId = null
  if (ui.lastDocId === docId) ui.lastDocId = null
  if (assistantState.scope.type === 'doc' && assistantState.scope.docId === docId) {
    void setAssistantScope({ type: 'all' })
  }
}

export async function sendAssistantMessage(
  rawText: string,
  options?: { forceMode?: AssistantMode; scope?: AssistantScope }
): Promise<void> {
  const text = rawText.trim()
  if (!text || assistantState.loading) return

  const scope = toPlainAssistantScope(options?.scope ?? assistantState.scope)
  const key = assistantScopeKey(scope)
  const mode: AssistantMode =
    scope.type === 'doc' ? (options?.forceMode ?? assistantState.mode) : 'qa'
  const thinking = scope.type === 'doc' && mode === 'tutor' && prefs.tutorThinking

  if (!assistantState.sessions[key]) {
    assistantState.sessions[key] = []
  }

  // 清除紧邻末尾的错误重试提示及对应失败提问，避免堆积
  const list = assistantState.sessions[key]
  pruneTrailingAssistantErrors(list)
  const userMsg: AssistantMessage = {
    id: `u_${Date.now()}`,
    role: 'user',
    content: text,
    createdAt: Date.now()
  }
  list.push(userMsg)

  // 仅发送纯对象有效历史消息：过滤错误气泡以及其紧前那条失败的 user 提问，避免污染后续上下文
  const apiMessages = buildAssistantApiMessages(list)

  const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  assistantState.loading = true
  assistantState.loadingScopeKey = key
  assistantState.loadingThinking = thinking
  assistantState.activeRequestId = requestId
  assistantState.streamingText = ''
  assistantState.streamingReasoning = ''

  try {
    const res = await window.electronAPI.assistantChat({
      requestId,
      messages: apiMessages,
      scope,
      mode,
      thinking
    })
    // 若流式途中对应文档已被删除或请求已被接管，丢弃过时结果，避免回写已清理状态
    if (assistantState.activeRequestId !== requestId) return

    if (res.reply) {
      list.push({
        id: `a_${Date.now()}`,
        role: 'assistant',
        content: res.reply,
        ...(res.reasoning ? { reasoning: res.reasoning } : {}),
        createdAt: Date.now(),
        sourceSummary: res.sourceSummary,
        citations: res.citations,
        aborted: res.aborted
      })
    } else if (res.aborted) {
      // 用户在收到任何字符前取消，回退刚压入的 user 消息避免悬空
      const last = list[list.length - 1]
      if (last && last.id === userMsg.id) list.pop()
    }

    assistantState.progressByScope[key] = res.progress
    assistantState.llmReady = true
  } catch (err) {
    if (assistantState.activeRequestId !== requestId) return
    const { code, message: msg } = parseIpcError(err)
    if (isAiConfigOrAuthErrorCode(code)) {
      void refreshLlmReady()
    }
    list.push({
      id: `err_${Date.now()}`,
      role: 'assistant',
      content: msg,
      ...(code ? { errorCode: code } : {}),
      createdAt: Date.now(),
      isError: true
    })
  } finally {
    if (assistantState.activeRequestId === requestId) {
      assistantState.loading = false
      assistantState.loadingScopeKey = null
      assistantState.loadingThinking = false
      assistantState.activeRequestId = null
      assistantState.streamingText = ''
      assistantState.streamingReasoning = ''
    }
  }
}

export async function stopAssistantMessage(): Promise<void> {
  const reqId = assistantState.activeRequestId
  if (!reqId) return
  await window.electronAPI.assistantCancel(reqId)
}

export async function retryLastAssistantMessage(): Promise<void> {
  if (assistantState.loading) return
  const key = assistantScopeKey(assistantState.scope)
  const list = assistantState.sessions[key]
  if (!list || list.length < 2) return

  // 仅当末尾确实为错误气泡且前一条是用户提问时，才弹出该失败轮次并重发
  if (!list[list.length - 1]?.isError) return
  const lastUser = list[list.length - 2]
  if (!lastUser || lastUser.role !== 'user') return
  const content = lastUser.content
  list.pop()
  list.pop()
  await sendAssistantMessage(content)
}

export async function clearAssistantSession(): Promise<void> {
  const scope = toPlainAssistantScope(assistantState.scope)
  const key = assistantScopeKey(scope)
  if (assistantState.loading && assistantState.loadingScopeKey === key) {
    await stopAssistantMessage()
  }
  const cleared = await window.electronAPI.assistantClearSession(scope)
  assistantState.sessions[key] = cleared.messages
  assistantState.progressByScope[key] = cleared.progress
}

export async function resetAssistantProgress(): Promise<void> {
  const scope = toPlainAssistantScope(assistantState.scope)
  const key = assistantScopeKey(scope)
  const progress = await window.electronAPI.assistantResetProgress(scope)
  assistantState.progressByScope[key] = progress
}

export async function removeAssistantQuestion(question: string): Promise<void> {
  const scope = toPlainAssistantScope(assistantState.scope)
  const key = assistantScopeKey(scope)
  const progress = await window.electronAPI.assistantRemoveQuestion({
    scope,
    question: String(question)
  })
  assistantState.progressByScope[key] = progress
}
