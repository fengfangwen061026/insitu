import { app } from 'electron'
import { spawnSync } from 'node:child_process'

export interface CodeSignInspectResult {
  exitCode: number
  stdout: string
  stderr: string
}

export interface KeychainPolicyDeps {
  platform?: NodeJS.Platform
  isPackaged?: boolean
  execPath?: string
  inspectCodeSign?: (appBundlePath: string) => CodeSignInspectResult
}

let cachedSystemKeychainAllowed: boolean | null = null

/** 从打包态 macOS 可执行文件路径中提取 .app bundle 根目录 */
export function resolveMacAppBundlePath(execPath: string): string | null {
  const marker = '.app/Contents/MacOS/'
  const idx = execPath.indexOf(marker)
  if (idx <= 0) return null
  return execPath.slice(0, idx + 4)
}

/**
 * 解析 `codesign -dv --verbose=2` 输出，判断是否为带固定证书身份的正式签名：
 * - ad-hoc 签名（`Signature=adhoc` / `flags=...(adhoc)`）每次更新 CDHash 都会变化，
 *   会触发 macOS Keychain 反复弹窗要求输入登录密码，因此判定为不可用；
 * - 未重签的上游 `com.github.Electron` 签名同样判定为不可用；
 * - 具备非空 `Authority=` 且非 ad-hoc 时返回 true。
 */
export function isStableMacCodeSignOutput(stderr: string, stdout = ''): boolean {
  const combined = `${stderr}\n${stdout}`
  let hasAuthority = false

  for (const rawLine of combined.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (/^Signature=adhoc$/i.test(line)) return false
    if (/^CodeDirectory\b/i.test(line) && /\(adhoc\)/i.test(line)) return false
    if (/^Identifier=com\.github\.Electron$/i.test(line)) return false
    if (/^Authority=\s*\S/.test(line)) {
      hasAuthority = true
    }
  }

  return hasAuthority
}

function defaultInspectCodeSign(appBundlePath: string): CodeSignInspectResult {
  try {
    const res = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=2', appBundlePath], {
      encoding: 'utf-8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    if (res.error) {
      return { exitCode: 1, stdout: '', stderr: String(res.error.message || res.error) }
    }
    return {
      exitCode: res.status ?? 1,
      stdout: res.stdout ?? '',
      stderr: res.stderr ?? ''
    }
  } catch (err) {
    return { exitCode: 1, stdout: '', stderr: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * 判断当前运行环境是否允许访问系统密钥存储（Keychain / DPAPI / Secret Service）：
 * - Windows / Linux：保持使用系统 safeStorage；
 * - macOS：仅在已打包且具备稳定证书签名（非 ad-hoc）时启用 Keychain，
 *   未正式签名构建回落 0600 本地受限文件，避免每次更新弹出 macOS 密码窗。
 */
export function evaluateSystemKeychainAllowed(deps: KeychainPolicyDeps = {}): boolean {
  const platform = deps.platform ?? process.platform
  if (platform !== 'darwin') return true

  const isPackaged = deps.isPackaged ?? Boolean(app?.isPackaged)
  if (!isPackaged) return false

  const execPath = deps.execPath ?? (process.execPath || '')
  const bundlePath = resolveMacAppBundlePath(execPath)
  if (!bundlePath) return false

  const inspect = deps.inspectCodeSign ?? defaultInspectCodeSign
  const result = inspect(bundlePath)
  if (result.exitCode !== 0) return false
  return isStableMacCodeSignOutput(result.stderr, result.stdout)
}

export function shouldUseSystemKeychain(): boolean {
  if (cachedSystemKeychainAllowed === null) {
    cachedSystemKeychainAllowed = evaluateSystemKeychainAllowed()
  }
  return cachedSystemKeychainAllowed
}

/**
 * 必须在 `app.whenReady()` 之前调用：
 * 在未正式签名的 macOS 构建上追加 `use-mock-keychain`，
 * 阻止 Chromium 网络/Cookie 存储与 OSCrypt 隐式触发 macOS Keychain 密码弹窗。
 */
export function configureMacKeychainPolicy(deps?: KeychainPolicyDeps): boolean {
  const allowed = deps ? evaluateSystemKeychainAllowed(deps) : shouldUseSystemKeychain()
  const platform = deps?.platform ?? process.platform
  if (platform === 'darwin' && !allowed) {
    app?.commandLine?.appendSwitch?.('use-mock-keychain')
  }
  return allowed
}

/** 仅供单元测试重置进程级缓存 */
export function resetKeychainPolicyCacheForTests(): void {
  cachedSystemKeychainAllowed = null
}
