import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  extractNoteTags,
  normalizeAnnotation,
  rotateNormalizedPdfRects,
  sortAnnotations,
  type AnnotationUpdatePatch,
  type AnnotationUpsertInput,
  type ReaderAnnotation
} from '@shared/annotations'
import type { ParaPair, PdfPageRotation } from '@shared/types'
import * as docstore from './docstore'

const annotationsDir = (): string => join(app.getPath('userData'), 'data', 'annotations')

function annotationFilePath(docId: string): string {
  return join(annotationsDir(), `${docId}.json`)
}

function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp.${process.pid}.${randomUUID()}`
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf-8')
    renameSync(tmp, path)
  } catch (err) {
    try {
      unlinkSync(tmp)
    } catch {
      // 忽略临时文件清理失败
    }
    throw err
  }
}

export function listAnnotations(docId: string): ReaderAnnotation[] {
  const path = annotationFilePath(docId)
  if (!existsSync(path)) return []
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf-8'))
    if (!Array.isArray(parsed)) throw new Error('annotations file must be an array')
    return sortAnnotations(
      parsed
        .map((item) => normalizeAnnotation(item, docId))
        .filter((item): item is ReaderAnnotation => item !== null),
      'position'
    )
  } catch (err) {
    // 损坏文件改名备份而非直接删除，避免静默销毁用户历史笔记
    console.error('[annotationStore] 读取笔记文件失败，已备份损坏文件:', path, err)
    try {
      renameSync(path, `${path}.corrupt.${Date.now()}`)
    } catch {
      // 忽略备份失败
    }
    return []
  }
}

function saveAnnotationsFile(docId: string, items: ReaderAnnotation[]): ReaderAnnotation[] {
  const normalized = sortAnnotations(
    items
      .map((item) => normalizeAnnotation(item, docId))
      .filter((item): item is ReaderAnnotation => item !== null),
    'position'
  )
  const path = annotationFilePath(docId)
  if (normalized.length === 0) {
    if (existsSync(path)) {
      try {
        unlinkSync(path)
      } catch {
        // 忽略删除空文件失败
      }
    }
  } else {
    writeJsonAtomic(path, normalized)
  }
  docstore.setDocAnnotationCount(docId, normalized.length)
  return normalized
}

export function upsertAnnotation(input: AnnotationUpsertInput): ReaderAnnotation[] {
  const now = Date.now()
  const current = listAnnotations(input.docId)
  const existing = input.id ? current.find((item) => item.id === input.id) : undefined
  const id = existing?.id || input.id || `ann_${now.toString(36)}_${randomUUID().slice(0, 6)}`
  const candidate = normalizeAnnotation(
    {
      ...existing,
      ...input,
      id,
      docId: input.docId,
      kind: input.kind ?? existing?.kind ?? (input.paraIdx === -1 && !input.quote.trim() ? 'doc-note' : 'highlight'),
      source: input.source ?? existing?.source ?? 'manual',
      tags: extractNoteTags(input.note, input.tags),
      createdAt: existing?.createdAt ?? input.createdAt ?? now,
      updatedAt: now
    },
    input.docId
  )
  if (!candidate) {
    throw new Error('笔记数据无效，无法保存')
  }
  const next = existing
    ? current.map((item) => (item.id === id ? candidate : item))
    : [...current, candidate]
  return saveAnnotationsFile(input.docId, next)
}

export function updateAnnotation(docId: string, id: string, patch: AnnotationUpdatePatch): ReaderAnnotation[] {
  const current = listAnnotations(docId)
  const existing = current.find((item) => item.id === id)
  if (!existing) return current
  const nextNote = patch.note !== undefined ? patch.note : existing.note
  const explicitTags =
    patch.tags !== undefined ? patch.tags : patch.note === undefined ? existing.tags : undefined
  const nextTags = extractNoteTags(nextNote, explicitTags)
  const updated = normalizeAnnotation(
    {
      ...existing,
      ...patch,
      note: nextNote,
      tags: nextTags,
      updatedAt: Date.now()
    },
    docId
  )
  if (!updated) return current
  return saveAnnotationsFile(
    docId,
    current.map((item) => (item.id === id ? updated : item))
  )
}

export function deleteAnnotation(docId: string, id: string): ReaderAnnotation[] {
  const current = listAnnotations(docId)
  const next = current.filter((item) => item.id !== id)
  if (next.length === current.length) return current
  return saveAnnotationsFile(docId, next)
}

/** 幂等迁移旧版 localStorage 笔记至主进程磁盘存储，已存在的同 ID 记录保持不动 */
export function migrateAnnotations(docId: string, legacyItems: unknown[]): ReaderAnnotation[] {
  const current = listAnnotations(docId)
  const existingIds = new Set(current.map((item) => item.id))
  const additions: ReaderAnnotation[] = []
  for (const raw of legacyItems) {
    const normalized = normalizeAnnotation(raw, docId)
    if (!normalized || existingIds.has(normalized.id)) continue
    existingIds.add(normalized.id)
    additions.push(normalized)
  }
  if (additions.length === 0) {
    docstore.setDocAnnotationCount(docId, current.length)
    return current
  }
  return saveAnnotationsFile(docId, [...current, ...additions])
}

export function deleteDocAnnotations(docId: string): void {
  const path = annotationFilePath(docId)
  if (existsSync(path)) {
    try {
      unlinkSync(path)
    } catch (err) {
      console.warn('[annotationStore] 清理文档笔记文件失败:', path, err)
    }
  }
}

export function listAllAnnotations(): ReaderAnnotation[] {
  const dir = annotationsDir()
  if (!existsSync(dir)) return []
  const all: ReaderAnnotation[] = []
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue
    const docId = file.slice(0, -5)
    all.push(...listAnnotations(docId))
  }
  return sortAnnotations(all, 'recent')
}

export interface PdfPageRotationRemapInput {
  docId: string
  page: number
  deltaRotation: PdfPageRotation
  oldPairs: readonly ParaPair[]
  newPairs: readonly ParaPair[]
  pageInsertIndex: number
  pagePairCount: number
}

function normalizeMatchText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * 单页旋转重提取后同步文档批注：
 * - 目标页带 `pdfRects` 的高亮按增量旋转角变换至新页面坐标系；
 * - 所有受段数变化影响的批注按稳定段落 ID 重映射 `paraIdx`，目标页新段按摘录回退匹配。
 */
export function remapAnnotationsForPdfPageRotation(input: PdfPageRotationRemapInput): ReaderAnnotation[] {
  const current = listAnnotations(input.docId)
  if (current.length === 0) return current

  const newIndexById = new Map<string, number>()
  for (let i = 0; i < input.newPairs.length; i++) {
    newIndexById.set(input.newPairs[i].id, i)
  }

  const pageEnd = input.pageInsertIndex + input.pagePairCount
  let changed = false

  const next = current.map((item) => {
    const oldPair = item.paraIdx >= 0 ? input.oldPairs[item.paraIdx] : undefined
    const isTargetPage = (item.pageNumber ?? oldPair?.bbox?.page) === input.page

    let nextParaIdx = item.paraIdx
    if (item.kind !== 'doc-note') {
      const mapped =
        oldPair && (!isTargetPage || oldPair.bbox?.page === input.page) ? newIndexById.get(oldPair.id) : undefined
      if (mapped !== undefined) {
        nextParaIdx = mapped
      } else if (isTargetPage) {
        const needle = normalizeMatchText(item.quote).slice(0, 32)
        let matchedIdx = -1
        if (needle) {
          for (let i = input.pageInsertIndex; i < pageEnd; i++) {
            const pair = input.newPairs[i]
            const haystack = normalizeMatchText(item.side === 'zh' ? pair.zh : pair.en)
            if (haystack && haystack.includes(needle)) {
              matchedIdx = i
              break
            }
          }
        }
        nextParaIdx =
          matchedIdx >= 0
            ? matchedIdx
            : input.pagePairCount > 0
              ? input.pageInsertIndex
              : input.newPairs.length > 0
                ? Math.min(input.pageInsertIndex, input.newPairs.length - 1)
                : 0
      } else if (input.newPairs.length > 0) {
        nextParaIdx = Math.max(0, Math.min(item.paraIdx, input.newPairs.length - 1))
      } else {
        nextParaIdx = 0
      }
    }

    let nextAnchor = item.anchor
    if (isTargetPage && input.deltaRotation !== 0 && item.anchor?.pdfRects?.length) {
      nextAnchor = {
        ...item.anchor,
        pdfRects: rotateNormalizedPdfRects(item.anchor.pdfRects, input.deltaRotation)
      }
    }

    if (nextParaIdx === item.paraIdx && nextAnchor === item.anchor) return item
    changed = true
    return {
      ...item,
      paraIdx: nextParaIdx,
      ...(nextAnchor ? { anchor: nextAnchor } : {})
    }
  })

  return changed ? saveAnnotationsFile(input.docId, next) : current
}
