// 冒烟测试：校验商业化积分/套餐/订单/资料辅助函数、useCommercialRecharge 状态机与 UI 接线不变量
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { effectScope } from 'vue'
import {
  AVATAR_PRESET_IDS,
  isAvatarDataUrl,
  normalizeNickname,
  resolveAvatarInitial,
  resolveAvatarPreset,
  resolveDisplayName,
  type CarbonOrder,
  type CreditPackage
} from '../../src/shared/commercial'
import {
  COMMERCIAL_LEDGER_LABELS,
  COMMERCIAL_LEGAL_LINKS,
  formatBonusExpiry,
  formatCredits,
  formatOrderCheckedAt,
  formatSignedCredits,
  isLowCreditsBalance,
  isSafeQrDataUrl,
  isTerminalOrderStatus,
  LOW_CREDITS_THRESHOLD
} from '../../src/renderer/src/core/commercial'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

// 1. 积分格式化
assert(formatCredits(0) === '0', 'formatCredits handles zero')
assert(formatCredits(-0) === '0', 'formatCredits normalizes negative zero')
assert(formatCredits(328.54) === '328.5', 'formatCredits rounds to 1 decimal place')
assert(formatCredits(6500) === '6,500', 'formatCredits adds grouping separators')
assert(formatCredits(Number.NaN) === '0', 'formatCredits falls back to 0 on NaN')

assert(formatSignedCredits(300) === '+300', 'formatSignedCredits prefixes positive amounts with +')
assert(formatSignedCredits(-12.5) === '-12.5', 'formatSignedCredits preserves minus sign')
assert(formatSignedCredits(0) === '0', 'formatSignedCredits leaves zero unsigned')

// 2. 低余额判断
assert(LOW_CREDITS_THRESHOLD === 20, 'LOW_CREDITS_THRESHOLD stays 20')
assert(isLowCreditsBalance('hosted', true, 19.9) === true, 'hosted logged-in < 20 is low balance')
assert(isLowCreditsBalance('hosted', true, 20) === false, 'hosted logged-in === 20 is not low balance')
assert(isLowCreditsBalance('byok', true, 0) === false, 'byok mode never triggers low balance warning')
assert(isLowCreditsBalance('hosted', false, 0) === false, 'logged-out state does not trigger low balance')

// 3. 二维码白名单与订单状态判断
assert(
  isSafeQrDataUrl('data:image/png;base64,iVBORw0KGgo=') === true,
  'isSafeQrDataUrl accepts png base64 data URI'
)
assert(
  isSafeQrDataUrl('data:image/svg+xml;base64,PHN2Zz4=') === true,
  'isSafeQrDataUrl accepts svg+xml base64 data URI'
)
assert(
  isSafeQrDataUrl('data:image/svg+xml,<svg onload=alert(1)>') === false,
  'isSafeQrDataUrl rejects non-base64 svg data URI'
)
assert(
  isSafeQrDataUrl('https://evil.example/qr.png') === false,
  'isSafeQrDataUrl rejects external URL'
)

assert(isTerminalOrderStatus('EXPIRED') === true, 'isTerminalOrderStatus detects EXPIRED')
assert(isTerminalOrderStatus('closed') === true, 'isTerminalOrderStatus detects closed')
assert(isTerminalOrderStatus('PENDING') === false, 'isTerminalOrderStatus rejects PENDING')
assert(formatOrderCheckedAt('') === '', 'formatOrderCheckedAt handles empty value')
assert(formatOrderCheckedAt('not-a-date') === 'not-a-date', 'formatOrderCheckedAt falls back to raw string')
assert(formatOrderCheckedAt('2026-12-27T12:00:00.000Z').length > 0, 'formatOrderCheckedAt formats ISO date')
assert(
  formatOrderCheckedAt('2026-12-27 20:00:00') === formatOrderCheckedAt('2026-12-27T20:00:00+08:00'),
  'formatOrderCheckedAt normalizes OPCPay Beijing timestamp'
)

// 4. 体验积分到期文案
const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0)
assert(formatBonusExpiry(0, nowMs / 1000 + 3600, nowMs) === null, 'formatBonusExpiry returns null when bonus is 0')
assert(formatBonusExpiry(300, null, nowMs) === null, 'formatBonusExpiry returns null when expiresAt is null')

const twoDaysNotice = formatBonusExpiry(300, Math.floor((nowMs + 50 * 3_600_000) / 1000), nowMs)
assert(
  twoDaysNotice !== null && twoDaysNotice.text === '体验积分剩余 2 天 2 小时到期' && twoDaysNotice.soon === false,
  'formatBonusExpiry formats multi-day remaining window'
)

const soonNotice = formatBonusExpiry(300, Math.floor((nowMs + 5 * 3_600_000) / 1000), nowMs)
assert(
  soonNotice !== null && soonNotice.text === '体验积分剩余 5 小时到期' && soonNotice.soon === true,
  'formatBonusExpiry marks < 24h expiry as soon'
)

const subHourNotice = formatBonusExpiry(300, Math.floor((nowMs + 20 * 60_000) / 1000), nowMs)
assert(
  subHourNotice !== null && subHourNotice.text === '体验积分将在 1 小时内到期' && subHourNotice.soon === true,
  'formatBonusExpiry formats < 1h window'
)

const expiredNotice = formatBonusExpiry(300, Math.floor((nowMs - 1000) / 1000), nowMs)
assert(
  expiredNotice !== null && expiredNotice.text === '体验积分已到期' && expiredNotice.soon === true,
  'formatBonusExpiry handles expired bonus'
)

// 5. 常量与一体化弹出卡片接线校验
assert(COMMERCIAL_LEGAL_LINKS.terms.startsWith('https://'), 'legal links use https')
assert(Boolean(COMMERCIAL_LEDGER_LABELS.purchase), 'ledger labels cover purchase')

const repoRoot = process.cwd()
const dockSource = readFileSync(
  join(repoRoot, 'src/renderer/src/components/commercial/SidebarAccountDock.vue'),
  'utf-8'
)
const cardSource = readFileSync(
  join(repoRoot, 'src/renderer/src/components/commercial/AccountCreditsCard.vue'),
  'utf-8'
)
const modalSource = readFileSync(
  join(repoRoot, 'src/renderer/src/components/commercial/RechargeModal.vue'),
  'utf-8'
)
const settingsAccountSource = readFileSync(
  join(repoRoot, 'src/renderer/src/components/settings/SettingsAccountPage.vue'),
  'utf-8'
)

assert(
  dockSource.includes('AccountCreditsCard') && !dockSource.includes('ui.rechargeOpen = true'),
  'SidebarAccountDock opens unified AccountCreditsCard instead of splitting recharge modal'
)
assert(
  cardSource.includes('RechargePackagesPanel') && cardSource.includes('AccountAvatar'),
  'AccountCreditsCard combines account identity, credits balance, and inline RechargePackagesPanel'
)
assert(
  modalSource.includes('RechargePackagesPanel') && modalSource.includes('CommercialLoginForm'),
  'RechargeModal reuses redesigned RechargePackagesPanel and CommercialLoginForm'
)
assert(
  settingsAccountSource.includes('RechargePackagesPanel') && !settingsAccountSource.includes('RechargeModal'),
  'SettingsAccountPage embeds inline RechargePackagesPanel directly'
)

// 6. 头像与昵称共享辅助函数 + 解耦后的 AccountAuthModal 复用 CommercialLoginForm
assert(AVATAR_PRESET_IDS.length >= 6, 'AVATAR_PRESET_IDS defines >= 6 presets')
assert(normalizeNickname('  小明\n读者  ') === '小明 读者', 'normalizeNickname trims and replaces control chars')
assert(normalizeNickname('a'.repeat(40)).length === 24, 'normalizeNickname caps length at MAX_NICKNAME_LENGTH')
assert(resolveDisplayName('', 'alice@example.com') === 'alice', 'resolveDisplayName falls back to email prefix')
assert(resolveDisplayName('林深', 'alice@example.com') === '林深', 'resolveDisplayName prefers nickname')
assert(resolveAvatarInitial('alice') === 'A', 'resolveAvatarInitial uppercases Latin initial')
assert(resolveAvatarInitial('林深') === '林', 'resolveAvatarInitial keeps Chinese initial')
assert(resolveAvatarPreset('preset:sage') === 'sage', 'resolveAvatarPreset parses valid preset id')
assert(resolveAvatarPreset('preset:invalid') === 'amber', 'resolveAvatarPreset falls back to amber')
assert(isAvatarDataUrl('data:image/webp;base64,UklGRg==') === true, 'isAvatarDataUrl accepts webp data URL')
assert(isAvatarDataUrl('https://evil.example/a.png') === false, 'isAvatarDataUrl rejects remote URL')

const authModalSource = readFileSync(
  join(repoRoot, 'src/renderer/src/components/commercial/AccountAuthModal.vue'),
  'utf-8'
)
assert(
  authModalSource.includes('CommercialLoginForm') &&
    authModalSource.includes('AccountByokForm') &&
    authModalSource.includes('AccountProfileForm'),
  'AccountAuthModal reuses CommercialLoginForm and delegates BYOK/Profile to focused forms'
)

// 7. useCommercialRecharge 状态机实测（套餐加载、幂等下单、到账回调、终态重置与二维码白名单）
const mockPackages: CreditPackage[] = [
  { skuId: 'sku_starter', name: '入门包', credits: 2000, priceFen: 990 },
  { skuId: 'sku_pro', name: '畅享包', credits: 6500, priceFen: 2990 }
]
let createdOrders: Array<{ skuId: string; idempotencyKey: string }> = []
let nextCreateOrderResult: CarbonOrder = {
  idempotencyKey: '',
  status: 'PENDING',
  qrCode: 'data:image/png;base64,iVBORw0KGgo=',
  externalPaymentUrl: 'https://pay.example.com/checkout'
}
let nextCreateOrderError: Error | null = null
let nextPollResult: CarbonOrder = { ...nextCreateOrderResult, status: 'PAID' }

const localStorageMem = new Map<string, string>()
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: {
    documentElement: {
      dataset: {} as Record<string, string>,
      classList: { add: () => undefined, remove: () => undefined },
      style: { setProperty: () => undefined, removeProperty: () => undefined }
    }
  }
})
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    localStorage: {
      getItem: (key: string) => localStorageMem.get(key) ?? null,
      setItem: (key: string, val: string) => { localStorageMem.set(key, val) },
      removeItem: (key: string) => { localStorageMem.delete(key) }
    },
    electronAPI: {
      setWindowTheme: async () => undefined,
      commercialPackages: async () => mockPackages,
      commercialCreateOrder: async (input: { skuId: string; idempotencyKey: string }) => {
        createdOrders.push(input)
        if (nextCreateOrderError) {
          const err = nextCreateOrderError
          nextCreateOrderError = null
          throw err
        }
        return { ...nextCreateOrderResult, skuId: input.skuId, idempotencyKey: input.idempotencyKey }
      },
      commercialPollOrder: async (idempotencyKey: string) => ({
        ...nextPollResult,
        idempotencyKey
      })
    }
  }
})

const { useCommercialRecharge } = await import('../../src/renderer/src/composables/useCommercialRecharge.ts')
let loggedInFlag = true
let paidCallbacks = 0
const scope = effectScope()
const recharge = scope.run(() =>
  useCommercialRecharge({
    isLoggedIn: () => loggedInFlag,
    onPaid: () => { paidCallbacks++ }
  })
)!

await recharge.loadPackages()
assert(recharge.packages.value.length === 2, 'useCommercialRecharge loads credit packages')

await recharge.purchase('sku_pro')
assert(recharge.isOrderActive.value === true, 'pending order activates order stage')
assert(recharge.qrImage.value === 'data:image/png;base64,iVBORw0KGgo=', 'qrImage allows safe data URI')
assert(recharge.externalPaymentUrl.value === 'https://pay.example.com/checkout', 'externalPaymentUrl allows https URL')
const firstKey = createdOrders[0].idempotencyKey
nextCreateOrderResult = { idempotencyKey: '', status: 'PENDING', qrCode: 'https://evil.example/qr.png' }
await recharge.purchase('sku_pro')
assert(createdOrders[1].idempotencyKey === firstKey, 'retrying same SKU reuses idempotencyKey')
assert(
  recharge.order.value?.qrCode === 'https://evil.example/qr.png' && recharge.qrImage.value === undefined,
  'unsafe QR URL never leaks to qrImage'
)

// 立即核验到账触发 onPaid 并停止轮询
await recharge.checkNow()
assert(recharge.isPaid.value === true && paidCallbacks === 1, 'PAID poll transitions state and fires onPaid')

// 切换套餐生成新幂等键，遇到 EXPIRED 自动清空订单态
recharge.resetOrder()
nextCreateOrderResult = { idempotencyKey: '', status: 'EXPIRED' }
await recharge.purchase('sku_starter')
assert(createdOrders[2].idempotencyKey !== firstKey, 'new order attempt generates fresh idempotencyKey')
assert(recharge.order.value === null && recharge.attempt.value === null, 'EXPIRED order resets attempt state')

// 结构化错误码 ORDER_RETRYABLE 即使文案改名也保留原幂等键，非可重试错误无论文案如何都清空
nextCreateOrderError = new Error("Error invoking remote method 'commercial:createOrder': Error: [INSITU_CODE:ORDER_RETRYABLE] 系统核验中，请稍后重试")
await recharge.purchase('sku_pro')
const retryableKey = recharge.attempt.value?.idempotencyKey
assert(
  Boolean(retryableKey) && recharge.message.value === '系统核验中，请稍后重试',
  'ORDER_RETRYABLE preserves idempotencyKey regardless of message wording and strips internal tag'
)
nextCreateOrderResult = { idempotencyKey: '', status: 'PENDING', qrCode: 'data:image/png;base64,iVBORw0KGgo=' }
await recharge.purchase('sku_pro')
assert(
  createdOrders[createdOrders.length - 1].idempotencyKey === retryableKey,
  'subsequent retry reuses preserved idempotencyKey after ORDER_RETRYABLE'
)
nextCreateOrderError = new Error("Error invoking remote method 'commercial:createOrder': Error: 付款链接超时失效，请重新下单")
await recharge.purchase('sku_pro')
assert(
  recharge.attempt.value === null && recharge.order.value === null,
  'non-retryable error clears attempt even if message text mentions 超时'
)

loggedInFlag = false
await recharge.loadPackages()
assert(recharge.packages.value.length === 0, 'logged-out loadPackages clears cached packages')
scope.stop()

console.log('\nALL COMMERCIAL UI SMOKE TESTS PASSED')
