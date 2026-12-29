import { BrowserWindow } from 'electron'
import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { getAppErrorCode } from '@shared/appErrors'
import { resolveDocPdfPath } from '@shared/formats'
import {
  DEFAULT_TRANSLATE_CONCURRENCY,
  type ImportProgressEvent
} from '@shared/ipc'
import type { DocData, DocMeta, ParaPair, PdfPageInfo, PdfPageRotation } from '@shared/types'
import { EMPTY_PROFILE, normalizePdfRotation, PDF_LAYOUT_VERSION, ROOT_FOLDER } from '@shared/types'
import { extractPdfSinglePage, extractPdfText, type ExtractPdfOptions } from '../parsers/pdf'
import { remapAnnotationsForPdfPageRotation, type PdfPageRotationRemapInput } from '../storage/annotationStore'
import * as store from '../storage/docstore'
import { getTranslateConcurrency, getTranslationBehavior } from '../storage/settings'
import {
  getCachedProfile,
  getCachedSentencesTranslation,
  getCachedTranslation,
  glossaryHash,
  normalizeCacheText,
  setCachedProfile,
  setCachedTranslation,
  termMatchesSource
} from './translationCache'
import { convertDocumentForImport } from './converter'
import { formatImportErrorMessage, recordImportError, type ImportLogStage } from './importLog'
import {
  BatchFormatError,
  generateProfile,
  getRetryAfterMs,
  isAbortError,
  isNonRetryableLlmError,
  isRateLimitError,
  isUntranslatableText,
  sampleTextForProfile,
  shouldRotateIdempotencyKey,
  splitSentences,
  translateLabels,
  translateParagraph,
  translateParagraphBatch,
  type BatchTranslateItem
} from './llm'

const DEFAULT_BATCH_MAX_PAIRS = 8
const DEFAULT_BATCH_MAX_CHARS = 1800
const DEFAULT_BATCH_MAX_SENTENCES = 24
const WARMED_BATCH_MAX_PAIRS = 12
const WARMED_BATCH_MAX_CHARS = 2800
const WARMED_BATCH_MAX_SENTENCES = 32
const FIGURE_LABEL_CHUNK_SIZE = 60
const FIGURE_TEXT_CACHE_SCOPE = 'figure-text'
const MAX_IMPORT_FILE_BYTES = 150 * 1024 * 1024

/** 按 docId 去重，避免同一文档在后台导入队列或续翻时被并发重复翻译 */
const activeTranslations = new Map<string, Promise<void>>()

/** 按 docId 互斥单页旋转重建与整篇版面重建，避免与翻译或并发重建脏写 */
const activeLayoutOps = new Set<string>()

/** 多文档导入时的文档级串行后台队列，避免多文件叠加并发触发上游限流 */
let backgroundQueueTail: Promise<void> = Promise.resolve()
let queuedBackgroundJobs = 0

const translationControllers = new Map<string, AbortController>()

function getController(docId: string): AbortController {
  const existing = translationControllers.get(docId)
  if (existing) return existing
  const controller = new AbortController()
  translationControllers.set(docId, controller)
  return controller
}

function isTranslationCancelled(docId: string): boolean {
  return translationControllers.get(docId)?.signal.aborted ?? false
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

function clonePairForEvent(pair: ParaPair): ParaPair {
  return {
    ...pair,
    ...(pair.sentences ? { sentences: pair.sentences.map((s) => ({ ...s })) } : {})
  }
}

export function genDocId(): string {
  return 'doc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

/* ============ 进度推送 ============ */

function emit(
  docId: string,
  phase: ImportProgressEvent['phase'],
  pct: number,
  message: string,
  translatedCount = 0,
  totalCount = 0,
  extra?: Pick<ImportProgressEvent, 'updatedPairs' | 'profile' | 'translationError' | 'translationErrorCode'>
): void {
  const payload: ImportProgressEvent = {
    docId,
    phase,
    pct,
    message,
    translatedCount,
    totalCount,
    ...extra
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('import:progress', payload)
    }
  }
}

/* ============ 导入 pipeline ============ */

export interface ImportFileOptions {
  /** 解析落盘后立即返回 DocMeta，将文档定位与翻译放进后台队列异步执行（边翻边看） */
  background?: boolean
  /** 跳过同内容文档的去重保护 */
  forceReimport?: boolean
  /** 显式覆盖“导入后自动开始翻译”设置（默认读取用户偏好） */
  autoTranslate?: boolean
}

export async function importFile(
  path: string,
  folderId: string = ROOT_FOLDER,
  options: ImportFileOptions = {}
): Promise<DocMeta> {
  const docId = genDocId()
  let sourceSha256: string | undefined
  try {
    const stat = statSync(path)
    if (stat.isFile()) {
      if (stat.size > MAX_IMPORT_FILE_BYTES) {
        throw new Error('文件超过 150 MB，无法安全导入')
      }
      sourceSha256 = createHash('sha256').update(readFileSync(path)).digest('hex')
    } else if (!stat.isDirectory()) {
      throw new Error('只支持导入普通文件')
    }
  } catch (err) {
    recordImportError('convert', { docId, filePath: path, folderId }, err)
    const message = (err as NodeJS.ErrnoException)?.code === 'ENOENT'
      ? '找不到要导入的文件'
      : formatImportErrorMessage(err, 'convert')
    emit(docId, 'error', 0, message)
    throw new Error(message)
  }
  if (sourceSha256 && !options.forceReimport) {
    const duplicate = store.listDocs().find((item) => (item as DocMeta & { sourceSha256?: string }).sourceSha256 === sourceSha256)
    if (duplicate) return duplicate
  }
  emit(docId, 'convert', 2, '正在识别文件格式…')

  const targetPdfPath = store.getConvertedPdfPath(docId)
  let converted: Awaited<ReturnType<typeof convertDocumentForImport>>
  let effectivePdfPath: string | undefined
  let isConvertedPdf = false

  let title: string
  let paragraphs: string[]
  let geoPairs: ParaPair[] | undefined
  let pdfPages: PdfPageInfo[] | undefined
  let stage: Extract<ImportLogStage, 'convert' | 'parse' | 'save'> = 'convert'
  let doc: DocData
  let pairs: ParaPair[]
  let shouldAutoTranslate: boolean

  try {
    converted = await convertDocumentForImport(path, {
      targetPdfPath,
      onStatus: (message) => emit(docId, 'convert', 4, message)
    })

    isConvertedPdf = Boolean(converted.pdfPath && converted.pdfPath !== path)
    effectivePdfPath = converted.pdfPath
    stage = 'parse'

    if (effectivePdfPath) {
      const parseMsg = isConvertedPdf
        ? '格式转换完成，正在解析版面…'
        : '正在解析 PDF 版面…'
      emit(docId, 'parse', 6, parseMsg)
      const r = await extractPdfText(effectivePdfPath)
      const extractedTitle = r.title?.trim()
      // 转换缓存文件名为 doc_xxx.pdf；若提取器回退到该文件名，则改用原文件名/解析标题
      title =
        isConvertedPdf && (!extractedTitle || extractedTitle === basename(effectivePdfPath))
          ? (converted.titleHint || basename(path))
          : (extractedTitle || converted.titleHint || basename(path))
      paragraphs = r.paragraphs
      geoPairs = r.pairs
      pdfPages = r.pages
    } else {
      emit(docId, 'parse', 6, '正在整理文档段落…')
      title = converted.title || basename(path)
      paragraphs = converted.paragraphs ?? []
    }

    // 无文本层的扫描 PDF / 图片转换 PDF 仍可作为原页阅读；译文段落为空，但页面图片/图表由 PDF canvas 保留。
    if (paragraphs.length === 0 && !(effectivePdfPath && pdfPages?.length)) {
      throw new Error('文件为空或无法解析出段落')
    }

    stage = 'save'
    pairs =
      geoPairs ?? paragraphs.map((en, i) => ({ id: `p${i}`, en, zh: '', zhStatus: 'pending' as const }))
    const resolvedFolderId = store.resolveFolderId(folderId)
    shouldAutoTranslate = options.autoTranslate ?? getTranslationBehavior().autoTranslateOnImport
    doc = {
      id: docId,
      title,
      name: basename(path),
      sourcePath: path,
      folderId: resolvedFolderId,
      sourceFormat: converted.sourceFormat,
      ...(isConvertedPdf && effectivePdfPath ? { convertedPdfPath: effectivePdfPath } : {}),
      ...(converted.engine ? { conversionEngine: converted.engine } : {}),
      direction: 'en-zh',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      pct: 0,
      lastParaIdx: 0,
      lastParaId: pairs[0]?.id ?? '',
      offsetRatio: 0,
      readMask: [],
      profile: null,
      pairsCount: pairs.length,
      translatedCount: 0,
      translationStatus: shouldAutoTranslate ? 'running' : (pairs.length > 0 ? 'pending' : 'done'),
      layoutVersion: effectivePdfPath ? PDF_LAYOUT_VERSION : undefined,
      pairs,
      // 页面尺寸独立于文本层：扫描型/图片型 PDF 没有 geoPairs，也必须保留原页 canvas。
      ...(pdfPages ? { pdfPages } : {})
    }
    if (sourceSha256) Object.assign(doc, { sourceSha256 })
    store.saveDoc(doc)
  } catch (err) {
    if (existsSync(targetPdfPath)) {
      try {
        unlinkSync(targetPdfPath)
      } catch {
        // 清理失败不影响主错误抛出
      }
    }
    recordImportError(stage, { docId, filePath: path, folderId }, err)
    const userMessage = formatImportErrorMessage(err, stage)
    emit(docId, 'error', 0, userMessage)
    if (err instanceof Error && err.message === userMessage) {
      throw err
    }
    throw new Error(userMessage)
  }

  emit(docId, 'parse', 10, `解析完成：${pairs.length} 个段落`, 0, pairs.length)

  if (!shouldAutoTranslate) {
    emit(docId, 'done', 100, '导入完成（未开启自动翻译，可按需点击翻译）', 0, pairs.length)
    return store.toMeta(doc)
  }

  if (options.background) {
    enqueueBackgroundImport(doc.id, paragraphs, pairs.length)
    return store.toMeta(doc)
  }

  await runTrackedImportFinish(doc, paragraphs)
  return store.toMeta(store.getDoc(doc.id) ?? doc)
}

function enqueueBackgroundImport(docId: string, paragraphs: string[], totalCount: number): void {
  const waitingBehindOthers = queuedBackgroundJobs > 0
  queuedBackgroundJobs++
  getController(docId)
  if (waitingBehindOthers) {
    emit(docId, 'profile', 12, '已加入后台翻译队列，可直接打开阅读…', 0, totalCount)
  }

  const jobPromise = backgroundQueueTail
    .catch(() => {})
    .then(async () => {
      const latest = store.getDoc(docId)
      if (!latest) return
      if (isTranslationCancelled(docId)) {
        markTranslationPaused(latest)
        emit(docId, 'error', translatePct(latest), '翻译已暂停', latest.translatedCount, latest.pairsCount)
        return
      }
      await finishImportPipeline(latest, paragraphs)
    })
    .catch((err) => {
      const detail = err instanceof Error ? err.message : String(err)
      const errorCode = getAppErrorCode(err)
      console.error('[import] 后台翻译异常:', docId, detail)
      recordImportError('background-translate', { docId }, err)
      const latest = store.getDoc(docId)
      if (!latest) return
      latest.translationStatus = 'paused'
      latest.translationError = detail
      if (errorCode) latest.translationErrorCode = errorCode
      else delete latest.translationErrorCode
      store.patchDoc(docId, (d) => {
        d.translationStatus = 'paused'
        d.translationError = detail
        if (errorCode) d.translationErrorCode = errorCode
        else delete d.translationErrorCode
      })
      emit(docId, 'error', translatePct(latest), detail, latest.translatedCount, latest.pairsCount, {
        translationError: detail,
        ...(errorCode ? { translationErrorCode: errorCode } : {})
      })
    })
    .finally(() => {
      queuedBackgroundJobs = Math.max(0, queuedBackgroundJobs - 1)
      if (activeTranslations.get(docId) === jobPromise) {
        activeTranslations.delete(docId)
      }
      translationControllers.delete(docId)
    })

  activeTranslations.set(docId, jobPromise)
  backgroundQueueTail = jobPromise
}

async function runTrackedImportFinish(doc: DocData, paragraphs: string[]): Promise<void> {
  getController(doc.id)
  const jobPromise = finishImportPipeline(doc, paragraphs)
  activeTranslations.set(doc.id, jobPromise)
  try {
    await jobPromise
  } finally {
    if (activeTranslations.get(doc.id) === jobPromise) {
      activeTranslations.delete(doc.id)
    }
    translationControllers.delete(doc.id)
  }
}

function markTranslationPaused(doc: DocData): void {
  doc.translationStatus = 'paused'
  delete doc.translationError
  delete doc.translationErrorCode
  store.patchDoc(doc.id, (latest) => {
    latest.translatedCount = doc.translatedCount
    latest.translationStatus = 'paused'
    delete latest.translationError
    delete latest.translationErrorCode
  })
}

function emitTerminalProgress(
  doc: DocData,
  doneMessage: string,
  aborted: boolean,
  rangeOnly = false
): void {
  if (!store.getDoc(doc.id)) return
  if (doc.translationStatus === 'done') {
    emit(doc.id, 'done', 100, doneMessage, doc.translatedCount, doc.pairsCount)
  } else if (aborted) {
    emit(doc.id, 'error', translatePct(doc), '翻译已暂停', doc.translatedCount, doc.pairsCount)
  } else if (rangeOnly && !doc.translationError) {
    emit(doc.id, 'done', translatePct(doc), doneMessage, doc.translatedCount, doc.pairsCount)
  } else {
    const errMsg = doc.translationError ?? '翻译未完成，可稍后续翻'
    emit(doc.id, 'error', translatePct(doc), errMsg, doc.translatedCount, doc.pairsCount, {
      translationError: errMsg,
      ...(doc.translationErrorCode ? { translationErrorCode: doc.translationErrorCode } : {})
    })
  }
}

async function ensureDocProfile(
  doc: DocData,
  paragraphs: string[],
  controller: AbortController,
  skipMessage?: string
): Promise<boolean> {
  const hasTranslatableBody = paragraphs.some((p) => !isUntranslatableText(p))
  if (!hasTranslatableBody) {
    if (skipMessage) {
      emit(doc.id, 'profile', 25, skipMessage, doc.translatedCount, doc.pairsCount)
    }
    return true
  }
  try {
    const fullText = paragraphs.join('\n\n')
    const sampled = sampleTextForProfile(fullText)
    const cachedProfile = getCachedProfile(sampled)
    if (cachedProfile) {
      doc.profile = cachedProfile
    } else {
      emit(doc.id, 'profile', 15, '正在通读全文并生成文档概览…', doc.translatedCount, doc.pairsCount)
      doc.profile = await generateProfile(fullText, controller.signal)
      setCachedProfile(sampled, doc.profile)
    }
    if (
      !store.patchDoc(doc.id, (latest) => {
        latest.profile = doc.profile
      })
    ) {
      return false
    }
    emit(
      doc.id,
      'profile',
      25,
      `${cachedProfile ? '命中文档概览缓存' : '文档概览已生成'}：${doc.profile.domain}`,
      doc.translatedCount,
      doc.pairsCount,
      { profile: doc.profile }
    )
    return true
  } catch (err) {
    if (controller.signal.aborted || isAbortError(err)) {
      return false
    }
    if (isNonRetryableLlmError(err)) {
      pauseTranslationWithError(doc, err, true)
      return false
    }
    emit(
      doc.id,
      'profile',
      25,
      `文档定位失败（${err instanceof Error ? err.message : '未知错误'}），将无术语表翻译`,
      doc.translatedCount,
      doc.pairsCount
    )
    return true
  }
}

async function finishImportPipeline(doc: DocData, paragraphs: string[]): Promise<void> {
  const docId = doc.id
  const controller = getController(docId)
  if (controller.signal.aborted) {
    markTranslationPaused(doc)
    emitTerminalProgress(doc, '导入完成', true)
    return
  }

  // ② 文档定位（/init 式全篇速读；无英文正文时跳过以节省无效请求）
  const canContinue = await ensureDocProfile(doc, paragraphs, controller, '文档无英文正文，跳过文档定位')
  if (controller.signal.aborted) {
    markTranslationPaused(doc)
    emitTerminalProgress(doc, '导入完成', true)
    return
  }
  if (!canContinue) {
    emitTerminalProgress(doc, '导入完成', false)
    return
  }

  // ③ 逐段翻译（结合定位；按批增量落盘并实时推送译文）
  await runTranslateRemaining(doc)
  emitTerminalProgress(doc, '导入完成', controller.signal.aborted)
}

/** Rebuild an existing PDF (or auto-converted PDF) into line/text-box units without translating prose paragraphs. */
export async function rebuildPdfLayout(docId: string): Promise<DocData | null> {
  if (activeTranslations.has(docId)) {
    throw new Error('文档正在翻译中，请等待翻译完成后再重建 PDF 版面')
  }
  if (activeLayoutOps.has(docId)) {
    throw new Error('该文档正在更新 PDF 版面，请稍候再试')
  }
  const doc = store.getDoc(docId)
  const pdfPath = doc ? resolveDocPdfPath(doc) : null
  if (!doc || !pdfPath) return doc
  if (!existsSync(pdfPath)) {
    throw new Error('找不到原 PDF 文件，无法重建版面')
  }
  activeLayoutOps.add(docId)
  try {
    const extracted = await extractPdfText(pdfPath)
    const oldByKey = new Map<string, ParaPair>()
    for (const p of doc.pairs) {
      const kind = p.layoutType === 'figure-text' ? FIGURE_TEXT_CACHE_SCOPE : 'body'
      const key = `${p.bbox?.page ?? ''}|${kind}|${p.en}`
      const existing = oldByKey.get(key)
      if (!existing || (existing.zhStatus !== 'done' && p.zhStatus === 'done')) {
        oldByKey.set(key, p)
      }
    }
    const profile = doc.profile ?? EMPTY_PROFILE
    const behavior = getTranslationBehavior()
    const pairs = (extracted.pairs ?? []).map((p, i) => {
      const kind = p.layoutType === 'figure-text' ? FIGURE_TEXT_CACHE_SCOPE : 'body'
      const old = oldByKey.get(`${p.bbox?.page ?? ''}|${kind}|${p.en}`)
      if (old && old.zhStatus === 'done') {
        return {
          ...p,
          id: `p${i}`,
          zh: old.zh,
          zhStatus: 'done' as const,
          ...(old.sentences ? { sentences: old.sentences } : {})
        }
      }
      if (isUntranslatableText(p.en)) {
        return { ...p, id: `p${i}`, zh: p.en.trim(), zhStatus: 'done' as const }
      }
      const cachedSentences = findCachedPairSentences(p, profile, behavior)
      if (cachedSentences) {
        if (p.layoutType === 'figure-text') {
          return { ...p, id: `p${i}`, zh: cachedSentences[0], zhStatus: 'done' as const }
        }
        const pairCopy: ParaPair = { ...p, id: `p${i}` }
        applyTranslationResult(pairCopy, { sentences: cachedSentences })
        return pairCopy
      }
      return { ...p, id: `p${i}`, zh: '', zhStatus: 'pending' as const }
    })
    const pending = pairs.filter((p) => p.zhStatus !== 'done').length
    return store.patchDoc(docId, (latest) => {
      latest.pairs = pairs
      latest.pairsCount = pairs.length
      latest.translatedCount = pairs.length - pending
      latest.layoutVersion = PDF_LAYOUT_VERSION
      latest.pdfPages = extracted.pages ?? latest.pdfPages
      latest.translationStatus = pending > 0 ? 'paused' : 'done'
      if (pending > 0) latest.translationError = `PDF 版面已重建，${pending} 个文本框待翻译`
      else delete latest.translationError
      delete latest.translationErrorCode
      latest.lastParaIdx = 0
      latest.lastParaId = pairs[0]?.id ?? ''
    })
  } finally {
    activeLayoutOps.delete(docId)
  }
}

export interface RotatePdfPageOptions extends ExtractPdfOptions {
  /** 是否对目标页新增未译段落自动触发增量翻译（默认 true） */
  translatePending?: boolean
}

function nextUniquePairId(usedIds: Set<string>, startSeq: { value: number }): string {
  while (usedIds.has(`p${startSeq.value}`)) startSeq.value++
  const id = `p${startSeq.value++}`
  usedIds.add(id)
  return id
}

/**
 * 仅对目标单页按指定旋转角重新解析文本层与正向 OCR：
 * - 保留其他所有页的 pairs、译文与笔记不受影响；
 * - 新提取的该页段落优先按 `${page}|${en}` 与本地翻译缓存复用已有译文；
 * - 仅对目标页新增未译段落触发增量翻译；运行翻译任务期间拒绝操作防止脏写。
 */
export async function rotatePdfPage(
  docId: string,
  page: number,
  rotation: PdfPageRotation,
  options: RotatePdfPageOptions = {}
): Promise<DocData | null> {
  if (activeTranslations.has(docId)) {
    throw new Error('文档正在翻译中，请先暂停或等待翻译完成后再调整页面方向')
  }
  if (activeLayoutOps.has(docId)) {
    throw new Error('该文档正在处理页面版面，请稍候再试')
  }
  const doc = store.getDoc(docId)
  if (!doc) throw new Error('文档不存在')
  const pdfPath = resolveDocPdfPath(doc)
  if (!pdfPath) throw new Error('当前文档不支持 PDF 页面旋转')
  if (!existsSync(pdfPath)) throw new Error('找不到原 PDF 文件，无法重新识别该页')
  if (doc.pdfPages?.length && (page < 1 || page > doc.pdfPages.length)) {
    throw new Error('页码超出 PDF 总页数范围')
  }

  const targetRotation = normalizePdfRotation(rotation)
  let pendingOnPage = 0
  let updated: DocData | null = null
  const annotationRemap: { value?: PdfPageRotationRemapInput } = {}

  activeLayoutOps.add(docId)
  try {
    const extracted = await extractPdfSinglePage(pdfPath, page, targetRotation, {
      ocrMode: options.ocrMode,
      ocrExtractor: options.ocrExtractor
    })

    const behavior = getTranslationBehavior()
    updated = store.patchDoc(docId, (latest) => {
      const prevPageInfo = latest.pdfPages?.find((item) => item.page === page)
      const prevRotation = normalizePdfRotation(prevPageInfo?.rotation ?? extracted.nativeRotation)
      const deltaRotation = normalizePdfRotation(targetRotation - prevRotation)
      const oldPairsSnapshot = latest.pairs
      const profile = latest.profile ?? EMPTY_PROFILE
      const oldPagePairs = latest.pairs.filter((p) => p.bbox?.page === page)
      const oldByKey = new Map<string, ParaPair>()
      for (const p of oldPagePairs) {
        const kind = p.layoutType === 'figure-text' ? FIGURE_TEXT_CACHE_SCOPE : 'body'
        const key = `${page}|${kind}|${p.en}`
        const existing = oldByKey.get(key)
        if (!existing || (existing.zhStatus !== 'done' && p.zhStatus === 'done')) {
          oldByKey.set(key, p)
        }
      }

      const otherPairs = latest.pairs.filter((p) => p.bbox?.page !== page)
      const usedIds = new Set(otherPairs.map((p) => p.id))
      let maxNum = 0
      for (const p of latest.pairs) {
        const m = /^p(\d+)$/.exec(p.id)
        if (m) maxNum = Math.max(maxNum, Number(m[1]) + 1)
      }
      const seq = { value: Math.max(maxNum, latest.pairs.length) }

      const nextPagePairs: ParaPair[] = extracted.pairs.map((rawPair) => {
        const kind = rawPair.layoutType === 'figure-text' ? FIGURE_TEXT_CACHE_SCOPE : 'body'
        const old = oldByKey.get(`${page}|${kind}|${rawPair.en}`)
        const id = old && !usedIds.has(old.id) ? (usedIds.add(old.id), old.id) : nextUniquePairId(usedIds, seq)
        if (old && old.zhStatus === 'done') {
          return {
            ...rawPair,
            id,
            zh: old.zh,
            zhStatus: 'done' as const,
            ...(old.sentences ? { sentences: old.sentences } : {})
          }
        }
        if (isUntranslatableText(rawPair.en)) {
          return { ...rawPair, id, zh: rawPair.en.trim(), zhStatus: 'done' as const }
        }
        const cachedSentences = findCachedPairSentences(rawPair, profile, behavior)
        if (cachedSentences) {
          if (rawPair.layoutType === 'figure-text') {
            return { ...rawPair, id, zh: cachedSentences[0], zhStatus: 'done' as const }
          }
          const pairCopy: ParaPair = { ...rawPair, id }
          applyTranslationResult(pairCopy, { sentences: cachedSentences })
          return pairCopy
        }
        return { ...rawPair, id, zh: '', zhStatus: 'pending' as const }
      })

      pendingOnPage = nextPagePairs.filter((p) => p.zhStatus !== 'done').length

      // 在保持整篇页序的位置插入新提取的单页段落，绝不扰动其余页顺序与 ID
      let insertAt = otherPairs.findIndex((p) => (p.bbox?.page ?? 0) > page)
      if (insertAt < 0) insertAt = otherPairs.length
      const nextPairs = [
        ...otherPairs.slice(0, insertAt),
        ...nextPagePairs,
        ...otherPairs.slice(insertAt)
      ]

      const nextPdfPages = latest.pdfPages ? [...latest.pdfPages] : []
      const pageIdx = nextPdfPages.findIndex((item) => item.page === page)
      if (pageIdx >= 0) nextPdfPages[pageIdx] = extracted.pageInfo
      else {
        nextPdfPages.push(extracted.pageInfo)
        nextPdfPages.sort((a, b) => a.page - b.page)
      }

      // 按稳定段落 ID 重映射阅读标记与当前位置，避免目标页段数增减导致后续页索引错位
      const newIndexById = new Map<string, number>()
      for (let i = 0; i < nextPairs.length; i++) newIndexById.set(nextPairs[i].id, i)

      const oldReadMask = latest.readMask ?? []
      let targetPageWasRead = false
      const remappedReadMask = new Set<number>()
      for (const oldIdx of oldReadMask) {
        const oldPair = latest.pairs[oldIdx]
        if (!oldPair) continue
        if (oldPair.bbox?.page === page) targetPageWasRead = true
        const mapped = newIndexById.get(oldPair.id)
        if (mapped !== undefined) remappedReadMask.add(mapped)
      }
      if (targetPageWasRead) {
        for (let i = insertAt; i < insertAt + nextPagePairs.length; i++) {
          remappedReadMask.add(i)
        }
      }

      const prevAnchorId = latest.lastParaId || latest.pairs[latest.lastParaIdx]?.id || ''
      const mappedAnchorIdx = prevAnchorId ? newIndexById.get(prevAnchorId) : undefined
      const firstTargetPageIdx = nextPagePairs.length > 0 ? insertAt : -1
      let nextLastParaIdx = 0
      if (mappedAnchorIdx !== undefined && nextPairs[mappedAnchorIdx]?.bbox?.page === page) {
        nextLastParaIdx = mappedAnchorIdx
      } else if (firstTargetPageIdx >= 0) {
        nextLastParaIdx = firstTargetPageIdx
      } else if (mappedAnchorIdx !== undefined) {
        nextLastParaIdx = mappedAnchorIdx
      } else if (nextPairs.length > 0) {
        nextLastParaIdx = Math.max(0, Math.min(insertAt, nextPairs.length - 1))
      }

      latest.pairs = nextPairs
      latest.pairsCount = nextPairs.length
      latest.translatedCount = nextPairs.filter((p) => p.zhStatus === 'done').length
      latest.pdfPages = nextPdfPages
      latest.layoutVersion = PDF_LAYOUT_VERSION
      latest.lastPdfPage = page
      latest.readMask = [...remappedReadMask].sort((a, b) => a - b)
      latest.lastParaIdx = nextLastParaIdx
      latest.lastParaId = nextPairs[nextLastParaIdx]?.id ?? ''
      if (latest.translatedCount >= latest.pairsCount) {
        latest.translationStatus = 'done'
        delete latest.translationError
        delete latest.translationErrorCode
      } else if (pendingOnPage > 0) {
        latest.translationStatus = 'paused'
        delete latest.translationError
        delete latest.translationErrorCode
      }

      annotationRemap.value = {
        docId,
        page,
        deltaRotation,
        oldPairs: oldPairsSnapshot,
        newPairs: nextPairs,
        pageInsertIndex: insertAt,
        pagePairCount: nextPagePairs.length
      }
    })
    if (annotationRemap.value) {
      remapAnnotationsForPdfPageRotation(annotationRemap.value)
    }
  } finally {
    activeLayoutOps.delete(docId)
  }

  if (!updated) return null
  if (pendingOnPage > 0 && options.translatePending !== false) {
    return translateDocumentRange(docId, { startPage: page, endPage: page })
  }
  return updated
}

export interface TranslationBatchOptions {
  maxPairsPerBatch?: number
  maxCharsPerBatch?: number
  maxSentencesPerBatch?: number
}

/** 按阅读顺序将待翻译段落打包为上下文连续的批次；默认首屏首批小体积预热，后续批次适度放大以降低尾块 miss 与协议开销 */
export function buildTranslationBatches(
  pairs: readonly ParaPair[],
  pendingIndices: readonly number[],
  options: TranslationBatchOptions = {}
): number[][] {
  const hasExplicitLimits =
    options.maxPairsPerBatch !== undefined ||
    options.maxCharsPerBatch !== undefined ||
    options.maxSentencesPerBatch !== undefined
  const firstMaxPairs = Math.max(1, options.maxPairsPerBatch ?? DEFAULT_BATCH_MAX_PAIRS)
  const firstMaxChars = Math.max(200, options.maxCharsPerBatch ?? DEFAULT_BATCH_MAX_CHARS)
  const firstMaxSentences = Math.max(1, options.maxSentencesPerBatch ?? DEFAULT_BATCH_MAX_SENTENCES)

  const batches: number[][] = []
  let current: number[] = []
  let currentChars = 0
  let currentSentences = 0

  for (const idx of pendingIndices) {
    const pair = pairs[idx]
    if (!pair) continue
    const chars = pair.en.length
    const sentCount = Math.max(1, splitSentences(pair.en).length)
    const useWarmedLimits = !hasExplicitLimits && batches.length >= 1
    const maxPairs = useWarmedLimits ? WARMED_BATCH_MAX_PAIRS : firstMaxPairs
    const maxChars = useWarmedLimits ? WARMED_BATCH_MAX_CHARS : firstMaxChars
    const maxSentences = useWarmedLimits ? WARMED_BATCH_MAX_SENTENCES : firstMaxSentences

    if (
      current.length > 0 &&
      (current.length >= maxPairs ||
        currentChars + chars > maxChars ||
        currentSentences + sentCount > maxSentences)
    ) {
      batches.push(current)
      current = []
      currentChars = 0
      currentSentences = 0
    }

    current.push(idx)
    currentChars += chars
    currentSentences += sentCount
  }

  if (current.length > 0) {
    batches.push(current)
  }
  return batches
}

export interface ConcurrentRunOptions<T> {
  concurrency?: number
  /** 任务数 >= 3 且并发 > 1 时，先单发首个任务预热上游前缀缓存，再放开并发 */
  warmupFirst?: boolean
  maxConsecutiveFailures?: number
  shouldStop?: () => boolean
  worker: (task: T, controls: { notifyRateLimit: (delayMs?: number) => void }) => Promise<void>
  onTaskError?: (task: T, err: unknown, consecutiveFailures: number, fatal: boolean) => void
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

export interface ConcurrentRunResult {
  completed: number
  failed: number
  stoppedEarly: boolean
  fatalError?: unknown
  lastError?: unknown
}

/**
 * 受控并发任务调度器：
 * - 固定最大并发上限，避免打满接口配额；
 * - 遇到 429 限流自动减半并发并施加全局冷却退避，连续成功后平滑恢复；
 * - 遇到鉴权/404/未配置等致命错误或连续失败达阈值时立即止损并等待在飞任务收尾。
 */
export async function runConcurrentTasks<T>(
  tasks: readonly T[],
  options: ConcurrentRunOptions<T>
): Promise<ConcurrentRunResult> {
  if (tasks.length === 0) {
    return { completed: 0, failed: 0, stoppedEarly: false }
  }

  const maxConcurrency = Math.max(1, Math.floor(options.concurrency ?? DEFAULT_TRANSLATE_CONCURRENCY))
  const maxConsecutiveFailures = Math.max(1, options.maxConsecutiveFailures ?? 3)
  const sleep = options.sleep ?? defaultSleep
  const now = options.now ?? Date.now

  let activeLimit = maxConcurrency
  let warmingUp = Boolean(options.warmupFirst) && tasks.length >= 3 && maxConcurrency > 1
  let nextIdx = 0
  let running = 0
  let completed = 0
  let failed = 0
  let consecutiveFailures = 0
  let successSinceDrop = 0
  let cooldownUntil = 0
  let cooldownPending = false
  let stoppedEarly = false
  let fatalError: unknown
  let lastError: unknown
  let settled = false

  return new Promise<ConcurrentRunResult>((resolve) => {
    const notifyRateLimit = (delayMs?: number): void => {
      const currentNow = now()
      // 同一冷却窗口内多个在飞请求同时命中 429 时只降一次并发，避免瞬间直接跌到 1
      if (currentNow >= cooldownUntil) {
        activeLimit = Math.max(1, Math.floor(activeLimit / 2))
        successSinceDrop = 0
      }
      const waitMs = Math.min(30_000, Math.max(1_000, delayMs ?? 2_000))
      cooldownUntil = Math.max(cooldownUntil, currentNow + waitMs)
    }

    const finishIfDone = (): boolean => {
      if (settled) return true
      const stopRequested = Boolean(options.shouldStop?.())
      const noMoreToDispatch = stoppedEarly || stopRequested || nextIdx >= tasks.length
      if (running === 0 && noMoreToDispatch) {
        settled = true
        if (stopRequested && nextIdx < tasks.length) {
          stoppedEarly = true
        }
        resolve({ completed, failed, stoppedEarly, fatalError, lastError })
        return true
      }
      return false
    }

    const schedule = (): void => {
      if (settled) return
      if (options.shouldStop?.()) {
        stoppedEarly = true
      }
      if (finishIfDone()) return

      const dispatchLimit = warmingUp ? 1 : activeLimit
      while (!stoppedEarly && !options.shouldStop?.() && running < dispatchLimit && nextIdx < tasks.length) {
        const waitMs = cooldownUntil - now()
        if (waitMs > 0) {
          if (!cooldownPending) {
            cooldownPending = true
            const waitTarget = cooldownUntil
            void sleep(waitMs).then(() => {
              cooldownPending = false
              if (cooldownUntil === waitTarget && now() < cooldownUntil) {
                cooldownUntil = now()
              }
              schedule()
            })
          }
          return
        }

        const task = tasks[nextIdx++]
        running++
        void Promise.resolve()
          .then(() => options.worker(task, { notifyRateLimit }))
          .then(
            () => {
              completed++
              consecutiveFailures = 0
              if (activeLimit < maxConcurrency) {
                successSinceDrop++
                if (successSinceDrop >= 6) {
                  activeLimit = Math.min(maxConcurrency, activeLimit + 1)
                  successSinceDrop = 0
                }
              }
            },
            (err) => {
              failed++
              lastError = err
              const fatal = isNonRetryableLlmError(err)
              if (fatal) {
                fatalError = err
                stoppedEarly = true
              } else {
                if (isRateLimitError(err)) {
                  notifyRateLimit(getRetryAfterMs(err))
                }
                consecutiveFailures++
                if (consecutiveFailures >= maxConsecutiveFailures) {
                  stoppedEarly = true
                }
              }
              options.onTaskError?.(task, err, consecutiveFailures, fatal)
            }
          )
          .finally(() => {
            running--
            warmingUp = false
            schedule()
          })
      }

      finishIfDone()
    }

    schedule()
  })
}

function parseCachedSentences(cached: string): string[] {
  try {
    const parsed = JSON.parse(cached) as unknown
    return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [cached]
  } catch {
    return [cached]
  }
}

/** 查询段落对应的本地翻译记忆（图内标签按独立 scope 隔离；正文优先整段命中，未命中再尝试逐句拼回） */
function findCachedPairSentences(
  pair: Pick<ParaPair, 'en' | 'layoutType'>,
  profile: DocData['profile'],
  behavior: ReturnType<typeof getTranslationBehavior>
): string[] | undefined {
  const keyTerms = (profile ?? EMPTY_PROFILE).keyTerms
  if (pair.layoutType === 'figure-text') {
    const cached = getCachedTranslation(
      pair.en,
      behavior.style,
      glossaryHash(keyTerms, pair.en),
      behavior.customPrompt,
      FIGURE_TEXT_CACHE_SCOPE
    )
    if (cached === undefined) return undefined
    const zh = parseCachedSentences(cached).join(' ').trim()
    return zh ? [zh] : undefined
  }
  const cached = getCachedTranslation(
    pair.en,
    behavior.style,
    glossaryHash(keyTerms, pair.en),
    behavior.customPrompt
  )
  if (cached !== undefined) return parseCachedSentences(cached)
  return getCachedSentencesTranslation(
    splitSentences(pair.en),
    behavior.style,
    keyTerms,
    behavior.customPrompt
  )
}

function groupDuplicateIndices(
  pairs: readonly ParaPair[],
  indices: readonly number[]
): { uniqueIndices: number[]; duplicatesByPrimary: Map<number, number[]> } {
  const primaryByText = new Map<string, number>()
  const uniqueIndices: number[] = []
  const duplicatesByPrimary = new Map<number, number[]>()
  for (const idx of indices) {
    const key = normalizeCacheText(pairs[idx].en)
    const primary = primaryByText.get(key)
    if (primary === undefined) {
      primaryByText.set(key, idx)
      uniqueIndices.push(idx)
    } else {
      const list = duplicatesByPrimary.get(primary) ?? []
      list.push(idx)
      duplicatesByPrimary.set(primary, list)
    }
  }
  return { uniqueIndices, duplicatesByPrimary }
}

function applyTranslationResult(
  pair: ParaPair,
  result: { sentences: string[] },
  profile?: DocData['profile'],
  behavior?: ReturnType<typeof getTranslationBehavior>
): void {
  const enParts = splitSentences(pair.en)
  pair.zh = result.sentences.join(' ')
  pair.zhStatus = 'done'
  pair.sentences =
    result.sentences.length === enParts.length
      ? enParts.map((s, j) => ({ en: s, zh: result.sentences[j] }))
      : undefined
  if (profile) {
    const resolved = behavior ?? getTranslationBehavior()
    setCachedTranslation(
      pair.en,
      resolved.style,
      glossaryHash(profile.keyTerms, pair.en),
      JSON.stringify(result.sentences),
      resolved.customPrompt
    )
    // 同步写入单句级缓存，版面重建或段落合并拆分时仍可按句复用，避免整段重翻
    if (pair.sentences && pair.sentences.length > 1) {
      for (const item of pair.sentences) {
        if (!item.en.trim() || !item.zh.trim() || isUntranslatableText(item.en)) continue
        setCachedTranslation(
          item.en,
          resolved.style,
          glossaryHash(profile.keyTerms, item.en),
          JSON.stringify([item.zh]),
          resolved.customPrompt
        )
      }
    }
  }
}

function applyToPrimaryAndDuplicates(
  doc: DocData,
  primaryIdx: number,
  result: { sentences: string[] },
  profile: DocData['profile'],
  behavior: ReturnType<typeof getTranslationBehavior>,
  duplicatesByPrimary: ReadonlyMap<number, readonly number[]>
): number[] {
  const applied = [primaryIdx]
  applyTranslationResult(doc.pairs[primaryIdx], result, profile, behavior)
  const dups = duplicatesByPrimary.get(primaryIdx)
  if (dups) {
    for (const dupIdx of dups) {
      const dupPair = doc.pairs[dupIdx]
      if (dupPair.zhStatus === 'done') continue
      applyTranslationResult(dupPair, result)
      applied.push(dupIdx)
    }
  }
  return applied
}

export interface TranslationRange {
  startPage?: number
  endPage?: number
  paraStart?: number
  paraEnd?: number
  onlyIndices?: readonly number[]
}

function indexInRange(pair: ParaPair, index: number, range?: TranslationRange): boolean {
  if (!range) return true
  if (range.onlyIndices && !range.onlyIndices.includes(index)) return false
  if (range.paraStart !== undefined && index < range.paraStart) return false
  if (range.paraEnd !== undefined && index > range.paraEnd) return false
  if (range.startPage !== undefined || range.endPage !== undefined) {
    const page = pair.bbox?.page
    if (page === undefined) return false
    if (range.startPage !== undefined && page < range.startPage) return false
    if (range.endPage !== undefined && page > range.endPage) return false
  }
  return true
}

async function runTranslateRemaining(doc: DocData, range?: TranslationRange): Promise<void> {
  const controller = getController(doc.id)
  const { signal } = controller
  if (signal.aborted) {
    markTranslationPaused(doc)
    return
  }
  const profile = doc.profile ?? EMPTY_PROFILE
  const concurrency = getTranslateConcurrency()
  doc.translationStatus = 'running'
  delete doc.translationError
  delete doc.translationErrorCode
  if (
    !store.patchDoc(doc.id, (latest) => {
      latest.translationStatus = 'running'
      delete latest.translationError
      delete latest.translationErrorCode
    })
  ) {
    return
  }

  let docDeleted = false
  const commitPairs = (indices: readonly number[], label?: string): boolean => {
    const updates = new Map<string, ParaPair>()
    for (const idx of indices) {
      const pair = doc.pairs[idx]
      if (pair) updates.set(pair.id, pair)
    }
    if (!store.mergeTranslatedPairs(doc.id, updates)) {
      docDeleted = true
      return false
    }
    doc.translatedCount = doc.pairs.filter((p) => p.zhStatus === 'done').length
    const pct = translatePct(doc)
    const updatedPairs = [...updates.values()].map(clonePairForEvent)
    emit(
      doc.id,
      'translate',
      pct,
      label ?? `翻译中 ${doc.translatedCount}/${doc.pairs.length}`,
      doc.translatedCount,
      doc.pairs.length,
      { updatedPairs }
    )
    return true
  }

  const shouldStop = (): boolean => docDeleted || signal.aborted

  // ① 图内短标签：跳过纯数字/符号后按页并发批量翻译
  const figureState = await translateFigureLabels(doc, profile, concurrency, shouldStop, range, commitPairs, signal)
  if (docDeleted) return
  if (signal.aborted) {
    markTranslationPaused(doc)
    return
  }
  if (figureState.fatalError) {
    pauseTranslationWithError(doc, figureState.fatalError, true)
    return
  }

  // ② 快速跳过无需翻译的正文段（纯数字/符号/纯中文/纯 URL）
  const skippedIndices: number[] = []
  const pendingIndices: number[] = []
  for (let i = 0; i < doc.pairs.length; i++) {
    const pair = doc.pairs[i]
    if (!indexInRange(pair, i, range)) continue
    if (pair.zhStatus === 'done') continue
    if (isUntranslatableText(pair.en)) {
      pair.zh = pair.en.trim()
      pair.zhStatus = 'done'
      pair.sentences = undefined
      skippedIndices.push(i)
    } else {
      pendingIndices.push(i)
    }
  }
  if (skippedIndices.length > 0 && !commitPairs(skippedIndices)) {
    return
  }

  const behavior = getTranslationBehavior()
  const cachedIndices: number[] = []
  const uncachedIndices: number[] = []
  for (const idx of pendingIndices) {
    const pair = doc.pairs[idx]
    const cachedSentences = findCachedPairSentences(pair, profile, behavior)
    if (cachedSentences) {
      applyTranslationResult(pair, { sentences: cachedSentences })
      cachedIndices.push(idx)
      continue
    }
    uncachedIndices.push(idx)
  }
  if (cachedIndices.length > 0 && !commitPairs(cachedIndices, `命中翻译记忆 ${cachedIndices.length} 段`)) return

  // 同文档内相同原文去重：仅翻译首次出现，译完后自动回填全部同文段落
  const { uniqueIndices, duplicatesByPrimary } = groupDuplicateIndices(doc.pairs, uncachedIndices)

  // ③ 正文段落：上下文连续打包成批 + 首批预热后受控并发 + 失败精准降级
  const batches = buildTranslationBatches(doc.pairs, uniqueIndices)
  const runResult = await runConcurrentTasks(batches, {
    concurrency,
    warmupFirst: true,
    maxConsecutiveFailures: 3,
    shouldStop,
    worker: async (indices, controls) => {
      await translateBatchWithFallback(
        doc,
        indices,
        profile,
        behavior,
        duplicatesByPrimary,
        controls.notifyRateLimit,
        shouldStop,
        commitPairs,
        signal
      )
    },
    onTaskError: (indices, err, consecutiveFailures, fatal) => {
      if (signal.aborted || isAbortError(err)) return
      const firstId = doc.pairs[indices[0]]?.id ?? '?'
      const detail = err instanceof Error ? err.message : String(err)
      console.warn(
        `[translate] 批次 ${firstId}(共 ${indices.length} 段) 翻译失败（${fatal ? '致命错误' : `第 ${consecutiveFailures} 次连续失败`}）:`,
        detail
      )
    }
  })

  if (docDeleted) return

  doc.translatedCount = doc.pairs.filter((p) => p.zhStatus === 'done').length
  if (doc.translatedCount >= doc.pairs.length) {
    doc.translationStatus = 'done'
    delete doc.translationError
    delete doc.translationErrorCode
    store.patchDoc(doc.id, (latest) => {
      latest.translatedCount = doc.translatedCount
      latest.translationStatus = 'done'
      delete latest.translationError
      delete latest.translationErrorCode
    })
    return
  }

  if (signal.aborted) {
    markTranslationPaused(doc)
    return
  }

  if (range && !runResult.fatalError && !runResult.lastError) {
    markTranslationPaused(doc)
    return
  }

  if (runResult.fatalError || runResult.lastError) {
    pauseTranslationWithError(doc, runResult.fatalError ?? runResult.lastError, Boolean(runResult.fatalError))
  }
}

function pauseTranslationWithError(doc: DocData, err: unknown, fatal: boolean): void {
  const detail = err instanceof Error ? err.message : String(err)
  const errorCode = getAppErrorCode(err)
  doc.translationStatus = 'paused'
  doc.translationError = fatal
    ? `${detail}`
    : `连续翻译失败（${detail}），请检查 AI 配置或网络后重试`
  if (errorCode) doc.translationErrorCode = errorCode
  else delete doc.translationErrorCode
  store.patchDoc(doc.id, (latest) => {
    latest.translatedCount = doc.translatedCount
    latest.translationStatus = 'paused'
    latest.translationError = doc.translationError
    if (errorCode) latest.translationErrorCode = errorCode
    else delete latest.translationErrorCode
  })
  emit(
    doc.id,
    'translate',
    translatePct(doc),
    fatal
      ? `翻译已暂停：${detail}`
      : `连续失败，暂停翻译（已译 ${doc.translatedCount}/${doc.pairs.length}，可断点续翻）`,
    doc.translatedCount,
    doc.pairs.length,
    {
      translationError: doc.translationError,
      ...(errorCode ? { translationErrorCode: errorCode } : {})
    }
  )
}

async function translateBatchWithFallback(
  doc: DocData,
  indices: readonly number[],
  profile: DocData['profile'],
  behavior: ReturnType<typeof getTranslationBehavior>,
  duplicatesByPrimary: ReadonlyMap<number, readonly number[]>,
  notifyRateLimit: (delayMs?: number) => void,
  isDeleted: () => boolean,
  commitPairs: (indices: readonly number[], label?: string) => boolean,
  signal?: AbortSignal
): Promise<void> {
  if (indices.length === 0 || isDeleted()) return

  // 单段批次直接走单段精准翻译（单句走纯文本快路径，多句走编号对齐）
  if (indices.length === 1) {
    const idx = indices[0]
    const pair = doc.pairs[idx]
    const result = await translatePairWithRetry(pair, profile, notifyRateLimit, signal)
    if (isDeleted()) return
    commitPairs(applyToPrimaryAndDuplicates(doc, idx, result, profile, behavior, duplicatesByPrimary))
    return
  }

  const items: BatchTranslateItem[] = indices.map((idx, pos) => {
    const pair = doc.pairs[idx]
    return {
      id: pos + 1,
      en: pair.en,
      enSentences: splitSentences(pair.en),
      layoutType: pair.layoutType,
      origin: pair.origin
    }
  })

  try {
    const output = await retryTransient(
      (idempotencyKey) => translateParagraphBatch(items, profile ?? EMPTY_PROFILE, signal, idempotencyKey),
      notifyRateLimit,
      true,
      signal
    )
    if (isDeleted()) return

    const committedIndices: number[] = []
    for (const [itemId, result] of output.matched) {
      const idx = indices[itemId - 1]
      const pair = doc.pairs[idx]
      if (!pair) continue
      committedIndices.push(
        ...applyToPrimaryAndDuplicates(doc, idx, result, profile, behavior, duplicatesByPrimary)
      )
    }
    if (committedIndices.length > 0 && !commitPairs(committedIndices)) return
    for (const itemId of output.unmatchedIds) {
      if (isDeleted()) return
      const idx = indices[itemId - 1]
      const pair = doc.pairs[idx]
      if (!pair || pair.zhStatus === 'done') continue
      const result = await translatePairWithRetry(pair, profile, notifyRateLimit, signal)
      if (isDeleted()) return
      if (!commitPairs(applyToPrimaryAndDuplicates(doc, idx, result, profile, behavior, duplicatesByPrimary))) return
    }
  } catch (err) {
    // 批量返回 JSON 格式异常时自动降级为逐段翻译；网络/限流/鉴权错误则直接上报给并发池
    if (!(err instanceof BatchFormatError)) {
      throw err
    }
    let lastSingleErr: unknown
    for (const idx of indices) {
      if (isDeleted()) return
      const pair = doc.pairs[idx]
      if (!pair || pair.zhStatus === 'done') continue
      try {
        const result = await translatePairWithRetry(pair, profile, notifyRateLimit, signal)
        if (isDeleted()) return
        if (!commitPairs(applyToPrimaryAndDuplicates(doc, idx, result, profile, behavior, duplicatesByPrimary))) return
      } catch (singleErr) {
        if (isNonRetryableLlmError(singleErr)) throw singleErr
        lastSingleErr = singleErr
      }
    }
    if (lastSingleErr) throw lastSingleErr
  }
}

async function translateFigureLabels(
  doc: DocData,
  profile: DocData['profile'],
  concurrency: number,
  isDeleted: () => boolean,
  range: TranslationRange | undefined,
  commitPairs: (indices: readonly number[], label?: string) => boolean,
  signal?: AbortSignal
): Promise<{ fatalError?: unknown }> {
  const effectiveProfile = profile ?? EMPTY_PROFILE
  const behavior = getTranslationBehavior()
  const skippedIndices: number[] = []
  const cachedIndices: number[] = []
  const pendingIndices: number[] = []

  doc.pairs.forEach((p, i) => {
    if (!indexInRange(p, i, range) || p.layoutType !== 'figure-text' || p.zhStatus === 'done' || !p.bbox) return
    if (isUntranslatableText(p.en)) {
      p.zh = p.en.trim()
      p.zhStatus = 'done'
      skippedIndices.push(i)
      return
    }
    const cachedSentences = findCachedPairSentences(p, effectiveProfile, behavior)
    if (cachedSentences) {
      p.zh = cachedSentences[0]
      p.zhStatus = 'done'
      cachedIndices.push(i)
      return
    }
    pendingIndices.push(i)
  })

  if (skippedIndices.length > 0 && !commitPairs(skippedIndices)) {
    return {}
  }
  if (cachedIndices.length > 0 && !commitPairs(cachedIndices, `命中图内标签缓存 ${cachedIndices.length} 处`)) {
    return {}
  }

  const { uniqueIndices, duplicatesByPrimary } = groupDuplicateIndices(doc.pairs, pendingIndices)
  const byPage = new Map<number, number[]>()
  for (const i of uniqueIndices) {
    const page = doc.pairs[i].bbox!.page
    const list = byPage.get(page) ?? []
    list.push(i)
    byPage.set(page, list)
  }

  const chunks: number[][] = []
  for (const idxs of byPage.values()) {
    for (let k = 0; k < idxs.length; k += FIGURE_LABEL_CHUNK_SIZE) {
      chunks.push(idxs.slice(k, k + FIGURE_LABEL_CHUNK_SIZE))
    }
  }
  if (chunks.length === 0) return {}

  const result = await runConcurrentTasks(chunks, {
    concurrency,
    warmupFirst: true,
    maxConsecutiveFailures: 3,
    shouldStop: () => isDeleted(),
    worker: async (chunk, controls) => {
      const translateChunk = async (items: number[]): Promise<void> => {
        if (isDeleted()) return
        try {
          const out = await retryTransient(
            (idempotencyKey) => translateLabels(items.map((i) => doc.pairs[i].en), effectiveProfile, signal, idempotencyKey),
            controls.notifyRateLimit,
            true,
            signal
          )
          if (isDeleted()) return
          const committed: number[] = []
          items.forEach((i, j) => {
            const translated = out[j]
            const zh = translated || doc.pairs[i].en
            doc.pairs[i].zh = zh
            doc.pairs[i].zhStatus = 'done'
            committed.push(i)
            if (translated) {
              setCachedTranslation(
                doc.pairs[i].en,
                behavior.style,
                glossaryHash(effectiveProfile.keyTerms, doc.pairs[i].en),
                JSON.stringify([zh]),
                behavior.customPrompt,
                FIGURE_TEXT_CACHE_SCOPE
              )
            }
            const dups = duplicatesByPrimary.get(i)
            if (dups) {
              for (const dupIdx of dups) {
                if (doc.pairs[dupIdx].zhStatus === 'done') continue
                doc.pairs[dupIdx].zh = zh
                doc.pairs[dupIdx].zhStatus = 'done'
                committed.push(dupIdx)
              }
            }
          })
          commitPairs(committed, `翻译图内标签 ${doc.pairs.filter((p) => p.zhStatus === 'done').length}/${doc.pairs.length}`)
        } catch (err) {
          if (!(err instanceof BatchFormatError) || items.length <= 1) throw err
          const middle = Math.ceil(items.length / 2)
          await translateChunk(items.slice(0, middle))
          await translateChunk(items.slice(middle))
        }
      }
      await translateChunk(chunk)
    }
  })

  return { fatalError: result.fatalError }
}

function translatePct(doc: DocData): number {
  return Math.round(25 + 73 * (doc.translatedCount / Math.max(1, doc.pairs.length)))
}

async function waitForTransientRetry(
  err: unknown,
  attempt: number,
  notifyRateLimit?: (delayMs?: number) => void,
  signal?: AbortSignal
): Promise<void> {
  const delayMs = isRateLimitError(err)
    ? (getRetryAfterMs(err) ?? 2000 * (attempt + 1))
    : 800 * (attempt + 1)
  if (isRateLimitError(err)) notifyRateLimit?.(delayMs)
  if (!signal) {
    await defaultSleep(delayMs)
    return
  }
  if (signal.aborted) return
  await new Promise<void>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** 对瞬时网络/限流错误做一次短暂重试；超时/断连重试复用同幂等键防托管重复扣费，明确 HTTP 错误则换新键重试。 */
async function retryTransient<T>(
  fn: (idempotencyKey: string) => Promise<T>,
  notifyRateLimit?: (delayMs?: number) => void,
  skipFormatError = false,
  signal?: AbortSignal
): Promise<T> {
  let lastErr: unknown
  let idempotencyKey = randomUUID()
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal?.aborted) {
      const abortErr = new Error('已取消生成')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    try {
      return await fn(idempotencyKey)
    } catch (err) {
      if (isNonRetryableLlmError(err) || (skipFormatError && err instanceof BatchFormatError)) {
        throw err
      }
      lastErr = err
      // 收到明确 HTTP 错误码或空响应说明服务端已返回终态，需换新幂等键；网络超时/断连或 202 仍在执行则保留原键以复用已结算结果
      if (shouldRotateIdempotencyKey(err)) {
        idempotencyKey = randomUUID()
      }
      if (attempt === 0) await waitForTransientRetry(err, attempt, notifyRateLimit, signal)
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? '翻译失败'))
}

function translatePairWithRetry(
  pair: ParaPair,
  profile: DocData['profile'],
  notifyRateLimit?: (delayMs?: number) => void,
  signal?: AbortSignal
): Promise<Awaited<ReturnType<typeof translateParagraph>>> {
  return retryTransient(
    (idempotencyKey) =>
      translateParagraph(pair.en, profile ?? EMPTY_PROFILE, {
        layoutType: pair.layoutType,
        origin: pair.origin,
        signal,
        idempotencyKey
      }),
    notifyRateLimit,
    false,
    signal
  )
}

/* ============ 断点续翻 / 重译 ============ */

export async function continueTranslation(docId: string): Promise<void> {
  if (activeLayoutOps.has(docId)) {
    throw new Error('该文档正在处理页面版面，请稍候再翻译')
  }
  const existing = activeTranslations.get(docId)
  if (existing) {
    await existing
    return
  }
  const doc = store.getDoc(docId)
  if (!doc) return

  const controller = getController(docId)
  const runPromise = (async () => {
    // 尚未生成文档定位且仍有待翻译段落时，补跑文档定位以生成术语表（兼容跳过自动翻译及首次定位失败后重试）
    if (!doc.profile && doc.translatedCount < doc.pairsCount) {
      const canContinue = await ensureDocProfile(doc, doc.pairs.map((p) => p.en), controller)
      if (controller.signal.aborted) {
        markTranslationPaused(doc)
        emitTerminalProgress(doc, '翻译完成', true)
        return
      }
      if (!canContinue) {
        emitTerminalProgress(doc, '翻译完成', false)
        return
      }
    }
    if (controller.signal.aborted) {
      markTranslationPaused(doc)
      emitTerminalProgress(doc, '翻译完成', true)
      return
    }
    emit(docId, 'translate', translatePct(doc), '继续翻译未完成段落…', doc.translatedCount, doc.pairsCount)
    await runTranslateRemaining(doc)
    emitTerminalProgress(doc, '翻译完成', controller.signal.aborted)
  })()

  activeTranslations.set(docId, runPromise)
  try {
    await runPromise
  } finally {
    if (activeTranslations.get(docId) === runPromise) {
      activeTranslations.delete(docId)
    }
    translationControllers.delete(docId)
  }
}

export interface TranslationCostEstimate {
  docId: string
  pendingParagraphs: number
  sourceCharacters: number
  estimatedTokens: number
  estimatedCredits: { min: number; max: number }
}

export function pauseTranslation(docId: string): boolean {
  const controller = translationControllers.get(docId)
  if (!controller) return false
  controller.abort()
  store.patchDoc(docId, (doc) => {
    doc.translationStatus = 'paused'
    delete doc.translationError
    delete doc.translationErrorCode
  })
  return true
}

export function estimateDocumentTranslation(docId: string, range?: TranslationRange): TranslationCostEstimate {
  const doc = store.getDoc(docId)
  if (!doc) throw new Error('文档不存在')
  const pending = doc.pairs.filter(
    (pair, index) => pair.zhStatus !== 'done' && !isUntranslatableText(pair.en) && indexInRange(pair, index, range)
  )
  const sourceCharacters = pending.reduce((sum, pair) => sum + pair.en.length, 0)
  const estimatedTokens = Math.ceil(sourceCharacters / 2.5)
  // 对齐 insitu-v2（100 积分 ≈ 1 万英文词 ≈ 6 万字符，含输入/输出 1:4 权重与批次提示词开销）
  const minCredits = sourceCharacters === 0 ? 0 : Math.max(1, Math.ceil((sourceCharacters * 1.5) / 1000))
  const maxCredits = sourceCharacters === 0 ? 0 : Math.max(minCredits, Math.ceil((sourceCharacters * 2.2) / 1000))
  return {
    docId,
    pendingParagraphs: pending.length,
    sourceCharacters,
    estimatedTokens,
    estimatedCredits: { min: minCredits, max: maxCredits }
  }
}

export async function translateDocumentRange(docId: string, range: TranslationRange = {}): Promise<DocData | null> {
  if (activeLayoutOps.has(docId)) {
    throw new Error('该文档正在处理页面版面，请稍候再翻译')
  }
  const existing = activeTranslations.get(docId)
  if (existing) await existing
  const doc = store.getDoc(docId)
  if (!doc) return null
  const controller = getController(docId)
  const runPromise = (async () => {
    emit(docId, 'translate', translatePct(doc), '正在翻译选定范围…', doc.translatedCount, doc.pairsCount)
    await runTranslateRemaining(doc, range)
    emitTerminalProgress(
      doc,
      doc.translationStatus === 'done' ? '翻译完成' : '选定范围翻译完成',
      controller.signal.aborted,
      true
    )
  })()
  activeTranslations.set(docId, runPromise)
  try {
    await runPromise
  } finally {
    if (activeTranslations.get(docId) === runPromise) activeTranslations.delete(docId)
    translationControllers.delete(docId)
  }
  return store.getDoc(docId)
}

export async function updateDocGlossaryAndRetranslate(
  docId: string,
  keyTerms: Array<{ en: string; zh: string; note?: string }>,
  retranslateAffected: boolean
): Promise<DocData | null> {
  const doc = store.getDoc(docId)
  if (!doc) throw new Error('文档不存在')
  const terms = keyTerms
    .map((term) => ({ en: String(term.en ?? '').trim(), zh: String(term.zh ?? '').trim(), note: String(term.note ?? '').trim() }))
    .filter((term) => term.en && term.zh)
  const previous = doc.profile?.keyTerms ?? []
  const changedTerms = terms.filter((term) => {
    const prior = previous.find((item) => item.en.trim().toLocaleLowerCase() === term.en.toLocaleLowerCase())
    return !prior || prior.zh.trim() !== term.zh || (prior.note ?? '').trim() !== term.note
  })
  for (const prior of previous) {
    const oldTerm = prior.en.trim()
    if (oldTerm && !terms.some((term) => term.en.toLocaleLowerCase() === oldTerm.toLocaleLowerCase())) {
      changedTerms.push({ en: oldTerm, zh: '', note: '' })
    }
  }
  const affected = doc.pairs
    .map((pair, index) => ({ pair, index }))
    .filter(({ pair }) => {
      const normalized = normalizeCacheText(pair.en).toLocaleLowerCase()
      return changedTerms.some((term) => termMatchesSource(normalized, term.en.toLocaleLowerCase()))
    })
    .map(({ index }) => index)
  store.patchDoc(docId, (latest) => {
    latest.profile = { ...(latest.profile ?? EMPTY_PROFILE), keyTerms: terms }
  })
  if (retranslateAffected && affected.length > 0) {
    store.patchDoc(docId, (latest) => {
      for (const index of affected) {
        latest.pairs[index].zh = ''
        latest.pairs[index].zhStatus = 'pending'
        delete latest.pairs[index].sentences
      }
      latest.translatedCount = latest.pairs.filter((pair) => pair.zhStatus === 'done').length
    })
    return translateDocumentRange(docId, { onlyIndices: affected })
  }
  return store.getDoc(docId)
}

export async function retranslatePara(docId: string, paraIdx: number): Promise<ParaPair> {
  const doc = store.getDoc(docId)
  if (!doc) throw new Error('文档不存在')
  const pair = doc.pairs[paraIdx]
  if (!pair) throw new Error('段落不存在')
  const result = await translatePairWithRetry(pair, doc.profile)
  applyTranslationResult(pair, result, doc.profile ?? EMPTY_PROFILE)
  store.mergeTranslatedPairs(docId, new Map([[pair.id, pair]]))
  return pair
}
