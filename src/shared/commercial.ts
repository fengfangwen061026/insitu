import type { ExportFormat } from './export'

export type AiProviderMode = 'hosted' | 'byok'
export type HostedLlmFeature = 'profile' | 'translate' | 'lookup' | 'ask' | 'tutor' | 'tutor_thinking' | 'chat'
export const COMMERCIAL_POLL_INTERVAL_MS = 15_000
export const CREDITS_MICRO = 1_000
export const MAX_NICKNAME_LENGTH = 24
export const MAX_AVATAR_DATA_URL_BYTES = 180_000
export const AVATAR_PRESET_IDS = ['amber', 'sage', 'rose', 'plum', 'slate', 'indigo'] as const
export type AvatarPresetId = (typeof AVATAR_PRESET_IDS)[number]

const AVATAR_PRESET_RE = /^preset:(?:indigo|sage|amber|plum|rose|slate)$/
const AVATAR_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/

export function normalizeNickname(value: unknown): string {
  if (typeof value !== 'string') return ''
  return Array.from(value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim())
    .slice(0, MAX_NICKNAME_LENGTH)
    .join('')
}

export function isValidAvatarValue(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (value === '' ||
      AVATAR_PRESET_RE.test(value) ||
      (value.length <= MAX_AVATAR_DATA_URL_BYTES && AVATAR_DATA_URL_RE.test(value)))
  )
}

export function isAvatarDataUrl(value: string | undefined): value is string {
  return Boolean(value && value.length <= MAX_AVATAR_DATA_URL_BYTES && AVATAR_DATA_URL_RE.test(value))
}

export function resolveAvatarPreset(value: string | undefined): AvatarPresetId {
  if (value && AVATAR_PRESET_RE.test(value)) {
    return value.slice('preset:'.length) as AvatarPresetId
  }
  return 'amber'
}

export function resolveDisplayName(nickname?: string, email?: string, fallback = '原页读者'): string {
  const cleanNick = normalizeNickname(nickname)
  if (cleanNick) return cleanNick
  const cleanEmail = (email ?? '').trim()
  if (cleanEmail) {
    const local = cleanEmail.split('@')[0]?.trim()
    if (local) return local
    return cleanEmail
  }
  return fallback
}

export function resolveAvatarInitial(displayName: string): string {
  const chars = Array.from(displayName.trim())
  return chars[0] ? chars[0].toUpperCase() : '原'
}

export interface UserProfileInput {
  nickname?: string
  avatar?: string
}

export interface CommercialConfigInput {
  apiBaseUrl?: string
  aiMode?: AiProviderMode
}

export interface CommercialAccountState {
  loggedIn: boolean
  email: string
  nickname: string
  avatar: string
  availableCredits: number
  bonusCredits: number
  /** Unix 时间戳（秒） */
  bonusExpiresAt: number | null
  paidCredits: number
  reservedCredits: number
  exportUnlocked: boolean
  /** 用户自定义的云端服务地址；为空表示使用内置默认服务或已由系统配置锁定 */
  apiBaseUrl: string
  apiBaseUrlLocked: boolean
  deviceId: string
  aiMode: AiProviderMode
}

export interface CreditPackage {
  skuId: string
  name: string
  credits: number
  priceFen: number
}

export interface CarbonOrder {
  idempotencyKey: string
  status: string
  providerStatus?: string
  checkedAt?: string | null
  expireTime?: string | null
  paymentOpened?: boolean
  externalPaymentUrl?: string
  qrCode?: string
}

export interface CreditLedgerItem {
  id: string
  kind: string
  amountMicro: number
  createdAt: number
}

export type ExportAuthorizeResult =
  | { ok: true; capabilityToken: string; jti: string; exp: number; docHash: string }
  | { ok: false; code: 'EXPORT_REQUIRES_PAID' | 'LOGIN_REQUIRED' }

export interface ExportCompleteInput {
  jti: string
  docHash: string
  format: ExportFormat
}
