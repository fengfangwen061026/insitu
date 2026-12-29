import { app, safeStorage } from 'electron'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import { isValidAvatarValue, normalizeNickname, type AiProviderMode, type CommercialConfigInput, type UserProfileInput } from '@shared/commercial'
import { getSettings } from '../../storage/settings'
import { shouldUseSystemKeychain } from '../keychainPolicy'

interface StoredCommercial {
  deviceId: string
  apiBaseUrl: string
  aiMode?: AiProviderMode
  sessionOrigin?: string
  encryptedRefreshToken?: string
  fallbackRefreshToken?: string
  localProfile?: { nickname: string; avatar: string }
}

const DEFAULT_API_URL = 'https://api.sudaffw.online'
let cached: StoredCommercial | undefined

function normalizeUrl(value: string): string {
  let url: URL
  try { url = new URL(value.trim()) } catch { throw new Error('云端服务地址无效') }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('请输入有效的 HTTPS 服务地址')
  }
  return url.origin
}

function canEncrypt(): boolean {
  try {
    return shouldUseSystemKeychain() && safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend?.() !== 'basic_text')
  } catch { return false }
}

function save(value: StoredCommercial): void {
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `.commercial-${randomUUID()}.tmp`)
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' })
    renameSync(tmp, join(dir, 'commercial.json'))
    cached = value
  } finally {
    try { unlinkSync(tmp) } catch { /* 已重命名或未创建 */ }
  }
}

function read(): StoredCommercial {
  if (cached) return cached
  try {
    const value = JSON.parse(readFileSync(join(app.getPath('userData'), 'commercial.json'), 'utf8')) as StoredCommercial
    if (typeof value.deviceId === 'string' && value.deviceId) {
      cached = { ...value, apiBaseUrl: normalizeUrl(value.apiBaseUrl) }
      return cached
    }
  } catch { /* 首次启动或配置损坏 */ }
  const value = { deviceId: randomUUID(), apiBaseUrl: DEFAULT_API_URL }
  save(value)
  return value
}

export function getAiMode(): AiProviderMode {
  let aiMode = read().aiMode
  if (aiMode !== 'hosted' && aiMode !== 'byok') {
    const settings = getSettings()
    let local = false
    try { local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(settings.baseUrl).hostname) } catch { /* 未设置 */ }
    aiMode = settings.keySet || settings.keyNeedsReentry || (local && settings.model) ? 'byok' : 'hosted'
  }
  return aiMode
}

export function getConfig(): { deviceId: string; apiBaseUrl: string; aiMode: AiProviderMode; apiBaseUrlLocked: boolean } {
  const value = read()
  const env = process.env.INSITU_CLOUD_URL?.trim()
  return { deviceId: value.deviceId, apiBaseUrl: env ? normalizeUrl(env) : value.apiBaseUrl, aiMode: getAiMode(), apiBaseUrlLocked: Boolean(env) }
}

export function setConfig(input: CommercialConfigInput): void {
  const value = read()
  save({ ...value, ...(input.aiMode ? { aiMode: input.aiMode } : {}),
    ...(input.apiBaseUrl !== undefined ? { apiBaseUrl: normalizeUrl(input.apiBaseUrl) } : {}) })
}

export function getLocalProfile(): { nickname: string; avatar: string } {
  const profile = read().localProfile
  return {
    nickname: normalizeNickname(profile?.nickname),
    avatar: isValidAvatarValue(profile?.avatar) ? profile.avatar : ''
  }
}

export function setLocalProfile(patch: UserProfileInput): { nickname: string; avatar: string } {
  const value = read()
  const current = getLocalProfile()
  const next = {
    nickname: patch.nickname !== undefined ? normalizeNickname(patch.nickname) : current.nickname,
    avatar: patch.avatar !== undefined && isValidAvatarValue(patch.avatar) ? patch.avatar : current.avatar
  }
  save({ ...value, localProfile: next })
  return next
}

// 设备编号与密文同存，回落封装不提供系统钥匙串级别的保护。
function fallbackKey(deviceId: string): Buffer {
  return Buffer.from(hkdfSync('sha256', deviceId, 'insitu-commercial-refresh-v1', 'aes-256-gcm', 32))
}

export function getRefreshToken(origin: string): string | undefined {
  const value = read()
  if (value.sessionOrigin !== origin) return
  const systemStorage = canEncrypt()
  if (value.encryptedRefreshToken && systemStorage) {
    try { return safeStorage.decryptString(Buffer.from(value.encryptedRefreshToken, 'base64')) } catch { return undefined }
  }
  const token = decryptFallback(value)
  if (token && systemStorage) {
    try {
      const next = { ...value, encryptedRefreshToken: safeStorage.encryptString(token).toString('base64') }
      delete next.fallbackRefreshToken
      save(next)
    } catch { /* 迁移失败时保留原有会话 */ }
  }
  return token
}

export function setRefreshToken(origin: string, token: string): void {
  const next = { ...read(), sessionOrigin: origin }
  delete next.encryptedRefreshToken
  delete next.fallbackRefreshToken
  if (canEncrypt()) {
    try { next.encryptedRefreshToken = safeStorage.encryptString(token).toString('base64') } catch { /* 使用本地回落封装 */ }
  }
  if (!next.encryptedRefreshToken) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', fallbackKey(next.deviceId), iv)
    const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
    next.fallbackRefreshToken = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
  }
  save(next)
}

function decryptFallback(value: StoredCommercial): string | undefined {
  if (!value.fallbackRefreshToken) return undefined
  try {
    const packed = Buffer.from(value.fallbackRefreshToken, 'base64')
    const decipher = createDecipheriv('aes-256-gcm', fallbackKey(value.deviceId), packed.subarray(0, 12))
    decipher.setAuthTag(packed.subarray(12, 28))
    return Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString('utf8')
  } catch { return undefined }
}

export function clearRefreshToken(): void {
  const next = { ...read() }
  delete next.sessionOrigin
  delete next.encryptedRefreshToken
  delete next.fallbackRefreshToken
  save(next)
}
