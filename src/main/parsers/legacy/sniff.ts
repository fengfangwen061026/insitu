import JSZip from 'jszip'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DocFormat } from '@shared/formats'

/* ============ 魔数嗅探（处理后缀与实际格式不一致的文件，如假 .doc 实为 RTF/HTML/DOCX） ============ */

export const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04])
const PDF_MAGIC = Buffer.from('%PDF-')
const APPLE_DOUBLE_MAGIC = Buffer.from([0x00, 0x05, 0x16, 0x07])

export type SniffedContentKind =
  | 'pdf'
  | 'ole2'
  | 'appledouble'
  | 'rtf'
  | 'html'
  | 'docx'
  | 'pptx'
  | 'xlsx'
  | 'odt'
  | 'odp'
  | 'ods'
  | 'epub'
  | 'iwork-zip'
  | 'unknown'

export async function sniffBufferKind(buffer: Buffer): Promise<SniffedContentKind> {
  if (buffer.length >= 5 && buffer.subarray(0, 5).equals(PDF_MAGIC)) return 'pdf'
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(OLE2_MAGIC)) return 'ole2'
  if (
    buffer.length >= 26 &&
    buffer.subarray(0, 4).equals(APPLE_DOUBLE_MAGIC) &&
    (buffer.readUInt32BE(4) === 0x00020000 || buffer.readUInt32BE(4) === 0x00010000)
  ) {
    return 'appledouble'
  }

  const headText = buffer.subarray(0, Math.min(buffer.length, 512)).toString('utf-8').replace(/^\uFEFF/, '').trimStart()
  if (headText.startsWith('{\\rtf')) return 'rtf'
  if (/^(?:<!doctype\s+html|<html\b|<head\b|<body\b|<meta\b)/i.test(headText)) return 'html'

  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(ZIP_MAGIC)) {
    try {
      const zip = await JSZip.loadAsync(buffer)
      if (zip.file('word/document.xml')) return 'docx'
      if (zip.file('ppt/presentation.xml')) return 'pptx'
      if (zip.file('xl/workbook.xml')) return 'xlsx'
      if (zip.file('META-INF/container.xml')) return 'epub'
      if (zip.file('QuickLook/Preview.pdf') || zip.file('Index/Document.iwa')) return 'iwork-zip'
      if (zip.file('content.xml')) {
        const mime = (await zip.file('mimetype')?.async('string'))?.trim() ?? ''
        if (mime.includes('presentation')) return 'odp'
        if (mime.includes('spreadsheet')) return 'ods'
        return 'odt'
      }
    } catch {
      return 'unknown'
    }
  }
  return 'unknown'
}

export function sniffKindToDocFormat(kind: SniffedContentKind): DocFormat | null {
  switch (kind) {
    case 'pdf':
    case 'rtf':
    case 'html':
    case 'docx':
    case 'pptx':
    case 'xlsx':
    case 'odt':
    case 'odp':
    case 'ods':
    case 'epub':
      return kind
    default:
      return null
  }
}

/* ============ iWork (Pages / Keynote / Numbers) 内嵌 QuickLook PDF 预览提取 ============ */

export async function extractIworkPreviewPdf(filePath: string): Promise<Buffer | null> {
  try {
    const st = statSync(filePath)
    if (st.isDirectory()) {
      // macOS 包目录形式：*.pages/QuickLook/Preview.pdf
      const preview = join(filePath, 'QuickLook', 'Preview.pdf')
      if (existsSync(preview)) {
        const buf = readFileSync(preview)
        return buf.length >= 5 && buf.subarray(0, 5).equals(PDF_MAGIC) ? buf : null
      }
      return null
    }
    const buf = readFileSync(filePath)
    if (buf.length < 4 || !buf.subarray(0, 4).equals(ZIP_MAGIC)) return null
    const zip = await JSZip.loadAsync(buf)
    const entry = zip.file('QuickLook/Preview.pdf') ?? zip.file('preview.pdf')
    if (!entry) return null
    const pdfBuf = await entry.async('nodebuffer')
    return pdfBuf.length >= 5 && pdfBuf.subarray(0, 5).equals(PDF_MAGIC) ? pdfBuf : null
  } catch {
    return null
  }
}
