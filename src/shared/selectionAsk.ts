import { formatDisplayLabel, hasPdfVisualSupport } from './formats'
import type { SelectionAskContextInput, SelectionAskContextMeta, SelectionAskMessage } from './ipc'
import type { DocData, ParaPair } from './types'

export interface SelectionPromptMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ResolvedSelectionContext extends SelectionAskContextMeta {
  docName: string
  sourceFormat: DocData['sourceFormat']
  formatLabel: string
  keyTermsText: string
  pageText: string
  selectedText: string
  sourceSide: 'en' | 'zh' | 'mixed'
}

const MAX_SELECTED_CHARS = 4000
const MAX_PAGE_CONTEXT_CHARS = 14000
const NON_PDF_MIN_PAGE_CHARS = 900
const NON_PDF_TARGET_PAGE_CHARS = 3200
const NON_PDF_DEFAULT_RADIUS = 4
const HISTORY_WINDOW_MAX = 24
const HISTORY_WINDOW_STRIDE = 8

/** 规范化用户划词选中的文本（保留段落换行，去掉多余空白） */
export function normalizeSelectedText(raw: string): string {
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (normalized.length <= MAX_SELECTED_CHARS) return normalized
  return `${normalized.slice(0, MAX_SELECTED_CHARS).trimEnd()}…`
}

function normalizeForSearch(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase()
}

function formatPairForContext(pair: ParaPair, indexLabel?: string): string {
  const en = pair.en.trim()
  const zh = pair.zhStatus === 'done' ? pair.zh.trim() : ''
  const prefix = indexLabel ? `${indexLabel}\n` : ''
  if (en && zh) return `${prefix}[原文] ${en}\n[译文] ${zh}`
  if (en) return `${prefix}${en}`
  if (zh) return `${prefix}${zh}`
  return ''
}

function clipPageContext(pageText: string, selectedText: string): string {
  if (pageText.length <= MAX_PAGE_CONTEXT_CHARS) return pageText
  const needle = normalizeForSearch(selectedText).slice(0, 80)
  if (needle) {
    const idx = pageText.toLowerCase().indexOf(needle.slice(0, 32))
    // 选区位于固定页头窗口内时始终保持页头截断，避免同页换词导致整页窗口漂移击穿前缀缓存
    if (idx >= 0 && idx + needle.length > MAX_PAGE_CONTEXT_CHARS) {
      const half = Math.floor(MAX_PAGE_CONTEXT_CHARS / 2)
      const start = Math.max(0, idx - half)
      const end = Math.min(pageText.length, start + MAX_PAGE_CONTEXT_CHARS)
      const head = start > 0 ? '…（本页前文已省略）…\n' : ''
      const tail = end < pageText.length ? '\n…（本页后文已省略）…' : ''
      return `${head}${pageText.slice(start, end).trim()}${tail}`
    }
  }
  return `${pageText.slice(0, MAX_PAGE_CONTEXT_CHARS).trimEnd()}\n…（本页内容过长，已截断）…`
}

function findAnchorParaIndex(
  pairs: ParaPair[],
  selectedText: string,
  explicitParaIdx?: number,
  fallbackLastParaIdx?: number
): number {
  if (
    typeof explicitParaIdx === 'number' &&
    Number.isInteger(explicitParaIdx) &&
    explicitParaIdx >= 0 &&
    explicitParaIdx < pairs.length
  ) {
    return explicitParaIdx
  }
  const needle = normalizeForSearch(selectedText)
  if (needle) {
    const probe = needle.slice(0, Math.min(48, needle.length))
    const found = pairs.findIndex(
      (p) => normalizeForSearch(p.en).includes(probe) || normalizeForSearch(p.zh).includes(probe)
    )
    if (found >= 0) return found
  }
  if (
    typeof fallbackLastParaIdx === 'number' &&
    Number.isInteger(fallbackLastParaIdx) &&
    fallbackLastParaIdx >= 0 &&
    fallbackLastParaIdx < pairs.length
  ) {
    return fallbackLastParaIdx
  }
  return 0
}

function resolvePdfPages(
  doc: DocData,
  input: Omit<SelectionAskContextInput, 'docId'>,
  selectedText: string
): { pageLabel: string; pageText: string } | null {
  const maxPairPage = doc.pairs.reduce((max, p) => Math.max(max, p.bbox?.page ?? 0), 0)
  const totalPages = Math.max(doc.pdfPages?.length ?? 0, maxPairPage)

  let startPage =
    typeof input.pageNumber === 'number' && Number.isInteger(input.pageNumber) && input.pageNumber > 0
      ? input.pageNumber
      : 0

  if (!startPage && typeof input.paraIdx === 'number' && doc.pairs[input.paraIdx]?.bbox?.page) {
    startPage = doc.pairs[input.paraIdx].bbox!.page
  }
  if (!startPage && hasPdfVisualSupport(doc) && selectedText) {
    const anchor = findAnchorParaIndex(doc.pairs, selectedText, input.paraIdx, doc.lastParaIdx)
    startPage = doc.pairs[anchor]?.bbox?.page ?? 0
  }
  if (!startPage) return null

  const rawEndPage =
    typeof input.endPageNumber === 'number' &&
    Number.isInteger(input.endPageNumber) &&
    input.endPageNumber >= startPage
      ? Math.min(input.endPageNumber, startPage + 1)
      : startPage

  const targetPages: number[] = []
  for (let p = startPage; p <= rawEndPage; p++) targetPages.push(p)

  const pagePairs = doc.pairs.filter((pair) => pair.bbox && targetPages.includes(pair.bbox.page))
  const blocks: string[] = []

  if (targetPages.length === 1) {
    for (const pair of pagePairs) {
      const formatted = formatPairForContext(pair)
      if (formatted) blocks.push(formatted)
    }
  } else {
    for (const pageNum of targetPages) {
      const subset = pagePairs.filter((pair) => pair.bbox?.page === pageNum)
      if (subset.length === 0) continue
      const body = subset.map((pair) => formatPairForContext(pair)).filter(Boolean).join('\n\n')
      if (body) blocks.push(`--- 第 ${pageNum} 页 ---\n${body}`)
    }
  }

  let pageText = blocks.join('\n\n').trim()
  const fallbackRaw = input.fallbackPageText?.trim() ?? ''
  if (fallbackRaw) {
    if (!pageText) {
      pageText = fallbackRaw
    } else if (selectedText) {
      const probe = normalizeForSearch(selectedText).slice(0, 36)
      if (probe && !normalizeForSearch(pageText).includes(probe)) {
        pageText = `${pageText}\n\n【本页原始文本层补充】\n${fallbackRaw}`
      }
    }
  }

  const pageSpanLabel =
    targetPages.length > 1 ? `第 ${startPage}~${rawEndPage} 页` : `第 ${startPage} 页`
  const pageLabel = totalPages > 0 ? `${pageSpanLabel} / 共 ${totalPages} 页` : pageSpanLabel

  return {
    pageLabel,
    pageText: clipPageContext(pageText, selectedText)
  }
}

function resolveFlowPage(
  doc: DocData,
  input: Omit<SelectionAskContextInput, 'docId'>,
  selectedText: string
): { pageLabel: string; pageText: string } {
  const total = doc.pairs.length
  if (total === 0) {
    return {
      pageLabel: '当前页',
      pageText: clipPageContext(input.fallbackPageText?.trim() ?? '', selectedText)
    }
  }

  const anchorIdx = findAnchorParaIndex(doc.pairs, selectedText, input.paraIdx, doc.lastParaIdx)
  const validVisible = (input.visibleParaIndices ?? [])
    .filter((i) => Number.isInteger(i) && i >= 0 && i < total)
    .sort((a, b) => a - b)

  let startIdx: number
  let endIdx: number

  if (validVisible.length > 0) {
    startIdx = Math.min(validVisible[0], anchorIdx)
    endIdx = Math.max(validVisible[validVisible.length - 1], anchorIdx)
    // 如果视口只包含极短的几段，适度向前后扩展，确保整页背景上下文充实
    let currentLen = 0
    for (let i = startIdx; i <= endIdx; i++) {
      currentLen += doc.pairs[i].en.length + doc.pairs[i].zh.length
    }
    while (currentLen < NON_PDF_MIN_PAGE_CHARS && (startIdx > 0 || endIdx < total - 1)) {
      if (startIdx > 0) {
        startIdx--
        currentLen += doc.pairs[startIdx].en.length + doc.pairs[startIdx].zh.length
      }
      if (currentLen < NON_PDF_MIN_PAGE_CHARS && endIdx < total - 1) {
        endIdx++
        currentLen += doc.pairs[endIdx].en.length + doc.pairs[endIdx].zh.length
      }
    }
  } else {
    startIdx = anchorIdx
    endIdx = anchorIdx
    let currentLen = doc.pairs[anchorIdx].en.length + doc.pairs[anchorIdx].zh.length
    let radius = 0
    while (
      radius < NON_PDF_DEFAULT_RADIUS &&
      currentLen < NON_PDF_TARGET_PAGE_CHARS &&
      (startIdx > 0 || endIdx < total - 1)
    ) {
      radius++
      if (startIdx > 0) {
        startIdx--
        currentLen += doc.pairs[startIdx].en.length + doc.pairs[startIdx].zh.length
      }
      if (currentLen < NON_PDF_TARGET_PAGE_CHARS && endIdx < total - 1) {
        endIdx++
        currentLen += doc.pairs[endIdx].en.length + doc.pairs[endIdx].zh.length
      }
    }
  }

  const blocks: string[] = []
  for (let i = startIdx; i <= endIdx; i++) {
    const formatted = formatPairForContext(doc.pairs[i], `[§${i + 1}]`)
    if (formatted) blocks.push(formatted)
  }

  const pageText = clipPageContext(blocks.join('\n\n').trim(), selectedText)
  const pageLabel =
    startIdx === endIdx
      ? `当前页（第 ${startIdx + 1} 段 / 共 ${total} 段）`
      : `当前页（第 ${startIdx + 1}~${endIdx + 1} 段 / 共 ${total} 段）`

  return { pageLabel, pageText }
}

/** 结合文档定位与选中位置，解析出完整的划词问答背景上下文 */
export function resolveSelectionContext(
  doc: DocData,
  input: Omit<SelectionAskContextInput, 'docId'>
): ResolvedSelectionContext {
  const selectedText = normalizeSelectedText(input.selectedText ?? '')
  const sourceSide = input.sourceSide ?? 'en'
  const profile = doc.profile

  const docTitle = profile?.title?.trim() || doc.title || doc.name
  const domain = profile?.domain?.trim() || '未定位'
  const style = profile?.style?.trim() || '未标注'
  const audience = profile?.audience?.trim() || ''
  const summary = profile?.summary?.trim() || ''
  const formatLabel = formatDisplayLabel(doc.sourceFormat)
  const keyTermsText = (profile?.keyTerms ?? [])
    .slice(0, 15)
    .map((t) => (t.note ? `${t.en} = ${t.zh}（${t.note}）` : `${t.en} = ${t.zh}`))
    .join('；')

  const pdfResolved = resolvePdfPages(doc, input, selectedText)
  const { pageLabel, pageText } = pdfResolved ?? resolveFlowPage(doc, input, selectedText)

  return {
    docTitle,
    docName: doc.name,
    sourceFormat: doc.sourceFormat,
    formatLabel,
    domain,
    style,
    audience,
    summary,
    keyTermsText,
    pageLabel,
    pageText,
    pageCharCount: pageText.length,
    selectedText,
    sourceSide
  }
}

/** 构造发往 LLM 的完整消息序列（system 仅保留文档定位与整页稳定上下文，引用放进 user 轮以最大化前缀缓存命中） */
export function buildSelectionAskMessages(
  ctx: ResolvedSelectionContext,
  history: SelectionAskMessage[],
  customPrompt = ''
): SelectionPromptMessage[] {
  const positioningParts = [
    `领域：${ctx.domain}`,
    `文体/内容类型：${ctx.style}`,
    ...(ctx.audience ? [`目标读者：${ctx.audience}`] : []),
    `文件格式：${ctx.formatLabel}`
  ]

  const trimmedCustom = customPrompt.trim()
  const customSection = trimmedCustom ? `\n\n【用户补充要求】\n${trimmedCustom}` : ''

  const systemContent = `你是原页 · Insitu 中的划词 AI 问答助手。用户正在阅读文档，请紧密结合下方的文档简介、内容类型定位与整页背景上下文，精准、清晰地回答用户的提问。

【回答要求】
1. 紧扣用户引用的选中文字与问题直接作答，避免泛泛而谈；
2. 充分结合整页上下文理解指代关系、论证逻辑和语境含义；
3. 若涉及专业术语，尽量沿用文档术语表中的统一译法；
4. 区分文档原意与背景知识补充，不编造文档未提及的结论；
5. 默认用简洁易读的中文回复，段落清晰，适合在阅读悬浮窗内快速浏览。${customSection}

【当前文档简介】
标题：${ctx.docTitle}（文件：${ctx.docName}）
简介：${ctx.summary || '（该文档尚未生成定位简介，请直接依据下方整页内容作答）'}

【内容类型定位】
${positioningParts.join('；')}
核心术语表：${ctx.keyTermsText || '（无）'}

【选中文字所在整页背景上下文（${ctx.pageLabel}）】
${ctx.pageText || '（当前页暂无可提取正文）'}`

  const normalizedHistory = history
    .map((msg) => ({
      role: msg.role,
      content: (msg.content ?? '').trim(),
      quote: msg.quote ? normalizeSelectedText(msg.quote) : ''
    }))
    .filter((msg) => msg.content.length > 0 || (msg.role === 'user' && msg.quote.length > 0))

  const hasExplicitQuote = normalizedHistory.some((msg) => msg.role === 'user' && msg.quote.length > 0)

  // 块对齐滞回窗口裁剪：超过上限后按固定步长一次性前进，避免每轮滑窗击穿历史前缀缓存
  let cleanedHistory = normalizedHistory
  if (cleanedHistory.length > HISTORY_WINDOW_MAX) {
    let drop =
      Math.ceil((cleanedHistory.length - HISTORY_WINDOW_MAX) / HISTORY_WINDOW_STRIDE) *
      HISTORY_WINDOW_STRIDE
    while (drop < cleanedHistory.length && cleanedHistory[drop].role !== 'user') {
      drop++
    }
    cleanedHistory = cleanedHistory.slice(drop)
  }

  const fallbackQuoteUserIdx =
    !hasExplicitQuote && ctx.selectedText
      ? cleanedHistory.findIndex((msg) => msg.role === 'user')
      : -1

  const chatMessages: SelectionPromptMessage[] = [{ role: 'system', content: systemContent }]

  cleanedHistory.forEach((msg, idx) => {
    const effectiveQuote = msg.role === 'user' ? (msg.quote || (idx === fallbackQuoteUserIdx ? ctx.selectedText : '')) : ''
    if (msg.role === 'user' && effectiveQuote) {
      const quotedLines = effectiveQuote
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
      const question = msg.content || '请结合整页上下文解释这段引用文字。'
      chatMessages.push({
        role: 'user',
        content: `【引用内容】\n${quotedLines}\n\n【我的问题】\n${question}`
      })
    } else {
      chatMessages.push({
        role: msg.role,
        content: msg.content
      })
    }
  })

  return chatMessages
}
