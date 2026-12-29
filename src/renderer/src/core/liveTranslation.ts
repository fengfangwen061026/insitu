import type { ImportProgressEvent } from '@shared/ipc'
import type { DocData } from '@shared/types'

export interface LiveTranslationApplyResult {
  matched: boolean
  changedPairs: number
  profileUpdated: boolean
  finished: boolean
  paused: boolean
}

/** 判断导入/翻译进度条目是否仍处于活跃执行中 */
export function isImportActive(entry?: { phase: string } | null): boolean {
  return Boolean(entry && entry.phase !== 'done' && entry.phase !== 'error')
}

/**
 * 将主进程推送的实时翻译事件无损合入当前打开的 DocData：
 * - 增量更新新译好的段落（保留原 bbox / fontSize / layoutType 等版面几何信息）
 * - 同步最新文档定位 profile、已译计数与翻译状态
 * - 原地修改响应式对象，触发流式双栏与 PDF 原位译文叠层精准刷新且不重置滚动位置
 */
export function applyLiveTranslationEvent(
  doc: DocData,
  event: ImportProgressEvent
): LiveTranslationApplyResult {
  if (doc.id !== event.docId) {
    return { matched: false, changedPairs: 0, profileUpdated: false, finished: false, paused: false }
  }

  let profileUpdated = false
  if (event.profile) {
    doc.profile = event.profile
    profileUpdated = true
  }

  let changedPairs = 0
  if (event.updatedPairs && event.updatedPairs.length > 0) {
    const indexById = new Map<string, number>()
    for (let i = 0; i < doc.pairs.length; i++) {
      indexById.set(doc.pairs[i].id, i)
    }
    for (const incoming of event.updatedPairs) {
      const idx = indexById.get(incoming.id)
      if (idx === undefined) continue
      const prev = doc.pairs[idx]
      doc.pairs[idx] = {
        ...prev,
        zh: incoming.zh,
        zhStatus: incoming.zhStatus,
        ...(incoming.sentences ? { sentences: incoming.sentences } : { sentences: undefined })
      }
      changedPairs++
    }
  }

  if (event.totalCount > 0) {
    doc.pairsCount = event.totalCount
  }
  if (changedPairs > 0) {
    doc.translatedCount = doc.pairs.filter((p) => p.zhStatus === 'done').length
  } else if (event.translatedCount > doc.translatedCount) {
    doc.translatedCount = event.translatedCount
  }

  let finished = false
  let paused = false
  if (event.phase === 'done') {
    doc.translationStatus = 'done'
    delete doc.translationError
    delete doc.translationErrorCode
    finished = true
  } else if (event.phase === 'error') {
    doc.translationStatus = 'paused'
    doc.translationError = event.translationError ?? event.message
    if (event.translationErrorCode) doc.translationErrorCode = event.translationErrorCode
    else delete doc.translationErrorCode
    paused = true
  } else {
    doc.translationStatus = 'running'
    if (event.translationError) {
      doc.translationError = event.translationError
      if (event.translationErrorCode) doc.translationErrorCode = event.translationErrorCode
      else delete doc.translationErrorCode
      paused = true
    } else {
      delete doc.translationError
      delete doc.translationErrorCode
    }
  }

  return { matched: true, changedPairs, profileUpdated, finished, paused }
}
