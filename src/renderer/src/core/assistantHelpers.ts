import type { AssistantMessage, AssistantScope } from '@shared/ipc'

/**
 * 将可能被 Vue reactive() 包装为 Proxy 的作用域对象规整为纯原生 JS 对象，
 * 避免 Electron IPC structuredClone 抛出 DataCloneError。
 */
export function toPlainAssistantScope(scope: AssistantScope): AssistantScope {
  if (scope.type === 'doc') {
    return { type: 'doc', docId: String(scope.docId) }
  }
  if (scope.type === 'folder') {
    return { type: 'folder', folderId: String(scope.folderId) }
  }
  return { type: 'all' }
}

/**
 * 清除会话末尾堆积的错误气泡及其紧前那条触发失败的 user 提问，
 * 避免发送新问题后残留无效的旧错误重试入口或孤立未回复提问。
 */
export function pruneTrailingAssistantErrors(messages: AssistantMessage[]): void {
  while (messages.length > 0 && messages[messages.length - 1]?.isError) {
    messages.pop()
    if (messages.length > 0 && messages[messages.length - 1]?.role === 'user') {
      messages.pop()
    }
  }
}

/**
 * 构造发往主进程 IPC 的纯对象对话历史：
 * 1. 过滤错误气泡及其紧前触发失败的 user 提问，避免污染后续上下文；
 * 2. 仅输出纯 { role, content } 对象，剥离 Vue Proxy 与 UI 展示字段。
 */
export function buildAssistantApiMessages(
  messages: readonly AssistantMessage[]
): AssistantMessage[] {
  const apiMessages: AssistantMessage[] = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (!m || m.isError) continue
    const content = String(m.content ?? '')
    if (!content.trim()) continue
    if (m.role === 'user' && messages[i + 1]?.isError) continue
    apiMessages.push({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content
    })
  }
  return apiMessages
}
