/**
 * 支持导入的文档格式注册表（主进程与渲染层共享单一真源）
 */

export type DocFormat =
  | 'pdf'
  | 'docx'
  | 'doc'
  | 'pptx'
  | 'ppt'
  | 'xlsx'
  | 'xls'
  | 'md'
  | 'txt'
  | 'epub'
  | 'html'
  | 'rtf'
  | 'odt'
  | 'odp'
  | 'ods'
  | 'csv'
  | 'pages'
  | 'key'
  | 'numbers'
  | 'image'

export type ConversionEngine =
  | 'electron-pdf'
  | 'iwork-preview'
  | 'builtin-text'

export type FormatBadgeTone =
  | 'pdf'
  | 'word'
  | 'slide'
  | 'sheet'
  | 'epub'
  | 'md'
  | 'web'
  | 'image'
  | 'txt'

interface FormatDefinition {
  format: DocFormat
  label: string
  badge: string
  tone: FormatBadgeTone
  extensions: readonly string[]
}

const FORMAT_DEFINITIONS: readonly FormatDefinition[] = [
  { format: 'pdf', label: 'PDF 文档', badge: 'PDF', tone: 'pdf', extensions: ['pdf'] },
  { format: 'docx', label: 'Word 文档 (.docx)', badge: 'DOCX', tone: 'word', extensions: ['docx', 'docm', 'dotx'] },
  { format: 'doc', label: 'Word 文档 (.doc)', badge: 'DOC', tone: 'word', extensions: ['doc', 'dot', 'wps'] },
  { format: 'pptx', label: 'PowerPoint 演示文稿 (.pptx)', badge: 'PPTX', tone: 'slide', extensions: ['pptx', 'pptm', 'ppsx', 'potx'] },
  { format: 'ppt', label: 'PowerPoint 演示文稿 (.ppt)', badge: 'PPT', tone: 'slide', extensions: ['ppt', 'pps', 'dps'] },
  { format: 'xlsx', label: 'Excel 表格 (.xlsx)', badge: 'XLSX', tone: 'sheet', extensions: ['xlsx', 'xlsm'] },
  { format: 'xls', label: 'Excel 表格 (.xls)', badge: 'XLS', tone: 'sheet', extensions: ['xls', 'et'] },
  { format: 'md', label: 'Markdown 文档', badge: 'MD', tone: 'md', extensions: ['md', 'markdown', 'mdx', 'mkd'] },
  { format: 'txt', label: '纯文本文档', badge: 'TXT', tone: 'txt', extensions: ['txt', 'text', 'log', 'rst', 'tex', 'org'] },
  { format: 'epub', label: 'EPUB 电子书', badge: 'EPUB', tone: 'epub', extensions: ['epub'] },
  { format: 'html', label: 'HTML 网页文档', badge: 'HTML', tone: 'web', extensions: ['html', 'htm', 'xhtml'] },
  { format: 'rtf', label: 'RTF 富文本文档', badge: 'RTF', tone: 'word', extensions: ['rtf', 'rtfd'] },
  { format: 'odt', label: 'OpenDocument 文档 (.odt)', badge: 'ODT', tone: 'word', extensions: ['odt'] },
  { format: 'odp', label: 'OpenDocument 演示文稿 (.odp)', badge: 'ODP', tone: 'slide', extensions: ['odp'] },
  { format: 'ods', label: 'OpenDocument 表格 (.ods)', badge: 'ODS', tone: 'sheet', extensions: ['ods'] },
  { format: 'csv', label: 'CSV / TSV 表格', badge: 'CSV', tone: 'sheet', extensions: ['csv', 'tsv'] },
  { format: 'pages', label: 'Apple Pages 文档', badge: 'PAGE', tone: 'word', extensions: ['pages'] },
  { format: 'key', label: 'Apple Keynote 演示文稿', badge: 'KEY', tone: 'slide', extensions: ['key'] },
  { format: 'numbers', label: 'Apple Numbers 表格', badge: 'NUM', tone: 'sheet', extensions: ['numbers'] },
  {
    format: 'image',
    label: '图片文档',
    badge: 'IMG',
    tone: 'image',
    extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']
  }
]

const FORMAT_MAP = new Map<DocFormat, FormatDefinition>(
  FORMAT_DEFINITIONS.map((def) => [def.format, def])
)

const EXT_TO_FORMAT = new Map<string, DocFormat>()
for (const def of FORMAT_DEFINITIONS) {
  for (const ext of def.extensions) {
    EXT_TO_FORMAT.set(ext, def.format)
  }
}

const ALL_SUPPORTED_EXTENSIONS: string[] = FORMAT_DEFINITIONS.flatMap((def) => [...def.extensions])

export const IMPORT_DIALOG_FILTERS: Array<{ name: string; extensions: string[] }> = [
  { name: '所有支持的文档', extensions: ALL_SUPPORTED_EXTENSIONS },
  { name: 'PDF 文档', extensions: ['pdf'] },
  {
    name: 'Word / Markdown / 文本',
    extensions: ['docx', 'doc', 'docm', 'rtf', 'odt', 'pages', 'md', 'markdown', 'txt', 'html', 'htm', 'epub']
  },
  { name: '演示文稿 (PPT / Keynote)', extensions: ['pptx', 'ppt', 'ppsx', 'pps', 'odp', 'key'] },
  { name: '表格与数据 (Excel / CSV)', extensions: ['xlsx', 'xls', 'ods', 'csv', 'tsv', 'numbers'] },
  { name: '图片（自动转 PDF）', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] },
  { name: '全部文件', extensions: ['*'] }
]

function isKnownDocFormat(value: unknown): value is DocFormat {
  return typeof value === 'string' && FORMAT_MAP.has(value as DocFormat)
}

/** 从文件名或路径提取扩展名（不含点号、小写） */
function extractFileExtension(filePath: string): string {
  const cleaned = filePath.replace(/[\\/]+$/, '')
  const base = cleaned.split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toLowerCase()
}

export function detectFormatFromPath(filePath: string): DocFormat | null {
  const ext = extractFileExtension(filePath)
  if (!ext) return null
  return EXT_TO_FORMAT.get(ext) ?? null
}

export function normalizeDocFormat(raw: unknown, sourcePath?: string): DocFormat {
  if (isKnownDocFormat(raw)) return raw
  if (typeof raw === 'string') {
    const byRawExt = EXT_TO_FORMAT.get(raw.replace(/^\./, '').toLowerCase())
    if (byRawExt) return byRawExt
  }
  if (sourcePath) {
    const byPath = detectFormatFromPath(sourcePath)
    if (byPath) return byPath
  }
  return 'txt'
}

export function formatDisplayLabel(format: DocFormat): string {
  return FORMAT_MAP.get(format)?.label ?? format.toUpperCase()
}

export function formatBadgeText(format: DocFormat): string {
  return FORMAT_MAP.get(format)?.badge ?? format.toUpperCase()
}

export function formatBadgeTone(format: DocFormat): FormatBadgeTone {
  return FORMAT_MAP.get(format)?.tone ?? 'txt'
}

export function conversionEngineLabel(engine?: ConversionEngine): string {
  switch (engine) {
    case 'iwork-preview':
      return '苹果文档预览'
    case 'electron-pdf':
      return '自动排版转换'
    case 'builtin-text':
      return '文本解析'
    default:
      return ''
  }
}

export function hasPdfVisualSupport(doc: {
  sourceFormat: DocFormat
  convertedPdfPath?: string
  pdfPages?: readonly unknown[]
}): boolean {
  return doc.sourceFormat === 'pdf' || Boolean(doc.convertedPdfPath) || Boolean(doc.pdfPages?.length)
}

export function resolveDocPdfPath(doc: {
  sourceFormat: DocFormat
  sourcePath: string
  convertedPdfPath?: string
}): string | null {
  if (doc.convertedPdfPath && doc.convertedPdfPath.trim()) {
    return doc.convertedPdfPath.trim()
  }
  if (doc.sourceFormat === 'pdf') {
    return doc.sourcePath
  }
  return null
}
