import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type {
  LookupContext,
  WordExportFileInput,
  WordExportFileResult,
  WordUpdateInput,
  WordbookCreateInput,
  WordbookUpdateInput
} from '@shared/ipc'
import { sanitizeExportFilename } from '@shared/platform'
import type { WordItem } from '@shared/types'
import { lookupWord } from '../services/lookup'
import * as docstore from '../storage/docstore'
import {
  handleIpcWithErrorCode,
  requireArray,
  requireId,
  requireIndex,
  requireRecord,
  requireString
} from './validators'

function validateWordFields(input: Partial<WordItem>): void {
  for (const [key, label, max] of [
    ['phon', '音标', 256], ['pos', '词性', 128], ['def', '释义', 20_000],
    ['src', '来源', 4096], ['eg', '例句', 20_000], ['time', '时间', 128]
  ] as const) {
    if (input[key] !== undefined) requireString(input[key], label, max, true)
  }
  if (input.docId !== undefined) requireId(input.docId, '文档 ID')
  if (input.folderId !== undefined && input.folderId !== '') requireId(input.folderId, '文件夹 ID')
  if (input.bookIds !== undefined) {
    requireArray(input.bookIds, '单词本 ID 列表', 100).forEach((id) => requireId(id, '单词本 ID'))
  }
  if (input.known !== undefined && typeof input.known !== 'boolean') throw new Error('掌握状态必须是布尔值')
  if (input.reviewCount !== undefined) requireIndex(input.reviewCount, '复习次数')
  if (input.lastReviewedAt !== undefined) requireIndex(input.lastReviewedAt, '复习时间', Number.MAX_SAFE_INTEGER)
  if (input.createdAt !== undefined) requireIndex(input.createdAt, '收录时间', Number.MAX_SAFE_INTEGER)
  if (input.fsrsStability !== undefined && (typeof input.fsrsStability !== 'number' || !Number.isFinite(input.fsrsStability) || input.fsrsStability <= 0)) {
    throw new Error('复习记忆参数无效')
  }
  if (input.fsrsDifficulty !== undefined && (typeof input.fsrsDifficulty !== 'number' || !Number.isFinite(input.fsrsDifficulty) || input.fsrsDifficulty < 1 || input.fsrsDifficulty > 10)) {
    throw new Error('复习记忆参数无效')
  }
  if (input.fsrsState !== undefined && !['new', 'learning', 'review', 'relearning'].includes(input.fsrsState)) {
    throw new Error('复习状态参数无效')
  }
  if (input.fsrsLapses !== undefined) requireIndex(input.fsrsLapses, '遗忘次数')
  if (input.nextReviewAt !== undefined) requireIndex(input.nextReviewAt, '下次复习时间', Number.MAX_SAFE_INTEGER)
}

/** 注册语境查词、单词与单词本 IPC handlers */
export function registerWordsIpc(): void {
  handleIpcWithErrorCode('lookup:word', async (_e, args: { word: string; context: LookupContext }) => {
    requireRecord(args, '查词参数')
    requireString(args.word, '查询单词', 256)
    requireRecord(args.context, '查词上下文')
    requireString(args.context.docTitle, '文档标题', 4096, true)
    requireString(args.context.domain, '文档领域', 1000, true)
    requireString(args.context.sentence, '上下文原句', 30_000, true)
    requireArray(args.context.terms, '术语表', 1000).forEach((term) => requireString(term, '术语', 1000, true))
    return lookupWord(args.word, args.context)
  })

  ipcMain.handle('words:list', () => docstore.listWords())

  ipcMain.handle('words:add', (_e, word: WordItem) => {
    requireRecord(word, '单词')
    requireId(word.id, '单词 ID')
    requireString(word.word, '单词', 256)
    validateWordFields(word)
    return docstore.addWord(word)
  })

  ipcMain.handle('words:update', (_e, patch: WordUpdateInput) => {
    requireRecord(patch, '单词更新参数')
    requireId(patch.id, '单词 ID')
    if (patch.word !== undefined) requireString(patch.word, '单词', 256)
    validateWordFields(patch)
    return docstore.updateWord(patch)
  })

  ipcMain.handle('words:remove', (_e, id: string) => docstore.removeWord(requireId(id, '单词 ID')))

  ipcMain.handle('words:exportFile', async (_e, input: WordExportFileInput): Promise<WordExportFileResult> => {
    requireRecord(input, '导出参数')
    if (input.wordbookId != null) requireId(input.wordbookId, '单词本 ID')
    if (input.suggestedName !== undefined) requireString(input.suggestedName, '导出文件名', 200, true)
    const { format } = input
    if (format !== 'md' && format !== 'csv') throw new Error('导出格式无效')
    const baseName = sanitizeExportFilename(input.suggestedName || '全部单词', '全部单词')
    const defaultDir = (() => {
      try {
        return app.getPath('downloads')
      } catch {
        return app.getPath('documents')
      }
    })()
    const options: Electron.SaveDialogOptions = {
      title: format === 'csv' ? '导出单词本（CSV）' : '导出单词本（Markdown）',
      defaultPath: join(defaultDir, `${baseName}.${format}`),
      filters:
        format === 'csv'
          ? [{ name: 'CSV 表格', extensions: ['csv'] }]
          : [{ name: 'Markdown 文档', extensions: ['md'] }]
    }
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const result = win
      ? await dialog.showSaveDialog(win, options)
      : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) {
      return { canceled: true }
    }
    const content = docstore.exportWords({ format, wordbookId: input.wordbookId })
    writeFileSync(result.filePath, content, 'utf-8')
    return {
      canceled: false,
      filePath: result.filePath,
      fileName: basename(result.filePath)
    }
  })

  ipcMain.handle('wordbooks:list', () => docstore.listWordbooks())

  ipcMain.handle('wordbooks:create', (_e, input: WordbookCreateInput) => {
    requireRecord(input, '单词本参数')
    requireString(input.name, '单词本名称', 60)
    requireArray(input.folderIds, '文件夹 ID 列表', 100).forEach((id) => requireId(id, '文件夹 ID'))
    return docstore.createWordbook(input)
  })

  ipcMain.handle('wordbooks:update', (_e, input: WordbookUpdateInput) => {
    requireRecord(input, '单词本更新参数')
    requireId(input.id, '单词本 ID')
    if (input.name !== undefined) requireString(input.name, '单词本名称', 60)
    if (input.folderIds !== undefined) requireArray(input.folderIds, '文件夹 ID 列表', 100).forEach((id) => requireId(id, '文件夹 ID'))
    return docstore.updateWordbook(input)
  })

  ipcMain.handle('wordbooks:remove', (_e, id: string) => docstore.removeWordbook(requireId(id, '单词本 ID')))
}
