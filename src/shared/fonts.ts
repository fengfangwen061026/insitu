export type PresetFontId = 'system' | 'song' | 'kaiti' | 'hei' | 'rounded' | 'fangsong'
export type CustomFontId = `custom:${string}`
export type GlobalFontId = PresetFontId | CustomFontId
export type SupportedFontFormat = 'ttf' | 'otf' | 'woff2' | 'woff'

export interface PresetFontDefinition {
  id: PresetFontId
  name: string
  subtitle: string
  sample: string
  /** 预览卡片与全局应用所使用的字体栈（system 为空字符串，表示沿用平台默认） */
  fontFamily: string
  /** 应用于双语中文正文时的字距微调 */
  zhTracking: string
}

export interface CustomFontMeta {
  id: string
  name: string
  format: SupportedFontFormat
  sizeBytes: number
  isVariable: boolean
  createdAt: number
}

export interface CustomFontImportResult {
  imported: CustomFontMeta[]
  duplicateIds: string[]
  errors: string[]
}

export interface GlobalFontStack {
  ui: string
  display: string
  enSerif: string
  zhSerif: string
  readerEn: string
  readerZh: string
  zhTracking: string
}

export const DEFAULT_FONT_ID: PresetFontId = 'system'
export const SUPPORTED_FONT_EXTENSIONS = ['ttf', 'otf', 'woff2', 'woff'] as const
export const MAX_CUSTOM_FONT_BYTES = 64 * 1024 * 1024

export const FONT_DIALOG_FILTERS: Array<{ name: string; extensions: string[] }> = [
  { name: '字体文件', extensions: [...SUPPORTED_FONT_EXTENSIONS] }
]

/** 自定义字体底层兜底回落栈，确保纯英文或纯中文字体缺字时仍清晰可读 */
const CUSTOM_FONT_FALLBACK_UI =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Source Han Sans SC', 'Noto Sans SC', 'WenQuanYi Micro Hei', 'DejaVu Sans', sans-serif"

const CUSTOM_FONT_FALLBACK_SERIF =
  "ui-serif, 'New York', 'Iowan Old Style', Georgia, 'Songti SC', 'Source Han Serif SC', 'Noto Serif CJK SC', 'Noto Serif SC', 'STSong', 'Microsoft YaHei UI', 'Microsoft YaHei', 'AR PL UMing CN', serif"

/**
 * 精选常用好看字体预设（兼顾 macOS / Windows / Linux 三端原生字体与常见开源字体）。
 * 除 system 外，选中任意预设后会全局覆盖界面、标题与双语阅读正文。
 */
export const PRESET_FONTS: readonly PresetFontDefinition[] = [
  {
    id: 'system',
    name: '系统默认',
    subtitle: '三端自适应 · 原生搭配',
    sample: 'Aa 文韵',
    fontFamily: '',
    zhTracking: '0.015em'
  },
  {
    id: 'song',
    name: '典雅宋体',
    subtitle: '书卷明朝 · 典籍精读',
    sample: 'Aa 文韵',
    fontFamily:
      "'Iowan Old Style', 'New York', Georgia, 'Palatino Linotype', 'Source Han Serif SC', 'Noto Serif CJK SC', 'Noto Serif SC', 'Songti SC', 'STSong', 'STZhongsong', 'Microsoft YaHei UI', 'Microsoft YaHei', 'AR PL UMing CN', serif",
    zhTracking: '0.015em'
  },
  {
    id: 'kaiti',
    name: '温润楷体',
    subtitle: '文楷笔意 · 散文随笔',
    sample: 'Aa 文韵',
    fontFamily:
      "'LXGW WenKai', 'LXGW WenKai Screen', 'LXGW WenKai Lite', Baskerville, Georgia, 'Kaiti SC', 'STKaiti', 'KaiTi', 'AR PL UKai CN', 'AR PL UKai TW', serif",
    zhTracking: '0.016em'
  },
  {
    id: 'hei',
    name: '现代黑体',
    subtitle: '清爽无衬线 · 高效精读',
    sample: 'Aa 文韵',
    fontFamily:
      "Inter, 'SF Pro Text', 'Helvetica Neue', 'Segoe UI', MiSans, 'HarmonyOS Sans SC', 'PingFang SC', 'Source Han Sans SC', 'Noto Sans CJK SC', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Hiragino Sans GB', sans-serif",
    zhTracking: '0.008em'
  },
  {
    id: 'rounded',
    name: '柔和圆体',
    subtitle: '轻盈圆润 · 舒缓护眼',
    sample: 'Aa 文韵',
    fontFamily:
      "ui-rounded, 'SF Pro Rounded', Nunito, 'Avenir Next', 'Trebuchet MS', 'Resource Han Rounded CN', 'Yuanti SC', 'STYuanti', 'YouYuan', 'PingFang SC', 'Microsoft YaHei UI', 'Noto Sans CJK SC', sans-serif",
    zhTracking: '0.01em'
  },
  {
    id: 'fangsong',
    name: '清雅仿宋',
    subtitle: '清瘦俊秀 · 典雅雅致',
    sample: 'Aa 文韵',
    fontFamily:
      "Palatino, 'Palatino Linotype', 'Book Antiqua', Georgia, 'STFangsong', 'FangSong', 'FangSong_GB2312', 'Songti SC', 'Noto Serif CJK SC', 'AR PL UMing CN', serif",
    zhTracking: '0.016em'
  }
]

const PRESET_FONT_MAP = new Map<PresetFontId, PresetFontDefinition>(
  PRESET_FONTS.map((font) => [font.id, font])
)

const CUSTOM_FONT_RAW_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/

export function isPresetFontId(value: unknown): value is PresetFontId {
  return typeof value === 'string' && PRESET_FONT_MAP.has(value as PresetFontId)
}

export function isValidCustomFontRawId(value: unknown): value is string {
  return typeof value === 'string' && CUSTOM_FONT_RAW_ID_RE.test(value)
}

export function isCustomFontId(value: unknown): value is CustomFontId {
  if (typeof value !== 'string' || !value.startsWith('custom:')) return false
  return isValidCustomFontRawId(value.slice('custom:'.length))
}

export function toCustomFontId(rawId: string): CustomFontId {
  return `custom:${rawId}`
}

export function extractCustomFontRawId(fontId: string): string | null {
  if (!isCustomFontId(fontId)) return null
  return fontId.slice('custom:'.length)
}

export function normalizeFontId(value: unknown): GlobalFontId {
  if (isPresetFontId(value)) return value
  if (isCustomFontId(value)) return value
  return DEFAULT_FONT_ID
}

function getPresetFont(id: PresetFontId): PresetFontDefinition {
  return PRESET_FONT_MAP.get(id) ?? PRESET_FONTS[0]
}

/** 为自定义字体生成无特殊字符的安全 CSS font-family 名称 */
export function getCustomFontCssFamily(rawId: string): string {
  const safe = rawId.replace(/[^a-zA-Z0-9_-]/g, '')
  return `BilingualReaderCustom-${safe}`
}

/** 生成自定义字体在卡片预览与界面中的安全 CSS font-family 列表 */
export function buildCustomFontPreviewFamily(rawId: string): string {
  return `'${getCustomFontCssFamily(rawId)}', ${CUSTOM_FONT_FALLBACK_UI}`
}

/** 预设字体卡片的预览 font-family（system 使用原生默认回落栈，避免受当前激活全局字体影响） */
export function getPresetPreviewFontFamily(preset: PresetFontDefinition): string {
  return preset.fontFamily || CUSTOM_FONT_FALLBACK_UI
}

/**
 * 根据当前全局字体 ID 计算需覆盖的 CSS 变量栈。
 * 返回 null 表示恢复系统默认（不写内联样式，交由 main.css 三端自适应与双语衬线开关控制）。
 */
export function buildGlobalFontStack(fontId: GlobalFontId): GlobalFontStack | null {
  if (fontId === 'system') return null

  if (isPresetFontId(fontId)) {
    const preset = getPresetFont(fontId)
    if (!preset.fontFamily) return null
    return {
      ui: preset.fontFamily,
      display: preset.fontFamily,
      enSerif: preset.fontFamily,
      zhSerif: preset.fontFamily,
      readerEn: preset.fontFamily,
      readerZh: preset.fontFamily,
      zhTracking: preset.zhTracking
    }
  }

  const rawId = extractCustomFontRawId(fontId)
  if (!rawId) return null

  const cssFamily = `'${getCustomFontCssFamily(rawId)}'`
  const uiStack = `${cssFamily}, ${CUSTOM_FONT_FALLBACK_UI}`
  const serifStack = `${cssFamily}, ${CUSTOM_FONT_FALLBACK_SERIF}`

  return {
    ui: uiStack,
    display: serifStack,
    enSerif: serifStack,
    zhSerif: serifStack,
    readerEn: serifStack,
    readerZh: uiStack,
    zhTracking: '0.01em'
  }
}

export function resolveFontDisplayName(
  fontId: GlobalFontId,
  customFonts: readonly CustomFontMeta[] = []
): string {
  if (isPresetFontId(fontId)) {
    return getPresetFont(fontId).name
  }
  const rawId = extractCustomFontRawId(fontId)
  if (rawId) {
    const matched = customFonts.find((item) => item.id === rawId)
    if (matched) return matched.name
  }
  return getPresetFont(DEFAULT_FONT_ID).name
}

export function formatFontSizeBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
