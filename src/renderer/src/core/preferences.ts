import { isAnnotationColor, type AnnotationColor } from '@shared/annotations'
import { DEFAULT_FONT_ID, normalizeFontId, type GlobalFontId } from '@shared/fonts'
import type { AssistantMode } from '@shared/ipc'

export type AppTheme = 'paper' | 'sepia' | 'ink'
export type LightPaperTheme = 'paper' | 'sepia'
export type ReaderFontStyle = 'editorial' | 'sans'
export type ReaderLeading = 'compact' | 'normal' | 'relaxed'
export type ReaderWidth = 'narrow' | 'normal' | 'wide'
export type PdfDarkMode = 'off' | 'dim' | 'invert'
export type PdfViewMode = 'dual' | 'inplace' | 'orig'
export type DefaultPdfViewMode = PdfViewMode | 'last'
export type LookupStrategy = 'local-first' | 'llm-first'

export interface PreferencesState {
  theme: AppTheme
  followSystemTheme: boolean
  systemLightTheme: LightPaperTheme
  pdfDarkMode: PdfDarkMode
  fontId: GlobalFontId
  readerFontSize: number
  readerLeading: ReaderLeading
  readerWidth: ReaderWidth
  readerFontStyle: ReaderFontStyle
  assistantOpen: boolean
  defaultPdfViewMode: DefaultPdfViewMode
  lastPdfViewMode: PdfViewMode
  dualSyncScroll: boolean
  dualSyncZoom: boolean
  autoAddVocab: boolean
  lookupStrategy: LookupStrategy
  dblClickLookup: boolean
  selectionBarEnabled: boolean
  defaultAssistantMode: AssistantMode
  tutorThinking: boolean
  notePenColor: AnnotationColor
}

export const PREFERENCE_DEFAULTS: PreferencesState = {
  theme: 'paper',
  followSystemTheme: false,
  systemLightTheme: 'paper',
  pdfDarkMode: 'off',
  fontId: DEFAULT_FONT_ID,
  readerFontSize: 17,
  readerLeading: 'normal',
  readerWidth: 'normal',
  readerFontStyle: 'editorial',
  assistantOpen: true,
  defaultPdfViewMode: 'dual',
  lastPdfViewMode: 'dual',
  dualSyncScroll: true,
  dualSyncZoom: true,
  autoAddVocab: true,
  lookupStrategy: 'local-first',
  dblClickLookup: true,
  selectionBarEnabled: true,
  defaultAssistantMode: 'qa',
  tutorThinking: false,
  notePenColor: 'amber'
}

export const READER_WIDTH_PX: Record<ReaderWidth, number> = {
  narrow: 560,
  normal: 650,
  wide: 780
}

export function normalizePreferences(raw: Partial<PreferencesState> | null | undefined): PreferencesState {
  if (!raw || typeof raw !== 'object') return { ...PREFERENCE_DEFAULTS }

  const theme: AppTheme =
    raw.theme === 'paper' || raw.theme === 'sepia' || raw.theme === 'ink'
      ? raw.theme
      : PREFERENCE_DEFAULTS.theme
  const followSystemTheme =
    typeof raw.followSystemTheme === 'boolean'
      ? raw.followSystemTheme
      : PREFERENCE_DEFAULTS.followSystemTheme
  const systemLightTheme: LightPaperTheme =
    raw.systemLightTheme === 'sepia' || raw.systemLightTheme === 'paper'
      ? raw.systemLightTheme
      : PREFERENCE_DEFAULTS.systemLightTheme
  const pdfDarkMode: PdfDarkMode =
    raw.pdfDarkMode === 'dim' || raw.pdfDarkMode === 'invert' || raw.pdfDarkMode === 'off'
      ? raw.pdfDarkMode
      : PREFERENCE_DEFAULTS.pdfDarkMode
  const fontId = normalizeFontId(raw.fontId)
  const readerFontSize =
    typeof raw.readerFontSize === 'number' && raw.readerFontSize >= 14 && raw.readerFontSize <= 22
      ? Math.round(raw.readerFontSize)
      : PREFERENCE_DEFAULTS.readerFontSize
  const readerLeading: ReaderLeading =
    raw.readerLeading === 'compact' ||
    raw.readerLeading === 'normal' ||
    raw.readerLeading === 'relaxed'
      ? raw.readerLeading
      : PREFERENCE_DEFAULTS.readerLeading
  const readerWidth: ReaderWidth =
    raw.readerWidth === 'narrow' || raw.readerWidth === 'normal' || raw.readerWidth === 'wide'
      ? raw.readerWidth
      : PREFERENCE_DEFAULTS.readerWidth
  const readerFontStyle: ReaderFontStyle =
    raw.readerFontStyle === 'editorial' || raw.readerFontStyle === 'sans'
      ? raw.readerFontStyle
      : PREFERENCE_DEFAULTS.readerFontStyle
  const assistantOpen =
    typeof raw.assistantOpen === 'boolean' ? raw.assistantOpen : PREFERENCE_DEFAULTS.assistantOpen
  const defaultPdfViewMode: DefaultPdfViewMode =
    raw.defaultPdfViewMode === 'dual' ||
    raw.defaultPdfViewMode === 'inplace' ||
    raw.defaultPdfViewMode === 'orig' ||
    raw.defaultPdfViewMode === 'last'
      ? raw.defaultPdfViewMode
      : PREFERENCE_DEFAULTS.defaultPdfViewMode
  const lastPdfViewMode: PdfViewMode =
    raw.lastPdfViewMode === 'dual' ||
    raw.lastPdfViewMode === 'inplace' ||
    raw.lastPdfViewMode === 'orig'
      ? raw.lastPdfViewMode
      : PREFERENCE_DEFAULTS.lastPdfViewMode
  const dualSyncScroll =
    typeof raw.dualSyncScroll === 'boolean' ? raw.dualSyncScroll : PREFERENCE_DEFAULTS.dualSyncScroll
  const dualSyncZoom =
    typeof raw.dualSyncZoom === 'boolean' ? raw.dualSyncZoom : PREFERENCE_DEFAULTS.dualSyncZoom
  const autoAddVocab =
    typeof raw.autoAddVocab === 'boolean' ? raw.autoAddVocab : PREFERENCE_DEFAULTS.autoAddVocab
  const lookupStrategy: LookupStrategy =
    raw.lookupStrategy === 'llm-first' || raw.lookupStrategy === 'local-first'
      ? raw.lookupStrategy
      : PREFERENCE_DEFAULTS.lookupStrategy
  const dblClickLookup =
    typeof raw.dblClickLookup === 'boolean' ? raw.dblClickLookup : PREFERENCE_DEFAULTS.dblClickLookup
  const selectionBarEnabled =
    typeof raw.selectionBarEnabled === 'boolean'
      ? raw.selectionBarEnabled
      : PREFERENCE_DEFAULTS.selectionBarEnabled
  const defaultAssistantMode: AssistantMode =
    raw.defaultAssistantMode === 'tutor' || raw.defaultAssistantMode === 'qa'
      ? raw.defaultAssistantMode
      : PREFERENCE_DEFAULTS.defaultAssistantMode
  const tutorThinking =
    typeof raw.tutorThinking === 'boolean' ? raw.tutorThinking : PREFERENCE_DEFAULTS.tutorThinking
  const notePenColor: AnnotationColor = isAnnotationColor(raw.notePenColor)
    ? raw.notePenColor
    : PREFERENCE_DEFAULTS.notePenColor

  return {
    theme,
    followSystemTheme,
    systemLightTheme,
    pdfDarkMode,
    fontId,
    readerFontSize,
    readerLeading,
    readerWidth,
    readerFontStyle,
    assistantOpen,
    defaultPdfViewMode,
    lastPdfViewMode,
    dualSyncScroll,
    dualSyncZoom,
    autoAddVocab,
    lookupStrategy,
    dblClickLookup,
    selectionBarEnabled,
    defaultAssistantMode,
    tutorThinking,
    notePenColor
  }
}

/** 计算当前实际生效主题：开启跟随系统时，暗色映射为墨夜，浅色使用用户偏好的浅色纸张 */
export function resolveEffectiveTheme(
  manualTheme: AppTheme,
  followSystemTheme: boolean,
  systemLightTheme: LightPaperTheme,
  systemPrefersDark: boolean
): AppTheme {
  if (!followSystemTheme) return manualTheme
  return systemPrefersDark ? 'ink' : systemLightTheme
}

/** 计算打开 PDF 文档时的初始视图模式 */
export function resolveInitialPdfViewMode(
  defaultMode: DefaultPdfViewMode,
  lastMode: PdfViewMode
): PdfViewMode {
  return defaultMode === 'last' ? lastMode : defaultMode
}
