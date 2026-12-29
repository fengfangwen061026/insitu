import { ipcRenderer } from 'electron'
import type {
  AssistantChatRequest,
  AssistantChatResponse,
  AssistantScope,
  AssistantSessionState,
  AssistantStreamEvent,
  LookupContext,
  LookupResult,
  ProgressSummary,
  SelectionAskRequest,
  SelectionAskResponse
} from '@shared/ipc'

/** 查词、划词问 AI 与知识库伴读助手 preload 通道 */
export const assistantApi = {
  lookupWord: (args: { word: string; context: LookupContext }): Promise<LookupResult> =>
    ipcRenderer.invoke('lookup:word', args),
  askSelection: (req: SelectionAskRequest): Promise<SelectionAskResponse> =>
    ipcRenderer.invoke('reader:askSelection', req),
  assistantChat: (args: AssistantChatRequest): Promise<AssistantChatResponse> =>
    ipcRenderer.invoke('assistant:chat', args),
  assistantCancel: (requestId: string): Promise<boolean> =>
    ipcRenderer.invoke('assistant:cancel', requestId),
  assistantSession: (scope?: AssistantScope): Promise<AssistantSessionState> =>
    ipcRenderer.invoke('assistant:session', scope),
  assistantClearSession: (scope?: AssistantScope): Promise<AssistantSessionState> =>
    ipcRenderer.invoke('assistant:clearSession', scope),
  assistantResetProgress: (scope?: AssistantScope): Promise<ProgressSummary> =>
    ipcRenderer.invoke('assistant:resetProgress', scope),
  assistantRemoveQuestion: (args: {
    scope: AssistantScope
    question: string
  }): Promise<ProgressSummary> => ipcRenderer.invoke('assistant:removeQuestion', args),
  onAssistantStream: (cb: (e: AssistantStreamEvent) => void): (() => void) => {
    const handler = (_event: unknown, payload: AssistantStreamEvent): void => cb(payload)
    ipcRenderer.on('assistant:stream', handler)
    return () => ipcRenderer.off('assistant:stream', handler)
  }
}
