import { ipcRenderer, webUtils } from 'electron'
import type { DocsMoveBatchInput, DocsMoveBatchResult, ImportProgressEvent, RotatePdfPageInput } from '@shared/ipc'
import type { DocData, DocMeta, Folder, ParaPair } from '@shared/types'

/** 文档、导入进度与文件夹 preload 通道 */
export const docsApi = {
  pickFiles: (): Promise<string[]> => ipcRenderer.invoke('dialog:pickFiles'),
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),

  docsList: (): Promise<DocMeta[]> => ipcRenderer.invoke('docs:list'),
  docGet: (id: string): Promise<DocData | null> => ipcRenderer.invoke('docs:get', id),
  docsImport: (args: { paths: string[]; folderId?: string }): Promise<DocMeta[]> =>
    ipcRenderer.invoke('docs:import', args),
  docPdfData: (id: string): Promise<Uint8Array | null> => ipcRenderer.invoke('docs:pdfData', id),
  docsContinue: (id: string): Promise<DocData | null> => ipcRenderer.invoke('docs:continue', id),
  docsPause: (id: string): Promise<boolean> => ipcRenderer.invoke('docs:pause', id),
  docsEstimateCost: (args: {
    id: string
    range?: { startPage?: number; endPage?: number; paraStart?: number; paraEnd?: number }
  }): Promise<unknown> => ipcRenderer.invoke('docs:estimateCost', args),
  docsTranslateRange: (args: {
    id: string
    range?: { startPage?: number; endPage?: number; paraStart?: number; paraEnd?: number }
  }): Promise<DocData | null> => ipcRenderer.invoke('docs:translateRange', args),
  docsUpdateGlossary: (args: {
    id: string
    keyTerms: { en: string; zh: string; note?: string }[]
    retranslateAffected?: boolean
  }): Promise<DocData | null> => ipcRenderer.invoke('docs:updateGlossary', args),
  docsImportUrl: (args: { url: string; folderId?: string }): Promise<DocMeta> =>
    ipcRenderer.invoke('docs:importUrl', args),
  docsRebuildLayout: (id: string): Promise<DocData | null> => ipcRenderer.invoke('docs:rebuildLayout', id),
  docsRotatePdfPage: (args: RotatePdfPageInput): Promise<DocData | null> =>
    ipcRenderer.invoke('docs:rotatePdfPage', args),
  docsRetranslatePara: (args: { id: string; paraIdx: number }): Promise<ParaPair> =>
    ipcRenderer.invoke('docs:retranslatePara', args),
  docsSaveReadingProgress: (args: {
    id: string
    pct: number
    lastParaIdx: number
    lastParaId: string
    offsetRatio: number
    readMask: number[]
    lastPdfPage?: number
  }): Promise<void> => ipcRenderer.invoke('docs:saveReadingProgress', args),
  docsDelete: (id: string): Promise<void> => ipcRenderer.invoke('docs:delete', id),
  docsMove: (args: { id: string; folderId: string }): Promise<void> =>
    ipcRenderer.invoke('docs:move', args),
  docsMoveBatch: (args: DocsMoveBatchInput): Promise<DocsMoveBatchResult> =>
    ipcRenderer.invoke('docs:moveBatch', args),

  foldersList: (): Promise<Folder[]> => ipcRenderer.invoke('folders:list'),
  foldersCreate: (input: string | { name: string; parentId?: string | null }): Promise<Folder> =>
    ipcRenderer.invoke('folders:create', input),
  foldersRename: (args: { id: string; name: string }): Promise<Folder[]> =>
    ipcRenderer.invoke('folders:rename', args),
  foldersRemove: (args: { id: string; moveDocsToRoot?: boolean }): Promise<Folder[]> =>
    ipcRenderer.invoke('folders:remove', args),

  onImportProgress: (cb: (e: ImportProgressEvent) => void): (() => void) => {
    const handler = (_event: unknown, payload: ImportProgressEvent): void => cb(payload)
    ipcRenderer.on('import:progress', handler)
    return () => ipcRenderer.off('import:progress', handler)
  }
}
