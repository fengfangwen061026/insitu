import type { SelectionAskContextInput, SelectionAskMessage } from '@shared/ipc'

export interface SelectionAskHistoryItem {
  role: 'user' | 'assistant'
  content: string
  quote?: string
  error?: boolean
}

/**
 * 将可能含 Vue 响应式 Proxy（含嵌套 visibleParaIndices Proxy 数组）的上下文对象
 * 规整为纯原生 JS 对象，避免 Electron IPC structuredClone 抛出 DataCloneError。
 */
export function toPlainSelectionContext(
  raw: Omit<SelectionAskContextInput, 'docId'>,
  docId: string,
  selectedTextOverride?: string
): SelectionAskContextInput {
  const context: SelectionAskContextInput = {
    docId: String(docId),
    selectedText: String(selectedTextOverride || raw.selectedText || '')
  }

  if (raw.sourceSide === 'en' || raw.sourceSide === 'zh' || raw.sourceSide === 'mixed') {
    context.sourceSide = raw.sourceSide
  }
  if (typeof raw.pageNumber === 'number' && Number.isFinite(raw.pageNumber)) {
    context.pageNumber = raw.pageNumber
  }
  if (typeof raw.endPageNumber === 'number' && Number.isFinite(raw.endPageNumber)) {
    context.endPageNumber = raw.endPageNumber
  }
  if (typeof raw.paraIdx === 'number' && Number.isFinite(raw.paraIdx)) {
    context.paraIdx = raw.paraIdx
  }
  if (Array.isArray(raw.visibleParaIndices)) {
    context.visibleParaIndices = Array.from(raw.visibleParaIndices, (n) => Number(n)).filter((n) =>
      Number.isInteger(n)
    )
  }
  if (typeof raw.fallbackPageText === 'string' && raw.fallbackPageText.length > 0) {
    context.fallbackPageText = raw.fallbackPageText
  }

  return context
}

/**
 * 合并同一划词会话中的新选区上下文：
 * 当会话已有对话且新选区仍落在当前页（PDF 同页码，或流式文档在当前已锁定段落窗口内）时，
 * 保持页级背景锚点不变，避免轻微滚屏或同页换词改写 system 整页上下文导致上游前缀缓存失效。
 */
export function mergeSelectionSessionContext(
  current: Omit<SelectionAskContextInput, 'docId'>,
  incoming: Omit<SelectionAskContextInput, 'docId'>,
  hasActiveConversation: boolean
): Omit<SelectionAskContextInput, 'docId'> {
  const nextBase: Omit<SelectionAskContextInput, 'docId'> = {
    ...incoming,
    ...(Array.isArray(incoming.visibleParaIndices)
      ? { visibleParaIndices: Array.from(incoming.visibleParaIndices) }
      : {})
  }
  if (!hasActiveConversation) return nextBase

  const samePdfPage =
    typeof current.pageNumber === 'number' &&
    typeof incoming.pageNumber === 'number' &&
    current.pageNumber === incoming.pageNumber &&
    (current.endPageNumber ?? current.pageNumber) === (incoming.endPageNumber ?? incoming.pageNumber)

  if (samePdfPage) {
    return {
      ...current,
      selectedText: incoming.selectedText,
      sourceSide: incoming.sourceSide ?? current.sourceSide,
      ...(incoming.paraIdx !== undefined ? { paraIdx: incoming.paraIdx } : {})
    }
  }

  const currentVisible = Array.isArray(current.visibleParaIndices) ? current.visibleParaIndices : []
  const sameFlowWindow =
    current.pageNumber === undefined &&
    incoming.pageNumber === undefined &&
    typeof incoming.paraIdx === 'number' &&
    currentVisible.length > 0 &&
    incoming.paraIdx >= Math.min(...currentVisible) &&
    incoming.paraIdx <= Math.max(...currentVisible)

  if (sameFlowWindow) {
    return {
      ...current,
      visibleParaIndices: Array.from(currentVisible),
      paraIdx: incoming.paraIdx,
      selectedText: incoming.selectedText,
      sourceSide: incoming.sourceSide ?? current.sourceSide
    }
  }

  return nextBase
}

/**
 * 构造发往主进程 IPC 的划词问答纯对象历史列表：
 * 1. 跳过报错气泡及其紧前那条触发失败的 user 提问，避免出现连续 role: 'user' 轮次；
 * 2. 仅输出纯 { role, content, quote? } 对象，剥离 Vue Proxy 与 UI 展示字段。
 */
export function buildSelectionApiHistory(
  messages: readonly SelectionAskHistoryItem[]
): SelectionAskMessage[] {
  const history: SelectionAskMessage[] = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (!m || m.error) continue
    if (m.role === 'user' && messages[i + 1]?.error) continue

    const content = String(m.content ?? '')
    const quote =
      m.role === 'user' && typeof m.quote === 'string' && m.quote.length > 0 ? m.quote : ''
    if (!content.trim() && !quote.trim()) continue

    const item: SelectionAskMessage = {
      role: m.role,
      content
    }
    if (quote) {
      item.quote = quote
    }
    history.push(item)
  }
  return history
}
