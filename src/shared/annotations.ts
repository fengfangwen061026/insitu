import { normalizePdfRotation, type DocData, type PdfPageRotation } from './types'

export type AnnotationColor = 'amber' | 'green' | 'blue' | 'rose'
export type AnnotationSide = 'en' | 'zh'
export type AnnotationKind = 'highlight' | 'doc-note'
export type AnnotationSource = 'manual' | 'selection-ask' | 'assistant'
export type AnnotationExportTemplate = 'standard' | 'obsidian'

/** PDF 归一化高亮矩形（0..1，原点在页面左上角，与 DOM 坐标一致） */
export interface PdfNormalizedRect {
  x: number
  y: number
  w: number
  h: number
}

/** 标注在原文画布中的精确锚点（文本字符偏移 + 上下文指纹，或 PDF 页内矩形） */
export interface AnnotationAnchor {
  startOffset?: number
  endOffset?: number
  prefix?: string
  suffix?: string
  pdfRects?: PdfNormalizedRect[]
}

export interface ReaderAnnotation {
  id: string
  docId: string
  kind: AnnotationKind
  source: AnnotationSource
  color: AnnotationColor
  quote: string
  /** 自动关联的对侧双语译文/原文快照 */
  pairedQuote?: string
  note: string
  /** 段落下标（0-based；文档级自由笔记为 -1） */
  paraIdx: number
  pageNumber?: number
  side: AnnotationSide
  tags?: string[]
  /** 疑问/待查类笔记是否已解决 */
  resolved?: boolean
  anchor?: AnnotationAnchor
  createdAt: number
  updatedAt: number
}

export interface AnnotationUpsertInput {
  id?: string
  docId: string
  kind?: AnnotationKind
  source?: AnnotationSource
  color: AnnotationColor
  quote: string
  pairedQuote?: string
  note: string
  paraIdx: number
  pageNumber?: number
  side: AnnotationSide
  tags?: string[]
  resolved?: boolean
  anchor?: AnnotationAnchor
  createdAt?: number
  updatedAt?: number
}

export type AnnotationUpdatePatch = Partial<
  Pick<
    ReaderAnnotation,
    'color' | 'quote' | 'pairedQuote' | 'note' | 'paraIdx' | 'pageNumber' | 'side' | 'tags' | 'resolved' | 'anchor'
  >
>

export interface AnnotationExportFileInput {
  docId: string
  template?: AnnotationExportTemplate
  suggestedName?: string
}

export interface AnnotationExportFileResult {
  canceled: boolean
  filePath?: string
  fileName?: string
}

export const ANNOTATION_COLORS: readonly AnnotationColor[] = ['amber', 'green', 'blue', 'rose']

export const ANNOTATION_COLOR_META: Record<
  AnnotationColor,
  { label: string; meaning: string; shortLabel: string; obsidianCallout: string }
> = {
  amber: { label: '琥珀', meaning: '重点 / 摘录', shortLabel: '重点', obsidianCallout: 'quote' },
  green: { label: '翠绿', meaning: '观点 / 启发', shortLabel: '观点', obsidianCallout: 'tip' },
  blue: { label: '靛蓝', meaning: '疑问 / 待查', shortLabel: '疑问', obsidianCallout: 'question' },
  rose: { label: '绛红', meaning: '关键 / 纠偏', shortLabel: '关键', obsidianCallout: 'important' }
}

const VALID_KINDS = new Set<AnnotationKind>(['highlight', 'doc-note'])
const VALID_SOURCES = new Set<AnnotationSource>(['manual', 'selection-ask', 'assistant'])
const MAX_TAGS = 16
const MAX_PDF_RECTS = 120

export function isAnnotationColor(value: unknown): value is AnnotationColor {
  return typeof value === 'string' && (ANNOTATION_COLORS as readonly string[]).includes(value)
}

function clampUnit(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.max(0, Math.min(1, value))
}

export function normalizePdfRects(raw: unknown): PdfNormalizedRect[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: PdfNormalizedRect[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const r = item as Partial<PdfNormalizedRect>
    const x = clampUnit(r.x)
    const y = clampUnit(r.y)
    const w = clampUnit(r.w)
    const h = clampUnit(r.h)
    if (x === null || y === null || w === null || h === null || w <= 0 || h <= 0) continue
    out.push({
      x: Number(x.toFixed(5)),
      y: Number(y.toFixed(5)),
      w: Number(Math.min(1 - x, w).toFixed(5)),
      h: Number(Math.min(1 - y, h).toFixed(5))
    })
    if (out.length >= MAX_PDF_RECTS) break
  }
  return out.length > 0 ? out : undefined
}

/** 将 PDF 归一化高亮矩形按顺时针增量角旋转至新页面坐标系（左上角原点 0..1） */
export function rotateNormalizedPdfRects(
  rects: readonly PdfNormalizedRect[],
  deltaRotation: PdfPageRotation
): PdfNormalizedRect[] {
  const delta = normalizePdfRotation(deltaRotation)
  const transformed = rects.map((r) => {
    if (delta === 90) return { x: 1 - (r.y + r.h), y: r.x, w: r.h, h: r.w }
    if (delta === 180) return { x: 1 - (r.x + r.w), y: 1 - (r.y + r.h), w: r.w, h: r.h }
    if (delta === 270) return { x: r.y, y: 1 - (r.x + r.w), w: r.h, h: r.w }
    return { x: r.x, y: r.y, w: r.w, h: r.h }
  })
  return normalizePdfRects(transformed) ?? []
}

export function normalizeAnchor(raw: unknown): AnnotationAnchor | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const item = raw as Partial<AnnotationAnchor>
  const anchor: AnnotationAnchor = {}
  if (
    typeof item.startOffset === 'number' &&
    Number.isInteger(item.startOffset) &&
    item.startOffset >= 0 &&
    typeof item.endOffset === 'number' &&
    Number.isInteger(item.endOffset) &&
    item.endOffset > item.startOffset
  ) {
    anchor.startOffset = item.startOffset
    anchor.endOffset = item.endOffset
  }
  if (typeof item.prefix === 'string' && item.prefix) anchor.prefix = item.prefix.slice(-48)
  if (typeof item.suffix === 'string' && item.suffix) anchor.suffix = item.suffix.slice(0, 48)
  const pdfRects = normalizePdfRects(item.pdfRects)
  if (pdfRects) anchor.pdfRects = pdfRects
  return Object.keys(anchor).length > 0 ? anchor : undefined
}

/** 从笔记正文提取 `#标签` 并与显式标签合并去重 */
export function extractNoteTags(note: string, explicitTags?: string[]): string[] {
  const tags = new Set<string>()
  const addTag = (raw: string): void => {
    const clean = raw.replace(/^#+/, '').trim().slice(0, 24)
    if (!clean || /^\d+$/.test(clean)) return
    if (tags.size < MAX_TAGS) tags.add(clean)
  }
  if (Array.isArray(explicitTags)) {
    for (const tag of explicitTags) {
      if (typeof tag === 'string') addTag(tag)
    }
  }
  if (typeof note === 'string' && note.includes('#')) {
    for (const match of note.matchAll(/(?:^|[\s(（[【,;，；])#([\p{L}\p{N}_/-]{1,24})/gu)) {
      if (match[1]) addTag(match[1])
    }
  }
  return [...tags]
}

export function normalizeAnnotation(raw: unknown, fallbackDocId?: string): ReaderAnnotation | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Partial<ReaderAnnotation>
  const docId = typeof item.docId === 'string' && item.docId.trim() ? item.docId.trim() : (fallbackDocId ?? '')
  if (!docId || (fallbackDocId && docId !== fallbackDocId)) return null
  if (typeof item.id !== 'string' || !item.id.trim()) return null
  if (typeof item.quote !== 'string' || typeof item.note !== 'string') return null
  if (!isAnnotationColor(item.color)) return null
  if (item.side !== 'en' && item.side !== 'zh') return null

  const kind: AnnotationKind = VALID_KINDS.has(item.kind as AnnotationKind)
    ? (item.kind as AnnotationKind)
    : item.paraIdx === -1 && !item.quote.trim()
      ? 'doc-note'
      : 'highlight'
  const source: AnnotationSource = VALID_SOURCES.has(item.source as AnnotationSource)
    ? (item.source as AnnotationSource)
    : 'manual'
  const paraIdx = Number.isInteger(item.paraIdx) ? (item.paraIdx as number) : -1
  if (kind === 'highlight' && paraIdx < 0) return null

  const now = Date.now()
  const createdAt = typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : now
  const updatedAt = typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : createdAt
  const pageNumber =
    typeof item.pageNumber === 'number' && Number.isInteger(item.pageNumber) && item.pageNumber >= 1
      ? item.pageNumber
      : undefined
  const pairedQuote =
    typeof item.pairedQuote === 'string' && item.pairedQuote.trim()
      ? item.pairedQuote.trim().slice(0, 4000)
      : undefined
  const tags = extractNoteTags(item.note, Array.isArray(item.tags) ? item.tags : undefined)
  const anchor = normalizeAnchor(item.anchor)

  return {
    id: item.id.trim(),
    docId,
    kind,
    source,
    color: item.color,
    quote: item.quote.slice(0, 8000),
    ...(pairedQuote ? { pairedQuote } : {}),
    note: item.note.slice(0, 20000),
    paraIdx: kind === 'doc-note' ? -1 : paraIdx,
    ...(pageNumber !== undefined ? { pageNumber } : {}),
    side: item.side,
    ...(tags.length > 0 ? { tags } : {}),
    ...(item.resolved === true ? { resolved: true } : {}),
    ...(anchor ? { anchor } : {}),
    createdAt,
    updatedAt
  }
}

export function sortAnnotations(items: ReaderAnnotation[], order: 'position' | 'recent' = 'position'): ReaderAnnotation[] {
  const copy = [...items]
  if (order === 'recent') {
    return copy.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt)
  }
  return copy.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'doc-note' ? -1 : 1
    if (a.kind === 'doc-note') return b.updatedAt - a.updatedAt
    const pageA = a.pageNumber ?? Number.MAX_SAFE_INTEGER
    const pageB = b.pageNumber ?? Number.MAX_SAFE_INTEGER
    if (a.paraIdx !== b.paraIdx) return a.paraIdx - b.paraIdx
    if (pageA !== pageB) return pageA - pageB
    const offA = a.anchor?.startOffset ?? 0
    const offB = b.anchor?.startOffset ?? 0
    if (offA !== offB) return offA - offB
    return a.createdAt - b.createdAt
  })
}

function markdownTableCell(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim()
}

function blockquoteLines(text: string): string[] {
  return text
    .replace(/\r\n?/g, '\n')
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
}

function sourceBadgeLabel(source: AnnotationSource): string {
  if (source === 'selection-ask') return '划词问 AI 沉淀'
  if (source === 'assistant') return '助手沉淀'
  return ''
}

export function formatAnnotationLocation(item: ReaderAnnotation): string {
  if (item.kind === 'doc-note') return '全文笔记'
  const page = item.pageNumber ? `第 ${item.pageNumber} 页 · ` : ''
  return `${page}第 ${item.paraIdx + 1} 段 · ${item.side === 'en' ? '原文' : '译文'}`
}

/**
 * 将文档精读笔记格式化为 Markdown（支持标准 Markdown 与 Obsidian Callout 模板）。
 * 完整保留多行 Markdown / 公式批注、双语对照摘录与中文语义色标。
 */
export function formatAnnotationsMarkdown(
  doc: DocData,
  annotations: ReaderAnnotation[],
  options: { template?: AnnotationExportTemplate; includeTerms?: boolean } = {}
): string {
  const template = options.template ?? 'standard'
  const includeTerms = options.includeTerms ?? true
  const title = doc.profile?.title || doc.title || doc.name || '未命名文档'
  const summary = doc.profile?.summary?.trim() || '暂无文档简介。'
  const terms = doc.profile?.keyTerms ?? []
  const sorted = sortAnnotations(annotations, 'position')
  const docNotes = sorted.filter((item) => item.kind === 'doc-note')
  const highlights = sorted.filter((item) => item.kind !== 'doc-note')

  const lines: string[] = []
  if (template === 'obsidian') {
    const allTags = [...new Set(sorted.flatMap((item) => item.tags ?? []))]
    lines.push('---')
    lines.push(`title: "${title.replace(/"/g, '\\"')}"`)
    if (doc.profile?.domain) lines.push(`domain: "${doc.profile.domain.replace(/"/g, '\\"')}"`)
    lines.push(`annotations: ${sorted.length}`)
    lines.push(`exported: ${new Date().toISOString().slice(0, 10)}`)
    if (allTags.length > 0) {
      lines.push('tags:')
      for (const tag of allTags) lines.push(`  - ${tag}`)
    }
    lines.push('---', '')
  }

  lines.push(`# ${title} · 精读笔记`, '')
  lines.push(...blockquoteLines(summary), '')

  if (includeTerms && terms.length > 0) {
    lines.push('## 文档术语表', '', '| 原文 | 译文 | 备注 |', '| --- | --- | --- |')
    for (const term of terms) {
      lines.push(`| ${markdownTableCell(term.en)} | ${markdownTableCell(term.zh)} | ${markdownTableCell(term.note)} |`)
    }
    lines.push('')
  }

  if (docNotes.length > 0) {
    lines.push('## 全文总结与自由笔记', '')
    for (const item of docNotes) {
      const meta = ANNOTATION_COLOR_META[item.color]
      const src = sourceBadgeLabel(item.source)
      const header = [`### ${meta.label}（${meta.shortLabel}）`, src].filter(Boolean).join(' · ')
      lines.push(header, '')
      if (item.note.trim()) lines.push(item.note.trim(), '')
    }
  }

  lines.push('## 高亮与批注', '')
  if (highlights.length === 0 && docNotes.length === 0) {
    lines.push('暂无高亮或笔记。')
  } else if (highlights.length === 0) {
    lines.push('暂无正文划词高亮。')
  } else {
    for (const item of highlights) {
      const meta = ANNOTATION_COLOR_META[item.color]
      const location = formatAnnotationLocation(item)
      const src = sourceBadgeLabel(item.source)
      const status = item.color === 'blue' ? (item.resolved ? ' · 已解决' : ' · 待查') : ''
      const heading = [`### ${location}`, `${meta.label}（${meta.shortLabel}）${status}`, src]
        .filter(Boolean)
        .join(' · ')

      if (template === 'obsidian') {
        lines.push(`> [!${meta.obsidianCallout}] ${location} · ${meta.meaning}${status}${src ? ` · ${src}` : ''}`)
        for (const quoteLine of item.quote.replace(/\r\n?/g, '\n').trim().split('\n')) {
          lines.push(`> ${quoteLine}`)
        }
        if (item.pairedQuote?.trim()) {
          lines.push('>')
          lines.push(`> **${item.side === 'en' ? '对应译文' : '对应原文'}**：${item.pairedQuote.replace(/\r?\n/g, ' ').trim()}`)
        }
        lines.push('')
        if (item.note.trim()) lines.push(item.note.trim(), '')
      } else {
        lines.push(heading, '')
        lines.push(...blockquoteLines(item.quote), '')
        if (item.pairedQuote?.trim()) {
          lines.push(`- **${item.side === 'en' ? '对应译文' : '对应原文'}**：${item.pairedQuote.replace(/\r?\n/g, ' ').trim()}`)
        }
        if (item.tags && item.tags.length > 0) {
          lines.push(`- **标签**：${item.tags.map((tag) => `#${tag}`).join(' ')}`)
        }
        if (item.note.trim()) {
          lines.push('', item.note.trim())
        }
        lines.push('')
      }
    }
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}
