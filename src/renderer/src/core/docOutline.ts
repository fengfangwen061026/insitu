import type { DocData, ParaPair } from '@shared/types'

export type OutlineLevel = 1 | 2 | 3

export interface DocOutlineItem {
  id: string
  /** 主标题：优先展示中文译文，尚未翻译时展示清洗后的原文 */
  title: string
  /** 英文对照副标题（仅当主标题为中文且与原文不同时展示） */
  subtitle?: string
  level: OutlineLevel
  paraIdx: number
  page?: number
  source: 'pdf' | 'title' | 'profile'
  /** AI 脉络根据关键词近似匹配到正文位置时为 true */
  approximate?: boolean
}

export interface PdfNativeOutlineNode {
  title: string
  page: number
  level: OutlineLevel
}

export interface DocPageOverviewItem {
  page: number
  preview: string
  secondary?: string
  paraIdx: number
  paraCount: number
}

export interface ReaderBookmark {
  id: string
  docId: string
  title: string
  paraIdx: number
  pageNumber?: number
  excerpt?: string
  createdAt: number
  updatedAt: number
}

/** PDF.js PDFDocumentProxy 中读取内置目录所需的最小接口 */
export interface PdfOutlineDocumentLike {
  numPages: number
  getOutline(): Promise<unknown[] | null>
  getDestination(id: string): Promise<unknown>
  getPageIndex(ref: unknown): Promise<number>
}

interface RawPdfOutlineEntry {
  title?: unknown
  dest?: unknown
  items?: unknown
}

const BOOKMARK_PREFIX = 'reader-bookmarks:'
const MAX_PDF_OUTLINE_ITEMS = 500
const MAX_PDF_OUTLINE_DEPTH = 6

const EXCLUDED_LAYOUT_TYPES = new Set(['table-cell', 'figure-text', 'figure-caption', 'formula', 'unknown'])

/** 常见学术论文/书籍标准一级节名（中英文，大小写不敏感） */
const STANDARD_SECTION_HEADINGS = new Set([
  'abstract', 'introduction', 'background', 'overview', 'summary', 'executive summary',
  'related work', 'related works', 'literature review', 'preliminaries',
  'background and related work', 'problem formulation', 'problem statement',
  'method', 'methods', 'methodology', 'approach', 'architecture', 'model architecture',
  'system architecture', 'framework', 'design', 'implementation',
  'experiments', 'experiment', 'experimental setup', 'experimental results', 'evaluation',
  'results', 'results and discussion', 'results and analysis', 'discussion', 'analysis',
  'ablation study', 'ablation studies', 'case study', 'case studies',
  'limitations', 'limitations and future work', 'ethics statement', 'broader impact',
  'conclusion', 'conclusions', 'conclusion and future work', 'conclusions and future work', 'future work',
  'acknowledgement', 'acknowledgements', 'acknowledgment', 'acknowledgments',
  'references', 'bibliography', 'appendix', 'appendices', 'supplementary material',
  'preface', 'foreword', 'prologue', 'epilogue', 'afterword', 'glossary', 'index', 'contents', 'table of contents',
  '摘要', '引言', '绪论', '前言', '序言', '背景', '概述', '相关工作', '文献综述',
  '方法', '研究方法', '系统架构', '模型架构', '实验', '实验设置', '实验结果', '评估',
  '结果', '结果与讨论', '讨论', '分析', '局限性', '总结', '结论', '总结与展望', '未来工作',
  '致谢', '参考文献', '附录', '目录'
])

/** 英文折行半句末尾高频虚词（出现在末尾说明大概率是正文断行而非完整标题） */
const DANGLING_END_WORDS = new Set([
  'a', 'an', 'the', 'of', 'to', 'in', 'for', 'with', 'on', 'at', 'by', 'from', 'as',
  'into', 'onto', 'upon', 'about', 'over', 'under', 'between', 'through', 'during',
  'before', 'after', 'and', 'or', 'but', 'nor', 'so', 'yet', 'that', 'which', 'who',
  'whom', 'whose', 'where', 'when', 'while', 'because', 'if', 'than', 'is', 'are',
  'was', 'were', 'be', 'been', 'being', 'has', 'have', 'had', 'can', 'could', 'will',
  'would', 'shall', 'should', 'may', 'might', 'must', 'their', 'our', 'your', 'this',
  'these', 'those', 'its'
])

const PROFILE_STOPWORDS = new Set([
  '本文', '文章', '文档', '论文', '章节', '主要', '内容', '介绍', '阐述', '讨论',
  '分析', '探讨', '说明', '描述', '概述', '总结', '提出', '给出', '通过', '使用',
  '采用', '基于', '进行', '实现', '研究', '方法', '系统', '模型', '结构', '以及',
  '及其', '如何', '不同', '关键', '核心', '详细', '进一步', '部分', '方面', '问题'
])

const AFFILIATION_RE =
  /\b(?:university|institute|department|laboratory|faculty|college|school of|center for|centre for|corporation|corp\.|inc\.|ltd\.|llc|gmbh|google|microsoft|meta ai|openai|deepmind|anthropic|nvidia|ibm research|amazon|huawei|alibaba|tencent|bytedance|et\s+al\.?)\b/i
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/
const MARKDOWN_HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/
const NAMED_CHAPTER_RE =
  /^(?:(chapter|part|unit|book)\s+(?:[IVXLCDM]+|\d+)|(section|appendix)\s+(?:[A-Z]|\d+(?:\.\d+)*))(?:\b|[:.\-—\s]|$)/i
const CHINESE_CHAPTER_RE =
  /^(?:第[一二三四五六七八九十百千万零两0-9]+\s*[章节篇部讲回卷]|附录\s*[A-Z0-9一二三四五六七八九十]+)/
const NUMBERED_SECTION_RE = /^(\d{1,2}(?:\.\d{1,2}){0,3})\.?\s+(.+)$/
const ROMAN_SECTION_RE = /^([IVXLCDM]{1,5})\.\s+([A-Z][\s\S]+)$/

function getStore(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

function isBookmark(value: unknown, docId: string): value is ReaderBookmark {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<ReaderBookmark>
  return (
    item.docId === docId &&
    typeof item.id === 'string' &&
    typeof item.title === 'string' &&
    Number.isInteger(item.paraIdx) &&
    (item.excerpt === undefined || typeof item.excerpt === 'string')
  )
}

function cleanHeadingText(raw: string): string {
  const collapsed = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  const md = collapsed.match(MARKDOWN_HEADING_RE)
  return (md ? md[2] : collapsed).trim()
}

function normalizeMatchKey(text: string): string {
  return cleanHeadingText(text).toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]+/g, '')
}

function stripLeadingSectionNumber(text: string): { prefix: string; body: string } {
  const cleaned = cleanHeadingText(text)
  const num = cleaned.match(/^(\d{1,2}(?:\.\d{1,2}){0,3}\.?|[IVXLCDM]{1,5}\.|[A-Z]\.)\s+(.+)$/)
  return num ? { prefix: num[1], body: num[2].trim() } : { prefix: '', body: cleaned }
}

function truncateText(text: string, maxChars: number): string {
  const clean = cleanHeadingText(text)
  return clean.length <= maxChars ? clean : `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

function formatBilingualHeading(enRaw: string, zhRaw: string, preferredPrefix = ''): {
  title: string
  subtitle?: string
} {
  const en = cleanHeadingText(enRaw)
  const cleanZh = cleanHeadingText(zhRaw)
  const zh = cleanZh && cleanZh.length <= Math.max(120, en.length * 2.5 + 32) ? cleanZh : ''
  if (!zh) return { title: en }
  let displayZh = zh
  if (preferredPrefix) {
    const normalizedPrefix = preferredPrefix.replace(/\.$/, '')
    const zhPrefix = stripLeadingSectionNumber(zh).prefix.replace(/\.$/, '')
    if (!zhPrefix && !zh.startsWith(normalizedPrefix)) {
      displayZh = `${preferredPrefix} ${zh}`
    }
  }
  const subtitle = en && normalizeMatchKey(en) !== normalizeMatchKey(displayZh) ? en : undefined
  return { title: displayZh, subtitle }
}

function toOutlineLevel(level: number): OutlineLevel {
  return level <= 1 ? 1 : level === 2 ? 2 : 3
}

function detectExplicitHeadingLevel(raw: string): OutlineLevel | null {
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  const md = collapsed.match(MARKDOWN_HEADING_RE)
  if (md) return toOutlineLevel(md[1].length)
  if (NAMED_CHAPTER_RE.test(collapsed)) {
    return collapsed.split(/\s+/)[0].toLowerCase() === 'section' ? 2 : 1
  }
  if (CHINESE_CHAPTER_RE.test(collapsed)) {
    return /^第[一二三四五六七八九十百千万零两0-9]+\s*节/.test(collapsed) ? 2 : 1
  }
  const num = collapsed.match(NUMBERED_SECTION_RE)
  if (num) {
    const segments = num[1].split('.').map(Number)
    if (segments[0] >= 1 && segments[0] <= 50) return toOutlineLevel(segments.length)
  }
  if (ROMAN_SECTION_RE.test(collapsed) || STANDARD_SECTION_HEADINGS.has(collapsed.toLowerCase())) return 1
  return null
}

function isNoisyHeadingText(raw: string, isPrimaryDocTitle = false): boolean {
  const text = cleanHeadingText(raw)
  if (!text || text.length < 2 || text.length > 110 || text.split(/\s+/).length > 15) return true

  // 纯数字/页码/日期/URL/参考文献/图表题注
  if (
    /^[\d\s.,:%/+\-–—()[\]·•*]+$/.test(text) ||
    /^(?:page|p\.?)\s*\d+(?:\s*(?:of|\/)\s*\d+)?$/i.test(text) ||
    /^(?:v|ver\.?)\s*\d+(?:\.\d+)*$/i.test(text) ||
    /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}$/i.test(text) ||
    /^\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?$/.test(text) ||
    /https?:\/\/|www\.|@[\w.-]+\.[a-z]{2,}|arxiv:\d/i.test(text) ||
    /^\[\d+\]\s+/.test(text) ||
    /^(?:figure|fig\.|table|tbl\.|eq\.|equation|algorithm|listing|图|表|公式|算法)\s*\d+\b/i.test(text)
  ) {
    return true
  }

  // 句末标点或左引号对话（允许问号标题如 "Why Self-Attention?"）
  if (/[.!。！,，;；:：\-–—]$/.test(text)) return true
  if (/^["'“‘(（]/.test(text) && !/^\(\d+\)/.test(text)) return true

  // 英文折行断句（小写开头或末尾停在虚词）
  if (!CJK_RE.test(text)) {
    if (/^[a-z]/.test(text)) return true
    const words = text.split(/\s+/)
    const lastWord = words[words.length - 1].replace(/[^a-zA-Z]/g, '').toLowerCase()
    if (words.length >= 3 && DANGLING_END_WORDS.has(lastWord)) return true
  }

  // 作者/机构栏（文档首个超大标题豁免）
  if (!isPrimaryDocTitle && (AFFILIATION_RE.test(text) || (text.match(/,/g)?.length ?? 0) >= 2)) {
    return true
  }
  return false
}

function isValidNumberedSection(raw: string): boolean {
  const match = cleanHeadingText(raw).match(NUMBERED_SECTION_RE)
  if (!match) return false
  const firstNum = Number(match[1].split('.')[0])
  const rest = match[2].trim()
  if (firstNum < 1 || firstNum > 50 || rest.length < 2 || rest.length > 85) return false
  if (/^[a-z0-9%$€£¥]/.test(rest) || rest.split(/\s+/).length > 12) return false
  return !/^(?:mg|kg|cm|mm|ms|km|hz|khz|mhz|ghz|gb|mb|kb|tb|usd|eur|cny|fps|dpi|px|pt|em)\b/i.test(rest)
}

function computeBodyFontSize(pairs: readonly ParaPair[]): number {
  const textSizes = pairs
    .filter((p) => p.layoutType === 'text' && typeof p.fontSize === 'number' && p.fontSize > 0)
    .map((p) => p.fontSize!)
  const pool = textSizes.length > 0
    ? textSizes
    : pairs.filter((p) => typeof p.fontSize === 'number' && p.fontSize > 0).map((p) => p.fontSize!)
  if (pool.length === 0) return 10
  pool.sort((a, b) => a - b)
  return pool[Math.floor(pool.length / 2)]
}

interface CandidateHeading {
  paraIdx: number
  en: string
  zh: string
  page?: number
  fontSize?: number
  layoutType?: ParaPair['layoutType']
  explicitLevel: OutlineLevel | null
  strongSignal: boolean
}

function classifyPairCandidate(
  pair: ParaPair,
  paraIdx: number,
  hasPdfLayout: boolean,
  bodySize: number,
  isFirstTitleCandidate: boolean
): CandidateHeading | null {
  if (pair.layoutType && EXCLUDED_LAYOUT_TYPES.has(pair.layoutType)) return null
  const primaryRaw = pair.en.trim() || pair.zh.trim()
  if (!primaryRaw) return null

  const cleanPrimary = cleanHeadingText(primaryRaw)
  if (!cleanPrimary) return null
  const base = {
    paraIdx,
    en: cleanHeadingText(pair.en),
    zh: cleanHeadingText(pair.zh),
    page: pair.bbox?.page,
    fontSize: pair.fontSize,
    layoutType: pair.layoutType
  }

  if (MARKDOWN_HEADING_RE.test(primaryRaw)) {
    if (cleanPrimary.length > 120) return null
    return { ...base, explicitLevel: detectExplicitHeadingLevel(primaryRaw), strongSignal: true }
  }

  const isBigTitle = pair.layoutType === 'title' && (!pair.fontSize || pair.fontSize >= bodySize * 1.15)
  const isPrimaryDocTitle = isFirstTitleCandidate && isBigTitle && (pair.bbox?.page ?? 1) === 1
  if (isNoisyHeadingText(cleanPrimary, isPrimaryDocTitle)) return null

  const isStrongPattern =
    STANDARD_SECTION_HEADINGS.has(cleanPrimary.toLowerCase()) ||
    NAMED_CHAPTER_RE.test(cleanPrimary) ||
    CHINESE_CHAPTER_RE.test(cleanPrimary) ||
    isValidNumberedSection(cleanPrimary) ||
    (ROMAN_SECTION_RE.test(cleanPrimary) && cleanPrimary.length <= 80)

  if (isStrongPattern) {
    return { ...base, explicitLevel: detectExplicitHeadingLevel(cleanPrimary), strongSignal: true }
  }
  if (pair.layoutType === 'title') {
    return { ...base, explicitLevel: null, strongSignal: Boolean(pair.fontSize && pair.fontSize >= bodySize * 1.32) }
  }

  // 有 PDF 坐标的正文行绝不回退到宽泛英文正则，仅允许明显大字号加粗短标题；纯文本仅接受显式加粗短标题
  const boldOk =
    Boolean(pair.bold) &&
    cleanPrimary.length >= (hasPdfLayout ? 4 : 3) &&
    cleanPrimary.length <= 72 &&
    cleanPrimary.split(/\s+/).length <= 10 &&
    (!hasPdfLayout || (typeof pair.fontSize === 'number' && pair.fontSize >= bodySize * 1.06))

  return boldOk ? { ...base, explicitLevel: null, strongSignal: false } : null
}

/** 合并同页、字号相近且垂直间距紧密的连续多行 title（如两行论文主标题） */
function buildLogicalPairs(pairs: readonly ParaPair[]): Array<{ pair: ParaPair; paraIdx: number }> {
  const result: Array<{ pair: ParaPair; paraIdx: number }> = []
  for (let i = 0; i < pairs.length; i++) {
    const cur = pairs[i]
    const prevEntry = result[result.length - 1]
    if (
      prevEntry &&
      prevEntry.pair.layoutType === 'title' &&
      cur.layoutType === 'title' &&
      prevEntry.pair.bbox &&
      cur.bbox &&
      prevEntry.pair.bbox.page === cur.bbox.page &&
      detectExplicitHeadingLevel(cleanHeadingText(cur.en || cur.zh)) === null
    ) {
      const sizeA = prevEntry.pair.fontSize ?? prevEntry.pair.bbox.height
      const sizeB = cur.fontSize ?? cur.bbox.height
      const gap = prevEntry.pair.bbox.y - (cur.bbox.y + cur.bbox.height)
      const prevEn = cleanHeadingText(prevEntry.pair.en)
      const curEn = cleanHeadingText(cur.en)
      if (
        sizeA > 0 &&
        sizeB > 0 &&
        Math.abs(sizeA - sizeB) / Math.max(sizeA, sizeB) <= 0.16 &&
        gap >= -sizeA * 0.5 &&
        gap <= sizeA * 1.7 &&
        (prevEn + ' ' + curEn).length <= 110
      ) {
        const prevZh = cleanHeadingText(prevEntry.pair.zh)
        const curZh = cleanHeadingText(cur.zh)
        const minX = Math.min(prevEntry.pair.bbox.x, cur.bbox.x)
        const minY = Math.min(prevEntry.pair.bbox.y, cur.bbox.y)
        const maxX = Math.max(prevEntry.pair.bbox.x + prevEntry.pair.bbox.width, cur.bbox.x + cur.bbox.width)
        const maxY = Math.max(prevEntry.pair.bbox.y + prevEntry.pair.bbox.height, cur.bbox.y + cur.bbox.height)
        const sepEn = CJK_RE.test(prevEn) && CJK_RE.test(curEn) ? '' : ' '
        prevEntry.pair = {
          ...prevEntry.pair,
          en: prevEn && curEn ? `${prevEn}${sepEn}${curEn}` : prevEn || curEn,
          zh: prevZh && curZh ? `${prevZh}${curZh}` : prevZh || curZh,
          bbox: { x: minX, y: minY, width: maxX - minX, height: maxY - minY, page: prevEntry.pair.bbox.page }
        }
        continue
      }
    }
    result.push({ pair: cur, paraIdx: i })
  }
  return result
}

function pruneOverdenseCandidates(candidates: CandidateHeading[], totalPairs: number): CandidateHeading[] {
  if (candidates.length <= 6) return candidates
  const byPage = new Map<number, CandidateHeading[]>()
  for (const c of candidates) {
    if (c.page === undefined) continue
    const list = byPage.get(c.page) ?? []
    list.push(c)
    byPage.set(c.page, list)
  }

  const droppedIndices = new Set<number>()
  for (const list of byPage.values()) {
    if (list.length <= 5) continue
    const keep = new Set(list.filter((c) => c.strongSignal))
    if (keep.size === 0) {
      ;[...list].sort((a, b) => (b.fontSize ?? 0) - (a.fontSize ?? 0)).slice(0, 2).forEach((c) => keep.add(c))
    }
    for (const c of list) {
      if (!keep.has(c)) droppedIndices.add(c.paraIdx)
    }
  }

  const filtered = candidates.filter((c) => !droppedIndices.has(c.paraIdx))
  if (filtered.length > 60 && filtered.length > totalPairs * 0.35) {
    const strongOnly = filtered.filter((c) => c.strongSignal)
    if (strongOnly.length >= 2) return strongOnly
  }
  return filtered
}

function assignCandidateLevels(candidates: CandidateHeading[]): OutlineLevel[] {
  const sizes = candidates.map((c) => c.fontSize).filter((s): s is number => typeof s === 'number' && s > 0)
  const maxSize = sizes.length > 0 ? Math.max(...sizes) : 0
  return candidates.map((c) => {
    if (c.explicitLevel !== null) return c.explicitLevel
    if (maxSize > 0 && typeof c.fontSize === 'number') {
      const ratio = c.fontSize / maxSize
      return ratio >= 0.88 ? 1 : ratio >= 0.72 ? 2 : 3
    }
    return c.layoutType === 'title' ? 1 : 2
  })
}

function matchNativeOutlinePair(
  rawTitle: string,
  page: number,
  pairs: readonly ParaPair[]
): { paraIdx: number; pair?: ParaPair } {
  const fullKey = normalizeMatchKey(rawTitle)
  const bodyKey = normalizeMatchKey(stripLeadingSectionNumber(rawTitle).body)
  if (!fullKey && !bodyKey) return { paraIdx: -1 }

  let firstOnPage = -1
  let bestIdx = -1
  let bestScore = 0
  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i]
    const pairPage = pair.bbox?.page
    if (pairPage === page && firstOnPage < 0) firstOnPage = i
    if (pairPage !== undefined && Math.abs(pairPage - page) > 1) continue
    if (pair.layoutType && EXCLUDED_LAYOUT_TYPES.has(pair.layoutType)) continue

    const enKey = normalizeMatchKey(pair.en)
    const zhKey = normalizeMatchKey(pair.zh)
    if (!enKey && !zhKey) continue

    const bonus = (pairPage === page ? 10 : 0) + (pair.layoutType === 'title' ? 5 : 0)
    let score = 0
    if (enKey === fullKey || (bodyKey.length >= 4 && enKey === bodyKey) || zhKey === fullKey) {
      score = 100 + bonus
    } else if (
      enKey.length >= 4 &&
      fullKey.length >= 4 &&
      enKey.length <= fullKey.length * 1.6 + 20 &&
      (enKey.includes(bodyKey.length >= 4 ? bodyKey : fullKey) || fullKey.includes(enKey))
    ) {
      score = 60 + bonus
    }
    if (score > bestScore) {
      bestScore = score
      bestIdx = i
    }
  }
  return bestIdx >= 0 ? { paraIdx: bestIdx, pair: pairs[bestIdx] } : { paraIdx: firstOnPage }
}

function extractGistTokens(gist: string): string[] {
  const tokens = new Set<string>()
  for (const w of gist.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g) ?? []) {
    if (!DANGLING_END_WORDS.has(w)) tokens.add(w)
  }
  for (const run of gist.match(/[\u3400-\u9fff]{2,}/g) ?? []) {
    if (run.length <= 4 && !PROFILE_STOPWORDS.has(run)) tokens.add(run)
    for (let i = 0; i + 2 <= run.length; i++) {
      const gram = run.slice(i, i + 2)
      if (!PROFILE_STOPWORDS.has(gram)) tokens.add(gram)
    }
  }
  return [...tokens]
}

/** 将 AI 全文脉络（doc.profile.outline）转为可读目录，并尽力近似锚定到文档位置 */
export function extractProfileOutline(doc: Pick<DocData, 'pairs' | 'profile'>): DocOutlineItem[] {
  const raw = doc.profile?.outline ?? []
  if (raw.length === 0) return []
  const pairs = doc.pairs
  const total = pairs.length
  const corpus = pairs.map((p) => `${p.zh} ${p.en}`.toLowerCase())

  return raw
    .map((item) => cleanHeadingText(item.gist))
    .filter(Boolean)
    .map((gist, index, arr) => {
      let bestIdx = -1
      let bestScore = 0
      const tokens = total > 0 ? extractGistTokens(gist) : []
      if (tokens.length > 0) {
        const expectedRatio = (index + 0.5) / arr.length
        for (let i = 0; i < total; i++) {
          if (pairs[i].layoutType && EXCLUDED_LAYOUT_TYPES.has(pairs[i].layoutType!)) continue
          const text = corpus[i]
          if (!text.trim()) continue
          let hits = 0
          let weight = 0
          for (const tok of tokens) {
            if (text.includes(tok)) {
              hits++
              weight += tok.length >= 4 ? 2.5 : 1.2
            }
          }
          if (hits < 2 && weight < 2.5) continue
          const score = weight + (pairs[i].layoutType === 'title' ? 1.2 : 0) - Math.abs(i / total - expectedRatio) * 1.4
          if (score > bestScore) {
            bestScore = score
            bestIdx = i
          }
        }
      }
      const matchedPage = bestIdx >= 0 ? pairs[bestIdx].bbox?.page : undefined
      return {
        id: `profile-${index}`,
        title: gist,
        level: 1 as OutlineLevel,
        paraIdx: bestIdx,
        ...(matchedPage ? { page: matchedPage } : {}),
        source: 'profile' as const,
        ...(bestIdx >= 0 ? { approximate: true } : {})
      }
    })
}

/** 提取文档结构目录：优先 PDF 内置书签树（配对译文），其次高精度去噪标题，最后回退 AI 全文脉络 */
export function extractDocOutline(
  doc: Pick<DocData, 'pairs' | 'profile'>,
  pdfNativeOutline?: readonly PdfNativeOutlineNode[]
): DocOutlineItem[] {
  const pairs = doc.pairs
  if (pdfNativeOutline && pdfNativeOutline.length > 0) {
    return pdfNativeOutline.map((node, index) => {
      const matched = matchNativeOutlinePair(node.title, node.page, pairs)
      const { prefix } = stripLeadingSectionNumber(node.title)
      const formatted = matched.pair
        ? formatBilingualHeading(node.title, matched.pair.zh, prefix)
        : { title: cleanHeadingText(node.title) }
      return {
        id: `pdf-${index}-${node.page}`,
        title: formatted.title,
        ...(formatted.subtitle ? { subtitle: formatted.subtitle } : {}),
        level: node.level,
        paraIdx: matched.paraIdx,
        page: node.page,
        source: 'pdf' as const
      }
    })
  }

  const hasPdfLayout = pairs.some((p) => Boolean(p.bbox))
  const bodySize = computeBodyFontSize(pairs)
  const rawCandidates: CandidateHeading[] = []
  for (const { pair, paraIdx } of buildLogicalPairs(pairs)) {
    const candidate = classifyPairCandidate(pair, paraIdx, hasPdfLayout, bodySize, rawCandidates.length === 0)
    if (candidate) rawCandidates.push(candidate)
  }

  const pruned = pruneOverdenseCandidates(rawCandidates, pairs.length)
  if (pruned.length > 0) {
    const levels = assignCandidateLevels(pruned)
    return pruned.map((item, idx) => {
      const formatted = formatBilingualHeading(item.en, item.zh, stripLeadingSectionNumber(item.en).prefix)
      return {
        id: `para-${item.paraIdx}`,
        title: formatted.title,
        ...(formatted.subtitle ? { subtitle: formatted.subtitle } : {}),
        level: levels[idx],
        paraIdx: item.paraIdx,
        ...(item.page ? { page: item.page } : {}),
        source: 'title' as const
      }
    })
  }

  return extractProfileOutline(doc)
}

/** 从已加载的 PDF.js 文档代理中解析内置目录树（拍平为带 1-indexed 页码与层级的节点数组） */
export async function resolvePdfNativeOutline(pdf: PdfOutlineDocumentLike): Promise<PdfNativeOutlineNode[]> {
  let rawOutline: unknown[] | null = null
  try {
    rawOutline = await pdf.getOutline()
  } catch {
    return []
  }
  if (!Array.isArray(rawOutline) || rawOutline.length === 0) return []

  const refPageCache = new Map<string, number>()
  const result: PdfNativeOutlineNode[] = []

  async function resolvePage(dest: unknown): Promise<number | null> {
    if (!dest) return null
    let resolved: unknown = dest
    if (typeof resolved === 'string') {
      try {
        resolved = await pdf.getDestination(resolved)
      } catch {
        return null
      }
    }
    if (!Array.isArray(resolved) || resolved.length === 0) return null
    const target = resolved[0]
    if (typeof target === 'number' && Number.isInteger(target)) {
      const page = target + 1
      return page >= 1 && page <= pdf.numPages ? page : null
    }
    if (target && typeof target === 'object') {
      const refObj = target as { num?: unknown; gen?: unknown }
      const cacheKey = typeof refObj.num === 'number' && typeof refObj.gen === 'number' ? `${refObj.num}:${refObj.gen}` : ''
      if (cacheKey && refPageCache.has(cacheKey)) return refPageCache.get(cacheKey)!
      try {
        const page = (await pdf.getPageIndex(target)) + 1
        if (page >= 1 && page <= pdf.numPages) {
          if (cacheKey) refPageCache.set(cacheKey, page)
          return page
        }
      } catch {
        return null
      }
    }
    return null
  }

  async function walk(nodes: unknown[], depth: number): Promise<void> {
    if (depth > MAX_PDF_OUTLINE_DEPTH || result.length >= MAX_PDF_OUTLINE_ITEMS) return
    for (const raw of nodes) {
      if (result.length >= MAX_PDF_OUTLINE_ITEMS) break
      if (!raw || typeof raw !== 'object') continue
      const entry = raw as RawPdfOutlineEntry
      const title = typeof entry.title === 'string' ? cleanHeadingText(entry.title) : ''
      if (title) {
        const page = await resolvePage(entry.dest)
        if (page !== null) result.push({ title, page, level: toOutlineLevel(depth) })
      }
      if (Array.isArray(entry.items) && entry.items.length > 0) await walk(entry.items, depth + 1)
    }
  }

  await walk(rawOutline, 1)
  return result
}

/** 为 PDF 文档生成逐页摘要速览（优先该页首条标题或首段译文，纯图页标明「图片或插图页」） */
export function buildPdfPageOverviews(pairs: readonly ParaPair[], totalPages: number): DocPageOverviewItem[] {
  const safeTotal = Math.max(0, Math.floor(Number.isFinite(totalPages) ? totalPages : 0))
  if (safeTotal === 0) return []

  const byPage = new Map<number, Array<{ idx: number; pair: ParaPair }>>()
  for (const { pair, paraIdx } of buildLogicalPairs(pairs)) {
    const page = pair.bbox?.page
    if (!page || page < 1 || page > safeTotal) continue
    const list = byPage.get(page) ?? []
    list.push({ idx: paraIdx, pair })
    byPage.set(page, list)
  }

  const overviews: DocPageOverviewItem[] = []
  for (let page = 1; page <= safeTotal; page++) {
    const entries = byPage.get(page) ?? []
    if (entries.length === 0) {
      overviews.push({ page, preview: '图片或插图页', paraIdx: -1, paraCount: 0 })
      continue
    }
    const cleanTitleEntry = entries.find(
      ({ pair }) => pair.layoutType === 'title' && !isNoisyHeadingText(pair.en || pair.zh, page === 1)
    )
    const contentEntry =
      cleanTitleEntry ??
      entries.find(({ pair }) => !pair.layoutType || !EXCLUDED_LAYOUT_TYPES.has(pair.layoutType)) ??
      entries[0]
    const zh = cleanHeadingText(contentEntry.pair.zh)
    const en = cleanHeadingText(contentEntry.pair.en)
    const secondary =
      cleanTitleEntry && zh && en && normalizeMatchKey(zh) !== normalizeMatchKey(en)
        ? truncateText(en, 56)
        : undefined
    overviews.push({
      page,
      preview: truncateText(zh || en || '图片或插图页', 48),
      ...(secondary ? { secondary } : {}),
      paraIdx: contentEntry.idx,
      paraCount: entries.length
    })
  }
  return overviews
}

/** 查找当前阅读位置对应的激活目录项 ID（最后一个 <= 当前页/当前段的可跳转目录项） */
export function findActiveOutlineId(
  outline: readonly DocOutlineItem[],
  currentPara: number,
  currentPage: number,
  isPdf: boolean
): string {
  let activeId = ''
  for (const item of outline) {
    if (isPdf && currentPage > 0) {
      if (item.page !== undefined && item.page <= currentPage) activeId = item.id
    } else if (currentPara >= 0 && item.paraIdx >= 0 && item.paraIdx <= currentPara) {
      activeId = item.id
    }
  }
  return activeId
}

export function defaultBookmarkTitle(paraIdx: number, pageNumber: number, contextText?: string): string {
  const base = pageNumber > 0 ? `第 ${pageNumber} 页` : `第 ${Math.max(0, paraIdx) + 1} 段`
  const hint = contextText ? truncateText(contextText, 26) : ''
  return hint ? `${base} · ${hint}` : base
}

export function findBookmarkAtPosition(
  bookmarks: readonly ReaderBookmark[],
  currentPara: number,
  currentPage: number,
  isPdf: boolean
): ReaderBookmark | undefined {
  if (isPdf && currentPage > 0) return bookmarks.find((item) => item.pageNumber === currentPage)
  if (currentPara >= 0) return bookmarks.find((item) => item.paraIdx === currentPara && !item.pageNumber)
  return undefined
}

export function loadBookmarks(docId: string): ReaderBookmark[] {
  const store = getStore()
  if (!store || !docId) return []
  const key = `${BOOKMARK_PREFIX}${docId}`
  try {
    const raw = store.getItem(key)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) throw new Error('bookmarks must be an array')
    return parsed.filter((item): item is ReaderBookmark => isBookmark(item, docId))
  } catch {
    try {
      store.removeItem(key)
    } catch {
      // ignore storage errors
    }
    return []
  }
}

export function saveBookmarks(docId: string, bookmarks: ReaderBookmark[]): void {
  const store = getStore()
  if (!store || !docId) return
  try {
    store.setItem(`${BOOKMARK_PREFIX}${docId}`, JSON.stringify(bookmarks.filter((item) => isBookmark(item, docId))))
  } catch {
    // ignore storage errors
  }
}

export function addBookmark(input: Omit<ReaderBookmark, 'id' | 'createdAt' | 'updatedAt'> & Partial<Pick<ReaderBookmark, 'id' | 'createdAt' | 'updatedAt'>>): ReaderBookmark {
  const now = Date.now()
  const bookmark: ReaderBookmark = {
    ...input,
    id: input.id || `bookmark-${now}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now
  }
  saveBookmarks(bookmark.docId, [...loadBookmarks(bookmark.docId), bookmark])
  return bookmark
}

export function updateBookmark(
  docId: string,
  id: string,
  patch: Partial<Pick<ReaderBookmark, 'title' | 'paraIdx' | 'pageNumber' | 'excerpt'>>
): ReaderBookmark | null {
  const current = loadBookmarks(docId)
  const found = current.find((item) => item.id === id)
  if (!found) return null
  const next = { ...found, ...patch, updatedAt: Date.now() }
  saveBookmarks(docId, current.map((item) => item.id === id ? next : item))
  return next
}

export function deleteBookmark(docId: string, id: string): boolean {
  const current = loadBookmarks(docId)
  const next = current.filter((item) => item.id !== id)
  if (next.length === current.length) return false
  saveBookmarks(docId, next)
  return true
}

/** 筛选双语目录条目（支持中英文标题与页码关键词） */
export function filterOutlineItems(outline: readonly DocOutlineItem[], query: string): DocOutlineItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...outline]
  return outline.filter(
    (item) =>
      item.title.toLowerCase().includes(q) ||
      (item.subtitle?.toLowerCase().includes(q) ?? false) ||
      (item.page ? `p${item.page} 第${item.page}页`.includes(q) : false)
  )
}

/** 筛选 PDF 按页速览列表（支持页码与中英文摘要关键词） */
export function filterPageOverviews(
  overviews: readonly DocPageOverviewItem[],
  query: string
): DocPageOverviewItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...overviews]
  return overviews.filter(
    (item) =>
      `${item.page} p${item.page} 第${item.page}页`.includes(q) ||
      item.preview.toLowerCase().includes(q) ||
      (item.secondary?.toLowerCase().includes(q) ?? false)
  )
}

/** 按正文阅读位置排序书签（PDF 按页码，流式文本按段落下标，同位按创建时间） */
export function sortReaderBookmarks(bookmarks: readonly ReaderBookmark[], isPdf: boolean): ReaderBookmark[] {
  return [...bookmarks].sort((a, b) => {
    if (isPdf) {
      const diff = (a.pageNumber ?? Number.MAX_SAFE_INTEGER) - (b.pageNumber ?? Number.MAX_SAFE_INTEGER)
      if (diff !== 0) return diff
    } else if (a.paraIdx !== b.paraIdx) {
      return a.paraIdx - b.paraIdx
    }
    return a.createdAt - b.createdAt
  })
}
