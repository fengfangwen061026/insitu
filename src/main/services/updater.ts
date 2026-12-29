import { app, BrowserWindow, net, Notification, powerMonitor, shell } from 'electron'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, win32 as win32Path } from 'node:path'
import { DEFAULT_AUTO_UPDATE_MODE, type AutoUpdateMode } from '@shared/ipc'
import type {
  UpdateAssetInfo,
  UpdateBuildInfo,
  UpdateChannel,
  UpdateReleaseInfo,
  UpdateStateSnapshot
} from '@shared/updater'
import { getAutoUpdateMode } from '../storage/settings'
import { setAppUpdateBadge } from './platformWindow'

const APP_NAME = '原页 · Insitu'
const POLL_INTERVAL_MS = 30 * 60 * 1000
const INITIAL_DELAY_MS = 5 * 1000
const WAKE_MIN_INTERVAL_MS = 10 * 60 * 1000
const CHECK_TIMEOUT_MS = 15 * 1000
const MANUAL_DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000
const SILENT_DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000
const STREAM_IDLE_TIMEOUT_MS = 60 * 1000
const GITHUB_API_BASE = 'https://api.github.com'

interface BuildInfoFile {
  version?: string
  releaseTag?: string
  commitSha?: string
  builtAtUtc?: string
  updateChannel?: string
  githubRepo?: string
  mirrorBaseUrl?: string
  fallbackMirrorBaseUrl?: string
  silentMirrorBaseUrl?: string
  websiteUrl?: string
}

interface PackageMetaFile {
  version?: string
  repository?: string | { url?: string }
}

export interface GitHubAssetLike {
  name?: unknown
  browser_download_url?: unknown
  size?: unknown
}

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

interface DownloadCandidate {
  downloadUrl: string
  allowUrl: (rawUrl: string) => boolean
}

let started = false
let initialTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null
let wakeTimer: ReturnType<typeof setTimeout> | null = null
let wakeHandler: (() => void) | null = null
let notifiedTag = ''
let currentManualMirrorUrls: string[] = []
let currentSilentMirrorUrls: string[] = []
let activeDownloadController: AbortController | null = null
let activeDownloadPromise: Promise<void> | null = null
let installerLaunched = false
const verifiedFileHashes = new Map<string, { sha256: string; tagName: string }>()
const fetchCleanups = new WeakMap<Response, () => void>()

const state: UpdateStateSnapshot = {
  status: 'idle',
  autoUpdateMode: DEFAULT_AUTO_UPDATE_MODE,
  downloadSource: '',
  pendingInstallOnQuit: false,
  build: loadBuildInfo(),
  release: null,
  stage: '',
  progress: null,
  downloadedPath: '',
  message: '',
  checkedAt: null
}

function hasPathTraversal(pathname: string): boolean {
  try {
    return (
      /%(?:25|2f|5c)/i.test(pathname) ||
      /(^|\/)\.{1,2}(\/|$)|[\\\x00-\x1f\x7f]/.test(decodeURIComponent(pathname))
    )
  } catch {
    return true
  }
}

function parseSafeHttpsUrl(raw: string): URL | null {
  const input = raw.trim()
  // 解析前先检查原始路径，避免 URL 构造器折叠点路径。
  const match = input.match(/^https:\/\/([^/?#\\]+)(\/[^?#]*)?(?:[?#]|$)/i)
  if (!match || match[1].includes('@') || hasPathTraversal(match[2] ?? '')) return null
  try {
    return new URL(input)
  } catch {
    return null
  }
}

function isGitHubHost(host: string): boolean {
  const lower = host.toLowerCase()
  return lower === 'github.com' || lower === 'api.github.com' || lower.endsWith('.githubusercontent.com')
}

/** 规范化镜像基址，仅接受不含凭据、查询参数与锚点的 HTTPS URL */
export function normalizeMirrorBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string' || /[?#]/.test(raw)) return ''
  const parsed = parseSafeHttpsUrl(raw)
  return parsed ? `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}` : ''
}

function normalizeWebsiteUrl(raw: unknown): string {
  if (typeof raw !== 'string' || /[?#]/.test(raw)) return ''
  const parsed = parseSafeHttpsUrl(raw)
  return parsed ? `${parsed.origin}${parsed.pathname.replace(/\/{2,}/g, '/')}` : ''
}

/** 校验链接是否严格落在镜像基址的 HTTPS 前缀下 */
export function isSafeMirrorUrl(rawUrl: string, mirrorBaseUrl: string): boolean {
  const mirror = normalizeMirrorBaseUrl(mirrorBaseUrl)
  if (!mirror) return false
  const parsed = parseSafeHttpsUrl(rawUrl)
  if (!parsed) return false
  const base = new URL(mirror)
  return parsed.origin === base.origin && parsed.pathname.startsWith(`${base.pathname.replace(/\/$/, '')}/`)
}

/** 校验链接是否属于可信的 GitHub HTTPS 域名 */
export function isSafeGitHubUrl(rawUrl: string): boolean {
  const parsed = parseSafeHttpsUrl(rawUrl)
  return parsed !== null && isGitHubHost(parsed.hostname)
}

function isSafeWebsitePageUrl(rawUrl: string, websiteUrl: string, mirrorBaseUrls: readonly string[]): boolean {
  const parsed = parseSafeHttpsUrl(rawUrl)
  if (!parsed) return false
  const normalizedSite = normalizeWebsiteUrl(websiteUrl)
  if (normalizedSite) {
    const site = new URL(normalizedSite)
    if (parsed.origin === site.origin && parsed.pathname.startsWith(site.pathname.replace(/\/+$/, '') || '/')) {
      return true
    }
  }
  return mirrorBaseUrls.some((base) => isSafeMirrorUrl(rawUrl, base))
}

/** 解析当前构建的更新渠道：显式配置优先，否则存在镜像基址视为 website，其余为 github */
export function resolveUpdateChannel(
  rawChannel: unknown,
  mirrors: {
    primary?: string
    fallback?: string
    silent?: string
  }
): UpdateChannel {
  const normalized = typeof rawChannel === 'string' ? rawChannel.trim().toLowerCase() : ''
  if (normalized === 'website' || normalized === 'github') return normalized
  if (mirrors.primary || mirrors.fallback || mirrors.silent) return 'website'
  return 'github'
}

/** 官网渠道静默下载源：仅走静默更新源（未单独配置时回落备用镜像），绝不走主源或 GitHub */
export function resolveSilentMirrors(silentMirror: string, fallbackMirror: string): string[] {
  const primarySilent = normalizeMirrorBaseUrl(silentMirror)
  if (primarySilent) return [primarySilent]
  const fallback = normalizeMirrorBaseUrl(fallbackMirror)
  return fallback ? [fallback] : []
}

/** 官网渠道手动下载源：优先官网主源，不可用时回落备用镜像源，绝不走 GitHub */
export function resolveManualMirrors(
  primaryMirror: string,
  fallbackMirror: string,
  silentMirror = ''
): string[] {
  const list = [
    normalizeMirrorBaseUrl(primaryMirror),
    normalizeMirrorBaseUrl(fallbackMirror)
  ].filter((url, idx, arr) => Boolean(url) && arr.indexOf(url) === idx)
  if (list.length > 0) return list
  const silent = normalizeMirrorBaseUrl(silentMirror)
  return silent ? [silent] : []
}

/** 解析镜像 latest.json 响应 */
export function parseMirrorManifest(
  payload: unknown,
  mirrorBaseUrl: string,
  platform: string = process.platform,
  arch: string = process.arch,
  websiteUrl = ''
): UpdateReleaseInfo | null {
  const mirror = normalizeMirrorBaseUrl(mirrorBaseUrl)
  if (!mirror || !payload || typeof payload !== 'object') return null
  const data = payload as Record<string, unknown>
  const version = typeof data.version === 'string' ? data.version.trim().replace(/^[vV]/, '') : ''
  const tagName = typeof data.tagName === 'string' ? data.tagName.trim() : ''
  const parsedVersion = parseSemver(version)
  if (
    !parsedVersion ||
    parsedVersion.prerelease.length > 0 ||
    tagName.replace(/^[vV]/, '') !== version ||
    !Array.isArray(data.assets)
  ) {
    return null
  }

  const rawHtmlUrl = typeof data.htmlUrl === 'string' ? data.htmlUrl.trim() : ''
  const htmlUrl = isSafeWebsitePageUrl(rawHtmlUrl, websiteUrl, [mirror])
    ? rawHtmlUrl
    : normalizeWebsiteUrl(websiteUrl)
  const name = (typeof data.name === 'string' && data.name.trim()) || tagName
  const publishedAt = typeof data.publishedAt === 'string' ? data.publishedAt.trim() : ''
  const rawNotes = typeof data.notes === 'string' ? data.notes.trim() : ''
  const notes = rawNotes.length > 1200 ? `${rawNotes.slice(0, 1200)}…` : rawNotes
  const assets: GitHubAssetLike[] = []

  for (const raw of data.assets) {
    if (!raw || typeof raw !== 'object') continue
    const asset = raw as Record<string, unknown>
    const path = typeof asset.path === 'string' ? asset.path.trim() : ''
    if (!path || path.startsWith('/') || /[:?#]/.test(path)) continue
    assets.push({ name: asset.name, browser_download_url: `${mirror}/${path}`, size: asset.size })
  }

  return {
    version,
    tagName,
    name,
    publishedAt,
    htmlUrl,
    notes,
    asset: selectReleaseAsset(assets, platform, arch, (url) => isSafeMirrorUrl(url, mirror))
  }
}

/** 解析 GitHub 仓库标识（支持 owner/repo、HTTPS URL 或 SSH URL） */
export function parseGitHubRepo(raw: string): string | null {
  const input = raw.trim()
  if (!input || input.includes('..')) return null

  const direct = input.match(/^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/)
  if (direct) {
    const [, owner, repo] = direct
    if (owner === '.' || repo === '.') return null
    return `${owner}/${repo}`
  }

  const ssh = input.match(/^git@github\.com:([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i)
  if (ssh) {
    const [, owner, repo] = ssh
    return `${owner}/${repo}`
  }

  const normalized = input.replace(/^git\+/i, '')
  try {
    const parsed = new URL(normalized)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    if (parsed.hostname.toLowerCase() !== 'github.com') return null
    const parts = parsed.pathname.split('/').filter(Boolean)
    if (parts.length < 2) return null
    const owner = parts[0]
    const repo = parts[1].replace(/\.git$/i, '')
    if (!/^[A-Za-z0-9._-]+$/.test(owner) || !/^[A-Za-z0-9._-]+$/.test(repo)) return null
    return `${owner}/${repo}`
  } catch {
    return null
  }
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^[vV]/, '').split('+', 1)[0]
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/)
  if (!match) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null
  }
  const prerelease = match[4] ? match[4].split('.').filter(Boolean) : []
  return { major, minor, patch, prerelease }
}

/** 比较两个 SemVer 版本号：a > b 返回 1，a < b 返回 -1，相等返回 0 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0
  if (pa.prerelease.length === 0) return 1
  if (pb.prerelease.length === 0) return -1

  const len = Math.max(pa.prerelease.length, pb.prerelease.length)
  for (let i = 0; i < len; i++) {
    const ia = pa.prerelease[i]
    const ib = pb.prerelease[i]
    if (ia === undefined) return -1
    if (ib === undefined) return 1
    if (ia === ib) continue

    const aNum = /^\d+$/.test(ia)
    const bNum = /^\d+$/.test(ib)
    if (aNum && bNum) {
      const na = Number(ia)
      const nb = Number(ib)
      if (na !== nb) return na > nb ? 1 : -1
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1
    } else {
      return ia > ib ? 1 : -1
    }
  }
  return 0
}

/** 判断远端版本是否严格高于当前版本 */
export function isNewerVersion(remoteVersion: string, currentVersion: string): boolean {
  if (!parseSemver(remoteVersion) || !parseSemver(currentVersion)) return false
  return compareSemver(remoteVersion, currentVersion) > 0
}

function hasToken(lowerName: string, tokens: string[]): boolean {
  return tokens.some((token) => {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(lowerName)
  })
}

/** 按当前平台与 CPU 架构从发行附件中挑选最佳安装包 */
export function selectReleaseAsset(
  assets: GitHubAssetLike[],
  platform: string = process.platform,
  arch: string = process.arch,
  allowUrl: (url: string) => boolean = isSafeGitHubUrl
): UpdateAssetInfo | null {
  const extPrefs =
    platform === 'darwin'
      ? ['.dmg', '.zip', '.pkg']
      : platform === 'win32'
        ? ['.exe', '.msi']
        : platform === 'linux'
          ? ['.appimage', '.deb', '.rpm']
          : []

  if (extPrefs.length === 0) return null

  const normalizedArch = arch === 'x86_64' || arch === 'amd64' ? 'x64' : arch === 'aarch64' ? 'arm64' : arch
  const targetArchTokens = normalizedArch === 'arm64' ? ['arm64', 'aarch64'] : ['x64', 'x86_64', 'amd64']
  const otherArchTokens =
    normalizedArch === 'arm64' ? ['x64', 'x86_64', 'amd64', 'ia32', 'x86'] : ['arm64', 'aarch64', 'ia32']

  const otherPlatformTokens =
    platform === 'darwin'
      ? ['win', 'win32', 'windows', 'linux']
      : platform === 'win32'
        ? ['mac', 'macos', 'darwin', 'osx', 'linux']
        : ['mac', 'macos', 'darwin', 'osx', 'win', 'win32', 'windows']

  const selfPlatformTokens =
    platform === 'darwin'
      ? ['mac', 'macos', 'darwin', 'osx']
      : platform === 'win32'
        ? ['win', 'win32', 'windows']
        : ['linux']

  let best: { asset: UpdateAssetInfo; score: number } | null = null

  for (const raw of assets) {
    if (!raw || typeof raw !== 'object') continue
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    const downloadUrl = typeof raw.browser_download_url === 'string' ? raw.browser_download_url.trim() : ''
    const size = typeof raw.size === 'number' && Number.isFinite(raw.size) && raw.size >= 0 ? raw.size : 0
    if (!name || !downloadUrl || !allowUrl(downloadUrl)) continue

    const lower = name.toLowerCase()
    const extIdx = extPrefs.findIndex((ext) => lower.endsWith(ext))
    if (extIdx === -1) continue

    if (hasToken(lower, otherPlatformTokens)) continue
    if (hasToken(lower, otherArchTokens) && !hasToken(lower, targetArchTokens)) continue

    let score = (extPrefs.length - extIdx) * 100
    if (hasToken(lower, selfPlatformTokens)) score += 30
    if (hasToken(lower, targetArchTokens)) {
      score += 40
    } else if (hasToken(lower, ['universal'])) {
      score += 20
    } else if (platform === 'darwin') {
      continue
    } else if (normalizedArch === 'x64') {
      score += 5
    } else {
      continue
    }

    if (!best || score > best.score) {
      best = { asset: { name, downloadUrl, size }, score }
    }
  }

  return best?.asset ?? null
}

/** 解析 GitHub Releases API `/releases/latest` 响应 */
export function parseGitHubRelease(
  payload: unknown,
  platform: string = process.platform,
  arch: string = process.arch
): UpdateReleaseInfo | null {
  if (!payload || typeof payload !== 'object') return null
  const data = payload as Record<string, unknown>
  if (data.draft === true || data.prerelease === true) return null

  const tagName = typeof data.tag_name === 'string' ? data.tag_name.trim() : ''
  const htmlUrl = typeof data.html_url === 'string' ? data.html_url.trim() : ''
  if (!tagName || !htmlUrl || !isSafeGitHubUrl(htmlUrl)) return null

  const parsedVersion = parseSemver(tagName)
  if (!parsedVersion) return null
  const version = tagName.replace(/^[vV]/, '').split('+', 1)[0]

  const name = (typeof data.name === 'string' && data.name.trim()) || tagName
  const publishedAt = typeof data.published_at === 'string' ? data.published_at.trim() : ''
  const rawBody = typeof data.body === 'string' ? data.body.trim() : ''
  const notes = rawBody.length > 1200 ? `${rawBody.slice(0, 1200)}…` : rawBody
  const assets = Array.isArray(data.assets) ? (data.assets as GitHubAssetLike[]) : []
  const asset = selectReleaseAsset(assets, platform, arch)

  return {
    version,
    tagName,
    name,
    publishedAt,
    htmlUrl,
    notes,
    asset
  }
}

export function parseSha256Manifest(text: string, fileName: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/)
    if (match && match[2].trim() === fileName) return match[1].toLowerCase()
  }
  return null
}

export function sanitizeError(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return '未知错误'
  const singleLine = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-3)
    .join(' | ')
  return singleLine.length > 260 ? `${singleLine.slice(0, 260)}…` : singleLine
}

export function sanitizeFileName(rawName: string): string {
  const base = basename(rawName.trim()).replace(/[^A-Za-z0-9._-]/g, '_')
  return base && base !== '.' && base !== '..' ? base : 'insitu-update'
}

function readJsonFile<T>(filePath: string): T | null {
  try {
    if (existsSync(filePath)) {
      return JSON.parse(readFileSync(filePath, 'utf-8')) as T
    }
  } catch {
    // 忽略缺失或损坏的元数据文件，回退默认值
  }
  return null
}

function safeAppPath(): string {
  try {
    return typeof app?.getAppPath === 'function' ? app.getAppPath() : ''
  } catch {
    return ''
  }
}

function safeAppVersion(): string {
  try {
    return typeof app?.getVersion === 'function' ? app.getVersion() : '0.0.1'
  } catch {
    return '0.0.1'
  }
}

function isWritable(targetPath: string): boolean {
  try {
    accessSync(targetPath, constants.W_OK)
    return true
  } catch {
    return false
  }
}

function resolveMacInstallAppPath(): string {
  const execPath = process.execPath || ''
  const marker = '.app/Contents/MacOS/'
  const idx = execPath.indexOf(marker)
  if (idx <= 0) return ''
  return execPath.slice(0, idx + 4)
}

/** 判断当前运行形态是否支持应用内原子替换安装（避免在开发态或只读卷误操作） */
export function detectCanSelfUpdate(): boolean {
  if (!app?.isPackaged) return false
  if (process.platform === 'darwin') {
    const appPath = resolveMacInstallAppPath()
    if (!appPath || appPath.startsWith('/Volumes/') || appPath.includes('/AppTranslocation/')) {
      return false
    }
    return isWritable(dirname(appPath)) && isWritable(appPath)
  }
  if (process.platform === 'win32') {
    return true
  }
  if (process.platform === 'linux') {
    const appImage = (process.env.APPIMAGE || '').trim()
    if (!appImage || !existsSync(appImage)) return false
    return isWritable(dirname(appImage)) && isWritable(appImage)
  }
  return false
}

function readBuildInfoFile(): BuildInfoFile | null {
  const candidates: string[] = []
  if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
    candidates.push(join(process.resourcesPath, 'build-info.json'))
  }
  const appPath = safeAppPath()
  if (appPath) {
    candidates.push(join(appPath, 'resources', 'build-info.json'))
  }
  for (const file of candidates) {
    const parsed = readJsonFile<BuildInfoFile>(file)
    if (parsed) return parsed
  }
  return null
}

function readPackageMeta(): PackageMetaFile | null {
  const appPath = safeAppPath()
  const candidates = [
    ...(appPath ? [join(appPath, 'package.json')] : []),
    join(process.cwd(), 'package.json')
  ]
  for (const file of candidates) {
    const parsed = readJsonFile<PackageMetaFile>(file)
    if (parsed) return parsed
  }
  return null
}

function extractRepoFromPackage(pkg: PackageMetaFile | null): string {
  if (!pkg?.repository) return ''
  const raw = typeof pkg.repository === 'string' ? pkg.repository : (pkg.repository.url ?? '')
  return parseGitHubRepo(raw) ?? ''
}

function loadBuildInfo(): UpdateBuildInfo {
  const file = readBuildInfoFile()
  const pkg = readPackageMeta()

  const primaryMirror =
    normalizeMirrorBaseUrl(process.env.READER_UPDATE_MIRROR_URL ?? '') ||
    normalizeMirrorBaseUrl(file?.mirrorBaseUrl ?? '')
  const fallbackMirror =
    normalizeMirrorBaseUrl(process.env.READER_UPDATE_FALLBACK_MIRROR_URL ?? '') ||
    normalizeMirrorBaseUrl(file?.fallbackMirrorBaseUrl ?? '')
  const silentMirror =
    normalizeMirrorBaseUrl(process.env.READER_UPDATE_SILENT_MIRROR_URL ?? '') ||
    normalizeMirrorBaseUrl(file?.silentMirrorBaseUrl ?? '')

  const channel = resolveUpdateChannel(process.env.READER_UPDATE_CHANNEL ?? file?.updateChannel, {
    primary: primaryMirror,
    fallback: fallbackMirror,
    silent: silentMirror
  })

  if (channel === 'website') {
    currentManualMirrorUrls = resolveManualMirrors(primaryMirror, fallbackMirror, silentMirror)
    currentSilentMirrorUrls = resolveSilentMirrors(silentMirror, fallbackMirror)
  } else {
    currentManualMirrorUrls = []
    currentSilentMirrorUrls = []
  }

  const envRepo = parseGitHubRepo(process.env.READER_GITHUB_REPO ?? '') ?? ''
  const fileRepo = parseGitHubRepo(file?.githubRepo ?? '') ?? ''
  const pkgRepo = extractRepoFromPackage(pkg)
  // 官网渠道严禁向 GitHub 发起更新请求，不暴露 GitHub 更新源
  const githubRepo = channel === 'github' ? envRepo || fileRepo || pkgRepo : ''
  const websiteUrl =
    channel === 'website'
      ? normalizeWebsiteUrl(process.env.READER_WEBSITE_URL ?? '') ||
        normalizeWebsiteUrl(file?.websiteUrl ?? '')
      : ''

  const version = (file?.version || pkg?.version || safeAppVersion()).trim().replace(/^[vV]/, '') || '0.0.1'
  const commitSha = (process.env.READER_COMMIT_SHA || file?.commitSha || '').trim()
  const shortSha = commitSha ? commitSha.slice(0, 7) : 'dev'
  const releaseTag = (file?.releaseTag || `v${version}`).trim()
  const builtAtUtc = (file?.builtAtUtc || '').trim()

  return {
    version,
    releaseTag,
    commitSha,
    shortSha,
    builtAtUtc,
    channel,
    githubRepo,
    websiteUrl,
    manualMirrorBaseUrl: currentManualMirrorUrls[0] ?? '',
    silentMirrorBaseUrl: currentSilentMirrorUrls[0] ?? '',
    canSelfUpdate: detectCanSelfUpdate(),
    platform: process.platform,
    arch: process.arch
  }
}

function snapshot(): UpdateStateSnapshot {
  return {
    ...state,
    build: { ...state.build },
    release: state.release
      ? {
          ...state.release,
          asset: state.release.asset ? { ...state.release.asset } : null
        }
      : null
  }
}

function updateDockBadge(): void {
  setAppUpdateBadge(state.status === 'available' || state.status === 'downloaded')
}

function broadcastState(): void {
  updateDockBadge()
  const payload = snapshot()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('updater:state', payload)
    }
  }
}

function setState(patch: Partial<UpdateStateSnapshot>): void {
  Object.assign(state, patch)
  broadcastState()
}

function formatDownloadedMessage(
  tagName: string,
  downloadedPath: string,
  canSelfUpdate: boolean,
  pendingInstallOnQuit: boolean
): string {
  if (canSelfUpdate) {
    return pendingInstallOnQuit
      ? `新版本 ${tagName} 已下载就绪，退出应用时将自动更新，也可立即重启更新`
      : `新版本 ${tagName} 已下载就绪，点击「立即安装并重启」即可完成更新`
  }
  return `安装包已保存（${basename(downloadedPath)}），点击打开安装即可完成升级`
}

function maybeNotifyReady(release: UpdateReleaseInfo, downloaded: boolean): void {
  const key = `${release.tagName}:${downloaded ? 'ready' : 'avail'}`
  if (notifiedTag === key) return
  notifiedTag = key
  try {
    if (typeof Notification?.isSupported === 'function' && Notification.isSupported()) {
      const body = downloaded
        ? state.build.canSelfUpdate
          ? state.pendingInstallOnQuit
            ? `新版本 ${release.tagName} 已静默下载完成，退出应用时自动更新，或点击顶栏立即重启更新。`
            : `新版本 ${release.tagName} 已下载完成，点击顶栏「重启更新」即可安装。`
          : `新版本 ${release.tagName} 安装包已下载完成，点击顶栏即可打开安装。`
        : release.asset
          ? `检测到适配本机的安装包（${release.asset.name}），点击顶栏「发现新版」即可下载。`
          : '发现新版本，点击顶栏「发现新版」查看详情。'
      new Notification({
        title: downloaded ? `${APP_NAME} 新版本已就绪` : `${APP_NAME} 有新版本 ${release.tagName}`,
        body
      }).show()
    }
  } catch {
    // 系统通知仅作尽力提示
  }
}

async function httpFetch(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  allowUrl: (rawUrl: string) => boolean = isSafeGitHubUrl,
  externalSignal?: AbortSignal
): Promise<Response> {
  if (!allowUrl(url)) throw new Error('更新地址不受信任，已中止更新')
  const controller = new AbortController()
  const onExternalAbort = (): void => controller.abort(externalSignal?.reason)
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason)
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }
  const timer = setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs)
  const cleanupExternal = (): void => {
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }
  const fetchFn = typeof net?.fetch === 'function' ? net.fetch.bind(net) : globalThis.fetch
  try {
    const response = await fetchFn(url, {
      ...init,
      redirect: 'follow',
      signal: controller.signal
    })
    if (response.url && !allowUrl(response.url)) {
      controller.abort()
      cleanupExternal()
      throw new Error('更新地址跳转异常，已中止更新')
    }
    fetchCleanups.set(response, () => {
      clearTimeout(timer)
      cleanupExternal()
    })
    return response
  } catch (err) {
    clearTimeout(timer)
    cleanupExternal()
    throw err
  }
}

function clearFetchTimeout(response: Response): void {
  const cleanup = fetchCleanups.get(response)
  if (cleanup) {
    cleanup()
    fetchCleanups.delete(response)
  }
}

function clearPollSchedule(): void {
  if (initialTimer) {
    clearTimeout(initialTimer)
    initialTimer = null
  }
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  if (wakeTimer) {
    clearTimeout(wakeTimer)
    wakeTimer = null
  }
  if (wakeHandler && powerMonitor?.removeListener) {
    powerMonitor.removeListener('resume', wakeHandler)
    wakeHandler = null
  }
}

function armPollSchedule(): void {
  clearPollSchedule()
  if (state.autoUpdateMode === 'manual') return

  initialTimer = setTimeout(() => {
    void checkForUpdates(false)
  }, INITIAL_DELAY_MS)

  pollTimer = setInterval(() => {
    void checkForUpdates(false)
  }, POLL_INTERVAL_MS)

  if (powerMonitor?.on) {
    wakeHandler = () => {
      if (state.autoUpdateMode === 'manual') return
      if (state.checkedAt && Date.now() - state.checkedAt < WAKE_MIN_INTERVAL_MS) return
      if (wakeTimer) clearTimeout(wakeTimer)
      wakeTimer = setTimeout(() => {
        void checkForUpdates(false)
      }, INITIAL_DELAY_MS)
    }
    powerMonitor.on('resume', wakeHandler)
  }
}

/** 同步设置页切换后的自动更新模式，立即生效 */
export function syncAutoUpdateMode(mode: AutoUpdateMode): void {
  const prevMode = state.autoUpdateMode
  const nextPendingInstall =
    mode === 'auto-install' &&
    state.status === 'downloaded' &&
    state.build.canSelfUpdate &&
    Boolean(state.downloadedPath && existsSync(state.downloadedPath))

  const nextMessage =
    state.status === 'downloaded' && state.release && state.downloadedPath
      ? formatDownloadedMessage(
          state.release.tagName,
          state.downloadedPath,
          state.build.canSelfUpdate,
          nextPendingInstall
        )
      : state.message

  setState({
    autoUpdateMode: mode,
    pendingInstallOnQuit: nextPendingInstall,
    message: nextMessage
  })

  if (mode === 'manual') {
    clearPollSchedule()
    if (state.status === 'downloading' && state.downloadSource === 'silent') {
      activeDownloadController?.abort(new Error('AUTO_UPDATE_DISABLED'))
    }
    return
  }

  if (started && prevMode === 'manual') {
    armPollSchedule()
  }

  // 若已发现新版且刚开启自动下载，自动开始静默拉取
  if (state.status === 'available' && state.release?.asset && !activeDownloadController) {
    void runDownload(state.release, 'silent')
  }
}

export function getUpdateState(): UpdateStateSnapshot {
  if (!started) {
    state.autoUpdateMode = getAutoUpdateMode()
  }
  return snapshot()
}

/** 启动时清理已完成升级（<= 当前版本）的本地安装包缓存，保留未安装的新版本以便复用 */
export function cleanupInstalledUpdateDirs(
  currentVersion: string,
  updatesRoot: string = join(app.getPath('userData'), 'updates')
): void {
  if (!parseSemver(currentVersion)) return
  try {
    if (!existsSync(updatesRoot)) return
    for (const entry of readdirSync(updatesRoot)) {
      if (!parseSemver(entry)) continue
      if (compareSemver(entry, currentVersion) <= 0) {
        rmSync(join(updatesRoot, entry), { recursive: true, force: true })
      }
    }
  } catch {
    // 清理旧版本缓存失败不影响启动
  }
}

export function startUpdater(): void {
  if (started) return
  started = true
  state.build = loadBuildInfo()
  state.autoUpdateMode = getAutoUpdateMode()
  cleanupInstalledUpdateDirs(state.build.version)
  armPollSchedule()
}

export function stopUpdater(): void {
  started = false
  clearPollSchedule()
  if (activeDownloadController && state.downloadSource === 'silent') {
    activeDownloadController.abort(new Error('APP_QUITTING'))
  }
  // 「自动下载并更新」模式下，若新版已校验就绪且支持原地替换，在应用退出时自动静默换包
  if (
    !installerLaunched &&
    state.pendingInstallOnQuit &&
    state.autoUpdateMode === 'auto-install' &&
    state.status === 'downloaded' &&
    state.build.canSelfUpdate &&
    state.downloadedPath &&
    existsSync(state.downloadedPath)
  ) {
    const verified = verifiedFileHashes.get(state.downloadedPath)
    if (verified && state.release && verified.tagName === state.release.tagName) {
      try {
        if (process.platform === 'win32' && computeFileSha256Sync(state.downloadedPath) !== verified.sha256) {
          rmSync(state.downloadedPath, { force: true })
          verifiedFileHashes.delete(state.downloadedPath)
          return
        }
        launchPlatformInstallerSync(state.downloadedPath, verified.sha256, false)
        installerLaunched = true
      } catch (err) {
        console.error('[updater] 退出自动安装失败:', err)
      }
    }
  }
}

async function fetchReleaseFromMirrors(
  mirrors: readonly string[],
  version: string,
  platform: string,
  arch: string,
  websiteUrl: string,
  showChecking: boolean
): Promise<UpdateReleaseInfo> {
  let lastError: unknown = new Error('暂未配置可用的更新服务')
  for (let i = 0; i < mirrors.length; i++) {
    const mirrorBaseUrl = mirrors[i]
    if (i > 0 && showChecking) {
      setState({ stage: '正在检查更新…' })
    }
    try {
      const mirrorResponse = await httpFetch(
        `${mirrorBaseUrl}/latest.json`,
        { headers: { 'User-Agent': `bilingual-reader/${version}` } },
        CHECK_TIMEOUT_MS,
        (rawUrl) => isSafeMirrorUrl(rawUrl, mirrorBaseUrl)
      )
      try {
        if (!mirrorResponse.ok) throw new Error('更新服务暂时不可用，请稍后再试')
        const parsed = parseMirrorManifest(
          await mirrorResponse.json(),
          mirrorBaseUrl,
          platform,
          arch,
          websiteUrl
        )
        if (!parsed) throw new Error('更新信息异常，请稍后再试')
        return parsed
      } finally {
        clearFetchTimeout(mirrorResponse)
      }
    } catch (err) {
      lastError = err
    }
  }
  throw lastError
}

async function fetchReleaseFromGitHub(
  githubRepo: string,
  version: string,
  platform: string,
  arch: string
): Promise<{ release: UpdateReleaseInfo | null; notFound: boolean }> {
  const apiUrl = `${GITHUB_API_BASE}/repos/${githubRepo}/releases/latest`
  const res = await httpFetch(
    apiUrl,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `bilingual-reader/${version}`,
        'X-GitHub-Api-Version': '2022-11-28'
      }
    },
    CHECK_TIMEOUT_MS,
    isSafeGitHubUrl
  )
  try {
    if (res.status === 404) {
      return { release: null, notFound: true }
    }
    if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
      throw new Error('更新服务请求过于频繁，请稍后再试')
    }
    if (!res.ok) throw new Error('更新服务暂时不可用，请稍后再试')
    return { release: parseGitHubRelease(await res.json(), platform, arch), notFound: false }
  } finally {
    clearFetchTimeout(res)
  }
}

export async function checkForUpdates(userInitiated = false): Promise<UpdateStateSnapshot> {
  if (state.status === 'checking' || state.status === 'downloading' || state.status === 'installing') {
    return snapshot()
  }

  state.build = loadBuildInfo()
  state.autoUpdateMode = getAutoUpdateMode()
  const { channel, githubRepo, websiteUrl, version, platform, arch } = state.build

  if (channel === 'website') {
    const checkMirrors = userInitiated ? currentManualMirrorUrls : currentSilentMirrorUrls
    if (checkMirrors.length === 0) {
      if (userInitiated) {
        setState({
          status: 'failed',
          release: null,
          stage: '',
          progress: null,
          downloadSource: '',
          pendingInstallOnQuit: false,
          message: '暂未配置自动更新服务，请前往官网获取最新版本',
          checkedAt: Date.now()
        })
      }
      return snapshot()
    }
  } else if (!githubRepo) {
    if (userInitiated) {
      setState({
        status: 'failed',
        release: null,
        stage: '',
        progress: null,
        downloadSource: '',
        pendingInstallOnQuit: false,
        message: '暂未配置自动更新服务，请前往官网获取最新版本',
        checkedAt: Date.now()
      })
    }
    return snapshot()
  }

  const prevStatus = state.status
  const prevRelease = state.release
  const prevDownloadedPath = state.downloadedPath
  const showChecking = userInitiated || (prevStatus !== 'available' && prevStatus !== 'downloaded')

  if (showChecking) {
    setState({
      status: 'checking',
      stage: '正在检查更新…',
      progress: null,
      message: ''
    })
  }

  try {
    let release: UpdateReleaseInfo | null = null
    if (channel === 'website') {
      const mirrors = userInitiated ? currentManualMirrorUrls : currentSilentMirrorUrls
      release = await fetchReleaseFromMirrors(mirrors, version, platform, arch, websiteUrl, showChecking)
    } else {
      const ghRes = await fetchReleaseFromGitHub(githubRepo, version, platform, arch)
      if (ghRes.notFound) {
        setState({
          status: 'up-to-date',
          release: null,
          stage: '',
          progress: null,
          downloadSource: '',
          pendingInstallOnQuit: false,
          downloadedPath: '',
          message: '暂未发布正式版本',
          checkedAt: Date.now()
        })
        return snapshot()
      }
      release = ghRes.release
    }

    const now = Date.now()
    if (!release) {
      setState({
        status: 'up-to-date',
        release: null,
        stage: '',
        progress: null,
        downloadSource: '',
        pendingInstallOnQuit: false,
        downloadedPath: '',
        message: '暂未发现可用的正式发行版本',
        checkedAt: now
      })
      return snapshot()
    }

    // 后台静默源短暂落后于主源时，保留已发现或已下载校验的更新状态，避免误覆盖为 up-to-date 或回退到旧版本
    if (
      !userInitiated &&
      (prevStatus === 'available' || prevStatus === 'downloaded') &&
      prevRelease !== null &&
      isNewerVersion(prevRelease.version, state.build.version) &&
      isNewerVersion(prevRelease.version, release.version)
    ) {
      setState({
        status: prevStatus,
        release: prevRelease,
        stage: prevStatus === 'downloaded' ? '下载完成' : '',
        progress: prevStatus === 'downloaded' ? 100 : null,
        downloadedPath: prevStatus === 'downloaded' ? prevDownloadedPath : '',
        checkedAt: now
      })
      return snapshot()
    }

    if (!isNewerVersion(release.version, state.build.version)) {
      setState({
        status: 'up-to-date',
        release,
        stage: '',
        progress: null,
        downloadSource: '',
        pendingInstallOnQuit: false,
        downloadedPath: '',
        message: `已是最新版本（v${state.build.version}）`,
        checkedAt: now
      })
      return snapshot()
    }

    const verified = prevDownloadedPath ? verifiedFileHashes.get(prevDownloadedPath) : undefined
    const keepDownloaded =
      prevStatus === 'downloaded' &&
      prevRelease?.tagName === release.tagName &&
      verified?.tagName === release.tagName &&
      Boolean(prevDownloadedPath) &&
      existsSync(prevDownloadedPath)

    if (keepDownloaded) {
      const pendingInstallOnQuit = state.autoUpdateMode === 'auto-install' && state.build.canSelfUpdate
      setState({
        status: 'downloaded',
        release,
        stage: '下载完成',
        progress: 100,
        downloadSource: '',
        pendingInstallOnQuit,
        downloadedPath: prevDownloadedPath,
        message: formatDownloadedMessage(
          release.tagName,
          prevDownloadedPath,
          state.build.canSelfUpdate,
          pendingInstallOnQuit
        ),
        checkedAt: now
      })
      return snapshot()
    }

    setState({
      status: 'available',
      release,
      stage: '',
      progress: null,
      downloadSource: '',
      pendingInstallOnQuit: false,
      downloadedPath: '',
      message: `发现新版本 ${release.tagName}`,
      checkedAt: now
    })

    // 后台自动检查发现新版本且非“仅手动更新”模式时，自动静默拉取
    if (!userInitiated && state.autoUpdateMode !== 'manual' && release.asset) {
      void runDownload(release, 'silent')
    } else if (!userInitiated) {
      maybeNotifyReady(release, false)
    }

    return snapshot()
  } catch (err) {
    const detail = sanitizeError(err instanceof Error ? err.message : String(err))
    if (userInitiated) {
      const keepRelease =
        (prevStatus === 'available' || prevStatus === 'downloaded' || prevStatus === 'failed') &&
        prevRelease !== null &&
        isNewerVersion(prevRelease.version, state.build.version)
      setState({
        status: 'failed',
        release: keepRelease ? prevRelease : null,
        stage: '',
        progress: null,
        downloadSource: '',
        pendingInstallOnQuit: false,
        message: `检查更新失败：${detail}`,
        checkedAt: Date.now()
      })
    } else if (prevStatus === 'available' && prevRelease) {
      setState({ status: 'available', release: prevRelease, stage: '' })
    } else if (prevStatus === 'downloaded' && prevRelease && prevDownloadedPath) {
      setState({
        status: 'downloaded',
        release: prevRelease,
        stage: '下载完成',
        progress: 100,
        downloadedPath: prevDownloadedPath
      })
    } else {
      setState({ status: 'idle', release: null, stage: '', progress: null, message: '' })
    }
    return snapshot()
  }
}

function resolveDownloadCandidates(
  release: UpdateReleaseInfo,
  source: 'silent' | 'manual'
): DownloadCandidate[] {
  const asset = release.asset
  if (!asset) return []

  if (state.build.channel === 'website') {
    const mirrors = source === 'silent' ? currentSilentMirrorUrls : currentManualMirrorUrls
    const relPath = `${release.tagName}/${asset.name}`
    const candidates: DownloadCandidate[] = []
    for (const mirror of mirrors) {
      const nextUrl = `${mirror}/${relPath}`
      if (isSafeMirrorUrl(nextUrl, mirror)) {
        candidates.push({
          downloadUrl: nextUrl,
          allowUrl: (rawUrl) => isSafeMirrorUrl(rawUrl, mirror)
        })
      }
    }
    return candidates
  }

  return isSafeGitHubUrl(asset.downloadUrl)
    ? [{ downloadUrl: asset.downloadUrl, allowUrl: isSafeGitHubUrl }]
    : []
}

function cleanupOldUpdateDirs(updatesRoot: string, keepDirName: string): void {
  try {
    if (!existsSync(updatesRoot)) return
    for (const entry of readdirSync(updatesRoot)) {
      if (entry === keepDirName) continue
      rmSync(join(updatesRoot, entry), { recursive: true, force: true })
    }
  } catch {
    // 清理旧版本缓存失败不影响本次更新
  }
}

function resolveDownloadTargetPath(tagName: string, assetName: string, canSelfUpdate: boolean): string {
  const safeName = sanitizeFileName(assetName)
  if (canSelfUpdate) {
    const updatesRoot = join(app.getPath('userData'), 'updates')
    const versionDirName = sanitizeFileName(tagName)
    cleanupOldUpdateDirs(updatesRoot, versionDirName)
    const versionDir = join(updatesRoot, versionDirName)
    mkdirSync(versionDir, { recursive: true })
    return join(versionDir, safeName)
  }
  const downloadsDir = app.getPath('downloads')
  mkdirSync(downloadsDir, { recursive: true })
  return join(downloadsDir, safeName)
}

async function readChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleMs: number
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_resolve, reject) => {
        idleTimer = setTimeout(() => {
          void reader.cancel(new Error('下载连接长时间无响应，请稍后重试')).catch(() => {})
          reject(new Error('下载连接长时间无响应，请稍后重试'))
        }, idleMs)
      })
    ])
  } finally {
    if (idleTimer) clearTimeout(idleTimer)
  }
}

async function downloadAndVerifyFromSource(
  downloadUrl: string,
  allowUrl: (rawUrl: string) => boolean,
  assetName: string,
  assetSize: number,
  finalPath: string,
  partPath: string,
  requestInit: RequestInit,
  downloadTimeoutMs: number,
  source: 'silent' | 'manual',
  signal: AbortSignal
): Promise<{ sha256: string; reusedCache: boolean }> {
  const checksumUrl = new URL('SHA256SUMS.txt', downloadUrl)
  const checksumResponse = await httpFetch(
    checksumUrl.toString(),
    requestInit,
    CHECK_TIMEOUT_MS,
    allowUrl,
    signal
  )
  let manifest: string
  try {
    if (!checksumResponse.ok) throw new Error('更新包缺少安全校验信息，已中止下载')
    manifest = await checksumResponse.text()
  } finally {
    clearFetchTimeout(checksumResponse)
  }
  const expectedSha256 = parseSha256Manifest(manifest, assetName)
  if (!expectedSha256) throw new Error('当前安装包缺少安全校验信息，已中止下载')

  // 若本地已有同名完整安装包且 SHA-256 与远端校验清单一致，直接复用，避免重启或重试后重复下载
  if (existsSync(finalPath)) {
    try {
      const cachedSha256 = await computeFileSha256(finalPath)
      if (cachedSha256 === expectedSha256) {
        return { sha256: cachedSha256, reusedCache: true }
      }
    } catch {
      // 忽略不可读缓存，继续重新下载
    }
  }

  const res = await httpFetch(downloadUrl, requestInit, downloadTimeoutMs, allowUrl, signal)
  try {
    if (!res.ok || !res.body) throw new Error('安装包下载失败，请稍后重试')

    const headerLen = Number(res.headers.get('content-length') ?? 0)
    const totalBytes = Number.isFinite(headerLen) && headerLen > 0 ? headerLen : assetSize
    let receivedBytes = 0
    let lastPct = -1
    let lastPushAt = 0

    const hash = createHash('sha256')
    const fileStream = createWriteStream(partPath)
    const closed = new Promise<void>((resolve) => fileStream.once('close', resolve))
    let streamError: Error | null = null
    let rejectDrain: ((error: Error) => void) | null = null
    const reader = res.body.getReader()
    const onAbort = (): void => {
      const abortErr = signal.reason instanceof Error ? signal.reason : new Error('下载已取消')
      streamError = abortErr
      rejectDrain?.(abortErr)
      rejectDrain = null
      void reader.cancel(abortErr).catch(() => {})
    }
    signal.addEventListener('abort', onAbort, { once: true })
    fileStream.on('error', (err: Error) => {
      streamError = err
      rejectDrain?.(err)
      rejectDrain = null
      void reader.cancel(err).catch(() => {})
    })

    try {
      while (true) {
        if (signal.aborted) {
          throw signal.reason instanceof Error ? signal.reason : new Error('下载已取消')
        }
        const { done, value } = await readChunkWithIdleTimeout(reader, STREAM_IDLE_TIMEOUT_MS)
        if (done) break
        if (!value || value.byteLength === 0) continue
        if (streamError) throw streamError

        hash.update(value)
        if (!fileStream.write(value)) {
          await new Promise<void>((resolve, reject) => {
            const onDrain = (): void => {
              fileStream.removeListener('drain', onDrain)
              rejectDrain = null
              resolve()
            }
            rejectDrain = (err) => {
              fileStream.removeListener('drain', onDrain)
              reject(err)
            }
            fileStream.once('drain', onDrain)
          })
        }

        receivedBytes += value.byteLength
        const now = Date.now()
        const pct = totalBytes > 0 ? Math.min(99, Math.floor((receivedBytes / totalBytes) * 100)) : null
        if (pct !== null && (pct - lastPct >= 2 || now - lastPushAt >= 250)) {
          lastPct = pct
          lastPushAt = now
          setState({
            status: 'downloading',
            downloadSource: source,
            stage: source === 'silent' ? `后台下载中 ${pct}%` : `下载中 ${pct}%`,
            progress: pct
          })
        }
      }

      if (streamError) throw streamError
      fileStream.end()
      await closed
      if (streamError) throw streamError
    } catch (streamErr) {
      fileStream.destroy()
      await closed
      throw streamErr
    } finally {
      signal.removeEventListener('abort', onAbort)
    }

    const actualSha256 = hash.digest('hex')
    if (actualSha256 !== expectedSha256) {
      throw new Error('安装包完整性校验未通过，文件可能已损坏，请重新下载')
    }
    return { sha256: actualSha256, reusedCache: false }
  } finally {
    clearFetchTimeout(res)
  }
}

async function runDownload(release: UpdateReleaseInfo, source: 'silent' | 'manual'): Promise<UpdateStateSnapshot> {
  if (!release.asset) return snapshot()

  const candidates = resolveDownloadCandidates(release, source)
  if (candidates.length === 0) {
    if (source === 'manual') {
      setState({
        status: 'failed',
        release,
        stage: '',
        progress: null,
        downloadSource: '',
        pendingInstallOnQuit: false,
        message: '未配置可用的下载地址'
      })
    }
    return snapshot()
  }

  const controller = new AbortController()
  activeDownloadController = controller
  const asset = release.asset
  const { version, canSelfUpdate } = state.build
  const requestInit: RequestInit = { headers: { 'User-Agent': `bilingual-reader/${version}` } }
  const finalPath = resolveDownloadTargetPath(release.tagName, asset.name, canSelfUpdate)
  const partPath = `${finalPath}.part`
  const downloadTimeoutMs = source === 'silent' ? SILENT_DOWNLOAD_TIMEOUT_MS : MANUAL_DOWNLOAD_TIMEOUT_MS

  setState({
    status: 'downloading',
    downloadSource: source,
    pendingInstallOnQuit: false,
    release,
    stage: source === 'silent' ? '后台下载中…' : '正在下载安装包…',
    progress: 0,
    downloadedPath: '',
    message: ''
  })

  const task = (async () => {
    try {
      let lastError: unknown = null
      let verifiedSha256 = ''
      let reusedCache = false
      for (let i = 0; i < candidates.length; i++) {
        if (controller.signal.aborted) {
          throw controller.signal.reason instanceof Error
            ? controller.signal.reason
            : new Error('下载已取消')
        }
        if (i > 0) {
          setState({
            status: 'downloading',
            downloadSource: source,
            stage: '正在重试下载…',
            progress: 0
          })
        }
        try {
          const result = await downloadAndVerifyFromSource(
            candidates[i].downloadUrl,
            candidates[i].allowUrl,
            asset.name,
            asset.size,
            finalPath,
            partPath,
            requestInit,
            downloadTimeoutMs,
            source,
            controller.signal
          )
          verifiedSha256 = result.sha256
          reusedCache = result.reusedCache
          lastError = null
          break
        } catch (err) {
          rmSync(partPath, { force: true })
          lastError = err
          if (controller.signal.aborted) break
        }
      }
      if (lastError) throw lastError

      if (!reusedCache) {
        if (existsSync(finalPath)) {
          rmSync(finalPath, { force: true })
        }
        renameSync(partPath, finalPath)
      }
      if (process.platform === 'linux' && finalPath.toLowerCase().endsWith('.appimage')) {
        try {
          chmodSync(finalPath, 0o755)
        } catch {
          // 忽略权限设置失败
        }
      }
      verifiedFileHashes.set(finalPath, { sha256: verifiedSha256, tagName: release.tagName })
      const pendingInstallOnQuit = state.autoUpdateMode === 'auto-install' && canSelfUpdate

      setState({
        status: 'downloaded',
        downloadSource: '',
        pendingInstallOnQuit,
        release,
        stage: '下载完成',
        progress: 100,
        downloadedPath: finalPath,
        message: formatDownloadedMessage(release.tagName, finalPath, canSelfUpdate, pendingInstallOnQuit)
      })

      if (source === 'silent') {
        maybeNotifyReady(release, true)
      } else if (!canSelfUpdate) {
        shell.showItemInFolder(finalPath)
      }
    } catch (err) {
      rmSync(partPath, { force: true })
      const reasonMsg = err instanceof Error ? err.message : String(err)
      // 后台静默下载被切换为手动、取消或瞬时失败时安静回退，不弹出刺眼报错
      if (source === 'silent') {
        setState({
          status: 'available',
          downloadSource: '',
          pendingInstallOnQuit: false,
          release,
          stage: '',
          progress: null,
          downloadedPath: '',
          message: reasonMsg === 'SWITCH_TO_MANUAL' ? '' : `发现新版本 ${release.tagName}`
        })
        return
      }
      setState({
        status: 'failed',
        downloadSource: '',
        pendingInstallOnQuit: false,
        release,
        stage: '',
        progress: null,
        downloadedPath: '',
        message: `下载安装包失败：${sanitizeError(reasonMsg)}`
      })
    } finally {
      if (activeDownloadController === controller) {
        activeDownloadController = null
        activeDownloadPromise = null
      }
    }
  })()

  activeDownloadPromise = task
  await task
  return snapshot()
}

export async function downloadUpdate(): Promise<UpdateStateSnapshot> {
  if (state.status === 'installing') return snapshot()

  let preemptedRelease: UpdateReleaseInfo | null = null
  // 若正在后台静默下载，用户手动触发时立即抢占并改走手动下载源
  if (state.status === 'downloading') {
    if (state.downloadSource === 'silent' && activeDownloadController) {
      preemptedRelease = state.release
      activeDownloadController.abort(new Error('SWITCH_TO_MANUAL'))
      await activeDownloadPromise
    } else {
      return snapshot()
    }
  }

  if (state.status === 'downloaded' && state.downloadedPath && existsSync(state.downloadedPath)) {
    if (!state.build.canSelfUpdate) {
      shell.showItemInFolder(state.downloadedPath)
    }
    return snapshot()
  }

  let release =
    preemptedRelease ??
    ((state.status === 'available' || state.status === 'failed') && state.release
      ? state.release
      : null)
  if (!release) {
    const checked = await checkForUpdates(true)
    if (checked.status !== 'available' || !checked.release) {
      return checked
    }
    release = checked.release
  }

  if (!release.asset) {
    const opened = await openReleasePage()
    setState({
      status: 'available',
      release,
      stage: '',
      progress: null,
      message: opened ? '当前系统暂无直接安装包，已为你打开发布页' : '当前系统暂无直接安装包'
    })
    return snapshot()
  }

  return runDownload(release, 'manual')
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/** 生成 macOS 从已校验 DMG 静默挂载、原子换包、回滚保护与可选重启脚本 */
export function buildMacDmgSwapScript(): string {
  return `#!/bin/bash
set -euo pipefail
OLD_PID="$1"
DMG_PATH="$2"
INSTALL_APP="$3"
WORK_DIR="$4"
ICON_HASH_FILE="$5"
RELAUNCH="$6"
EXPECTED_SHA256="$7"
MOUNT_DIR="\${WORK_DIR}/mnt"
INCOMING_APP="\${INSTALL_APP}.incoming-update"
BACKUP_APP="\${INSTALL_APP}.prev-update"
SWAPPED=0
MOUNTED=0

bundle_icon_hash() {
  local bundle="$1"
  local icon_path="\${bundle}/Contents/Resources/icon.icns"
  if [ -f "$icon_path" ]; then
    /usr/bin/shasum -a 256 "$icon_path" | /usr/bin/awk '{print $1}'
  fi
}

cleanup() {
  local rc=$?
  if [ "$MOUNTED" -eq 1 ]; then
    /usr/bin/hdiutil detach "$MOUNT_DIR" -force >/dev/null 2>&1 || true
  fi
  if [ "$SWAPPED" -eq 0 ]; then
    /bin/rm -rf "$INCOMING_APP" 2>/dev/null || true
    if [ ! -d "$INSTALL_APP" ] && [ -d "$BACKUP_APP" ]; then
      /bin/mv "$BACKUP_APP" "$INSTALL_APP" 2>/dev/null || true
      if [ "$RELAUNCH" = "1" ]; then
        /usr/bin/open -a "$INSTALL_APP" 2>/dev/null || true
      fi
    fi
  fi
  /bin/rm -rf "$WORK_DIR" 2>/dev/null || true
  exit "$rc"
}
trap cleanup EXIT

for _ in $(seq 1 60); do
  if ! /bin/kill -0 "$OLD_PID" 2>/dev/null; then
    break
  fi
  /bin/sleep 0.25
done

ACTUAL_SHA256="$(/usr/bin/shasum -a 256 "$DMG_PATH" | /usr/bin/awk '{print tolower($1)}')"
if [ "$ACTUAL_SHA256" != "$EXPECTED_SHA256" ]; then
  /bin/rm -f "$DMG_PATH" 2>/dev/null || true
  exit 1
fi

/bin/mkdir -p "$MOUNT_DIR"
/usr/bin/hdiutil attach -nobrowse -readonly -noverify -noautoopen -mountpoint "$MOUNT_DIR" "$DMG_PATH" >/dev/null
MOUNTED=1

SOURCE_APP=""
if [ -d "\${MOUNT_DIR}/原页.app" ]; then
  SOURCE_APP="\${MOUNT_DIR}/原页.app"
else
  for candidate in "\${MOUNT_DIR}"/*.app; do
    if [ -d "$candidate" ]; then
      SOURCE_APP="$candidate"
      break
    fi
  done
fi

if [ -z "$SOURCE_APP" ] || [ ! -f "\${SOURCE_APP}/Contents/Info.plist" ]; then
  exit 1
fi

/bin/rm -rf "$INCOMING_APP"
/usr/bin/ditto "$SOURCE_APP" "$INCOMING_APP"
/usr/bin/xattr -dr com.apple.quarantine "$INCOMING_APP" 2>/dev/null || true

OLD_ICON_HASH="$(bundle_icon_hash "$INSTALL_APP" || true)"
NEW_ICON_HASH="$(bundle_icon_hash "$INCOMING_APP" || true)"

/bin/rm -rf "$BACKUP_APP"
if [ -d "$INSTALL_APP" ]; then
  /bin/mv "$INSTALL_APP" "$BACKUP_APP"
fi

if /bin/mv "$INCOMING_APP" "$INSTALL_APP"; then
  SWAPPED=1
  /usr/bin/touch "$INSTALL_APP" 2>/dev/null || true
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$INSTALL_APP" >/dev/null 2>&1 || true
  if [ -n "$NEW_ICON_HASH" ] && [ "$OLD_ICON_HASH" != "$NEW_ICON_HASH" ]; then
    DARWIN_CACHE_DIR="$(/usr/bin/getconf DARWIN_USER_CACHE_DIR 2>/dev/null || true)"
    if [ -n "$DARWIN_CACHE_DIR" ] && [ -d "$DARWIN_CACHE_DIR" ]; then
      /bin/rm -f "\${DARWIN_CACHE_DIR%/}/com.apple.dock.iconcache" "\${DARWIN_CACHE_DIR%/}"/com.apple.dock.iconcache-* 2>/dev/null || true
    fi
    /usr/bin/killall Dock >/dev/null 2>&1 || true
    /bin/sleep 0.5
    /usr/bin/printf '%s\\n' "$NEW_ICON_HASH" > "$ICON_HASH_FILE" 2>/dev/null || true
  fi
  if [ "$RELAUNCH" = "1" ]; then
    if /usr/bin/open -a "$INSTALL_APP"; then
      /bin/sleep 1
      /bin/rm -rf "$BACKUP_APP"
      /bin/rm -f "$DMG_PATH" 2>/dev/null || true
    else
      /bin/rm -rf "$INSTALL_APP"
      if [ -d "$BACKUP_APP" ]; then
        /bin/mv "$BACKUP_APP" "$INSTALL_APP"
        /usr/bin/open -a "$INSTALL_APP" || true
      fi
      exit 1
    fi
  else
    /bin/rm -rf "$BACKUP_APP"
    /bin/rm -f "$DMG_PATH" 2>/dev/null || true
  fi
else
  if [ -d "$BACKUP_APP" ]; then
    /bin/mv "$BACKUP_APP" "$INSTALL_APP"
  fi
  if [ "$RELAUNCH" = "1" ]; then
    /usr/bin/open -a "$INSTALL_APP" || true
  fi
  exit 1
fi
`
}

function computeFileSha256Sync(filePath: string): string {
  const hash = createHash('sha256')
  const fd = openSync(filePath, 'r')
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024)
    while (true) {
      const bytesRead = readSync(fd, buf, 0, buf.length, null)
      if (bytesRead <= 0) break
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead))
    }
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}

function normalizeWinDir(raw: string): string {
  return raw.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

/** 根据当前可执行文件目录推导 Windows NSIS 安装作用域，避免同时存在 HKCU/HKLM 记录时误切作用域 */
export function resolveWindowsInstallScope(
  execPath: string = process.execPath,
  env: NodeJS.ProcessEnv = process.env
): '/currentuser' | '/allusers' | '' {
  const trimmed = (execPath || '').trim()
  if (!trimmed) return ''
  const installDir = normalizeWinDir(win32Path.dirname(trimmed))
  if (!installDir || installDir === '.') return ''

  const localAppData = normalizeWinDir(env.LOCALAPPDATA || '')
  if (localAppData && (installDir === localAppData || installDir.startsWith(`${localAppData}\\`))) {
    return '/currentuser'
  }
  for (const key of ['ProgramFiles', 'PROGRAMFILES', 'ProgramFiles(x86)', 'PROGRAMFILES(X86)']) {
    const root = normalizeWinDir(env[key] || '')
    if (root && (installDir === root || installDir.startsWith(`${root}\\`))) {
      return '/allusers'
    }
  }
  return ''
}

/** 构造 Windows NSIS 静默覆盖安装参数（固定传入 --updated 与 /S，按需附带作用域与 --force-run） */
export function buildWindowsNsisArgs(
  relaunch: boolean,
  scope: '/currentuser' | '/allusers' | '' = ''
): string[] {
  const args = ['--updated', '/S']
  if (scope) args.push(scope)
  if (relaunch) args.push('--force-run')
  return args
}

/** 生成 Linux AppImage 原地原子替换与可选重启脚本 */
export function buildLinuxAppImageSwapScript(): string {
  return `#!/bin/bash
set -euo pipefail
OLD_PID="$1"
NEW_APPIMAGE="$2"
TARGET_APPIMAGE="$3"
WORK_DIR="$4"
RELAUNCH="$5"
EXPECTED_SHA256="$6"
INCOMING="\${TARGET_APPIMAGE}.incoming-update"

cleanup() {
  /bin/rm -f "$INCOMING" 2>/dev/null || true
  /bin/rm -rf "$WORK_DIR" 2>/dev/null || true
}
trap cleanup EXIT

for _ in $(seq 1 60); do
  if ! /bin/kill -0 "$OLD_PID" 2>/dev/null; then
    break
  fi
  /bin/sleep 0.25
done

ACTUAL_SHA256="$(/usr/bin/sha256sum "$NEW_APPIMAGE" | /usr/bin/awk '{print tolower($1)}')"
if [ "$ACTUAL_SHA256" != "$EXPECTED_SHA256" ]; then
  /bin/rm -f "$NEW_APPIMAGE" 2>/dev/null || true
  exit 1
fi

/bin/cp -f "$NEW_APPIMAGE" "$INCOMING"
/bin/chmod 0755 "$INCOMING"
/bin/mv -f "$INCOMING" "$TARGET_APPIMAGE"
/bin/rm -f "$NEW_APPIMAGE" 2>/dev/null || true

if [ "$RELAUNCH" = "1" ]; then
  /usr/bin/nohup "$TARGET_APPIMAGE" >/dev/null 2>&1 &
fi
`
}

interface PlatformInstallerLaunchSpec {
  command: string
  args: string[]
  workDir?: string
}

function preparePlatformInstallerLaunch(
  installerPath: string,
  expectedSha256: string,
  relaunch: boolean
): PlatformInstallerLaunchSpec {
  const relaunchFlag = relaunch ? '1' : '0'
  const normalizedHash = expectedSha256.trim().toLowerCase()

  if (process.platform === 'win32') {
    if (!installerPath.toLowerCase().endsWith('.exe')) {
      throw new Error('安装包格式异常，无法自动更新，请重新下载')
    }
    let scope = resolveWindowsInstallScope()
    if (!scope && process.execPath && !isWritable(win32Path.dirname(process.execPath))) {
      scope = '/allusers'
    }
    // 直接以独立进程启动 NSIS 安装程序（不再经隐藏 PowerShell 脚本转发），避免安全软件拦截、UAC 静默失败与退出竞态
    return {
      command: installerPath,
      args: buildWindowsNsisArgs(relaunch, scope)
    }
  }

  const workDir = join(tmpdir(), `bilingual-reader-update-${randomUUID()}`)
  mkdirSync(workDir, { recursive: true })

  try {
    if (process.platform === 'darwin') {
      const installAppPath = resolveMacInstallAppPath()
      if (!installAppPath || !installerPath.toLowerCase().endsWith('.dmg')) {
        throw new Error('当前 macOS 运行环境不支持自动替换安装')
      }
      const scriptPath = join(workDir, 'apply-mac-update.sh')
      writeFileSync(scriptPath, buildMacDmgSwapScript(), 'utf-8')
      chmodSync(scriptPath, 0o700)
      const iconHashFile = join(app.getPath('userData'), 'app-icon-hash.txt')
      return {
        command: '/usr/bin/nohup',
        args: [
          '/bin/bash',
          scriptPath,
          String(process.pid),
          installerPath,
          installAppPath,
          workDir,
          iconHashFile,
          relaunchFlag,
          normalizedHash
        ],
        workDir
      }
    }

    if (process.platform === 'linux') {
      const targetAppImage = (process.env.APPIMAGE || '').trim()
      if (!targetAppImage || !installerPath.toLowerCase().endsWith('.appimage')) {
        throw new Error('当前安装方式暂不支持应用内自动更新，请手动安装新版本')
      }
      const scriptPath = join(workDir, 'apply-linux-update.sh')
      writeFileSync(scriptPath, buildLinuxAppImageSwapScript(), 'utf-8')
      chmodSync(scriptPath, 0o700)
      return {
        command: '/usr/bin/nohup',
        args: [
          '/bin/bash',
          scriptPath,
          String(process.pid),
          installerPath,
          targetAppImage,
          workDir,
          relaunchFlag,
          normalizedHash
        ],
        workDir
      }
    }

    throw new Error('当前平台暂不支持自动替换安装')
  } catch (err) {
    rmSync(workDir, { recursive: true, force: true })
    throw err
  }
}

function launchPlatformInstallerSync(
  installerPath: string,
  expectedSha256: string,
  relaunch: boolean
): void {
  const spec = preparePlatformInstallerLaunch(installerPath, expectedSha256, relaunch)
  try {
    const launcher = spawn(spec.command, spec.args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    })
    launcher.once('error', (err) => {
      if (spec.workDir) rmSync(spec.workDir, { recursive: true, force: true })
      console.error('[updater] 启动安装程序失败:', err)
    })
    launcher.unref()
  } catch (err) {
    if (spec.workDir) rmSync(spec.workDir, { recursive: true, force: true })
    throw err
  }
}

function launchPlatformInstallerAsync(
  installerPath: string,
  expectedSha256: string,
  relaunch: boolean
): Promise<void> {
  const spec = preparePlatformInstallerLaunch(installerPath, expectedSha256, relaunch)
  return new Promise((resolve, reject) => {
    let launcher: ReturnType<typeof spawn>
    try {
      launcher = spawn(spec.command, spec.args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      })
    } catch (err) {
      if (spec.workDir) rmSync(spec.workDir, { recursive: true, force: true })
      reject(err)
      return
    }
    let settled = false
    launcher.once('error', (err) => {
      if (settled) return
      settled = true
      if (spec.workDir) rmSync(spec.workDir, { recursive: true, force: true })
      reject(err)
    })
    launcher.once('spawn', () => {
      if (settled) return
      settled = true
      launcher.unref()
      resolve()
    })
  })
}

/** 立即安装已下载并校验的新版本（若尚未下载则先从手动源下载） */
export async function installUpdate(): Promise<UpdateStateSnapshot> {
  if (state.status === 'installing') return snapshot()

  if (state.status !== 'downloaded' || !state.downloadedPath || !existsSync(state.downloadedPath)) {
    const dl = await downloadUpdate()
    if (dl.status !== 'downloaded' || !dl.downloadedPath || !existsSync(dl.downloadedPath)) {
      return dl
    }
  }

  const installerPath = state.downloadedPath
  const release = state.release
  const verified = verifiedFileHashes.get(installerPath)
  if (!verified || !release || verified.tagName !== release.tagName) {
    setState({
      status: 'failed',
      pendingInstallOnQuit: false,
      stage: '',
      message: '未找到安装包完整性校验记录，请重新下载更新'
    })
    return snapshot()
  }

  // 安装前复核磁盘文件 SHA-256，防止落盘后被篡改
  try {
    const actualSha256 = await computeFileSha256(installerPath)
    if (actualSha256 !== verified.sha256) {
      rmSync(installerPath, { force: true })
      verifiedFileHashes.delete(installerPath)
      setState({
        status: 'failed',
        pendingInstallOnQuit: false,
        downloadedPath: '',
        stage: '',
        message: '本地安装包完整性校验未通过，已自动清理，请重新下载'
      })
      return snapshot()
    }
  } catch (err) {
    setState({
      status: 'failed',
      pendingInstallOnQuit: false,
      stage: '',
      message: `校验本地安装包失败：${sanitizeError(err instanceof Error ? err.message : String(err))}`
    })
    return snapshot()
  }

  if (!state.build.canSelfUpdate) {
    const openError = await shell.openPath(installerPath)
    if (openError) {
      shell.showItemInFolder(installerPath)
    }
    setState({
      status: 'downloaded',
      pendingInstallOnQuit: false,
      stage: '已打开安装包',
      message: openError
        ? `已在文件管理器中定位 ${basename(installerPath)}，请手动打开安装`
        : `已为你打开 ${basename(installerPath)}，请按提示完成安装`
    })
    return snapshot()
  }

  try {
    setState({
      status: 'installing',
      pendingInstallOnQuit: false,
      stage: '正在安装并重启…',
      message: `正在安装 ${release.tagName} 并准备重启…`
    })
    await launchPlatformInstallerAsync(installerPath, verified.sha256, true)
    installerLaunched = true
    setTimeout(() => {
      app.quit()
    }, 250)
    return snapshot()
  } catch (err) {
    installerLaunched = false
    if (process.platform === 'win32') {
      const openError = await shell.openPath(installerPath)
      if (!openError) {
        setState({
          status: 'downloaded',
          pendingInstallOnQuit: false,
          stage: '已打开安装包',
          message: `静默启动安装程序受阻，已为你打开 ${basename(installerPath)}，请按提示完成安装`
        })
        return snapshot()
      }
    }
    setState({
      status: 'failed',
      pendingInstallOnQuit: false,
      stage: '',
      message: `启动更新安装失败：${sanitizeError(err instanceof Error ? err.message : String(err))}`
    })
    return snapshot()
  }
}

export async function openReleasePage(): Promise<boolean> {
  if (state.build.channel === 'website') {
    const url = state.build.websiteUrl || state.release?.htmlUrl || ''
    if (!url || !isSafeWebsitePageUrl(url, state.build.websiteUrl, currentManualMirrorUrls)) {
      return false
    }
    await shell.openExternal(url)
    return true
  }

  const url =
    state.release?.htmlUrl ||
    (state.build.githubRepo ? `https://github.com/${state.build.githubRepo}/releases` : '')
  if (!url || !isSafeGitHubUrl(url)) return false
  await shell.openExternal(url)
  return true
}
