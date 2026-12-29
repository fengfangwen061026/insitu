import { ipcRenderer } from 'electron'
import type {
  WordExportFileInput,
  WordExportFileResult,
  WordUpdateInput,
  WordbookCreateInput,
  WordbookUpdateInput
} from '@shared/ipc'
import type { WordItem, Wordbook } from '@shared/types'

/** 单词与单词本 preload 通道 */
export const wordsApi = {
  wordsList: (): Promise<WordItem[]> => ipcRenderer.invoke('words:list'),
  wordsAdd: (word: WordItem): Promise<WordItem[]> => ipcRenderer.invoke('words:add', word),
  wordsUpdate: (patch: WordUpdateInput): Promise<WordItem[]> =>
    ipcRenderer.invoke('words:update', patch),
  wordsRemove: (id: string): Promise<WordItem[]> => ipcRenderer.invoke('words:remove', id),
  wordsExportFile: (input: WordExportFileInput): Promise<WordExportFileResult> =>
    ipcRenderer.invoke('words:exportFile', input),
  wordbooksList: (): Promise<Wordbook[]> => ipcRenderer.invoke('wordbooks:list'),
  wordbooksCreate: (input: WordbookCreateInput): Promise<Wordbook> =>
    ipcRenderer.invoke('wordbooks:create', input),
  wordbooksUpdate: (input: WordbookUpdateInput): Promise<Wordbook[]> =>
    ipcRenderer.invoke('wordbooks:update', input),
  wordbooksRemove: (id: string): Promise<Wordbook[]> => ipcRenderer.invoke('wordbooks:remove', id)
}
