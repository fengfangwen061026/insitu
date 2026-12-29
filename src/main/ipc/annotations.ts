import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  formatAnnotationsMarkdown,
  isAnnotationColor,
  normalizeAnchor,
  type AnnotationExportFileInput,
  type AnnotationExportFileResult,
  type AnnotationUpdatePatch,
  type AnnotationUpsertInput
} from '@shared/annotations'
import { sanitizeExportFilename } from '@shared/platform'
import * as annotationStore from '../storage/annotationStore'
import * as docstore from '../storage/docstore'
import { requireArray, requireId, requireIndex, requireRecord, requireString } from './validators'

function validatePatchFields(raw: Record<string, unknown>): AnnotationUpdatePatch {
  const patch: AnnotationUpdatePatch = {}
  if (raw.color !== undefined) {
    if (!isAnnotationColor(raw.color)) throw new Error('标注颜色无效')
    patch.color = raw.color
  }
  if (raw.quote !== undefined) patch.quote = requireString(raw.quote, '摘录文本', 8000, true)
  if (raw.pairedQuote !== undefined) patch.pairedQuote = requireString(raw.pairedQuote, '对照译文', 4000, true)
  if (raw.note !== undefined) patch.note = requireString(raw.note, '笔记正文', 20000, true)
  if (raw.paraIdx !== undefined) patch.paraIdx = requireIndex(raw.paraIdx, '段落下标', 1_000_000, -1)
  if (raw.pageNumber !== undefined) patch.pageNumber = requireIndex(raw.pageNumber, '页码', 1_000_000, 1)
  if (raw.side !== undefined) {
    if (raw.side !== 'en' && raw.side !== 'zh') throw new Error('标注栏位无效')
    patch.side = raw.side
  }
  if (raw.tags !== undefined) {
    patch.tags = requireArray(raw.tags, '标签列表', 24).map((tag) => requireString(tag, '标签', 32))
  }
  if (raw.resolved !== undefined) {
    if (typeof raw.resolved !== 'boolean') throw new Error('解决状态必须是布尔值')
    patch.resolved = raw.resolved
  }
  if (raw.anchor !== undefined) patch.anchor = normalizeAnchor(raw.anchor)
  return patch
}

/** 注册精读高亮与笔记 IPC handlers */
export function registerAnnotationsIpc(): void {
  ipcMain.handle('annotations:list', (_e, docId: string) =>
    annotationStore.listAnnotations(requireId(docId, '文档 ID'))
  )

  ipcMain.handle('annotations:listAll', () => annotationStore.listAllAnnotations())

  ipcMain.handle('annotations:upsert', (_e, input: AnnotationUpsertInput) => {
    const raw = requireRecord(input, '笔记参数')
    const docId = requireId(raw.docId, '文档 ID')
    if (raw.id !== undefined) requireId(raw.id, '笔记 ID')
    if (!isAnnotationColor(raw.color)) throw new Error('标注颜色无效')
    if (raw.side !== 'en' && raw.side !== 'zh') throw new Error('标注栏位无效')
    const kind = raw.kind === 'doc-note' ? 'doc-note' : 'highlight'
    const source =
      raw.source === 'selection-ask' || raw.source === 'assistant' ? raw.source : 'manual'
    const quote = requireString(raw.quote, '摘录文本', 8000, true)
    const note = requireString(raw.note, '笔记正文', 20000, true)
    const paraIdx = requireIndex(raw.paraIdx, '段落下标', 1_000_000, -1)
    const pageNumber =
      raw.pageNumber !== undefined ? requireIndex(raw.pageNumber, '页码', 1_000_000, 1) : undefined
    const pairedQuote =
      raw.pairedQuote !== undefined ? requireString(raw.pairedQuote, '对照译文', 4000, true) : undefined
    const tags =
      raw.tags !== undefined
        ? requireArray(raw.tags, '标签列表', 24).map((tag) => requireString(tag, '标签', 32))
        : undefined
    const resolved = raw.resolved === true ? true : undefined
    const anchor = raw.anchor !== undefined ? normalizeAnchor(raw.anchor) : undefined
    return annotationStore.upsertAnnotation({
      ...(typeof raw.id === 'string' ? { id: raw.id } : {}),
      docId,
      kind,
      source,
      color: raw.color,
      quote,
      ...(pairedQuote ? { pairedQuote } : {}),
      note,
      paraIdx,
      ...(pageNumber !== undefined ? { pageNumber } : {}),
      side: raw.side,
      ...(tags ? { tags } : {}),
      ...(resolved !== undefined ? { resolved } : {}),
      ...(anchor ? { anchor } : {}),
      ...(typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? { createdAt: raw.createdAt } : {}),
      ...(typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? { updatedAt: raw.updatedAt } : {})
    })
  })

  ipcMain.handle('annotations:update', (_e, args: { docId: string; id: string; patch: AnnotationUpdatePatch }) => {
    const raw = requireRecord(args, '更新笔记参数')
    const docId = requireId(raw.docId, '文档 ID')
    const id = requireId(raw.id, '笔记 ID')
    const patch = validatePatchFields(requireRecord(raw.patch, '笔记更新字段'))
    return annotationStore.updateAnnotation(docId, id, patch)
  })

  ipcMain.handle('annotations:delete', (_e, args: { docId: string; id: string }) => {
    const raw = requireRecord(args, '删除笔记参数')
    return annotationStore.deleteAnnotation(requireId(raw.docId, '文档 ID'), requireId(raw.id, '笔记 ID'))
  })

  ipcMain.handle('annotations:migrate', (_e, args: { docId: string; items: unknown[] }) => {
    const raw = requireRecord(args, '迁移笔记参数')
    const docId = requireId(raw.docId, '文档 ID')
    const items = requireArray(raw.items, '旧版笔记列表', 2000)
    return annotationStore.migrateAnnotations(docId, items)
  })

  ipcMain.handle(
    'annotations:exportFile',
    async (_e, input: AnnotationExportFileInput): Promise<AnnotationExportFileResult> => {
      const raw = requireRecord(input, '导出笔记参数')
      const docId = requireId(raw.docId, '文档 ID')
      const template = raw.template === 'obsidian' ? 'obsidian' : 'standard'
      const doc = docstore.getDoc(docId)
      if (!doc) throw new Error('找不到要导出的文档')
      const annotations = annotationStore.listAnnotations(docId)
      const fallbackName = `${doc.profile?.title || doc.title || doc.name || '精读笔记'}·精读笔记`
      const baseName = sanitizeExportFilename(
        typeof raw.suggestedName === 'string' && raw.suggestedName.trim() ? raw.suggestedName : fallbackName,
        '精读笔记'
      )
      const defaultDir = (() => {
        try {
          return app.getPath('downloads')
        } catch {
          return app.getPath('documents')
        }
      })()
      const options: Electron.SaveDialogOptions = {
        title: template === 'obsidian' ? '导出精读笔记（Obsidian Markdown）' : '导出精读笔记（Markdown）',
        defaultPath: join(defaultDir, `${baseName}.md`),
        filters: [{ name: 'Markdown 文档', extensions: ['md'] }]
      }
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) {
        return { canceled: true }
      }
      const markdown = formatAnnotationsMarkdown(doc, annotations, { template, includeTerms: true })
      writeFileSync(result.filePath, markdown, 'utf-8')
      return {
        canceled: false,
        filePath: result.filePath,
        fileName: basename(result.filePath)
      }
    }
  )
}
