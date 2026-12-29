import type {
  AnnotationAnchor,
  AnnotationSide,
  PdfNormalizedRect,
  ReaderAnnotation
} from '@shared/annotations'
import type { ParaPair, Sentence } from '@shared/types'

export interface HighlightSegment {
  text: string
  annotation?: ReaderAnnotation
  /** 仅在某条有批注文字的高亮末尾为 true，用于渲染轻巧批注角标 */
  showNoteBadge?: boolean
}

export interface TextRangeMatch {
  start: number
  end: number
  annotation: ReaderAnnotation
}

function normalizeForMatch(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/**
 * 将某条标注定位到当前段落纯文本中的字符区间 [start, end)。
 * 优先校验精确 offset，若文本经重译或微调则用 prefix/suffix 上下文指纹或摘录文本模糊重锚。
 */
export function resolveAnnotationTextRange(
  fullText: string,
  annotation: ReaderAnnotation
): { start: number; end: number } | null {
  if (!fullText || annotation.kind === 'doc-note') return null
  const quote = annotation.quote.trim()
  if (!quote) return null

  const anchor = annotation.anchor
  if (
    anchor &&
    typeof anchor.startOffset === 'number' &&
    typeof anchor.endOffset === 'number' &&
    anchor.startOffset >= 0 &&
    anchor.endOffset <= fullText.length &&
    anchor.endOffset > anchor.startOffset
  ) {
    const slice = fullText.slice(anchor.startOffset, anchor.endOffset)
    if (normalizeForMatch(slice) === normalizeForMatch(quote)) {
      return { start: anchor.startOffset, end: anchor.endOffset }
    }
  }

  // 精确匹配所有出现位置，并用 prefix / suffix 选择最接近的一处
  const candidates: number[] = []
  let cursor = fullText.indexOf(quote)
  while (cursor !== -1 && candidates.length < 24) {
    candidates.push(cursor)
    cursor = fullText.indexOf(quote, cursor + 1)
  }

  if (candidates.length === 1) {
    return { start: candidates[0], end: candidates[0] + quote.length }
  }

  if (candidates.length > 1) {
    const prefix = anchor?.prefix ?? ''
    const suffix = anchor?.suffix ?? ''
    let bestIdx = candidates[0]
    let bestScore = -1
    for (const pos of candidates) {
      let score = 0
      if (prefix) {
        const before = fullText.slice(Math.max(0, pos - prefix.length), pos)
        if (before === prefix) score += 4
        else if (before.endsWith(prefix.slice(-12))) score += 2
      }
      if (suffix) {
        const after = fullText.slice(pos + quote.length, pos + quote.length + suffix.length)
        if (after === suffix) score += 4
        else if (after.startsWith(suffix.slice(0, 12))) score += 2
      }
      if (typeof anchor?.startOffset === 'number') {
        score -= Math.abs(pos - anchor.startOffset) / 10000
      }
      if (score > bestScore) {
        bestScore = score
        bestIdx = pos
      }
    }
    return { start: bestIdx, end: bestIdx + quote.length }
  }

  // 忽略空白差异的容错匹配（比如多换行/多空格）
  const escaped = quote.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  try {
    const m = new RegExp(escaped).exec(fullText)
    if (m && m[0].length > 0) {
      return { start: m.index, end: m.index + m[0].length }
    }
  } catch {
    // 忽略超长/极端正则异常
  }

  return null
}

/** 计算段内各条标注的字符区间，按开始位置排序，重叠时优先展示更新/更短的一条 */
export function resolveParaHighlightRanges(fullText: string, annotations: ReaderAnnotation[]): TextRangeMatch[] {
  const ranges: TextRangeMatch[] = []
  for (const annotation of annotations) {
    const resolved = resolveAnnotationTextRange(fullText, annotation)
    if (resolved) {
      ranges.push({ start: resolved.start, end: resolved.end, annotation })
    }
  }
  return ranges.sort(
    (a, b) => a.start - b.start || (a.end - a.start) - (b.end - b.start) || a.annotation.createdAt - b.annotation.createdAt
  )
}

/** 按指定子区间 [sliceStart, sliceEnd) 生成可渲染的高亮片段数组 */
export function sliceHighlightedSegments(
  fullText: string,
  ranges: TextRangeMatch[],
  sliceStart = 0,
  sliceEnd = fullText.length
): HighlightSegment[] {
  if (sliceEnd <= sliceStart) return []
  const overlapping = ranges.filter((r) => r.end > sliceStart && r.start < sliceEnd)
  if (overlapping.length === 0) {
    return [{ text: fullText.slice(sliceStart, sliceEnd) }]
  }

  // 收集区间边界点并逐段决策覆盖标注（更晚创建/更短的标注优先覆盖）
  const points = new Set<number>([sliceStart, sliceEnd])
  for (const r of overlapping) {
    points.add(Math.max(sliceStart, r.start))
    points.add(Math.min(sliceEnd, r.end))
  }
  const sorted = [...points].sort((a, b) => a - b)

  const segments: HighlightSegment[] = []
  for (let i = 0; i < sorted.length - 1; i++) {
    const from = sorted[i]
    const to = sorted[i + 1]
    if (to <= from) continue
    const covering = overlapping.filter((r) => r.start <= from && r.end >= to)
    let winner: TextRangeMatch | undefined
    if (covering.length > 0) {
      winner = covering.reduce((best, curr) => {
        if (curr.annotation.updatedAt !== best.annotation.updatedAt) {
          return curr.annotation.updatedAt > best.annotation.updatedAt ? curr : best
        }
        return curr.end - curr.start < best.end - best.start ? curr : best
      })
    }
    const showNoteBadge = Boolean(
      winner &&
        winner.annotation.note.trim() &&
        to === winner.end
    )
    const prev = segments[segments.length - 1]
    if (prev && prev.annotation?.id === winner?.annotation.id && !prev.showNoteBadge && !showNoteBadge) {
      prev.text += fullText.slice(from, to)
    } else {
      segments.push({
        text: fullText.slice(from, to),
        ...(winner ? { annotation: winner.annotation } : {}),
        ...(showNoteBadge ? { showNoteBadge: true } : {})
      })
    }
  }
  return segments
}

/** 拼接段落的 sentences 为与 DOM 展示完全一致的纯文本，并返回每句在整段文本中的 [start, end) 区间 */
export function buildSentenceTextMap(
  sentences: Sentence[],
  side: AnnotationSide
): { fullText: string; spans: Array<{ start: number; end: number }> } {
  const joiner = side === 'en' ? ' ' : ''
  let fullText = ''
  const spans: Array<{ start: number; end: number }> = []
  for (let i = 0; i < sentences.length; i++) {
    if (i > 0 && joiner) fullText += joiner
    const start = fullText.length
    const piece = side === 'en' ? sentences[i].en : sentences[i].zh
    fullText += piece
    spans.push({ start, end: fullText.length })
  }
  return { fullText, spans }
}

/** 从 DOM 段落节点内的文本选区 Range 计算段内纯文本 offset 与上下文指纹（排除角标与按钮等非正文节点） */
export function captureParaTextAnchor(paraEl: HTMLElement, range: Range): AnnotationAnchor | undefined {
  const bodyEl = paraEl.querySelector<HTMLElement>('.para-body') ?? paraEl
  const walker = document.createTreeWalker(bodyEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement
      if (!parent) return NodeFilter.FILTER_REJECT
      if (parent.closest('.retranslate, .annotation-markers, .hl-note-dot')) {
        return NodeFilter.FILTER_REJECT
      }
      return NodeFilter.FILTER_ACCEPT
    }
  })

  let fullText = ''
  let startOffset = -1
  let endOffset = -1
  let node: Node | null
  while ((node = walker.nextNode())) {
    const text = node.nodeValue ?? ''
    const len = text.length
    if (node === range.startContainer) {
      startOffset = fullText.length + Math.max(0, Math.min(len, range.startOffset))
    }
    if (node === range.endContainer) {
      endOffset = fullText.length + Math.max(0, Math.min(len, range.endOffset))
    }
    fullText += text
  }

  // 处理 startContainer / endContainer 落在元素节点上的情况（回退 Range.toString）
  if (startOffset < 0 || endOffset <= startOffset) {
    const prefixRange = document.createRange()
    try {
      prefixRange.selectNodeContents(bodyEl)
      prefixRange.setEnd(range.startContainer, range.startOffset)
      const beforeText = prefixRange.toString()
      const selected = range.toString()
      if (selected) {
        startOffset = beforeText.length
        endOffset = beforeText.length + selected.length
      }
    } catch {
      return undefined
    }
  }

  if (startOffset < 0 || endOffset <= startOffset) return undefined
  const prefix = fullText.slice(Math.max(0, startOffset - 24), startOffset)
  const suffix = fullText.slice(endOffset, Math.min(fullText.length, endOffset + 24))
  return {
    startOffset,
    endOffset,
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {})
  }
}

/** 从 PDF 页面 DOM 选区采集归一化页内矩形并合并同行相邻片段 */
export function capturePdfPageRects(pageEl: HTMLElement, range: Range): PdfNormalizedRect[] {
  const pageRect = pageEl.getBoundingClientRect()
  if (pageRect.width <= 0 || pageRect.height <= 0) return []
  const rawRects = Array.from(range.getClientRects())
  const normalized: PdfNormalizedRect[] = []

  for (const r of rawRects) {
    if (r.width < 1.5 || r.height < 1.5) continue
    // 过滤落在页面外的矩形
    const left = Math.max(pageRect.left, r.left)
    const right = Math.min(pageRect.right, r.right)
    const top = Math.max(pageRect.top, r.top)
    const bottom = Math.min(pageRect.bottom, r.bottom)
    if (right <= left || bottom <= top) continue
    normalized.push({
      x: (left - pageRect.left) / pageRect.width,
      y: (top - pageRect.top) / pageRect.height,
      w: (right - left) / pageRect.width,
      h: (bottom - top) / pageRect.height
    })
  }

  return mergeAdjacentLineRects(normalized)
}

/** 合并同一文本行上高度接近且水平相邻/重叠的小矩形，使 PDF 荧光笔高亮条更平滑 */
export function mergeAdjacentLineRects(rects: PdfNormalizedRect[]): PdfNormalizedRect[] {
  if (rects.length <= 1) return rects
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x)
  const merged: PdfNormalizedRect[] = []

  for (const rect of sorted) {
    const prev = merged[merged.length - 1]
    if (prev) {
      const prevMidY = prev.y + prev.h * 0.5
      const curMidY = rect.y + rect.h * 0.5
      const maxH = Math.max(prev.h, rect.h)
      const sameLine = Math.abs(prevMidY - curMidY) <= maxH * 0.45 && Math.min(prev.h, rect.h) / maxH >= 0.45
      const horizGap = rect.x - (prev.x + prev.w)
      if (sameLine && horizGap <= 0.025 && horizGap >= -prev.w) {
        const nextLeft = Math.min(prev.x, rect.x)
        const nextTop = Math.min(prev.y, rect.y)
        const nextRight = Math.max(prev.x + prev.w, rect.x + rect.w)
        const nextBottom = Math.max(prev.y + prev.h, rect.y + rect.h)
        prev.x = Number(nextLeft.toFixed(5))
        prev.y = Number(nextTop.toFixed(5))
        prev.w = Number((nextRight - nextLeft).toFixed(5))
        prev.h = Number((nextBottom - nextTop).toFixed(5))
        continue
      }
    }
    merged.push({
      x: Number(rect.x.toFixed(5)),
      y: Number(rect.y.toFixed(5)),
      w: Number(rect.w.toFixed(5)),
      h: Number(rect.h.toFixed(5))
    })
  }
  return merged
}

/** 为划选内容解析自动关联的对侧双语译文/原文快照 */
export function resolvePairedQuote(
  pairs: ParaPair[],
  paraIdx: number,
  side: AnnotationSide,
  quote: string
): string | undefined {
  if (paraIdx < 0 || paraIdx >= pairs.length) return undefined
  const pair = pairs[paraIdx]
  if (!pair) return undefined
  const cleanQuote = normalizeForMatch(quote).toLowerCase()
  const otherSide: AnnotationSide = side === 'en' ? 'zh' : 'en'

  if (pair.sentences && pair.sentences.length > 0 && cleanQuote) {
    const matched = pair.sentences.filter((s) => {
      const own = normalizeForMatch(side === 'en' ? s.en : s.zh).toLowerCase()
      return own && (own.includes(cleanQuote) || cleanQuote.includes(own))
    })
    if (matched.length > 0) {
      const joined = matched
        .map((s) => (otherSide === 'zh' ? s.zh : s.en).trim())
        .filter(Boolean)
        .join(otherSide === 'en' ? ' ' : '')
      if (joined) return joined.slice(0, 600)
    }
  }

  const fallback = (otherSide === 'zh' ? pair.zh : pair.en).trim()
  return fallback ? fallback.slice(0, 600) : undefined
}

/** 判断同一位置是否已存在近乎完全相同的标注（防止连点或重复拖选产生叠层垃圾） */
export function findDuplicateAnnotation(
  existing: ReaderAnnotation[],
  candidate: {
    paraIdx: number
    pageNumber?: number
    side: AnnotationSide
    quote: string
    anchor?: AnnotationAnchor
  }
): ReaderAnnotation | null {
  const normQuote = normalizeForMatch(candidate.quote)
  if (!normQuote) return null
  for (const item of existing) {
    if (item.kind === 'doc-note') continue
    if (item.side !== candidate.side || item.paraIdx !== candidate.paraIdx) continue
    if ((item.pageNumber ?? 0) !== (candidate.pageNumber ?? 0)) continue
    if (normalizeForMatch(item.quote) !== normQuote) continue
    if (
      typeof item.anchor?.startOffset === 'number' &&
      typeof candidate.anchor?.startOffset === 'number' &&
      item.anchor.startOffset !== candidate.anchor.startOffset
    ) {
      continue
    }
    return item
  }
  return null
}
