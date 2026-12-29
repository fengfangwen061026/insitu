import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  normalizeExportOptions,
  type ExportAuthorizationStatus,
  type ExportDocumentRequest,
  type ExportErrorCode,
  type ExportFormat,
  type ExportHistoryEntry,
  type ExportResult
} from '@shared/export'
import type { DocData } from '@shared/types'
import * as annotationStore from '../../storage/annotationStore'
import * as docstore from '../../storage/docstore'
import {
  capabilityErrorToException,
  computeDocumentHash,
  verifyExportCapability,
  type CapabilityVerifierOptions
} from './capability'
import { buildDocx } from './docxExporter'
import { exportMarkdown } from './markdownExporter'
import { exportPdf, type PdfRendererDeps } from './pdfExporter'

export interface ExportDocumentInput extends ExportDocumentRequest {
  outputPath: string
  /** 测试或批量任务可直接注入已加载文档；正常 IPC 仅传 docId。 */
  doc?: DocData
}

export interface ExportDocumentDeps {
  capability?: CapabilityVerifierOptions
  now?: () => number
  renderer?: Partial<PdfRendererDeps>
}

export interface ExportAuthorizationChecker {
  (): Promise<ExportAuthorizationStatus> | ExportAuthorizationStatus
}

let authorizationChecker: ExportAuthorizationChecker | null = null

function historyPath(): string {
  return join(app.getPath('userData'), 'data', 'export-history.json')
}

function readHistory(): ExportHistoryEntry[] {
  try {
    if (!existsSync(historyPath())) return []
    const parsed = JSON.parse(readFileSync(historyPath(), 'utf8')) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is ExportHistoryEntry => Boolean(item && typeof item === 'object'))
  } catch {
    return []
  }
}

function writeHistory(entries: ExportHistoryEntry[]): void {
  const path = historyPath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(entries.slice(0, 100), null, 2), 'utf8')
}

function recordHistory(entry: ExportHistoryEntry): void {
  writeHistory([entry, ...readHistory().filter((item) => item.id !== entry.id)])
}

function resolveDoc(input: ExportDocumentInput): DocData {
  const doc = input.doc ?? docstore.getDoc(input.docId)
  if (!doc) {
    const err = new Error('找不到要导出的文档') as Error & { code?: ExportErrorCode }
    err.code = 'EXPORT_DOCUMENT_NOT_FOUND'
    throw err
  }
  return doc
}

export function setExportAuthorizationChecker(checker: ExportAuthorizationChecker | null): void {
  authorizationChecker = checker
}

export async function getExportAuthorizationStatus(): Promise<ExportAuthorizationStatus> {
  if (authorizationChecker) return authorizationChecker()
  return { authorized: false, reason: 'EXPORT_REQUIRES_PAID' }
}

export function listExportHistory(limit = 50): ExportHistoryEntry[] {
  return readHistory().slice(0, Math.max(1, Math.min(100, Math.floor(limit))))
}

export async function exportDocument(input: ExportDocumentInput, deps: ExportDocumentDeps = {}): Promise<ExportResult> {
  const doc = resolveDoc(input)
  const format = input.format
  const options = normalizeExportOptions(input.options)
  const verified = verifyExportCapability(
    input.capabilityToken,
    { docHash: computeDocumentHash(doc), format },
    { ...deps.capability, ...(deps.now ? { now: deps.now } : {}) }
  )
  if (!verified.ok) throw capabilityErrorToException(verified)

  mkdirSync(dirname(input.outputPath), { recursive: true })
  const annotations = options.includeAnnotations ? annotationStore.listAnnotations(doc.id) : []
  let bytes = 0
  let effectiveFormat: ExportFormat = format
  if (format === 'md-bilingual' || format === 'md-zh') {
    const content = exportMarkdown(doc, format, options, annotations)
    writeFileSync(input.outputPath, content, 'utf8')
    bytes = Buffer.byteLength(content, 'utf8')
  } else if (format === 'docx-bilingual') {
    const content = await buildDocx(doc, options, annotations)
    writeFileSync(input.outputPath, content)
    bytes = content.length
  } else {
    const pdf = await exportPdf(doc, input.outputPath, format, options, deps.renderer, annotations)
    if (!pdf.ok) {
      const err = new Error('PDF 导出渲染失败') as Error & { code?: ExportErrorCode }
      err.code = 'EXPORT_RENDER_FAILED'
      throw err
    }
    effectiveFormat = pdf.effectiveFormat
    bytes = pdf.bytes
  }

  recordHistory({
    id: randomUUID(),
    docId: doc.id,
    docTitle: doc.title || doc.name,
    format,
    effectiveFormat,
    fileName: basename(input.outputPath),
    filePath: input.outputPath,
    exportedAt: Date.now(),
    bytes,
    includeProfile: options.includeProfile === true,
    includeWatermark: options.includeWatermark === true
  })
  return {
    ok: true,
    docId: doc.id,
    requestedFormat: format,
    effectiveFormat,
    filePath: input.outputPath,
    fileName: basename(input.outputPath),
    bytes
  }
}

export { computeDocumentHash, configureExportCapabilityVerifier, peekExportCapability, resetExportCapabilityState, signExportCapability, verifyExportCapability } from './capability'
export { buildDocx } from './docxExporter'
export { exportMarkdown } from './markdownExporter'
export { buildPdfHtml, exportPdf } from './pdfExporter'
