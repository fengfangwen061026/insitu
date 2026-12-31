import { app, BrowserWindow, net, shell } from 'electron'
import { createPublicKey, randomUUID } from 'node:crypto'
import type { AppErrorCode } from '@shared/appErrors'
import { configureExportCapabilityVerifier } from '../exporter/capability'
import { COMMERCIAL_POLL_INTERVAL_MS, CREDITS_MICRO, isValidAvatarValue, normalizeNickname, type CarbonOrder, type CommercialAccountState, type CommercialConfigInput, type CreditLedgerItem, type CreditPackage, type ExportAuthorizeResult, type ExportCompleteInput, type HostedLlmFeature, type UserProfileInput } from '@shared/commercial'
import type { ExportFormat } from '@shared/export'
import * as store from './authStore'

type RecordData = Record<string, unknown>
const record = (value: unknown): RecordData => value && typeof value === 'object' ? value as RecordData : {}
const text = (value: unknown): string => typeof value === 'string' ? value : ''
const number = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined
const list = (value: unknown): RecordData[] => Array.isArray(value) ? value.map(record) : []
type Wallet = Pick<CommercialAccountState, 'email' | 'nickname' | 'avatar' | 'availableCredits' | 'bonusCredits' | 'bonusExpiresAt' | 'paidCredits' | 'reservedCredits' | 'exportUnlocked'>
const emptyWallet: Wallet = { email: '', nickname: '', avatar: '', availableCredits: 0, bonusCredits: 0, bonusExpiresAt: null, paidCredits: 0, reservedCredits: 0, exportUnlocked: false }
let wallet = emptyWallet
let access = ''
let accountId = ''
let origin = ''
let epoch = 0
let walletVersion = 0
let refreshing: Promise<void> | undefined
let statusRequest: Promise<void> | undefined
const polls = new Map<string, { at: number; result: Promise<CarbonOrder> }>()
const tickets = new Map<string, { token: string; expiry: number; docHash: string; format: ExportFormat; sub: string; deviceId: string }>()
const publicKeyFromEnv = (process.env.EXPORT_CAPABILITY_PUBLIC_KEY || '').replace(/\\n/g, '\n')
let publicKeyOrigin = ''
let publicKeyFetch: Promise<void> | undefined
if (publicKeyFromEnv) configureExportCapabilityVerifier({ publicKey: publicKeyFromEnv })

export class CommercialError extends Error {
  readonly appCode?: AppErrorCode

  constructor(readonly status: number, readonly code: string) {
    super(({
      CODE_INVALID: '验证码错误或已过期',
      CODE_RATE_LIMITED: '发送过于频繁，请稍后重试',
      INVALID_EMAIL: '请输入有效的邮箱地址',
      DISPOSABLE_EMAIL_NOT_ALLOWED: '暂不支持使用临时邮箱，请更换常用邮箱',
      EMAIL_DELIVERY_FAILED: '验证码邮件发送失败，请稍后重试',
      QUERY_THROTTLED: '查询过于频繁，请稍后再试',
      CAPABILITY_EXPIRED: '导出授权已过期，请重新导出',
      CAPABILITY_INVALID: '导出授权校验失败，请重试',
      CAPABILITY_BINDING_MISMATCH: '导出授权校验失败，请重试',
      PRODUCT_NOT_ENABLED: '充值服务暂未开放，请稍后重试',
      PURCHASE_UNAVAILABLE: '充值服务暂未开放，请稍后重试',
      UNKNOWN_SKU: '所选积分套餐已更新，请刷新后重试',
      ORDER_NOT_FOUND: '未找到该充值订单',
      IDEMPOTENCY_CONFLICT: '订单状态冲突，请重新选择套餐下单',
      TRANSACTION_QUERY_UNAVAILABLE: '订单状态查询暂不可用，请稍后重试',
      ENTITLEMENT_QUERY_UNAVAILABLE: '积分同步暂不可用，请稍后重试',
      PURCHASE_ENTRY_EXPIRED: '付款链接已过期，请重新选择套餐下单',
      OPCPAY_PURCHASE_FAILED: '付款链接创建失败，请稍后重试',
      OPCPAY_PURCHASE_UNKNOWN: '订单状态确认中，请勿重复下单，稍后重试即可',
      OPCPAY_PURCHASE_RETRYABLE: '连接支付服务超时，请点击重试恢复当前订单',
      PAYLOAD_TOO_LARGE: '请求内容过长，请缩短后重试',
      INVALID_JSON: '请求格式异常，请重试',
      UPSTREAM_FAILED: '云端服务暂时繁忙，请稍后重试',
      INTERNAL_ERROR: '服务暂时不可用，请稍后重试',
      INVALID_NICKNAME: '昵称格式无效',
      INVALID_AVATAR: '头像格式或大小无效',
      INVALID_PROFILE: '请提供要更新的资料项'
    } as Record<string, string>)[code] ??
      (status === 401 ? '请前往「账号与积分」登录或重新登录' : '服务暂时不可用，请稍后重试'))
    if (code === 'OPCPAY_PURCHASE_UNKNOWN' || code === 'OPCPAY_PURCHASE_RETRYABLE') {
      this.appCode = 'ORDER_RETRYABLE'
    } else if (status === 401) {
      this.appCode = 'AUTH_REQUIRED'
    }
  }
}

function reset(): void {
  epoch++
  wallet = emptyWallet
  walletVersion++
  access = ''
  accountId = ''
  refreshing = undefined
  statusRequest = undefined
  polls.clear()
  tickets.clear()
}
function ensureExportVerifier(base: string): Promise<void> {
  if (publicKeyFromEnv || process.env.EXPORT_CAPABILITY_SECRET || publicKeyOrigin === base) return Promise.resolve()
  if (publicKeyFetch) return publicKeyFetch
  const work = (async () => {
    try {
      const response = await send(base, '/api/export/public-key', {}, '', AbortSignal.timeout(10_000))
      const data = await json(response)
      if (base !== origin) return
      if (data.alg === 'ES256' && typeof data.publicKeyPem === 'string') {
        createPublicKey(data.publicKeyPem)
        configureExportCapabilityVerifier({ publicKey: data.publicKeyPem })
        publicKeyOrigin = base
      } else {
        publicKeyOrigin = ''
        if (!publicKeyFromEnv && !process.env.EXPORT_CAPABILITY_SECRET) configureExportCapabilityVerifier({})
      }
    } catch { /* authorization will report the useful request error */ }
  })()
  publicKeyFetch = work
  void work.finally(() => { if (publicKeyFetch === work) publicKeyFetch = undefined })
  return work
}
function config() {
  const next = store.getConfig()
  if (origin !== next.apiBaseUrl) {
    reset()
    origin = next.apiBaseUrl
    publicKeyOrigin = ''
    publicKeyFetch = undefined
    if (!publicKeyFromEnv && !process.env.EXPORT_CAPABILITY_SECRET) configureExportCapabilityVerifier({})
  }
  return next
}
export function currentState(): CommercialAccountState {
  const settings = config()
  const loggedIn = Boolean(access || store.getRefreshToken(origin))
  const profile = loggedIn
    ? { nickname: wallet.nickname, avatar: wallet.avatar }
    : store.getLocalProfile()
  return {
    ...wallet,
    ...profile,
    loggedIn,
    deviceId: settings.deviceId,
    aiMode: settings.aiMode,
    apiBaseUrl: settings.customApiBaseUrl,
    apiBaseUrlLocked: settings.apiBaseUrlLocked
  }
}
function broadcast(): void {
  const state = currentState()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('commercial:balanceChanged', state)
  }
}
function updateWallet(data: RecordData): void {
  if (text(data.user_id)) accountId = text(data.user_id)
  const balance = record(data.balance)
  const bonus = number(balance.bonus_micro) ?? 0
  const paid = number(balance.paid_micro) ?? 0
  const reserved = number(balance.reserved_micro) ?? 0
  wallet = {
    email: text(data.email) || wallet.email,
    nickname: typeof data.nickname === 'string' ? normalizeNickname(data.nickname) : wallet.nickname,
    avatar: isValidAvatarValue(data.avatar) ? data.avatar : wallet.avatar,
    bonusCredits: bonus / CREDITS_MICRO,
    bonusExpiresAt: number(balance.bonus_expires_at) ?? null,
    paidCredits: paid / CREDITS_MICRO,
    reservedCredits: reserved / CREDITS_MICRO,
    availableCredits: number(balance.points) ?? Math.max(0, bonus + paid - reserved) / CREDITS_MICRO,
    exportUnlocked: data.export_unlocked === true
  }
  walletVersion++
  broadcast()
}

const post = (body: RecordData): RequestInit => ({ method: 'POST', body: JSON.stringify(body) })
async function send(base: string, path: string, init: RequestInit = {}, token = '', signal?: AbortSignal): Promise<Response> {
  const headers = new Headers(init.headers)
  if (init.body) headers.set('Content-Type', 'application/json')
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const fetcher = app.isReady() && typeof net?.fetch === 'function' ? net.fetch.bind(net) : fetch
  try {
    return await fetcher(`${base}${path}`, { ...init, headers, signal, redirect: 'error' })
  } catch (err) {
    if (err && typeof err === 'object') {
      const e = err as { name?: unknown; code?: unknown }
      if (e.name === 'AbortError' || e.code === 'ABORT_ERR') throw err
      if (e.name === 'TimeoutError') throw new Error('连接云端服务超时，请稍后重试')
    }
    throw new Error('无法连接到云端服务，请检查网络连接后重试')
  }
}
async function json(response: Response): Promise<RecordData> {
  const body = record(await response.json().catch(() => ({})))
  if (!response.ok) {
    const rawCode = text(body.error)
    throw new CommercialError(response.status, /^[A-Z0-9_]{1,80}$/.test(rawCode) ? rawCode : '')
  }
  return body
}
function saveTokens(data: RecordData, base: string): void {
  const nextAccess = text(data.access_token)
  const nextRefresh = text(data.refresh_token)
  if (!nextAccess || !nextRefresh) throw new Error('登录状态异常，请重试')
  store.setRefreshToken(base, nextRefresh)
  access = nextAccess
}
function invalidate(): void {
  reset()
  store.clearRefreshToken()
  broadcast()
}
async function refresh(base: string, generation: number): Promise<void> {
  if (refreshing) return refreshing
  const token = store.getRefreshToken(base)
  if (!token) throw new CommercialError(401, 'LOGIN_REQUIRED')
  const work = (async () => {
    const response = await send(base, '/api/auth/refresh', post({ refresh_token: token }), '', AbortSignal.timeout(15_000))
    if (generation !== epoch) throw new CommercialError(401, 'SESSION_CHANGED')
    if (response.status === 401) invalidate()
    const data = await json(response)
    if (generation !== epoch) throw new CommercialError(401, 'SESSION_CHANGED')
    saveTokens(data, base)
  })()
  refreshing = work
  try { await work } finally { if (refreshing === work) refreshing = undefined }
}

function waitWithSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

export async function authorizedFetch(path: string, init: RequestInit = {}, signal = AbortSignal.timeout(20_000)): Promise<Response> {
  const base = config().apiBaseUrl
  const generation = epoch
  signal.throwIfAborted()
  if (!access) await waitWithSignal(refresh(base, generation), signal)
  if (generation !== epoch) throw new CommercialError(401, 'SESSION_CHANGED')
  const original = access
  let response = await send(base, path, init, original, signal)
  if (response.status === 401 && generation === epoch) {
    void response.body?.cancel().catch(() => {})
    if (original === access) await waitWithSignal(refresh(base, generation), signal)
    if (generation !== epoch) throw new CommercialError(401, 'SESSION_CHANGED')
    response = await send(base, path, init, access, signal)
  }
  if (generation !== epoch) {
    void response.body?.cancel().catch(() => {})
    throw new CommercialError(401, 'SESSION_CHANGED')
  }
  return response
}
const request = async (path: string, init?: RequestInit) => json(await authorizedFetch(path, init))

async function syncWallet(): Promise<void> {
  if (statusRequest) return statusRequest
  const generation = epoch
  const version = walletVersion
  const work = (async () => {
    const data = await request('/api/me')
    if (generation === epoch && version === walletVersion) updateWallet(data)
  })()
  statusRequest = work
  try { await work } finally { if (statusRequest === work) statusRequest = undefined }
}
export async function status(): Promise<CommercialAccountState> {
  if (currentState().loggedIn) await syncWallet().catch(() => {})
  return currentState()
}
export function setConfig(input: CommercialConfigInput): CommercialAccountState {
  const before = config()
  if (before.apiBaseUrlLocked && input.apiBaseUrl !== undefined) throw new Error('当前服务地址已由系统配置锁定')
  store.setConfig(input)
  if (before.apiBaseUrl !== config().apiBaseUrl) store.clearRefreshToken()
  broadcast()
  return currentState()
}
export async function sendCode(email: string): Promise<void> {
  await json(await send(config().apiBaseUrl, '/api/auth/send-code', post({ email }), '', AbortSignal.timeout(20_000)))
}
export async function login(email: string, code: string): Promise<CommercialAccountState> {
  const { apiBaseUrl, deviceId } = config()
  const generation = epoch
  const data = await json(await send(apiBaseUrl, '/api/auth/verify-code', post({ email, code, device_name: '原页 · Insitu', device_id: deviceId }), '', AbortSignal.timeout(20_000)))
  if (generation !== epoch) throw new CommercialError(401, 'SESSION_CHANGED')
  reset()
  saveTokens(data, apiBaseUrl)
  accountId = text(data.user_id)
  wallet = { ...emptyWallet, email }
  broadcast()
  return status()
}
export async function logout(): Promise<void> {
  if (!currentState().loggedIn) return
  const generation = epoch
  try {
    await request('/api/auth/logout', { method: 'POST' })
  } finally {
    if (generation === epoch) invalidate()
  }
}
export async function deleteAccount(): Promise<void> {
  config()
  const generation = epoch
  await request('/api/account', { method: 'DELETE' })
  if (generation === epoch) invalidate()
}
export async function updateProfile(input: UserProfileInput): Promise<CommercialAccountState> {
  const patch: UserProfileInput = {}
  if (input.nickname !== undefined) patch.nickname = normalizeNickname(input.nickname)
  if (input.avatar !== undefined) {
    if (!isValidAvatarValue(input.avatar)) throw new Error('头像格式或大小无效')
    patch.avatar = input.avatar
  }
  if (patch.nickname === undefined && patch.avatar === undefined) return currentState()
  if (!currentState().loggedIn) {
    store.setLocalProfile(patch)
    broadcast()
    return currentState()
  }
  const generation = epoch
  const data = await request('/api/me/profile', { method: 'PATCH', body: JSON.stringify(patch) })
  if (generation !== epoch) throw new CommercialError(401, 'SESSION_CHANGED')
  wallet = {
    ...wallet,
    nickname: typeof data.nickname === 'string' ? normalizeNickname(data.nickname) : (patch.nickname ?? wallet.nickname),
    avatar: isValidAvatarValue(data.avatar) ? data.avatar : (patch.avatar ?? wallet.avatar)
  }
  walletVersion++
  broadcast()
  return currentState()
}
export async function packages(): Promise<CreditPackage[]> {
  const data = await request('/api/billing/packages')
  return list(data.packages).map(p => ({ skuId: text(p.skuId), name: text(p.name), credits: number(p.points) ?? 0, priceFen: number(p.amountFen) ?? 0 })).filter(p => p.skuId)
}
const DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/

function parseSafeUrl(raw: string, protocols: readonly string[]): URL | null {
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (!protocols.includes(url.protocol) || url.username || url.password) return null
    return url
  } catch {
    return null
  }
}

export async function createOrder(skuId: string, idempotencyKey: string): Promise<CarbonOrder> {
  const data = await request('/api/billing/orders', { ...post({ sku_id: skuId, idempotency_key: idempotencyKey }), headers: { 'X-Idempotency-Key': idempotencyKey } })
  const order = record(data.order)
  const payment = record(data.payment)
  const payUrl = (text(order.payment_url) || text(payment.paymentUrl)).trim()
  const rawQrCode = (text(order.qr_code) || text(payment.qrCode)).trim()
  const expireTime = text(order.expire_time) || text(payment.expireTime)
  const status = text(order.status).toUpperCase() || 'PENDING'
  const safePayUrl = status === 'PENDING' ? parseSafeUrl(payUrl, ['https:', 'http:', 'alipays:']) : null
  const safeHttpPayUrl = safePayUrl && (safePayUrl.protocol === 'https:' || safePayUrl.protocol === 'http:') ? safePayUrl : null
  const safeHttpQrUrl = status === 'PENDING' ? parseSafeUrl(rawQrCode, ['https:', 'http:']) : null
  const externalPaymentUrl = safeHttpPayUrl?.href || safeHttpQrUrl?.href
  let qrCode: string | undefined
  if (status === 'PENDING') {
    if (DATA_IMAGE_RE.test(rawQrCode)) {
      qrCode = rawQrCode
    } else if (safePayUrl) {
      try {
        const { renderSVG } = await import('uqr')
        const svg = renderSVG(payUrl, { border: 2, ecc: 'M' })
        qrCode = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
      } catch { /* 本地二维码生成失败时回退至浏览器链接 */ }
    }
  }
  const result: CarbonOrder = {
    idempotencyKey,
    status,
    ...(qrCode ? { qrCode } : {}),
    ...(externalPaymentUrl ? { externalPaymentUrl } : {}),
    ...(expireTime ? { expireTime } : {})
  }
  if (status === 'PENDING' && (payUrl || rawQrCode)) {
    const urlToOpen = safeHttpPayUrl ?? (!qrCode ? safeHttpQrUrl : null)
    if (urlToOpen) {
      try {
        await shell.openExternal(urlToOpen.href)
        result.paymentOpened = true
      } catch { result.paymentOpened = false }
    } else {
      result.paymentOpened = false
    }
  }
  return result
}
export function pollOrder(key: string, now = performance.now()): Promise<CarbonOrder> {
  config()
  const prior = polls.get(key)
  if (prior && now - prior.at < COMMERCIAL_POLL_INTERVAL_MS) return prior.result
  for (const [id, poll] of polls) if (now - poll.at >= COMMERCIAL_POLL_INTERVAL_MS) polls.delete(id)
  const result = (async () => {
    const data = await request(`/api/billing/orders/${encodeURIComponent(key)}`)
    const order = record(data.order)
    const orderStatus = text(order.status).toUpperCase()
    const providerStatus = text(data.provider_status || order.provider_status).toUpperCase()
    const checkedAtRaw = data.checked_at !== undefined ? data.checked_at : order.checked_at
    const checkedAt = typeof checkedAtRaw === 'string' ? checkedAtRaw : checkedAtRaw === null ? null : undefined
    if (orderStatus === 'PAID' || orderStatus === 'REFUNDED' || data.entitlement_synced === true) {
      if (statusRequest) await statusRequest.catch(() => {})
      await syncWallet()
    }
    return {
      idempotencyKey: key,
      status: orderStatus || 'PENDING',
      ...(providerStatus ? { providerStatus } : {}),
      ...(checkedAt !== undefined ? { checkedAt } : {})
    }
  })()
  polls.set(key, { at: now, result })
  return result
}
export async function ledger(): Promise<CreditLedgerItem[]> {
  const data = await request('/api/billing/ledger')
  return list(data.entries).map(row => ({ id: text(row.id), kind: text(row.kind), amountMicro: number(row.amount_micro) ?? 0, createdAt: number(row.created_at) ?? 0 }))
}
export function exportIdentity(): { sub: string; deviceId: string } {
  const settings = config()
  return { sub: accountId, deviceId: settings.deviceId }
}
export function hasExportTicket(jti: string, token: string, expected: { docHash: string; format: ExportFormat; sub?: string; deviceId?: string }): boolean {
  const ticket = tickets.get(jti)
  return Boolean(ticket && ticket.token === token && ticket.docHash === expected.docHash && ticket.format === expected.format && ticket.expiry > Date.now() / 1000 && (expected.sub === undefined || ticket.sub === expected.sub) && (expected.deviceId === undefined || ticket.deviceId === expected.deviceId))
}
export async function authorizeExport(input: { docHash: string; revision: number; format: ExportFormat }): Promise<ExportAuthorizeResult> {
  try {
    await ensureExportVerifier(config().apiBaseUrl)
    const data = await request('/api/export/authorize', post({ ...input, deviceId: config().deviceId }))
    const capabilityToken = text(data.capability_token)
    let jti = ''
    let sub = ''
    try {
      const claims = record(JSON.parse(Buffer.from(capabilityToken.split('.')[1], 'base64url').toString('utf8')))
      jti = text(claims.jti)
      sub = text(claims.sub)
    } catch { /* 下方拒绝无效回应 */ }
    const exp = number(data.expires_at) ?? 0
    if (!capabilityToken || !jti || !sub || exp <= Date.now() / 1000) throw new Error('云端未返回有效导出授权')
    accountId = sub
    for (const [id, ticket] of tickets) if (ticket.expiry <= Date.now() / 1000) tickets.delete(id)
    tickets.set(jti, { token: capabilityToken, expiry: exp, docHash: input.docHash, format: input.format, sub, deviceId: config().deviceId })
    return { ok: true, capabilityToken, jti, exp, docHash: input.docHash }
  } catch (error) {
    if (error instanceof CommercialError) {
      if (error.status === 401) return { ok: false, code: 'LOGIN_REQUIRED' }
      if (error.status === 403 && error.code === 'EXPORT_REQUIRES_PAID') {
        wallet = { ...wallet, exportUnlocked: false }
        broadcast()
        return { ok: false, code: 'EXPORT_REQUIRES_PAID' }
      }
    }
    throw error
  }
}
export async function completeExport(input: ExportCompleteInput): Promise<void> {
  config()
  const ticket = tickets.get(input.jti)
  if (!ticket || ticket.docHash !== input.docHash || ticket.format !== input.format) throw new Error('找不到对应的导出授权')
  try {
    await request('/api/export/complete', post({ ...input, capabilityToken: ticket.token }))
  } catch (error) {
    if (!(error instanceof CommercialError && error.status === 409 && error.code === 'CAPABILITY_ALREADY_USED')) throw error
  }
  tickets.delete(input.jti)
}
export function hostedOperation(feature?: HostedLlmFeature, operationIdOverride?: string) {
  config()
  const generation = epoch
  const operationId = operationIdOverride?.trim() || randomUUID()
  return {
    fetch: (init: RequestInit, signal: AbortSignal) => {
      const headers = new Headers(init.headers)
      headers.set('X-Idempotency-Key', operationId)
      headers.set('X-Operation-Id', operationId)
      if (feature) headers.set('X-Insitu-Feature', feature)
      return authorizedFetch('/v1/chat/completions', { ...init, headers }, signal)
    },
    balanceChanged: (balanceMicro?: number) => {
      if (generation !== epoch) return
      if (balanceMicro !== undefined) {
        wallet = { ...wallet, availableCredits: balanceMicro / CREDITS_MICRO }
        walletVersion++
        broadcast()
      }
      void (statusRequest ?? Promise.resolve()).catch(() => {}).then(async () => {
        if (generation === epoch) await syncWallet()
      }).catch(() => {})
    }
  }
}
