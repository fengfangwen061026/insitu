import { createHash, createHmac, createSign, createVerify, timingSafeEqual } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import type { DocData, ParaPair } from '@shared/types'
import {
  isExportFormat,
  type ExportCapabilityPayload,
  type ExportCapabilityToken,
  type ExportError,
  type ExportErrorCode,
  type ExportFormat
} from '@shared/export'

export interface CapabilityExpected {
  docHash: string
  format: ExportFormat
  sub?: string
  deviceId?: string
}

export interface CapabilityVerifierOptions {
  secret?: string | Buffer
  publicKey?: string | Buffer | KeyObject
  verifyToken?: (jti: string, token: string, expected: CapabilityExpected) => boolean
  now?: () => number
  consumedJtis?: Set<string>
  consume?: boolean
}

export interface CapabilityVerificationResult {
  ok: boolean
  payload?: ExportCapabilityPayload
  error?: ExportError
}

export interface CapabilitySignerOptions {
  secret?: string | Buffer
  privateKey?: string | Buffer | KeyObject
  algorithm?: 'HS256' | 'RS256' | 'ES256'
}

const consumedJtis = new Set<string>()
let configuredVerifier: CapabilityVerifierOptions = {
  ...(process.env.EXPORT_CAPABILITY_SECRET ? { secret: process.env.EXPORT_CAPABILITY_SECRET } : {}),
  ...(process.env.EXPORT_CAPABILITY_PUBLIC_KEY ? { publicKey: process.env.EXPORT_CAPABILITY_PUBLIC_KEY } : {})
}

function base64UrlEncode(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url')
}

function base64UrlDecode(value: string): Buffer {
  return Buffer.from(value, 'base64url')
}

function error(code: ExportErrorCode, message: string, details?: ExportError['details']): CapabilityVerificationResult {
  return { ok: false, error: { code, message, ...(details ? { details } : {}) } }
}

function canonicalPair(pair: ParaPair): Record<string, unknown> {
  return {
    id: pair.id,
    en: pair.en,
    zh: pair.zh,
    zhStatus: pair.zhStatus,
    ...(pair.sentences ? { sentences: pair.sentences } : {}),
    ...(pair.bbox ? { bbox: pair.bbox } : {}),
    ...(pair.cellBox ? { cellBox: pair.cellBox } : {}),
    ...(pair.layoutType ? { layoutType: pair.layoutType } : {}),
    ...(pair.fontSize !== undefined ? { fontSize: pair.fontSize } : {}),
    ...(pair.lineCount !== undefined ? { lineCount: pair.lineCount } : {}),
    ...(pair.bold !== undefined ? { bold: pair.bold } : {}),
    ...(pair.origin ? { origin: pair.origin } : {})
  }
}

/** 仅纳入文档正文与版面数据，不纳入阅读进度、源文件路径等本地可变信息。 */
export function computeDocumentHash(doc: Pick<DocData, 'id' | 'title' | 'name' | 'sourceFormat' | 'profile' | 'pairs' | 'pdfPages'>): string {
  const canonical = JSON.stringify({
    id: doc.id,
    title: doc.title,
    name: doc.name,
    sourceFormat: doc.sourceFormat,
    profile: doc.profile ?? null,
    pdfPages: doc.pdfPages ?? [],
    pairs: doc.pairs.map(canonicalPair)
  })
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

export function configureExportCapabilityVerifier(options: CapabilityVerifierOptions): void {
  configuredVerifier = { ...options, consumedJtis: options.consumedJtis ?? consumedJtis }
}

export function resetExportCapabilityState(): void {
  consumedJtis.clear()
  configuredVerifier = {}
}

function signatureFor(input: string, header: { alg: string }, options: CapabilitySignerOptions): Buffer {
  const algorithm = header.alg
  if (algorithm === 'HS256') {
    if (!options.secret) throw new Error('缺少 HMAC 导出签发密钥')
    return createHmac('sha256', options.secret).update(input).digest()
  }
  if (!options.privateKey) throw new Error('缺少导出签发私钥')
  const signer = createSign('sha256')
  signer.update(input)
  signer.end()
  return signer.sign(options.privateKey)
}

/** 测试/本地集成使用的签发器；生产票据应由云端签发。 */
export function signExportCapability(
  payload: ExportCapabilityPayload,
  options: CapabilitySignerOptions
): ExportCapabilityToken {
  if (!payload.jti || !payload.sub || !payload.deviceId || !payload.docHash || !isExportFormat(payload.format)) {
    throw new Error('导出授权载荷字段不完整')
  }
  if (!Number.isFinite(payload.exp)) throw new Error('导出授权载荷有效期无效')
  const algorithm = options.algorithm ?? (options.privateKey ? 'RS256' : 'HS256')
  const header = { alg: algorithm, typ: 'ExportCapability', v: 1 }
  const encodedHeader = base64UrlEncode(JSON.stringify(header))
  const encodedPayload = base64UrlEncode(JSON.stringify(payload))
  const input = `${encodedHeader}.${encodedPayload}`
  return `${input}.${base64UrlEncode(signatureFor(input, header, options))}`
}

function verifySignature(input: string, signature: Buffer, header: { alg?: string }, options: CapabilityVerifierOptions): boolean {
  if (header.alg === 'HS256') {
    if (!options.secret) return false
    const expected = createHmac('sha256', options.secret).update(input).digest()
    return expected.length === signature.length && timingSafeEqual(expected, signature)
  }
  if ((header.alg === 'RS256' || header.alg === 'ES256') && options.publicKey) {
    const verifier = createVerify('sha256')
    verifier.update(input)
    verifier.end()
    return verifier.verify(options.publicKey, signature)
  }
  return false
}

function parseToken(token: string): { header: { alg?: string }; payload: ExportCapabilityPayload; signature: Buffer; input: string } | null {
  const parts = token.split('.')
  if (parts.length !== 3 || parts.some((part) => !part)) return null
  try {
    const header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8')) as { alg?: string; typ?: string }
    const payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8')) as ExportCapabilityPayload
    if (header.typ !== 'ExportCapability' || !payload || typeof payload !== 'object') return null
    return {
      header,
      payload,
      signature: base64UrlDecode(parts[2]),
      input: `${parts[0]}.${parts[1]}`
    }
  } catch {
    return null
  }
}

function expiryMs(exp: number): number {
  return exp > 10_000_000_000 ? exp : exp * 1000
}

export function verifyExportCapability(
  token: unknown,
  expected: CapabilityExpected,
  options: CapabilityVerifierOptions = {}
): CapabilityVerificationResult {
  if (typeof token !== 'string' || !token.trim()) {
    return error('EXPORT_REQUIRES_PAID', '文档导出为付费用户专享，请先解锁导出权限')
  }
  const parsed = parseToken(token)
  if (!parsed) return error('EXPORT_CAPABILITY_INVALID', '导出授权无效，请重试')

  const settings = { ...configuredVerifier, ...options }
  const nowValue = (settings.now ?? (() => Date.now()))()
  const now = nowValue > 10_000_000_000 ? nowValue : nowValue * 1000
  if (!parsed.payload.jti || !parsed.payload.sub || !parsed.payload.deviceId || !parsed.payload.docHash) {
    return error('EXPORT_CAPABILITY_INVALID', '导出授权无效，请重试')
  }
  if (!isExportFormat(parsed.payload.format)) {
    return error('EXPORT_CAPABILITY_INVALID', '导出授权无效，请重试')
  }
  if (!Number.isFinite(parsed.payload.exp)) {
    return error('EXPORT_CAPABILITY_INVALID', '导出授权无效，请重试')
  }
  if (expiryMs(parsed.payload.exp) <= now) {
    return error('EXPORT_CAPABILITY_EXPIRED', '导出授权已过期，请重新导出')
  }
  if (parsed.payload.format !== expected.format) {
    return error('EXPORT_CAPABILITY_FORMAT_MISMATCH', '导出授权与目标格式不匹配，请重新导出')
  }
  if (parsed.payload.docHash !== expected.docHash) {
    return error('EXPORT_CAPABILITY_DOC_MISMATCH', '导出授权与当前文档不匹配，请重新导出')
  }
  if ((expected.sub !== undefined && parsed.payload.sub !== expected.sub) || (expected.deviceId !== undefined && parsed.payload.deviceId !== expected.deviceId)) {
    return error('EXPORT_CAPABILITY_INVALID', '导出授权与当前账号不匹配，请重新登录后重试')
  }
  const used = settings.consumedJtis ?? consumedJtis
  if (used.has(parsed.payload.jti)) {
    return error('EXPORT_CAPABILITY_REPLAYED', '该次导出授权已使用，请重新导出')
  }
  const hasCryptoKey = Boolean(settings.publicKey || settings.secret)
  const cryptoVerified = hasCryptoKey && verifySignature(parsed.input, parsed.signature, parsed.header, settings)
  const localVerified = settings.verifyToken ? settings.verifyToken(parsed.payload.jti, token, expected) : !hasCryptoKey
  const verified = hasCryptoKey ? Boolean(cryptoVerified && (!settings.verifyToken || localVerified)) : Boolean(settings.verifyToken && localVerified)
  if (!verified) {
    return error('EXPORT_CAPABILITY_INVALID', '导出授权校验失败，请重新导出')
  }
  if (settings.consume !== false) used.add(parsed.payload.jti)
  return { ok: true, payload: parsed.payload }
}

export function peekExportCapability(
  token: unknown,
  expected: CapabilityExpected,
  options: CapabilityVerifierOptions = {}
): CapabilityVerificationResult {
  return verifyExportCapability(token, expected, { ...options, consume: false })
}

export function capabilityErrorToException(result: CapabilityVerificationResult): Error {
  const err = new Error(result.error?.message ?? '导出授权失败') as Error & { code?: ExportErrorCode; details?: ExportError['details'] }
  err.code = result.error?.code ?? 'EXPORT_CAPABILITY_INVALID'
  err.details = result.error?.details
  return err
}
