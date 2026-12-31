export type SettingsPageId = 'appearance' | 'reading' | 'llm' | 'environment' | 'updates' | 'guide' | 'account'
export type SettingsGroupId = 'preferences' | 'system' | 'account'
export type SettingsBadgeTone = 'neutral' | 'ok' | 'warn' | 'accent' | 'danger'
export type SettingsIconKey = 'type' | 'book-open' | 'sparkle' | 'layers' | 'download' | 'compass' | 'award'

export interface SettingsGroupMeta {
  id: SettingsGroupId
  label: string
}

export interface SettingsPageMeta {
  id: SettingsPageId
  group: SettingsGroupId
  navLabel: string
  title: string
  subtitle: string
  description: string
  icon: SettingsIconKey
}

export interface SettingsPageGroup {
  group: SettingsGroupMeta
  pages: SettingsPageMeta[]
}

export interface SettingsNavBadge {
  text: string
  tone: SettingsBadgeTone
}

export interface LlmConfigSummary {
  baseUrl: string
  model: string
  keySet: boolean
}

export interface KeyStorageCopy {
  secureLabel: string
  fallbackWarning: string
  keyReentryNotice: string
}

export interface LlmProviderPreset {
  id: string
  label: string
  baseUrl: string
  model: string
}

export const LLM_PROVIDER_PRESETS: readonly LlmProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat'
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini'
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-mini'
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V3'
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash'
  },
  {
    id: 'kimi',
    label: 'Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'kimi-k3.2-flash'
  },
  {
    id: 'qwen',
    label: '通义千问 (Qwen)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus'
  },
  {
    id: 'ollama',
    label: 'Ollama 本地',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b'
  },
  {
    id: 'lmstudio',
    label: 'LM Studio 本地',
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'local-model'
  }
]

export const DEFAULT_SETTINGS_PAGE: SettingsPageId = 'appearance'

export const SETTINGS_GROUPS: readonly SettingsGroupMeta[] = [
  { id: 'preferences', label: '阅读与模型' },
  { id: 'system', label: '系统与帮助' },
  { id: 'account', label: '账号' }
]

export const SETTINGS_PAGES: readonly SettingsPageMeta[] = [
  {
    id: 'appearance',
    group: 'preferences',
    navLabel: '外观与排版',
    title: '外观与阅读版式',
    subtitle: '纸色、全局字体与版式',
    description: '定制阅读纸色、跟随系统深浅色、全局字体与自定义字体、字号行距与栏宽',
    icon: 'type'
  },
  {
    id: 'reading',
    group: 'preferences',
    navLabel: '阅读与查词',
    title: '阅读与查词',
    subtitle: 'PDF 视图、缩放滚屏与查词',
    description: '定制 PDF 默认打开视图、双栏同步缩放与滚动，以及查词收录、音标与划词交互习惯',
    icon: 'book-open'
  },
  {
    id: 'llm',
    group: 'preferences',
    navLabel: 'AI 模型与翻译',
    title: 'AI 模型与翻译',
    subtitle: '接口预设、译文风格与伴读',
    description: '切换原页积分或自定义接口，定制翻译风格、自动翻译与 AI 伴读偏好',
    icon: 'sparkle'
  },
  {
    id: 'environment',
    group: 'system',
    navLabel: '环境与识别',
    title: '系统环境与扫描 PDF 识别',
    subtitle: '系统信息、文字识别与重置',
    description: '查看系统环境与密钥保护状态，调整扫描版 PDF 文字识别方式或恢复默认偏好',
    icon: 'layers'
  },
  {
    id: 'updates',
    group: 'system',
    navLabel: '客户端更新',
    title: '客户端更新',
    subtitle: '检查新版本与版本信息',
    description: '检查客户端最新版本、查看版本信息并获取升级',
    icon: 'download'
  },
  {
    id: 'guide',
    group: 'system',
    navLabel: '使用导览',
    title: '使用指南与快捷键中心',
    subtitle: '功能导览、新特性与快捷键',
    description: '重温基础与阅读器导览、查看近期新功能速览、试读内置双语样例或查阅全应用快捷键',
    icon: 'compass'
  },
  {
    id: 'account',
    group: 'account',
    navLabel: '账号与积分',
    title: '账号与积分',
    subtitle: '登录、充值与账单',
    description: '登录原页账号、管理积分余额、切换 AI 模式与解锁文档导出',
    icon: 'award'
  }
]

const PAGE_MAP = new Map<SettingsPageId, SettingsPageMeta>(
  SETTINGS_PAGES.map((page) => [page.id, page])
)

export function getSettingsPageMeta(id: SettingsPageId): SettingsPageMeta {
  return PAGE_MAP.get(id) ?? SETTINGS_PAGES[0]
}

export function getGroupedSettingsPages(): SettingsPageGroup[] {
  return SETTINGS_GROUPS.map((group) => ({
    group,
    pages: SETTINGS_PAGES.filter((page) => page.group === group.id)
  })).filter((entry) => entry.pages.length > 0)
}

export function getNextSettingsPageId(current: SettingsPageId, delta: 1 | -1): SettingsPageId {
  const index = SETTINGS_PAGES.findIndex((page) => page.id === current)
  if (index === -1) return DEFAULT_SETTINGS_PAGE
  const nextIndex = (index + delta + SETTINGS_PAGES.length) % SETTINGS_PAGES.length
  return SETTINGS_PAGES[nextIndex].id
}

export function isLocalLlmBaseUrl(baseUrl: string): boolean {
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase()
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
  } catch {
    return false
  }
}

export function getLlmNavBadge(summary: LlmConfigSummary | null): SettingsNavBadge {
  if (!summary) {
    return { text: '加载中', tone: 'neutral' }
  }
  const hasBaseUrl = summary.baseUrl.trim().length > 0
  const hasModel = summary.model.trim().length > 0
  const hasLocalConfig = isLocalLlmBaseUrl(summary.baseUrl)
  if ((summary.keySet || hasLocalConfig) && hasBaseUrl && hasModel) {
    return { text: '已就绪', tone: 'ok' }
  }
  if (summary.keySet || hasBaseUrl || hasModel) {
    return { text: '待完善', tone: 'warn' }
  }
  return { text: '待配置', tone: 'warn' }
}

/**
 * 生成侧栏更新子页的紧凑状态徽标。
 * 入参使用 string 以同时兼容不同构建渠道的更新状态枚举。
 */
export function getUpdaterNavBadge(status: string, version: string): SettingsNavBadge {
  switch (status) {
    case 'available':
      return { text: '新版', tone: 'accent' }
    case 'updating':
    case 'downloading':
      return { text: '更新中', tone: 'accent' }
    case 'installing':
      return { text: '安装中', tone: 'accent' }
    case 'downloaded':
      return { text: '待安装', tone: 'ok' }
    case 'checking':
      return { text: '检查中', tone: 'neutral' }
    case 'failed':
      return { text: '异常', tone: 'danger' }
    default:
      return { text: version ? `v${version}` : '最新', tone: 'neutral' }
  }
}
