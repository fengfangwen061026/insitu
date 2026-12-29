import { ipcMain } from 'electron'
import type { AssistantChatRequest, AssistantScope, SelectionAskRequest } from '@shared/ipc'
import {
  assistantChat,
  cancelAssistantRequest,
  clearAssistantSession,
  readAssistantSession,
  removeProgressQuestion,
  resetProgressSummary
} from '../services/assistant'
import { askSelection } from '../services/selectionAsk'
import {
  handleIpcWithErrorCode,
  requireArray,
  requireId,
  requireIndex,
  requireRecord,
  requireString
} from './validators'

function validateMessages(messages: unknown): void {
  requireArray(messages, '对话消息', 100).forEach((message) => {
    const item = requireRecord(message, '对话消息')
    if (item.role !== 'user' && item.role !== 'assistant') throw new Error('对话消息角色无效')
    requireString(item.content, '消息内容', 80_000, true)
    if (item.quote !== undefined) requireString(item.quote, '消息引用', 30_000, true)
  })
}

function validateScope(scope: AssistantScope): AssistantScope {
  const value = requireRecord(scope, '助手范围')
  if (value.type === 'all') return { type: 'all' }
  if (value.type === 'doc') return { type: 'doc', docId: requireId(value.docId, '文档 ID') }
  if (value.type === 'folder') return { type: 'folder', folderId: requireId(value.folderId, '文件夹 ID') }
  throw new Error('助手范围类型无效')
}

/** 注册 AI 知识库助手与阅读器划词问 AI IPC handlers */
export function registerAssistantIpc(): void {
  handleIpcWithErrorCode('reader:askSelection', async (_e, req: SelectionAskRequest) => {
    requireRecord(req, '划词提问参数')
    requireRecord(req.context, '划词上下文')
    const { docId, selectedText, fallbackPageText, pageNumber, endPageNumber, paraIdx, visibleParaIndices, sourceSide } = req.context
    requireId(docId, '文档 ID')
    requireString(selectedText, '划词内容', 30_000, true)
    if (fallbackPageText !== undefined) requireString(fallbackPageText, '页面文本', 200_000, true)
    if (pageNumber !== undefined) requireIndex(pageNumber, '起始页码', 1_000_000, 1)
    if (endPageNumber !== undefined) requireIndex(endPageNumber, '结束页码', 1_000_000, pageNumber ?? 1)
    if (paraIdx !== undefined) requireIndex(paraIdx, '段落下标')
    if (visibleParaIndices !== undefined) {
      requireArray(visibleParaIndices, '可见段落列表', 2000).forEach((idx) => requireIndex(idx, '段落下标'))
    }
    if (sourceSide !== undefined && !['en', 'zh', 'mixed'].includes(sourceSide)) throw new Error('划词来源无效')
    validateMessages(req.messages)
    return askSelection(req)
  })

  handleIpcWithErrorCode('assistant:chat', async (event, args: AssistantChatRequest) => {
    requireRecord(args, '助手请求')
    validateMessages(args.messages)
    if (args.requestId !== undefined) requireId(args.requestId, '请求 ID')
    if (args.mode !== undefined && args.mode !== 'qa' && args.mode !== 'tutor') throw new Error('助手模式无效')
    if (args.thinking !== undefined && typeof args.thinking !== 'boolean') throw new Error('深度思考参数无效')
    return assistantChat(args.messages, {
      scope: validateScope(args.scope ?? { type: 'all' }),
      mode: args.mode,
      thinking: args.thinking,
      requestId: args.requestId,
      sender: event.sender
    })
  })

  ipcMain.handle('assistant:cancel', (_e, requestId: string) => cancelAssistantRequest(requireId(requestId, '请求 ID')))

  ipcMain.handle('assistant:session', (_e, scope?: AssistantScope) =>
    readAssistantSession(validateScope(scope ?? { type: 'all' }))
  )

  ipcMain.handle('assistant:clearSession', (_e, scope?: AssistantScope) =>
    clearAssistantSession(validateScope(scope ?? { type: 'all' }))
  )

  ipcMain.handle('assistant:resetProgress', (_e, scope?: AssistantScope) =>
    resetProgressSummary(validateScope(scope ?? { type: 'all' }))
  )

  ipcMain.handle(
    'assistant:removeQuestion',
    (_e, args: { scope: AssistantScope; question: string }) => {
      requireRecord(args, '问题参数')
      const scope = validateScope(args.scope)
      requireString(args.question, '问题', 2000)
      return removeProgressQuestion(scope, args.question)
    }
  )
}
