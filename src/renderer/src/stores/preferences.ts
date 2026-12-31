import { computed, reactive, ref, watch } from 'vue'
import { buildGlobalFontStack, type GlobalFontId } from '@shared/fonts'
import { readMigratedLocalStorage } from '@renderer/utils/localStorage'
import {
  normalizePreferences,
  PREFERENCE_DEFAULTS,
  READER_WIDTH_PX,
  resolveEffectiveTheme,
  type AppTheme,
  type DefaultPdfViewMode,
  type LightPaperTheme,
  type LookupStrategy,
  type PdfDarkMode,
  type PdfViewMode,
  type PreferencesState,
  type ReaderFontStyle,
  type ReaderLeading,
  type ReaderWidth
} from '@renderer/core/preferences'

export type {
  AppTheme,
  DefaultPdfViewMode,
  LightPaperTheme,
  LookupStrategy,
  PdfDarkMode,
  PdfViewMode,
  PreferencesState,
  ReaderFontStyle,
  ReaderLeading,
  ReaderWidth
}

const STORAGE_KEY = 'insitu:prefs:v1'
const LEGACY_STORAGE_KEY = 'bilingual-reader:prefs:v1'

function loadPreferences(): PreferencesState {
  try {
    const raw = readMigratedLocalStorage(STORAGE_KEY, LEGACY_STORAGE_KEY)
    if (!raw) return { ...PREFERENCE_DEFAULTS }
    return normalizePreferences(JSON.parse(raw) as Partial<PreferencesState>)
  } catch {
    return { ...PREFERENCE_DEFAULTS }
  }
}

export const prefs = reactive<PreferencesState>(loadPreferences())

const darkMediaQuery =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null

const systemPrefersDark = ref<boolean>(darkMediaQuery?.matches ?? false)

if (darkMediaQuery) {
  const onSchemeChange = (e: MediaQueryListEvent): void => {
    systemPrefersDark.value = e.matches
  }
  darkMediaQuery.addEventListener('change', onSchemeChange)
}

/** 当前实际生效的纸色主题（考虑“跟随系统深浅色”） */
export const effectiveTheme = computed<AppTheme>(() =>
  resolveEffectiveTheme(
    prefs.theme,
    prefs.followSystemTheme,
    prefs.systemLightTheme,
    systemPrefersDark.value
  )
)

/** 全局字体变化或自定义字体异步加载完成时递增，供 PDF 叠层测宽等依赖重排 */
export const fontRevision = ref(0)

export function bumpFontRevision(): void {
  fontRevision.value++
}

const LEADING_EN: Record<ReaderLeading, string> = {
  compact: '1.6',
  normal: '1.78',
  relaxed: '1.98'
}

const LEADING_ZH: Record<ReaderLeading, string> = {
  compact: '1.72',
  normal: '1.9',
  relaxed: '2.1'
}

const GLOBAL_FONT_CSS_VARS = [
  '--font-ui',
  '--font-display',
  '--font-en-serif',
  '--font-zh-serif',
  '--reader-en-font',
  '--reader-zh-font',
  '--reader-zh-tracking'
] as const

let lastAppliedFontId: GlobalFontId | null = null
let lastAppliedTheme: AppTheme | null = null
let themeTransitionTimer: ReturnType<typeof setTimeout> | null = null

function triggerThemeTransition(root: HTMLElement): void {
  root.classList.add('theme-transitioning')
  if (themeTransitionTimer) clearTimeout(themeTransitionTimer)
  themeTransitionTimer = setTimeout(() => {
    root.classList.remove('theme-transitioning')
    themeTransitionTimer = null
  }, 340)
}

function applyGlobalFontVars(fontId: GlobalFontId): void {
  const root = document.documentElement
  const stack = buildGlobalFontStack(fontId)
  if (!stack) {
    delete root.dataset.globalFont
    for (const prop of GLOBAL_FONT_CSS_VARS) {
      root.style.removeProperty(prop)
    }
  } else {
    root.dataset.globalFont = fontId
    root.style.setProperty('--font-ui', stack.ui)
    root.style.setProperty('--font-display', stack.display)
    root.style.setProperty('--font-en-serif', stack.enSerif)
    root.style.setProperty('--font-zh-serif', stack.zhSerif)
    root.style.setProperty('--reader-en-font', stack.readerEn)
    root.style.setProperty('--reader-zh-font', stack.readerZh)
    root.style.setProperty('--reader-zh-tracking', stack.zhTracking)
  }
  if (lastAppliedFontId !== null && lastAppliedFontId !== fontId) {
    bumpFontRevision()
  }
  lastAppliedFontId = fontId
}

export function applyPreferences(state: PreferencesState = prefs): void {
  const root = document.documentElement
  const resolved = resolveEffectiveTheme(
    state.theme,
    state.followSystemTheme,
    state.systemLightTheme,
    systemPrefersDark.value
  )
  if (lastAppliedTheme !== null && lastAppliedTheme !== resolved) {
    triggerThemeTransition(root)
  }
  lastAppliedTheme = resolved
  root.dataset.theme = resolved
  root.dataset.pdfDark = resolved === 'ink' ? state.pdfDarkMode : 'off'
  root.dataset.readerFont = state.readerFontStyle
  root.style.setProperty('--reader-en-size', `${state.readerFontSize}px`)
  root.style.setProperty('--reader-zh-size', `${Math.max(13, state.readerFontSize - 1)}px`)
  root.style.setProperty('--reader-en-leading', LEADING_EN[state.readerLeading])
  root.style.setProperty('--reader-zh-leading', LEADING_ZH[state.readerLeading])
  root.style.setProperty('--reader-measure', `${READER_WIDTH_PX[state.readerWidth]}px`)
  applyGlobalFontVars(state.fontId)
  void window.electronAPI
    .setWindowTheme(resolved, state.followSystemTheme)
    .then(() => {
      if (state.followSystemTheme && darkMediaQuery && systemPrefersDark.value !== darkMediaQuery.matches) {
        systemPrefersDark.value = darkMediaQuery.matches
      }
    })
    .catch(() => undefined)
}

/** 手动指定纸色主题（自动退出“跟随系统深浅色”） */
export function selectManualTheme(theme: AppTheme): void {
  prefs.followSystemTheme = false
  prefs.theme = theme
  if (theme === 'paper' || theme === 'sepia') {
    prefs.systemLightTheme = theme
  }
}

/** 切换“跟随系统深浅色” */
export function setFollowSystemTheme(enabled: boolean): void {
  if (enabled) {
    if (prefs.theme === 'paper' || prefs.theme === 'sepia') {
      prefs.systemLightTheme = prefs.theme
    }
    prefs.followSystemTheme = true
  } else {
    prefs.theme = effectiveTheme.value
    prefs.followSystemTheme = false
  }
}

/** 重置全部前端阅读与外观偏好为默认值 */
export function resetPreferences(): void {
  Object.assign(prefs, { ...PREFERENCE_DEFAULTS })
}

export const THEME_META: Record<
  AppTheme,
  { name: string; subtitle: string; shell: string; surface: string; sidebar: string; ink: string; accent: string }
> = {
  paper: {
    name: '宣纸',
    subtitle: '温润象牙白 · 日间精读',
    shell: '#F3F0E9',
    surface: '#FCFBF8',
    sidebar: '#EFECE4',
    ink: '#1F1D1A',
    accent: '#8B4A2B'
  },
  sepia: {
    name: '羊皮',
    subtitle: '复古棉纸感 · 柔和护眼',
    shell: '#EAE1CF',
    surface: '#F6EFE0',
    sidebar: '#E6DCC8',
    ink: '#2F261D',
    accent: '#8B4A2B'
  },
  ink: {
    name: '墨夜',
    subtitle: '深邃炭黑纸 · 沉浸夜读',
    shell: '#151413',
    surface: '#1C1B19',
    sidebar: '#171614',
    ink: '#E9E4DC',
    accent: '#CF9168'
  }
}

watch(
  [prefs, systemPrefersDark],
  () => {
    applyPreferences(prefs)
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
    } catch {
      // Ignore storage quota errors in restricted environments
    }
  },
  { deep: true, immediate: true }
)
