import type { AppErrorCode } from './appErrors'
import type { ConversionEngine, DocFormat } from './formats'

export type { ConversionEngine, DocFormat }

/** 文档定位（导入时 LLM 全篇预读生成，类似 /init） */
export interface DocProfile {
  title: string
  domain: string
  summary: string
  audience: string
  style: string
  keyTerms: { en: string; zh: string; note: string }[]
  outline: { gist: string }[]
}

export interface Sentence {
  en: string
  zh: string
}

/** 段落边界框（PDF 坐标系：左下角原点，y 向上） */
export interface BBox {
  x: number
  y: number
  width: number
  height: number
  page: number
}

/**
 * 版面类型（决定翻译策略与原位排版样式）
 * - text / title / figure-caption：逐段翻译
 * - table-cell：表格单元格（保留单元格内几何边界与多行完整语义）
 * - figure-text：图表内短标签（含 OCR 识别的图片文字），按页批量翻译
 * - formula / unknown：不翻译、不覆盖（公式、页码、页眉页脚），解析阶段即丢弃
 */
export type LayoutType = 'text' | 'title' | 'formula' | 'figure-caption' | 'figure-text' | 'table-cell' | 'unknown'

export interface ParaPair {
  id: string
  en: string
  zh: string
  zhStatus: 'done' | 'pending'
  /** 逐句对齐（M6：翻译时生成；旧数据无此字段，回退段落级联动） */
  sentences?: Sentence[]
  /** 段落几何信息（M7+：用于原位渲染；旧数据无此字段） */
  bbox?: BBox
  /** 表格单元格几何边界（PDF 坐标系，仅表格单元格存在，用于保护边线与防跨列溢出） */
  cellBox?: BBox
  /** 版面类型（M8+：公式不翻译，标题特殊处理） */
  layoutType?: LayoutType
  /** 原文主字号（PDF pt），原位排版的起始字号 */
  fontSize?: number
  /** 原段落行数，用于保持原始行距而不是按默认段落行距重排 */
  lineCount?: number
  /** 粗体提示（从 PDF 字体名/版面标题推断） */
  bold?: boolean
  /** 来源：文本层 / OCR（扫描页或图片内文字） */
  origin?: 'text' | 'ocr'
}

export interface DocMeta {
  id: string
  title: string
  name: string
  sourcePath: string
  folderId: string
  sourceFormat: DocFormat
  /** 非 PDF 文档自动转换为 PDF 后的本地缓存路径 */
  convertedPdfPath?: string
  /** 自动格式转换使用的引擎 */
  conversionEngine?: ConversionEngine
  direction: 'en-zh'
  createdAt: number
  updatedAt: number
  pct: number
  lastParaIdx: number
  lastParaId: string
  offsetRatio: number
  readMask: number[]
  /** PDF 视图上次停留页码（1-indexed） */
  lastPdfPage?: number
  profile: DocProfile | null
  pairsCount: number
  translatedCount: number
  translationStatus: 'pending' | 'running' | 'paused' | 'done' | 'error'
  translationError?: string
  translationErrorCode?: AppErrorCode
  /** PDF 文本框布局版本；用于已有文档自动重建坐标单元 */
  layoutVersion?: number
  /** 精读笔记/高亮数量快照（供书架列表免读笔记文件展示） */
  annotationCount?: number
}

export type PdfPageRotation = 0 | 90 | 180 | 270

export function normalizePdfRotation(value: unknown): PdfPageRotation {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  const mod = ((Math.trunc(value) % 360) + 360) % 360
  if (mod === 90 || mod === 180 || mod === 270) return mod
  return 0
}

export interface PdfPageInfo {
  page: number
  /** 旋转后的可视页宽（pt） */
  width: number
  /** 旋转后的可视页高（pt） */
  height: number
  /** 最终显示旋转角（顺时针 0/90/180/270，已合并 PDF 原生 /Rotate 与自动/手动转正） */
  rotation?: PdfPageRotation
}

export interface DocData extends DocMeta {
  pairs: ParaPair[]
  /** PDF 各页尺寸（pt）；有值表示该文档支持原位渲染 */
  pdfPages?: PdfPageInfo[]
}

export interface Folder {
  id: string
  name: string
  parentId: string | null
  order: number
}

export interface WordItem {
  id: string
  word: string
  phon: string
  pos?: string
  def: string
  src: string
  eg: string
  time: string
  /** 加入时间戳（ms） */
  createdAt?: number
  /** 来源文档 ID（跟随文档所属文件夹） */
  docId?: string
  /** 所属文件夹 ID（文档被删除或手动加词时的归属兜底） */
  folderId?: string
  /** 手动加入的单词本 ID 列表 */
  bookIds?: string[]
  /** 复习掌握状态 */
  known?: boolean
  /** 复习次数 */
  reviewCount?: number
  /** 最近复习时间戳（ms） */
  lastReviewedAt?: number
  /** FSRS 记忆稳定性（天） */
  fsrsStability?: number
  /** FSRS 难度（1–10） */
  fsrsDifficulty?: number
  /** FSRS 卡片阶段 */
  fsrsState?: 'new' | 'learning' | 'review' | 'relearning'
  /** FSRS 遗忘次数 */
  fsrsLapses?: number
  /** 下次到期时间戳（ms） */
  nextReviewAt?: number
}

export interface Wordbook {
  id: string
  name: string
  /** 绑定的文件夹 ID 列表（所选文件夹及其全部子文件夹的单词都会自动收录） */
  folderIds: string[]
  createdAt: number
  updatedAt: number
}

export const ROOT_FOLDER = 'root'
export const ALL_WORDBOOK_ID = 'all'
export const PDF_LAYOUT_VERSION = 5

export const EMPTY_PROFILE: DocProfile = {
  title: '',
  domain: '未定位',
  summary: '',
  audience: '',
  style: '',
  keyTerms: [],
  outline: []
}

function readProfileString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 兼容模型输出字符串数组或异名字段，提取单条文档脉络文本 */
function extractOutlineGist(item: unknown): string {
  if (typeof item === 'string') return item.trim()
  if (!item || typeof item !== 'object') return ''
  const rec = item as Record<string, unknown>
  const direct = readProfileString(rec.gist)
  if (direct) return direct
  const title = readProfileString(rec.title)
  const summary = readProfileString(rec.summary)
  if (title && summary) return `${title}：${summary}`
  if (title || summary) return title || summary
  for (const key of ['text', 'content', 'heading', 'section', 'name']) {
    const candidate = readProfileString(rec[key])
    if (candidate) return candidate
  }
  return ''
}

/** 规范化 LLM 生成或磁盘读入的文档定位，防止异常结构导致阅读器/导出/检索崩溃 */
export function normalizeDocProfile(raw: unknown): DocProfile {
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const keyTerms = Array.isArray(rec.keyTerms)
    ? rec.keyTerms
        .map((item) => {
          if (!item || typeof item !== 'object') return null
          const term = item as Record<string, unknown>
          const en = readProfileString(term.en)
          if (!en) return null
          return {
            en,
            zh: readProfileString(term.zh),
            note: readProfileString(term.note)
          }
        })
        .filter((item): item is { en: string; zh: string; note: string } => item !== null)
    : []

  const outline = Array.isArray(rec.outline)
    ? rec.outline
        .map((item) => extractOutlineGist(item))
        .filter(Boolean)
        .map((gist) => ({ gist }))
    : []

  return {
    title: readProfileString(rec.title),
    domain: readProfileString(rec.domain) || '未定位',
    summary: readProfileString(rec.summary),
    audience: readProfileString(rec.audience),
    style: readProfileString(rec.style),
    keyTerms,
    outline
  }
}
