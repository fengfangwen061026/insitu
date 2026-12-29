import { ipcRenderer } from 'electron'
import type {
  AnnotationExportFileInput,
  AnnotationExportFileResult,
  AnnotationUpdatePatch,
  AnnotationUpsertInput,
  ReaderAnnotation
} from '@shared/annotations'

/** 精读高亮与笔记 preload 通道 */
export const annotationsApi = {
  annotationsList: (docId: string): Promise<ReaderAnnotation[]> =>
    ipcRenderer.invoke('annotations:list', docId),
  annotationsListAll: (): Promise<ReaderAnnotation[]> =>
    ipcRenderer.invoke('annotations:listAll'),
  annotationsUpsert: (input: AnnotationUpsertInput): Promise<ReaderAnnotation[]> =>
    ipcRenderer.invoke('annotations:upsert', input),
  annotationsUpdate: (args: {
    docId: string
    id: string
    patch: AnnotationUpdatePatch
  }): Promise<ReaderAnnotation[]> => ipcRenderer.invoke('annotations:update', args),
  annotationsDelete: (args: { docId: string; id: string }): Promise<ReaderAnnotation[]> =>
    ipcRenderer.invoke('annotations:delete', args),
  annotationsMigrate: (args: { docId: string; items: unknown[] }): Promise<ReaderAnnotation[]> =>
    ipcRenderer.invoke('annotations:migrate', args),
  annotationsExportFile: (input: AnnotationExportFileInput): Promise<AnnotationExportFileResult> =>
    ipcRenderer.invoke('annotations:exportFile', input)
}
