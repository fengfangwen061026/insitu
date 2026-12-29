import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { extname, join } from 'node:path'
import { isExportFormat, normalizeExportOptions, exportFormatExtension, type ExportDocumentRequest, type ExportResult } from '@shared/export'
import { sanitizeExportFilename } from '@shared/platform'
import * as docstore from '../storage/docstore'
import { exportIdentity, hasExportTicket } from '../services/commercial/client'
import {
  computeDocumentHash,
  exportDocument,
  getExportAuthorizationStatus,
  listExportHistory,
  peekExportCapability
} from '../services/exporter'

function invalidResult(docId = '', message = '导出参数无效'): ExportResult {
  return {
    ok: false,
    docId,
    requestedFormat: 'md-bilingual',
    error: { code: 'EXPORT_INVALID_REQUEST', message }
  }
}

function parseRequest(value: unknown): ExportDocumentRequest | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (typeof raw.docId !== 'string' || !raw.docId.trim() || !isExportFormat(raw.format)) return null
  if (typeof raw.capabilityToken !== 'string') return null
  return {
    docId: raw.docId.trim(),
    format: raw.format,
    capabilityToken: raw.capabilityToken,
    options: normalizeExportOptions(raw.options)
  }
}

function defaultName(docName: string, extension: string): string {
  const base = sanitizeExportFilename(docName || '文档导出', '文档导出')
  return `${base}.${extension}`
}

function saveDialogOptions(docName: string, format: ExportDocumentRequest['format']): Electron.SaveDialogOptions {
  const extension = exportFormatExtension(format)
  const label = format === 'docx-bilingual' ? 'Word 文档' : extension === 'md' ? 'Markdown 文档' : 'PDF 文档'
  const defaultDir = (() => {
    try {
      return app.getPath('downloads')
    } catch {
      return app.getPath('documents')
    }
  })()
  return {
    title: `导出${label}`,
    defaultPath: join(defaultDir, defaultName(docName, extension)),
    filters: [{ name: label, extensions: [extension] }]
  }
}

function structuredError(error: unknown, docId: string, format: ExportDocumentRequest['format']): ExportResult {
  const raw = error as { code?: string; message?: string }
  const code = raw.code === 'EXPORT_REQUIRES_PAID' || raw.code === 'EXPORT_CAPABILITY_EXPIRED' || raw.code === 'EXPORT_CAPABILITY_REPLAYED' || raw.code === 'EXPORT_CAPABILITY_DOC_MISMATCH' || raw.code === 'EXPORT_CAPABILITY_FORMAT_MISMATCH' || raw.code === 'EXPORT_CAPABILITY_INVALID' || raw.code === 'EXPORT_RENDER_FAILED'
    ? raw.code
    : 'EXPORT_INVALID_REQUEST'
  return { ok: false, docId, requestedFormat: format, error: { code, message: raw.message || '导出失败' } }
}

export function registerExportIpc(): void {
  ipcMain.handle('export:status', () => getExportAuthorizationStatus())

  ipcMain.handle('export:history', (_event, input?: unknown) => {
    const limit = input && typeof input === 'object' && typeof (input as { limit?: unknown }).limit === 'number'
      ? (input as { limit: number }).limit
      : 50
    return listExportHistory(limit)
  })

  ipcMain.handle('export:document', async (_event, value: unknown): Promise<ExportResult> => {
    const request = parseRequest(value)
    if (!request) return invalidResult()
    const doc = docstore.getDoc(request.docId)
    if (!doc) {
      return { ok: false, docId: request.docId, requestedFormat: request.format, error: { code: 'EXPORT_DOCUMENT_NOT_FOUND', message: '找不到要导出的文档' } }
    }

    const capabilityOptions = { verifyToken: hasExportTicket }
    const identity = exportIdentity()
    const capability = peekExportCapability(request.capabilityToken, {
      docHash: computeDocumentHash(doc),
      format: request.format,
      sub: identity.sub,
      deviceId: identity.deviceId
    }, capabilityOptions)
    if (!capability.ok) {
      return { ok: false, docId: request.docId, requestedFormat: request.format, error: capability.error }
    }

    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const result = win
      ? await dialog.showSaveDialog(win, saveDialogOptions(doc.title || doc.name, request.format))
      : await dialog.showSaveDialog(saveDialogOptions(doc.title || doc.name, request.format))
    if (result.canceled || !result.filePath) {
      return { ok: false, canceled: true, docId: request.docId, requestedFormat: request.format }
    }

    const extension = `.${exportFormatExtension(request.format)}`
    const filePath = extname(result.filePath).toLowerCase() === extension
      ? result.filePath
      : `${result.filePath}${extension}`
    try {
      return await exportDocument({ ...request, outputPath: filePath, doc }, { capability: capabilityOptions })
    } catch (error) {
      return structuredError(error, request.docId, request.format)
    }
  })
}
