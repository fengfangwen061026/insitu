import { BrowserWindow, dialog, ipcMain } from 'electron'
import { readFileSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import { IMPORT_DIALOG_FILTERS, resolveDocPdfPath } from '@shared/formats'
import type { DocsMoveBatchInput, RotatePdfPageInput } from '@shared/ipc'
import type { DocMeta } from '@shared/types'
import { cleanupDocAssistantData } from '../services/assistant'
import { deleteDocAnnotations } from '../storage/annotationStore'
import {
  continueTranslation,
  estimateDocumentTranslation,
  importFile,
  pauseTranslation,
  rebuildPdfLayout,
  retranslatePara,
  rotatePdfPage,
  translateDocumentRange,
  updateDocGlossaryAndRetranslate
} from '../services/importer'
import { importUrl } from '../services/urlImporter'
import * as docstore from '../storage/docstore'
import { requireArray, requireId, requireIndex, requirePdfRotation, requireRecord, requireString } from './validators'

function validateTranslationRange(value: unknown): { startPage?: number; endPage?: number; paraStart?: number; paraEnd?: number } | undefined {
  if (value === undefined) return undefined
  const range = requireRecord(value, '翻译范围')
  const result: { startPage?: number; endPage?: number; paraStart?: number; paraEnd?: number } = {}
  if (range.startPage !== undefined) result.startPage = requireIndex(range.startPage, '起始页码', 1_000_000, 1)
  if (range.endPage !== undefined) result.endPage = requireIndex(range.endPage, '结束页码', 1_000_000, result.startPage ?? 1)
  if (range.paraStart !== undefined) result.paraStart = requireIndex(range.paraStart, '起始段落', 1_000_000)
  if (range.paraEnd !== undefined) result.paraEnd = requireIndex(range.paraEnd, '结束段落', 1_000_000, result.paraStart ?? 0)
  return result
}

/** 注册文档导入、翻译、进度与文件选择 IPC handlers */
export function registerDocsIpc(): void {
  ipcMain.handle('dialog:pickFiles', async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const options = {
      title: '选择要导入的文档（支持自动转换常见格式）',
      properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[],
      filters: IMPORT_DIALOG_FILTERS
    }
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? [] : result.filePaths
  })

  ipcMain.handle('docs:list', () => docstore.listDocs())
  ipcMain.handle('docs:get', (_e, id: string) => docstore.getDoc(requireId(id, '文档 ID')))

  ipcMain.handle('docs:import', async (_e, args: { paths: string[]; folderId?: string }) => {
    requireRecord(args, '导入参数')
    const paths = requireArray(args.paths, '文件路径', 200).map((value) => {
      const path = requireString(value, '文件路径', 4096)
      // 选择文件与拖放接口都提供绝对路径；路径规则与内部 ID 不同。
      if (!isAbsolute(path) || path.includes('\0') || path.split(/[\\/]/).includes('..')) {
        throw new Error('导入文件路径无效')
      }
      return path
    })
    if (!paths.length) throw new Error('请至少选择一个文件')
    if (args.folderId !== undefined) requireId(args.folderId, '文件夹 ID')
    const folderId = docstore.resolveFolderId(args.folderId)
    const metas: DocMeta[] = []
    const failures: string[] = []
    for (const path of paths) {
      try {
        metas.push(await importFile(path, folderId, { background: true }))
      } catch (err) {
        console.error('[import] 失败:', path, err)
        failures.push(`${basename(path)}：${err instanceof Error ? err.message : String(err)}`)
      }
    }
    if (failures.length > 0) {
      const prefix = metas.length > 0 ? '部分文件导入失败：' : '导入失败：'
      throw new Error(prefix + failures.join('；'))
    }
    const latestMetas = docstore.listDocs()
    return metas.map((meta) => latestMetas.find((latest) => latest.id === meta.id) ?? meta)
  })

  /** 读取文档对应的原始或自动转换后的 PDF 字节（原位渲染用）；文件不可读时返回 null */
  ipcMain.handle('docs:pdfData', (_e, id: string) => {
    const doc = docstore.getDoc(requireId(id, '文档 ID'))
    const pdfPath = doc ? resolveDocPdfPath(doc) : null
    if (!pdfPath) return null
    try {
      const buf = readFileSync(pdfPath)
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    } catch {
      return null
    }
  })

  ipcMain.handle('docs:pause', (_e, id: string) => {
    return pauseTranslation(requireId(id, '文档 ID'))
  })

  ipcMain.handle('docs:estimateCost', (_e, args: { id: string; range?: unknown }) => {
    requireRecord(args, '成本估算参数')
    requireId(args.id, '文档 ID')
    return estimateDocumentTranslation(args.id, validateTranslationRange(args.range))
  })

  ipcMain.handle('docs:translateRange', async (_e, args: { id: string; range?: unknown }) => {
    requireRecord(args, '范围翻译参数')
    requireId(args.id, '文档 ID')
    return translateDocumentRange(args.id, validateTranslationRange(args.range))
  })

  ipcMain.handle('docs:updateGlossary', async (_e, args: { id: string; keyTerms: unknown; retranslateAffected?: boolean }) => {
    requireRecord(args, '术语表参数')
    requireId(args.id, '文档 ID')
    const terms = requireArray(args.keyTerms, '术语表', 500).map((item) => {
      const term = requireRecord(item, '术语条目')
      return {
        en: requireString(term.en, '英文术语', 500),
        zh: requireString(term.zh, '中文术语', 500),
        note: term.note === undefined ? '' : requireString(term.note, '术语备注', 1000, true)
      }
    })
    if (args.retranslateAffected !== undefined && typeof args.retranslateAffected !== 'boolean') throw new Error('局部重译选项无效')
    return updateDocGlossaryAndRetranslate(args.id, terms, args.retranslateAffected === true)
  })

  ipcMain.handle('docs:importUrl', async (_e, args: { url: string; folderId?: string }) => {
    requireRecord(args, 'URL 导入参数')
    const url = requireString(args.url, 'URL', 4096)
    if (args.folderId !== undefined) requireId(args.folderId, '文件夹 ID')
    return importUrl(url, { folderId: docstore.resolveFolderId(args.folderId), background: true })
  })

  ipcMain.handle('docs:continue', async (_e, id: string) => {
    id = requireId(id, '文档 ID')
    await continueTranslation(id)
    return docstore.getDoc(id)
  })

  ipcMain.handle('docs:rebuildLayout', (_e, id: string) => rebuildPdfLayout(requireId(id, '文档 ID')))

  ipcMain.handle('docs:rotatePdfPage', (_e, args: RotatePdfPageInput) => {
    requireRecord(args, '页面旋转参数')
    const docId = requireId(args.docId, '文档 ID')
    const page = requireIndex(args.page, 'PDF 页码', 1_000_000, 1)
    const rotation = requirePdfRotation(args.rotation, '旋转角度')
    return rotatePdfPage(docId, page, rotation)
  })

  ipcMain.handle('docs:retranslatePara', async (_e, args: { id: string; paraIdx: number }) => {
    requireRecord(args, '段落参数')
    requireId(args.id, '文档 ID')
    requireIndex(args.paraIdx, '段落下标')
    return retranslatePara(args.id, args.paraIdx)
  })

  ipcMain.handle('docs:saveReadingProgress', (_e, args: {
    id: string
    pct: number
    lastParaIdx: number
    lastParaId: string
    offsetRatio: number
    readMask: number[]
    lastPdfPage?: number
  }) => {
    requireRecord(args, '阅读进度')
    requireId(args.id, '文档 ID')
    if (!Number.isFinite(args.pct) || args.pct < 0 || args.pct > 100) throw new Error('阅读进度必须在 0 到 100 之间')
    requireIndex(args.lastParaIdx, '段落下标')
    if (args.lastParaId !== '') requireId(args.lastParaId, '段落 ID')
    if (!Number.isFinite(args.offsetRatio) || args.offsetRatio < 0 || args.offsetRatio > 1) throw new Error('段落偏移比例无效')
    requireArray(args.readMask, '阅读标记', 100_000).forEach((v) => requireIndex(v, '阅读标记'))
    if (args.lastPdfPage !== undefined) requireIndex(args.lastPdfPage, 'PDF 页码', 1_000_000, 1)
    docstore.saveReadingProgress(args.id, args)
  })

  ipcMain.handle('docs:delete', (_e, id: string) => {
    id = requireId(id, '文档 ID')
    docstore.deleteDoc(id)
    cleanupDocAssistantData(id)
    deleteDocAnnotations(id)
  })

  ipcMain.handle('docs:move', (_e, args: { id: string; folderId: string }) => {
    requireRecord(args, '移动参数')
    requireId(args.id, '文档 ID')
    requireId(args.folderId, '文件夹 ID')
    docstore.moveDoc(args.id, args.folderId)
  })

  ipcMain.handle('docs:moveBatch', (_e, args: DocsMoveBatchInput) => {
    requireRecord(args, '批量移动参数')
    requireArray(args.ids, '文档 ID 列表', 1000).forEach((id) => requireId(id, '文档 ID'))
    requireId(args.folderId, '文件夹 ID')
    return docstore.moveDocs(args.ids, args.folderId)
  })
}
