import type { WebContents } from 'electron'
import type {
  AssistantChatResponse,
  AssistantCitation,
  AssistantMessage,
  AssistantMode,
  AssistantScope,
  AssistantSessionState,
  AssistantStreamEvent
} from '@shared/ipc'
import { scopeToKey } from '@shared/ipc'
import type { DocData } from '@shared/types'
import * as annotationStore from '../../storage/annotationStore'
import * as docstore from '../../storage/docstore'
import { getAssistantBehavior } from '../../storage/settings'
import { chatStream, isAbortError } from '../llm'
import {
  attachTurnContextToMessages,
  buildSystemPrompt,
  extractProgress,
  extractThinkingContent,
  formatProgressForTurn,
  sanitizeConversationMessages,
  stripStreamingProgress
} from './protocol'
import { buildDocContext, buildKnowledgeBaseContext, tokenizeQuery } from './retrieval'
import {
  cleanupDocAssistantData as cleanupDocAssistantFiles,
  deleteSessionFile,
  readAssistantSession,
  readProgressSummary,
  readSessionMessages,
  removeProgressQuestion,
  resetProgressSummary,
  writeProgress,
  writeSessionMessages
} from './storage'

export {
  buildDocContext,
  buildKnowledgeBaseContext,
  extractProgress,
  readAssistantSession,
  removeProgressQuestion,
  resetProgressSummary,
  sanitizeConversationMessages,
  stripStreamingProgress,
  tokenizeQuery
}

export interface AssistantContext {
  /** 新参数：全库 / 文件夹 / 单文档 */
  scope: AssistantScope
  /** 问答模式 or doc-tutor 逐节导读模式 */
  mode?: AssistantMode
  /** 仅在单文档导读（tutor）模式下生效：是否开启深度思考（Thinking） */
  thinking?: boolean
  /** 请求 ID（用于流式推送与取消） */
  requestId?: string
  /** 发起请求的渲染进程 WebContents（用于推送流式片段） */
  sender?: WebContents
}

const activeRequests = new Map<string, { controller: AbortController; scopeKey: string; discard: boolean }>()

/* ============ 流式推送与会话/请求控制 ============ */

function emitStream(sender: WebContents | undefined, payload: AssistantStreamEvent): void {
  if (!sender || sender.isDestroyed()) return
  sender.send('assistant:stream', payload)
}

export function cancelAssistantRequest(requestId: string): boolean {
  const request = activeRequests.get(requestId)
  if (!request) return false
  request.controller.abort()
  return true
}

function discardActiveRequestsForScope(scope: AssistantScope): void {
  const key = scopeToKey(scope)
  for (const request of activeRequests.values()) {
    if (request.scopeKey === key) {
      request.discard = true
      request.controller.abort()
    }
  }
}

export function clearAssistantSession(scope: AssistantScope): AssistantSessionState {
  discardActiveRequestsForScope(scope)
  deleteSessionFile(scope)
  return {
    scopeKey: scopeToKey(scope),
    messages: [],
    progress: readProgressSummary(scope)
  }
}

/** 删除文档时中止并丢弃该文档进行中的助手流式请求，再清理磁盘进度与会话文件 */
export function cleanupDocAssistantData(docId: string): void {
  discardActiveRequestsForScope({ type: 'doc', docId })
  cleanupDocAssistantFiles(docId)
}

/* ============ 主对话入口 ============ */

function loadDocsForScope(scope: AssistantScope): {
  targetDoc: DocData | null
  kbDocs: DocData[]
  scopeLabel: string
  missingDocError?: string
} {
  if (scope.type === 'doc') {
    const doc = docstore.getDoc(scope.docId)
    if (!doc) {
      return {
        targetDoc: null,
        kbDocs: [],
        scopeLabel: '文档不存在',
        missingDocError: '当前绑定的文档已不存在或已被删除，请在上方重新选择文档或切换到「全部知识库」。'
      }
    }
    return { targetDoc: doc, kbDocs: [doc], scopeLabel: `《${doc.name}》` }
  }

  const allMetas = docstore.listDocs()
  let filteredMetas = allMetas
  let scopeLabel = '全部知识库'
  if (scope.type === 'folder') {
    const folder = docstore.listFolders().find((f) => f.id === scope.folderId)
    scopeLabel = folder ? `文件夹「${folder.name}」` : '指定文件夹'
    filteredMetas = allMetas.filter((m) => m.folderId === scope.folderId)
  }

  const kbDocs = filteredMetas
    .map((m) => docstore.getDoc(m.id))
    .filter((d): d is DocData => d !== null)

  return { targetDoc: null, kbDocs, scopeLabel }
}

export async function assistantChat(
  messages: AssistantMessage[],
  ctx: AssistantContext
): Promise<AssistantChatResponse> {
  const scope = ctx.scope
  const scopeKey = scopeToKey(scope)
  const mode: AssistantMode = scope.type === 'doc' ? (ctx.mode ?? 'qa') : 'qa'
  const useThinking = scope.type === 'doc' && mode === 'tutor' && Boolean(ctx.thinking)
  const requestId = ctx.requestId || `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`

  const sanitizedHistory = sanitizeConversationMessages(messages)
  const lastUser = [...sanitizedHistory].reverse().find((m) => m.role === 'user')
  if (!lastUser) {
    throw new Error('请输入有效的问题后再发送')
  }

  const loaded = loadDocsForScope(scope)
  if (loaded.missingDocError) {
    throw new Error(loaded.missingDocError)
  }

  const progress = readProgressSummary(scope)

  // 用最近两轮用户问题联合做检索，兼顾追问指代
  const recentUserQueries = sanitizedHistory
    .filter((m) => m.role === 'user')
    .slice(-2)
    .map((m) => m.content)
    .join(' ')

  let stableContextBlock = ''
  let dynamicContextBlock = ''
  let sourceSummary = ''
  let citations: AssistantCitation[] = []

  if (scope.type === 'doc' && loaded.targetDoc) {
    const docAnnotations = annotationStore.listAnnotations(loaded.targetDoc.id)
    const built = buildDocContext(loaded.targetDoc, progress, recentUserQueries, undefined, docAnnotations)
    stableContextBlock = built.stableContextBlock
    dynamicContextBlock = built.dynamicContextBlock
    sourceSummary = built.sourceSummary
    citations = built.citations
  } else {
    const built = buildKnowledgeBaseContext(loaded.kbDocs, loaded.scopeLabel, recentUserQueries)
    stableContextBlock = built.stableContextBlock
    dynamicContextBlock = built.dynamicContextBlock
    sourceSummary = built.sourceSummary
    citations = built.citations
  }

  const assistantBehavior = getAssistantBehavior()
  // system 仅放静态文档/目录前缀；动态阅读状态、笔记、检索片段与导读进度附在最新 user 轮，最大化上游前缀缓存命中
  const systemContent = buildSystemPrompt(
    scope,
    mode,
    stableContextBlock,
    '',
    assistantBehavior.customPrompt
  )
  const turnProgressBlock =
    scope.type === 'doc' ? formatProgressForTurn(progress, sanitizedHistory.length > 1) : ''
  const requestMessages = attachTurnContextToMessages(
    sanitizedHistory,
    dynamicContextBlock,
    turnProgressBlock
  )
  const controller = new AbortController()
  const request = { controller, scopeKey, discard: false }
  activeRequests.set(requestId, request)

  let streamedRaw = ''
  let lastEmittedVisible = ''
  let streamedReasoning = ''
  let lastEmittedReasoning = ''

  try {
    const raw = await chatStream({
      messages: [{ role: 'system', content: systemContent }, ...requestMessages],
      ...(assistantBehavior.model ? { model: assistantBehavior.model } : {}),
      feature: useThinking ? 'tutor_thinking' : mode === 'tutor' ? 'tutor' : 'ask',
      thinking: useThinking,
      maxTokens: useThinking ? 6144 : 4096,
      temperature: mode === 'tutor' ? 0.4 : 0.3,
      signal: controller.signal,
      onReasoningDelta: (_delta, accumulated) => {
        if (request.discard) return
        streamedReasoning = accumulated
        if (accumulated !== lastEmittedReasoning) {
          lastEmittedReasoning = accumulated
          emitStream(ctx.sender, {
            requestId,
            scopeKey,
            type: 'delta',
            content: lastEmittedVisible,
            reasoning: accumulated
          })
        }
      },
      onDelta: (_delta, accumulated) => {
        if (request.discard) return
        streamedRaw = accumulated
        const visible = stripStreamingProgress(accumulated)
        if (visible !== lastEmittedVisible) {
          lastEmittedVisible = visible
          emitStream(ctx.sender, {
            requestId,
            scopeKey,
            type: 'delta',
            content: visible,
            ...(streamedReasoning ? { reasoning: streamedReasoning } : {})
          })
        }
      }
    })

    if (request.discard) {
      emitStream(ctx.sender, {
        requestId,
        scopeKey,
        type: 'done',
        content: ''
      })
      return {
        reply: '',
        progress: readProgressSummary(scope),
        sourceSummary,
        citations,
        aborted: true
      }
    }

    const { text, progress: progressUpdate } = extractProgress(raw)
    const reasoningText = (streamedReasoning || extractThinkingContent(streamedRaw || raw)).trim()
    if (progressUpdate && scope.type === 'doc') {
      writeProgress(progressUpdate, lastUser.content, text, scope)
    }

    const updatedProgress = readProgressSummary(scope)
    const now = Date.now()
    const replyText = text || '（助手未生成有效正文内容）'
    const fullSourceSummary =
      scope.type === 'doc' && updatedProgress.nextStart
        ? `${sourceSummary} · 起点：${updatedProgress.nextStart}`
        : sourceSummary

    // 持久化本轮真实对话到会话存储
    const persisted = readSessionMessages(scope)
    const lastPersisted = persisted[persisted.length - 1]
    const nextPersisted: AssistantMessage[] = [...persisted]
    if (!lastPersisted || lastPersisted.role !== 'user' || lastPersisted.content !== lastUser.content) {
      nextPersisted.push({
        id: `u_${now}`,
        role: 'user',
        content: lastUser.content,
        createdAt: now
      })
    }
    nextPersisted.push({
      id: `a_${now + 1}`,
      role: 'assistant',
      content: replyText,
      ...(reasoningText ? { reasoning: reasoningText } : {}),
      createdAt: now + 1,
      sourceSummary: fullSourceSummary,
      citations
    })
    writeSessionMessages(scope, nextPersisted)

    emitStream(ctx.sender, {
      requestId,
      scopeKey,
      type: 'done',
      content: replyText,
      ...(reasoningText ? { reasoning: reasoningText } : {})
    })

    return {
      reply: replyText,
      ...(reasoningText ? { reasoning: reasoningText } : {}),
      progress: updatedProgress,
      sourceSummary: fullSourceSummary,
      citations
    }
  } catch (err) {
    if (request.discard || isAbortError(err)) {
      const partialVisible = request.discard ? '' : stripStreamingProgress(streamedRaw).trim()
      const partialReasoning = request.discard ? '' : streamedReasoning.trim()
      if (partialVisible) {
        const now = Date.now()
        const persisted = readSessionMessages(scope)
        persisted.push(
          {
            id: `u_${now}`,
            role: 'user',
            content: lastUser.content,
            createdAt: now
          },
          {
            id: `a_${now + 1}`,
            role: 'assistant',
            content: partialVisible,
            ...(partialReasoning ? { reasoning: partialReasoning } : {}),
            createdAt: now + 1,
            sourceSummary,
            citations,
            aborted: true
          }
        )
        writeSessionMessages(scope, persisted)
      }
      emitStream(ctx.sender, {
        requestId,
        scopeKey,
        type: 'done',
        content: partialVisible,
        ...(partialVisible && partialReasoning ? { reasoning: partialReasoning } : {})
      })
      return {
        reply: partialVisible,
        ...(partialVisible && partialReasoning ? { reasoning: partialReasoning } : {}),
        progress: readProgressSummary(scope),
        sourceSummary,
        citations,
        aborted: true
      }
    }

    const message = err instanceof Error ? err.message : String(err)
    emitStream(ctx.sender, {
      requestId,
      scopeKey,
      type: 'error',
      error: message
    })
    throw err
  } finally {
    if (activeRequests.get(requestId) === request) activeRequests.delete(requestId)
  }
}
