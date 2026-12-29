export const LOW_CREDITS_THRESHOLD = 20

const TERMINAL_ORDER_STATUSES = new Set([
  'CLOSED',
  'REFUNDED',
  'FAILED',
  'EXPIRED',
  'CANCELED'
])

export const COMMERCIAL_LEGAL_LINKS = {
  terms: 'https://legal.sudaffw.online/terms.html',
  privacy: 'https://legal.sudaffw.online/privacy.html',
  refund: 'https://legal.sudaffw.online/refund.html',
  supportEmail: 'hi@fengfuwan.com',
  supportWechat: 'fengfuwan26'
} as const

export const COMMERCIAL_LEDGER_LABELS: Record<string, string> = {
  purchase: '支付宝充值',
  entitlement_sync: '支付宝充值到账',
  llm_usage: 'AI 服务消耗',
  signup_bonus: '注册赠送',
  bonus_expired: '体验积分过期',
  reserve: '任务预扣',
  settle_release: '多余预扣返还',
  refund: '退款',
  admin_adjust: '积分调整'
}

const creditFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const signedCreditFormatter = new Intl.NumberFormat('zh-CN', {
  maximumFractionDigits: 1,
  signDisplay: 'exceptZero'
})

const SAFE_QR_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/

export function formatCredits(value: number): string {
  const safe = Number.isFinite(value) ? value : 0
  return creditFormatter.format(Object.is(safe, -0) ? 0 : safe)
}

export function formatSignedCredits(value: number): string {
  const safe = Number.isFinite(value) ? value : 0
  return signedCreditFormatter.format(Object.is(safe, -0) ? 0 : safe)
}

export function isLowCreditsBalance(
  aiMode: 'hosted' | 'byok',
  loggedIn: boolean,
  availableCredits: number
): boolean {
  return aiMode === 'hosted' && loggedIn && availableCredits < LOW_CREDITS_THRESHOLD
}

export function isSafeQrDataUrl(raw?: string | null): raw is string {
  return typeof raw === 'string' && SAFE_QR_DATA_URL_RE.test(raw)
}

export function isTerminalOrderStatus(status?: string | null): boolean {
  return typeof status === 'string' && TERMINAL_ORDER_STATUSES.has(status.toUpperCase())
}

export function formatOrderCheckedAt(raw?: string | null): string {
  if (!raw) return ''
  const normalized = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(raw)
    ? `${raw.replace(' ', 'T')}+08:00`
    : raw
  const parsed = Date.parse(normalized)
  return Number.isNaN(parsed) ? raw : new Date(parsed).toLocaleString('zh-CN')
}

export interface BonusExpiryNotice {
  text: string
  soon: boolean
}

export function formatBonusExpiry(
  bonusCredits: number,
  bonusExpiresAt: number | null | undefined,
  nowMs = Date.now()
): BonusExpiryNotice | null {
  if (bonusCredits <= 0 || bonusExpiresAt == null) return null
  const remaining = bonusExpiresAt * 1000 - nowMs
  const hours = Math.floor(remaining / 3_600_000)
  const days = Math.floor(hours / 24)
  const remHours = hours % 24
  const text =
    remaining <= 0
      ? '体验积分已到期'
      : hours === 0
        ? '体验积分将在 1 小时内到期'
        : `体验积分剩余 ${days ? `${days} 天` : ''}${remHours ? `${days ? ' ' : ''}${remHours} 小时` : ''}到期`
  return { text, soon: remaining < 86_400_000 }
}
