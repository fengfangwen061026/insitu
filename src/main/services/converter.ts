import { app, BrowserWindow } from 'electron'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import {
  conversionEngineLabel,
  detectFormatFromPath,
  formatBadgeText,
  type ConversionEngine,
  type DocFormat
} from '@shared/formats'
import { extractEpubText } from '../parsers/epub'
import {
  extractIworkPreviewPdf,
  parseLegacyDoc,
  parseLegacyPpt,
  parseLegacyXls,
  parseRtf,
  sniffBufferKind,
  sniffKindToDocFormat
} from '../parsers/legacy'
import { parseDocx, parseOpenDocument, parsePptx, parseXlsx } from '../parsers/office'
import { loadSafeZip } from '../parsers/office/ooxmlCore'
import {
  buildImagePrintHtml,
  EMPTY_DOCUMENT_ERROR,
  hasVisualHtmlMedia,
  parseCsvToHtml,
  parseMarkdownToHtml,
  parsePlainTextToHtml,
  sanitizeHtmlForPdf,
  type ParsedRichDocument
} from '../parsers/rich'
import { parseDocument } from '../parsers/text'

const ZIP_HEADER = Buffer.from([0x50, 0x4b, 0x03, 0x04])

const PDF_HEADER = Buffer.from('%PDF-')
const OLE2_HEADER = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
const MAX_TXT_TO_PDF_BYTES = 250 * 1024
const MAX_MD_TO_PDF_BYTES = 512 * 1024
const PRINT_PDF_TIMEOUT_MS = 60_000
const MAX_IMPORT_FILE_BYTES = 150 * 1024 * 1024

export interface ConvertResult {
  /** 识别后的源文档格式（用于展示与元信息） */
  sourceFormat: DocFormat
  /** 原 PDF 或自动转换产出的 PDF 路径；未生成 PDF 时为 undefined */
  pdfPath?: string
  /** 若未转成 PDF，直接解析出的标题与段落 */
  title?: string
  paragraphs?: string[]
  /** 优先作为转换后 PDF 的兜底标题 */
  titleHint?: string
  /** 命中的内置转换引擎 */
  engine?: ConversionEngine
  /** 引擎的中文可读标签 */
  engineLabel?: string
}

export interface ConvertOptions {
  /** 转换后 PDF 目标路径（通常为 userData/data/converted/{docId}.pdf） */
  targetPdfPath: string
  /** 进度状态提示回调 */
  onStatus?: (message: string) => void
  /** 可选注入依赖（用于测试） */
  deps?: Partial<ConverterDeps>
}

export interface ConverterDeps {
  renderHtmlToPdf: (html: string, outputPdfPath: string) => Promise<boolean>
}

/* ============ 基础辅助 ============ */

function checkImportFile(filePath: string, stat = statSync(filePath)): void {
  if (!stat.isFile()) throw new Error('只支持导入普通文件')
  if (stat.size > MAX_IMPORT_FILE_BYTES) throw new Error('文件超过 150 MB，无法安全导入')
}

function readTextSmart(input: string | Buffer): string {
  if (typeof input === 'string') checkImportFile(input)
  const buf = typeof input === 'string' ? readFileSync(input) : input
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le')
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.alloc(buf.length - 2)
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1]
      swapped[i - 1] = buf[i]
    }
    return swapped.toString('utf16le')
  }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf-8')
  }
  return buf.toString('utf-8')
}

function looksLikePlainText(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 8192))
  if (sample.length === 0) return false
  // UTF-16 BOM 直接视为文本
  if ((sample[0] === 0xff && sample[1] === 0xfe) || (sample[0] === 0xfe && sample[1] === 0xff)) {
    return true
  }
  let controlCount = 0
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i]
    if (b === 0) return false
    if (b < 0x09 || (b > 0x0d && b < 0x20 && b !== 0x1b)) controlCount++
  }
  return controlCount / sample.length < 0.05
}

function ensureParentDir(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true })
}

/* ============ 内置 Chromium PDF 渲染引擎（Electron BrowserWindow.printToPDF，零宿主机依赖） ============ */

async function renderHtmlToPdfDefault(html: string, outputPdfPath: string): Promise<boolean> {
  if (typeof BrowserWindow !== 'function') return false
  if (typeof app?.isReady === 'function' && !app.isReady()) return false

  const tmpDir = mkdtempSync(join(tmpdir(), 'bilingual-reader-htmlpdf-'))
  const htmlPath = join(tmpDir, 'document.html')

  let win: BrowserWindow | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    writeFileSync(htmlPath, html, { encoding: 'utf-8', mode: 0o600 })
    win = new BrowserWindow({
      show: false,
      focusable: false,
      skipTaskbar: true,
      paintWhenInitiallyHidden: true,
      width: 1024,
      height: 768,
      webPreferences: {
        javascript: false,
        sandbox: true
      }
    })

    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

    const loadAndPrint = async (): Promise<Buffer> => {
      await win!.loadFile(htmlPath)
      return win!.webContents.printToPDF({
        printBackground: true,
        preferCSSPageSize: true,
        margins: { top: 0, bottom: 0, left: 0, right: 0 }
      })
    }

    const pdfBuf = await Promise.race<Buffer>([
      loadAndPrint(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('PDF 渲染超时')), PRINT_PDF_TIMEOUT_MS)
      })
    ])

    if (!pdfBuf || pdfBuf.length < 32 || !pdfBuf.subarray(0, 5).equals(PDF_HEADER)) {
      return false
    }
    ensureParentDir(outputPdfPath)
    writeFileSync(outputPdfPath, pdfBuf)
    return true
  } catch (err) {
    console.warn('[converter] 内置 PDF 排版渲染失败，将回退文本双栏模式:', err)
    return false
  } finally {
    if (timer) clearTimeout(timer)
    if (win && !win.isDestroyed()) win.destroy()
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

const DEFAULT_DEPS: ConverterDeps = {
  renderHtmlToPdf: renderHtmlToPdfDefault
}

/* ============ 主转换管线（全内置、不调用任何宿主机外部程序） ============ */

function pdfResult(
  sourceFormat: DocFormat,
  pdfPath: string,
  engine: ConversionEngine,
  titleHint?: string
): ConvertResult {
  return {
    sourceFormat,
    pdfPath,
    engine,
    engineLabel: conversionEngineLabel(engine),
    ...(titleHint ? { titleHint } : {})
  }
}

function textResult(sourceFormat: DocFormat, doc: Pick<ParsedRichDocument, 'title' | 'paragraphs'>): ConvertResult {
  return {
    sourceFormat,
    title: doc.title,
    paragraphs: doc.paragraphs,
    engine: 'builtin-text',
    engineLabel: conversionEngineLabel('builtin-text')
  }
}

async function tryHtmlToPdfOrFallback(
  sourceFormat: DocFormat,
  parsed: ParsedRichDocument,
  targetPdfPath: string,
  deps: ConverterDeps
): Promise<ConvertResult> {
  if (parsed.paragraphs.length === 0 && !hasVisualHtmlMedia(parsed.html)) {
    throw new Error(EMPTY_DOCUMENT_ERROR)
  }
  const ok = await deps.renderHtmlToPdf(parsed.html, targetPdfPath)
  if (ok) {
    return pdfResult(sourceFormat, targetPdfPath, 'electron-pdf', parsed.title)
  }
  if (parsed.paragraphs.length === 0) {
    throw new Error(EMPTY_DOCUMENT_ERROR)
  }
  return textResult(sourceFormat, parsed)
}

/**
 * 全内置多格式自动转换管线（不依赖或调用任何宿主机程序）：
 * - PDF 直接复用原文件；
 * - DOCX / DOC / PPTX / PPT / XLSX / XLS / ODT / ODP / ODS / RTF / Markdown / HTML / CSV / TXT / 图片
 *   全部由内置纯 TS 解析器提取结构与内嵌图片，并经应用自带 Chromium 引擎排版转为 PDF；
 * - 若 PDF 渲染不可用，自动回退内置文本双栏解析，确保任意平台开箱即用。
 */
export async function convertDocumentForImport(
  filePath: string,
  options: ConvertOptions
): Promise<ConvertResult> {
  const deps: ConverterDeps = { ...DEFAULT_DEPS, ...options.deps }
  const { targetPdfPath, onStatus } = options

  if (!existsSync(filePath)) {
    throw new Error('找不到要导入的文件')
  }

  const stat = statSync(filePath)
  if (!stat.isDirectory()) checkImportFile(filePath, stat)
  const extFormat = detectFormatFromPath(filePath)

  // macOS 包目录（如 *.pages / *.key / *.numbers / *.rtfd）允许为目录
  const isMacBundle =
    stat.isDirectory() &&
    (extFormat === 'pages' || extFormat === 'key' || extFormat === 'numbers' || extFormat === 'rtf')
  if (stat.isDirectory() && !isMacBundle) {
    throw new Error('暂不支持直接导入文件夹，请选择具体文档文件')
  }

  // 对非目录文件先做魔数嗅探，自动纠正后缀与真实格式不符的情况（例如假 .doc 实为 RTF/HTML/DOCX/PDF）
  let rawBuffer: Buffer | null = null
  let effectiveFormat: DocFormat | null = extFormat
  let displayFormat: DocFormat | null = extFormat
  let validatedZip: Awaited<ReturnType<typeof loadSafeZip>> | undefined

  if (!stat.isDirectory()) {
    rawBuffer = readFileSync(filePath)
    // 嗅探 OpenDocument 时也可能解压 mimetype，必须先检查归档。
    if (rawBuffer.subarray(0, 4).equals(ZIP_HEADER)) validatedZip = await loadSafeZip(rawBuffer)
    const sniffed = await sniffBufferKind(rawBuffer)
    if (sniffed === 'appledouble') {
      throw new Error('该文件是压缩包附带的系统元数据占位文件（非真实文档），请选择不带「._」或「_」前缀的原文件')
    }
    const sniffedFormat = sniffKindToDocFormat(sniffed)
    if (sniffedFormat) {
      effectiveFormat = sniffedFormat
      if (!displayFormat) displayFormat = sniffedFormat
    } else if (!effectiveFormat) {
      if (looksLikePlainText(rawBuffer)) {
        effectiveFormat = 'txt'
        displayFormat = 'txt'
      } else {
        const ext = extname(filePath) || '无后缀'
        throw new Error(
          `暂不支持导入该文件格式（${ext}），支持 PDF、Word（DOCX/DOC）、PPT（PPTX/PPT）、Markdown、HTML、EPUB、TXT、表格与常见图片`
        )
      }
    }
  }

  if (!effectiveFormat || !displayFormat) {
    throw new Error(`无法识别文件格式：${basename(filePath)}`)
  }

  // ① 原生 PDF（含后缀误写但实际为 PDF 的文件）：无需转换
  if (effectiveFormat === 'pdf') {
    return { sourceFormat: 'pdf', pdfPath: filePath }
  }

  // ② EPUB：沿用内置原生章节解析（适合整本电子书流式双栏精读）
  if (effectiveFormat === 'epub') {
    onStatus?.('正在解析 EPUB 电子书…')
    const parsed = await extractEpubText(filePath, validatedZip)
    return { sourceFormat: 'epub', title: parsed.title, paragraphs: parsed.paragraphs }
  }

  const badge = formatBadgeText(displayFormat)
  onStatus?.(`正在将 ${badge} 自动转换为 PDF…`)

  // ③ 图片：生成等比 PDF 页（macOS 上后续自动触发 Vision OCR 识别图中英文）
  if (effectiveFormat === 'image') {
    const imgDoc = buildImagePrintHtml(filePath)
    const ok = await deps.renderHtmlToPdf(imgDoc.html, targetPdfPath)
    if (ok) {
      return pdfResult('image', targetPdfPath, 'electron-pdf', imgDoc.title)
    }
    throw new Error('暂时无法转换该图片，请重试或手动转为 PDF 后导入')
  }

  // ④ Apple iWork (.pages / .key / .numbers)：直接读取归档内嵌 QuickLook/Preview.pdf
  if (effectiveFormat === 'pages' || effectiveFormat === 'key' || effectiveFormat === 'numbers') {
    let previewPdf: Buffer | null = null
    if (stat.isDirectory()) {
      const previewPath = join(filePath, 'QuickLook', 'Preview.pdf')
      if (existsSync(previewPath)) checkImportFile(previewPath)
      previewPdf = await extractIworkPreviewPdf(filePath)
    } else if (validatedZip) {
      const entry = validatedZip.file('QuickLook/Preview.pdf') ?? validatedZip.file('preview.pdf')
      const bytes = await entry?.async('nodebuffer')
      if (bytes?.subarray(0, 5).equals(PDF_HEADER)) previewPdf = bytes
    }
    if (previewPdf) {
      ensureParentDir(targetPdfPath)
      writeFileSync(targetPdfPath, previewPdf)
      return pdfResult(displayFormat, targetPdfPath, 'iwork-preview', basename(filePath))
    }
    throw new Error(`该 ${badge} 文件未包含内嵌 PDF 预览，请导出为 PDF、DOCX 或 PPTX 后再导入`)
  }

  // ⑤ Markdown
  if (effectiveFormat === 'md') {
    const raw = readTextSmart(rawBuffer ?? filePath)
    if ((rawBuffer?.length ?? raw.length) > MAX_MD_TO_PDF_BYTES) {
      const parsed = parseDocument(raw, filePath)
      if (parsed.paragraphs.length === 0) throw new Error(EMPTY_DOCUMENT_ERROR)
      return textResult('md', parsed)
    }
    const parsed = parseMarkdownToHtml(raw, filePath)
    return tryHtmlToPdfOrFallback('md', parsed, targetPdfPath, deps)
  }

  // ⑥ HTML / XHTML
  if (effectiveFormat === 'html') {
    const raw = readTextSmart(rawBuffer ?? filePath)
    const parsed = sanitizeHtmlForPdf(raw, filePath)
    return tryHtmlToPdfOrFallback(displayFormat, parsed, targetPdfPath, deps)
  }

  // ⑦ CSV / TSV
  if (effectiveFormat === 'csv') {
    const raw = readTextSmart(rawBuffer ?? filePath)
    const parsed = parseCsvToHtml(raw, filePath)
    return tryHtmlToPdfOrFallback(displayFormat, parsed, targetPdfPath, deps)
  }

  // ⑧ 纯文本（常规体积转 PDF 享统一原位对照；超大文本直走双栏流式解析以保证速度）
  if (effectiveFormat === 'txt') {
    const raw = readTextSmart(rawBuffer ?? filePath)
    if ((rawBuffer?.length ?? raw.length) > MAX_TXT_TO_PDF_BYTES) {
      const parsed = parseDocument(raw, filePath)
      if (parsed.paragraphs.length === 0) throw new Error(EMPTY_DOCUMENT_ERROR)
      return textResult('txt', parsed)
    }
    const parsed = parsePlainTextToHtml(raw, filePath)
    return tryHtmlToPdfOrFallback('txt', parsed, targetPdfPath, deps)
  }

  // ⑨ 现代 Office (DOCX / PPTX / XLSX) 与 OpenDocument (ODT / ODP / ODS)
  if (
    effectiveFormat === 'docx' ||
    effectiveFormat === 'pptx' ||
    effectiveFormat === 'xlsx' ||
    effectiveFormat === 'odt' ||
    effectiveFormat === 'odp' ||
    effectiveFormat === 'ods'
  ) {
    let parsed: ParsedRichDocument
    if (effectiveFormat === 'docx') parsed = await parseDocx(filePath, validatedZip)
    else if (effectiveFormat === 'pptx') parsed = await parsePptx(filePath, validatedZip)
    else if (effectiveFormat === 'xlsx') parsed = await parseXlsx(filePath, validatedZip)
    else parsed = await parseOpenDocument(filePath, effectiveFormat, validatedZip)
    return tryHtmlToPdfOrFallback(displayFormat, parsed, targetPdfPath, deps)
  }

  // ⑩ RTF / RTFD 富文本
  if (effectiveFormat === 'rtf') {
    if (stat.isDirectory()) {
      const innerRtf = join(filePath, 'TXT.rtf')
      if (existsSync(innerRtf)) {
        const parsed = parseRtf(readTextSmart(innerRtf), filePath)
        return tryHtmlToPdfOrFallback(displayFormat, parsed, targetPdfPath, deps)
      }
      throw new Error('未能读取 RTFD 文档内容')
    }
    const parsed = parseRtf(readTextSmart(rawBuffer ?? filePath), filePath)
    return tryHtmlToPdfOrFallback(displayFormat, parsed, targetPdfPath, deps)
  }

  // ⑪ 传统二进制 Office (.doc / .ppt / .xls)
  if (effectiveFormat === 'doc' || effectiveFormat === 'ppt' || effectiveFormat === 'xls') {
    const buf = rawBuffer ?? readFileSync(filePath)
    const isOle2 = buf.length >= 8 && buf.subarray(0, 8).equals(OLE2_HEADER)
    let parsed: ParsedRichDocument
    if (!isOle2 && looksLikePlainText(buf)) {
      const rawText = readTextSmart(buf)
      parsed =
        effectiveFormat === 'xls'
          ? parseCsvToHtml(rawText, filePath)
          : parsePlainTextToHtml(rawText, filePath)
    } else if (effectiveFormat === 'doc') {
      parsed = parseLegacyDoc(buf, filePath)
    } else if (effectiveFormat === 'ppt') {
      parsed = parseLegacyPpt(buf, filePath)
    } else {
      parsed = parseLegacyXls(buf, filePath)
    }
    return tryHtmlToPdfOrFallback(displayFormat, parsed, targetPdfPath, deps)
  }

  throw new Error(`暂不支持导入该文件格式：${basename(filePath)}`)
}
