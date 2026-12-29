import type { AppErrorCode } from './appErrors'
import type { DocProfile, ParaPair, PdfPageRotation, WordItem } from './types'

export const DEFAULT_TRANSLATE_CONCURRENCY = 4
export const MIN_TRANSLATE_CONCURRENCY = 1
export const MAX_TRANSLATE_CONCURRENCY = 12

export const DEFAULT_LLM_TIMEOUT_SEC = 90
export const MIN_LLM_TIMEOUT_SEC = 30
export const MAX_LLM_TIMEOUT_SEC = 300

export type TranslateStyle = 'academic' | 'natural' | 'concise'
export type PhoneticPreference = 'us' | 'uk'
export type OcrMode = 'auto' | 'scanned-only' | 'off'
export type AutoUpdateMode = 'auto-install' | 'auto-download' | 'manual'

export const DEFAULT_TRANSLATE_STYLE: TranslateStyle = 'academic'
export const DEFAULT_PHONETIC_PREFERENCE: PhoneticPreference = 'us'
export const DEFAULT_OCR_MODE: OcrMode = 'auto'
export const DEFAULT_AUTO_UPDATE_MODE: AutoUpdateMode = 'auto-download'
export const MAX_CUSTOM_PROMPT_CHARS = 800

/** 将用户输入的翻译并发数规范化到安全区间 [1, 12] */
export function normalizeTranslateConcurrency(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return DEFAULT_TRANSLATE_CONCURRENCY
  return Math.min(MAX_TRANSLATE_CONCURRENCY, Math.max(MIN_TRANSLATE_CONCURRENCY, Math.round(num)))
}

/** 将用户输入的 LLM 请求超时秒数规范化到安全区间 [30, 300] */
export function normalizeLlmTimeoutSec(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return DEFAULT_LLM_TIMEOUT_SEC
  return Math.min(MAX_LLM_TIMEOUT_SEC, Math.max(MIN_LLM_TIMEOUT_SEC, Math.round(num)))
}

export function normalizeTranslateStyle(value: unknown): TranslateStyle {
  return value === 'natural' || value === 'concise' ? value : DEFAULT_TRANSLATE_STYLE
}

export function normalizePhoneticPreference(value: unknown): PhoneticPreference {
  return value === 'uk' ? 'uk' : DEFAULT_PHONETIC_PREFERENCE
}

export function normalizeOcrMode(value: unknown): OcrMode {
  return value === 'scanned-only' || value === 'off' ? value : DEFAULT_OCR_MODE
}

export function normalizeAutoUpdateMode(value: unknown): AutoUpdateMode {
  return value === 'auto-install' || value === 'manual' ? value : DEFAULT_AUTO_UPDATE_MODE
}

export function normalizeCustomPrompt(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, MAX_CUSTOM_PROMPT_CHARS)
}

/** 对外暴露的设置（不含明文 key） */
export interface PublicSettings {
  baseUrl: string
  model: string
  keySet: boolean
  encryptionAvailable: boolean
  /** 检测到旧版系统加密密文但当前无法解密（如未正式签名 macOS 切换至本地受限文件），需重新填写一次 */
  keyNeedsReentry?: boolean
  /** 翻译并发路数（1~12，默认 4） */
  translateConcurrency: number
  /** 翻译专用模型（留空沿用主 model） */
  translateModel: string
  /** 伴读助手与划词追问专用模型（留空沿用主 model） */
  assistantModel: string
  /** 单次请求或流式空闲超时（秒，30~300，默认 90） */
  llmTimeoutSec: number
  /** 译文风格预设 */
  translateStyle: TranslateStyle
  /** 用户自定义的翻译补充要求 */
  translateCustomPrompt: string
  /** 导入文档后是否自动开始后台翻译 */
  autoTranslateOnImport: boolean
  /** 查词音标偏好（美式 / 英式） */
  phoneticPreference: PhoneticPreference
  /** 用户自定义的伴读与划词补充指令 */
  assistantCustomPrompt: string
  /** 扫描 PDF OCR 触发策略 */
  ocrMode: OcrMode
  /** 客户端自动更新策略 */
  autoUpdateMode: AutoUpdateMode
}

/** 输入设置：key 为空字符串表示清除 */
export interface SettingsInput {
  baseUrl?: string
  model?: string
  key?: string
  translateConcurrency?: number
  translateModel?: string
  assistantModel?: string
  llmTimeoutSec?: number
  translateStyle?: TranslateStyle
  translateCustomPrompt?: string
  autoTranslateOnImport?: boolean
  phoneticPreference?: PhoneticPreference
  assistantCustomPrompt?: string
  ocrMode?: OcrMode
  autoUpdateMode?: AutoUpdateMode
}

/** 结合文档定位查词的上下文 */
export interface LookupContext {
  docTitle: string
  domain: string
  /** 术语表条目 ["en zh", ...] */
  terms: string[]
  /** 单词所在的原句 */
  sentence: string
}

export interface LookupResult {
  word: string
  phon: string
  pos: string
  def: string
  eg: string
}

export type AssistantScope =
  | { type: 'all' }
  | { type: 'folder'; folderId: string }
  | { type: 'doc'; docId: string }

export type AssistantMode = 'qa' | 'tutor'

export function scopeToKey(scope: AssistantScope): string {
  const sanitize = (raw: string): string => {
    const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+|_+$/g, '')
    return cleaned || 'default'
  }
  if (scope.type === 'doc') return `doc-${sanitize(scope.docId)}`
  if (scope.type === 'folder') return `folder-${sanitize(scope.folderId)}`
  return 'all'
}

export interface AssistantCitation {
  docId: string
  docName: string
  paraIndices?: number[]
  pages?: number[]
}

export interface AssistantMessage {
  id?: string
  role: 'user' | 'assistant'
  content: string
  /** 导读开启深度思考时返回的思考过程（仅用于展示，不回传给下一轮模型上下文） */
  reasoning?: string
  createdAt?: number
  sourceSummary?: string
  citations?: AssistantCitation[]
  isError?: boolean
  errorCode?: AppErrorCode
  aborted?: boolean
}

/** 划词悬浮窗对话消息 */
export interface SelectionAskMessage {
  role: 'user' | 'assistant'
  content: string
  /** 该轮提问附带的划词引用 */
  quote?: string
}

/** 划词问 AI 的上下文定位参数 */
export interface SelectionAskContextInput {
  docId: string
  /** 划词选中的文字 */
  selectedText: string
  /** 选中来源：原文(en) / 译文(zh) / 混合 */
  sourceSide?: 'en' | 'zh' | 'mixed'
  /** 选中起始页码（PDF 1-based） */
  pageNumber?: number
  /** 跨页选中时的结束页码（PDF 1-based） */
  endPageNumber?: number
  /** 选中所在段落下标（0-based） */
  paraIdx?: number
  /** 非 PDF 模式下当前视口可见段落下标（用于构建整页上下文） */
  visibleParaIndices?: number[]
  /** 渲染端提取的整页纯文本兜底（如 PDF 文本层） */
  fallbackPageText?: string
}

export interface SelectionAskRequest {
  context: SelectionAskContextInput
  messages: SelectionAskMessage[]
}

export interface SelectionAskContextMeta {
  docTitle: string
  domain: string
  style: string
  audience: string
  summary: string
  pageLabel: string
  pageCharCount: number
}

export interface SelectionAskResponse {
  reply: string
  contextMeta: SelectionAskContextMeta
}

export interface ProgressSummary {
  read: string[]
  questions: string[]
  nextStart: string
  raw: string
}

export interface AssistantSessionState {
  scopeKey: string
  messages: AssistantMessage[]
  progress: ProgressSummary
}

export interface AssistantChatRequest {
  requestId?: string
  messages: AssistantMessage[]
  scope?: AssistantScope
  mode?: AssistantMode
  /** 单文档导读模式下是否开启深度思考（Thinking） */
  thinking?: boolean
}

export interface AssistantChatResponse {
  reply: string
  reasoning?: string
  progress: ProgressSummary
  sourceSummary: string
  citations: AssistantCitation[]
  aborted?: boolean
}

export interface AssistantStreamEvent {
  requestId: string
  scopeKey: string
  type: 'delta' | 'done' | 'error'
  content?: string
  reasoning?: string
  error?: string
}

export interface ImportProgressEvent {
  docId: string
  phase: 'convert' | 'parse' | 'profile' | 'translate' | 'done' | 'error'
  pct: number
  message: string
  translatedCount: number
  totalCount: number
  /** 本次刚翻译完成的段落增量（供阅读页边翻边看实时合入） */
  updatedPairs?: ParaPair[]
  /** 文档定位生成完成时附带最新 profile（供书架与阅读页实时刷新） */
  profile?: DocProfile | null
  /** 翻译暂停或失败时的错误详情 */
  translationError?: string
  /** 翻译暂停或失败时的结构化错误码 */
  translationErrorCode?: AppErrorCode
}

export type * from './annotations'
export type * from './fonts'
export type * from './platform'
export type * from './updater'

export interface WordUpdateInput {
  id: string
  word?: string
  phon?: string
  pos?: string
  def?: string
  src?: string
  eg?: string
  folderId?: string
  bookIds?: string[]
  known?: boolean
  reviewCount?: number
  lastReviewedAt?: number
  fsrsStability?: number
  fsrsDifficulty?: number
  fsrsState?: WordItem['fsrsState']
  fsrsLapses?: number
  nextReviewAt?: number
}

export interface WordExportInput {
  format: 'csv' | 'md'
  wordbookId?: string | null
}

export interface WordExportFileInput extends WordExportInput {
  /** 建议保存的文件名（不含扩展名，主进程会自动清洗三端非法字符） */
  suggestedName?: string
}

export interface WordExportFileResult {
  canceled: boolean
  filePath?: string
  fileName?: string
}

export interface WordbookCreateInput {
  name: string
  folderIds: string[]
}

export interface WordbookUpdateInput {
  id: string
  name?: string
  folderIds?: string[]
}

export interface DocsMoveBatchInput {
  ids: string[]
  folderId: string
}

export interface DocsMoveBatchResult {
  folderId: string
  movedIds: string[]
  skippedIds: string[]
  missingIds: string[]
}

export interface RotatePdfPageInput {
  docId: string
  page: number
  rotation: PdfPageRotation
}
