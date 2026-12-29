import {
  normalizeAnchor,
  normalizeAnnotation,
  sortAnnotations,
  type AnnotationColor,
  type AnnotationUpdatePatch,
  type AnnotationUpsertInput,
  type ReaderAnnotation
} from '@shared/annotations'
import type { ParaPair } from '@shared/types'

export type AnnotationKindFilter = 'all' | 'noted' | 'highlight-only' | 'ai' | 'questions' | 'doc-note'

export interface AnnotationFilterState {
  color: AnnotationColor | 'all'
  kind: AnnotationKindFilter
  tag: string
  query: string
  sortOrder: 'position' | 'recent'
}

export interface AnnotationChapterGroup {
  key: string
  title: string
  items: ReaderAnnotation[]
}

const STORAGE_PREFIX = 'reader-annotations:'

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

function legacyKey(docId: string): string {
  return `${STORAGE_PREFIX}${docId}`
}

export function loadAnnotations(docId: string): ReaderAnnotation[] {
  const store = storage()
  if (!store || !docId) return []
  try {
    const raw = store.getItem(legacyKey(docId))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) throw new Error('annotations must be an array')
    return parsed
      .map((item) => normalizeAnnotation(item, docId))
      .filter((item): item is ReaderAnnotation => item !== null)
  } catch {
    try {
      store.removeItem(legacyKey(docId))
    } catch {
      // 某些隐私模式下 localStorage 可能不可写
    }
    return []
  }
}

export function clearLegacyAnnotations(docId: string): void {
  const store = storage()
  if (!store || !docId) return
  try {
    store.removeItem(legacyKey(docId))
  } catch {
    // ignore
  }
}

export function resolveAnnotationParaIdx(pairs: ParaPair[], paraIdx: number, pageNumber?: number): number {
  if (paraIdx >= 0 || !pageNumber) return paraIdx
  return Math.max(0, pairs.findIndex((pair) => pair.bbox?.page === pageNumber))
}

/* ============ 主进程持久化异步桥接（自动无缝迁移旧版 localStorage） ============ */

export async function fetchDocAnnotations(docId: string): Promise<ReaderAnnotation[]> {
  if (!docId) return []
  const legacy = loadAnnotations(docId)
  if (legacy.length > 0) {
    const merged = await window.electronAPI.annotationsMigrate({ docId, items: legacy })
    clearLegacyAnnotations(docId)
    return merged
  }
  return window.electronAPI.annotationsList(docId)
}

export async function persistUpsertAnnotation(input: AnnotationUpsertInput): Promise<{
  list: ReaderAnnotation[]
  item: ReaderAnnotation | null
}> {
  const id = input.id || `ann_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  const payload: AnnotationUpsertInput = {
    ...input,
    id,
    ...(input.tags !== undefined ? { tags: [...input.tags] } : {}),
    ...(input.anchor !== undefined ? { anchor: normalizeAnchor(input.anchor) } : {})
  }
  const list = await window.electronAPI.annotationsUpsert(payload)
  return { list, item: list.find((entry) => entry.id === id) ?? null }
}

export async function persistUpdateAnnotation(
  docId: string,
  id: string,
  patch: AnnotationUpdatePatch
): Promise<ReaderAnnotation[]> {
  const plainPatch: AnnotationUpdatePatch = {
    ...patch,
    ...(patch.tags !== undefined ? { tags: [...patch.tags] } : {}),
    ...(patch.anchor !== undefined ? { anchor: normalizeAnchor(patch.anchor) } : {})
  }
  return window.electronAPI.annotationsUpdate({ docId, id, patch: plainPatch })
}

export async function persistDeleteAnnotation(docId: string, id: string): Promise<ReaderAnnotation[]> {
  return window.electronAPI.annotationsDelete({ docId, id })
}

export function copyAnnotationsMarkdown(markdown: string): Promise<void> {
  if (typeof window !== 'undefined' && typeof window.electronAPI?.writeClipboard === 'function') {
    window.electronAPI.writeClipboard(markdown)
    return Promise.resolve()
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(markdown)
  }
  return Promise.reject(new Error('当前环境不支持剪贴板'))
}

/** 格式化精读笔记的位置标签（全文笔记 / 页码 + 段落 + 可选栏位） */
export function formatAnnotationLocation(
  item: Pick<ReaderAnnotation, 'kind' | 'pageNumber' | 'paraIdx' | 'side'>,
  includeSide = true
): string {
  if (item.kind === 'doc-note') return '全文笔记'
  const page = item.pageNumber ? `P${item.pageNumber} · ` : ''
  const side = includeSide ? ` · ${item.side === 'en' ? '原文' : '译文'}` : ''
  return `${page}第 ${item.paraIdx + 1} 段${side}`
}

/** 统计当前文档标注中最常用的标签列表 */
export function collectAnnotationTags(annotations: readonly ReaderAnnotation[], limit = 12): string[] {
  const counts = new Map<string, number>()
  for (const item of annotations) {
    for (const tag of item.tags ?? []) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([tag]) => tag)
}

/** 按颜色、类型、标签与关键词筛选并排序精读笔记 */
export function filterAnnotations(
  annotations: readonly ReaderAnnotation[],
  filters: AnnotationFilterState
): ReaderAnnotation[] {
  const q = filters.query.trim().toLowerCase()
  const matched = annotations.filter((item) => {
    if (filters.color !== 'all' && item.color !== filters.color) return false
    if (filters.tag && !(item.tags ?? []).includes(filters.tag)) return false
    if (filters.kind === 'noted' && !item.note.trim()) return false
    if (filters.kind === 'highlight-only' && (item.kind === 'doc-note' || item.note.trim().length > 0)) return false
    if (filters.kind === 'ai' && item.source === 'manual') return false
    if (filters.kind === 'questions' && (item.color !== 'blue' || item.resolved)) return false
    if (filters.kind === 'doc-note' && item.kind !== 'doc-note') return false
    if (q) {
      const hay = `${item.quote}\n${item.pairedQuote ?? ''}\n${item.note}\n${(item.tags ?? []).join(' ')}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
  return sortAnnotations(matched, filters.sortOrder)
}

/** 按文档章节目录将精读笔记归组（未启用或按最近排序时返回单一平铺组） */
export function groupAnnotationsByChapter(
  annotations: readonly ReaderAnnotation[],
  outline: readonly { id: string; title: string; paraIdx: number }[],
  enabled: boolean,
  sortOrder: 'position' | 'recent'
): AnnotationChapterGroup[] {
  const chapters = outline
    .filter((item) => item.paraIdx >= 0)
    .sort((a, b) => a.paraIdx - b.paraIdx)
  if (!enabled || chapters.length === 0 || sortOrder !== 'position') {
    return [{ key: 'all', title: '', items: [...annotations] }]
  }
  const buckets = new Map<string, AnnotationChapterGroup>()
  const pushTo = (key: string, title: string, item: ReaderAnnotation): void => {
    const existing = buckets.get(key)
    if (existing) existing.items.push(item)
    else buckets.set(key, { key, title, items: [item] })
  }
  for (const item of annotations) {
    if (item.kind === 'doc-note') {
      pushTo('doc-notes', '全文笔记与总结', item)
      continue
    }
    let matchedTitle = '文档开头'
    let matchedKey = 'ch-start'
    for (const ch of chapters) {
      if (ch.paraIdx <= item.paraIdx) {
        matchedTitle = ch.title
        matchedKey = ch.id
      } else {
        break
      }
    }
    pushTo(matchedKey, matchedTitle, item)
  }
  return [...buckets.values()]
}

/** 构建面向 AI 助手的精读总结 / 疑问逐条解答提示词 */
export function buildAiAnnotationPrompt(
  mode: 'summary' | 'questions',
  annotations: readonly ReaderAnnotation[]
): string | null {
  const targetNotes =
    mode === 'questions'
      ? annotations.filter((item) => item.color === 'blue' && !item.resolved)
      : annotations
  if (targetNotes.length === 0) return null

  const digest = targetNotes
    .slice(0, 24)
    .map((item, idx) => {
      const loc =
        item.kind === 'doc-note'
          ? '全文笔记'
          : `${item.pageNumber ? `P${item.pageNumber} ` : ''}第${item.paraIdx + 1}段`
      const quote = item.quote.trim() ? `摘录「${item.quote.replace(/\s+/g, ' ').trim().slice(0, 140)}」` : ''
      const note = item.note.trim() ? `批注：${item.note.replace(/\s+/g, ' ').trim().slice(0, 200)}` : ''
      return `${idx + 1}. [${loc}] ${[quote, note].filter(Boolean).join('｜')}`
    })
    .join('\n')

  const header =
    mode === 'questions'
      ? '请逐条解答以下我标注为「疑问 / 待查」的精读笔记，结合文档内容给出清晰解答并标注段落或页码：'
      : '请基于以下我在本文档中的精读高亮与批注，整理成一份结构化的精读总结（核心论点、思考提炼与建议补读点）：'

  return `${header}\n\n${digest.slice(0, 1800)}`
}
