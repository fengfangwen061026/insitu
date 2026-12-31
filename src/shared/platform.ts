/**
 * 跨进程平台能力与三端适配纯函数（macOS / Windows / Linux）
 * 无 Node / Electron / DOM 运行时依赖，供 main、preload、renderer 及冒烟测试共用。
 */

export type PlatformOS = 'darwin' | 'win32' | 'linux'
export type AppThemeName = 'paper' | 'sepia' | 'ink'
export type WindowZoomAction = 'in' | 'out' | 'reset'
export interface PlatformInfo {
  os: PlatformOS
  arch: string
}

export interface OcrCapabilityInfo {
  available: boolean
  engine: 'macos-vision' | 'windows-winrt' | 'tesseract' | 'none'
  label: string
  hint: string
}

export interface TitleBarThemeColors {
  backgroundColor: string
  overlayColor: string
  symbolColor: string
  nativeThemeSource: 'light' | 'dark'
}

export function normalizePlatformOS(raw?: string): PlatformOS {
  if (raw === 'darwin') return 'darwin'
  if (raw === 'win32') return 'win32'
  return 'linux'
}

export function createPlatformInfo(rawPlatform?: string, arch = 'x64'): PlatformInfo {
  const os = normalizePlatformOS(rawPlatform)
  return { os, arch: arch || 'x64' }
}

/**
 * 判断键盘/鼠标事件是否按下了当前平台的主修饰键：
 * - macOS：Command（metaKey），避免与 Ctrl+Click 右键冲突
 * - Windows / Linux：Ctrl（ctrlKey），避免与 Win/Super 键冲突
 */
export function isPrimaryModifierEvent(
  event: { metaKey: boolean; ctrlKey: boolean },
  os: PlatformOS
): boolean {
  return os === 'darwin' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
}

/** 三套主题对应的窗口底色、Windows 标题栏覆盖色与系统原生主题极性 */
export function getTitleBarThemeColors(theme: AppThemeName): TitleBarThemeColors {
  if (theme === 'ink') {
    return {
      backgroundColor: '#141312',
      overlayColor: '#181715',
      symbolColor: '#eae5dc',
      nativeThemeSource: 'dark'
    }
  }
  if (theme === 'sepia') {
    return {
      backgroundColor: '#e7decb',
      overlayColor: '#efe7d6',
      symbolColor: '#2e241b',
      nativeThemeSource: 'light'
    }
  }
  return {
    backgroundColor: '#f3f0e9',
    overlayColor: '#f8f6f1',
    symbolColor: '#1f1d1a',
    nativeThemeSource: 'light'
  }
}

const WINDOWS_RESERVED_BASENAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/**
 * 清洗跨平台导出文件名（不含扩展名）：
 * 过滤 Windows / POSIX 非法字符、控制字符、末尾点号与空格、以及 Windows 保留设备名。
 */
export function sanitizeExportFilename(rawName: string, fallback = 'export'): string {
  const cleaned = (rawName ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, 120)
    .replace(/[. ]+$/g, '')

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback
  }
  if (WINDOWS_RESERVED_BASENAME_RE.test(cleaned)) {
    return `${cleaned}_`
  }
  return cleaned
}

/** 校验外链是否允许交由系统默认浏览器打开（仅放行 http / https） */
export function isSafeExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/** 各平台 API Key 加密存储说明与回退提示文案 */
export function describeKeyStorageMechanism(os: PlatformOS): {
  secureLabel: string
  fallbackWarning: string
  keyReentryNotice: string
} {
  if (os === 'darwin') {
    return {
      secureLabel: 'macOS 系统钥匙串加密',
      fallbackWarning:
        '当前未签名构建为避免更新时反复提示输入系统密码，API Key 暂以明文保存在仅当前用户可读（0600 权限）的本机文件中（未启用钥匙串加密）。',
      keyReentryNotice:
        '当前版本的密钥存储方式已更新，请重新填写一次 API Key 并保存。'
    }
  }
  if (os === 'win32') {
    return {
      secureLabel: 'Windows 系统凭据加密',
      fallbackWarning:
        '当前系统加密存储暂不可用，API Key 暂以明文保存在仅当前用户可读（0600 权限）的本机文件中（未启用系统凭据加密）。',
      keyReentryNotice:
        '当前无法读取此前保存的 API Key，请重新填写一次并保存。'
    }
  }
  return {
    secureLabel: '系统密钥环加密',
    fallbackWarning:
      '当前桌面环境未启用系统密钥环，API Key 暂以明文保存在仅当前用户可读（0600 权限）的本机文件中（未启用系统密钥环加密）。',
    keyReentryNotice:
      '当前无法读取此前保存的 API Key，请重新填写一次并保存。'
  }
}

/** 阅读器语境查词触发手势说明（按平台隐藏仅 macOS 可用的 Force Click） */
export function formatReaderLookupHint(os: PlatformOS): string {
  if (os === 'darwin') {
    return '在左栏双击、Option+单击或触控板重按（Force Click）任意英文词，自动结合语境释义并收录。'
  }
  return '在左栏双击或 Alt+单击任意英文词，自动结合语境释义并收录。'
}

/** 阅读器缩放快捷键与手势说明 */
export function formatReaderZoomHint(os: PlatformOS): string {
  if (os === 'darwin') {
    return '⌘+/⌘-/⌘0 或双指捏合 / ⌘+滚轮'
  }
  return 'Ctrl+/Ctrl-/Ctrl+0 或 Ctrl+滚轮'
}

/** 阅读器页码跳转快捷键说明 */
export function formatReaderPageJumpHint(os: PlatformOS): string {
  return os === 'darwin' ? '⌘G' : 'Ctrl+G'
}

/** 平台展示名称 */
export function formatPlatformLabel(os: PlatformOS, arch?: string): string {
  const name = os === 'darwin' ? 'macOS' : os === 'win32' ? 'Windows' : 'Linux'
  if (!arch) return name
  if (os === 'darwin') {
    if (arch === 'arm64') return `${name} · Apple Silicon`
    if (arch === 'x64') return `${name} · Intel`
  }
  return `${name} (${arch})`
}
