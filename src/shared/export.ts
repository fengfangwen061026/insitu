export type ExportFormat =
  | 'pdf-bilingual'
  | 'pdf-zh'
  | 'pdf-inplace'
  | 'md-bilingual'
  | 'md-zh'
  | 'docx-bilingual'

export const EXPORT_FORMATS: readonly ExportFormat[] = [
  'pdf-bilingual',
  'pdf-zh',
  'pdf-inplace',
  'md-bilingual',
  'md-zh',
  'docx-bilingual'
]

export interface ExportOptions {
  includeProfile?: boolean
  includeWatermark?: boolean
  includeAnnotations?: boolean
  watermarkText?: string
}

/** 与云端签发协议保持一致的短效一次性导出授权载荷。exp 为 Unix 秒。 */
export interface ExportCapabilityPayload {
  jti: string
  sub: string
  deviceId: string
  docHash: string
  revision: string | number
  format: ExportFormat
  exp: number
}

/** compact JWS/HMAC token: base64url(header).base64url(payload).base64url(signature) */
export type ExportCapabilityToken = string

export interface ExportDocumentRequest {
  docId: string
  format: ExportFormat
  capabilityToken: ExportCapabilityToken
  options?: ExportOptions
}

export interface ExportResult {
  ok: boolean
  canceled?: boolean
  docId: string
  requestedFormat: ExportFormat
  effectiveFormat?: ExportFormat
  filePath?: string
  fileName?: string
  bytes?: number
  error?: ExportError
}

export type ExportErrorCode =
  | 'EXPORT_REQUIRES_PAID'
  | 'EXPORT_CAPABILITY_INVALID'
  | 'EXPORT_CAPABILITY_EXPIRED'
  | 'EXPORT_CAPABILITY_REPLAYED'
  | 'EXPORT_CAPABILITY_DOC_MISMATCH'
  | 'EXPORT_CAPABILITY_FORMAT_MISMATCH'
  | 'EXPORT_DOCUMENT_NOT_FOUND'
  | 'EXPORT_INVALID_REQUEST'
  | 'EXPORT_RENDER_FAILED'

export interface ExportError {
  code: ExportErrorCode
  message: string
  details?: Record<string, string | number | boolean>
}

export interface ExportHistoryEntry {
  id: string
  docId: string
  docTitle: string
  format: ExportFormat
  effectiveFormat: ExportFormat
  fileName: string
  filePath: string
  exportedAt: number
  bytes: number
  includeProfile: boolean
  includeWatermark: boolean
}

export interface ExportAuthorizationStatus {
  authorized: boolean
  subject?: string
  expiresAt?: number
  reason?: ExportErrorCode
}

export function isExportFormat(value: unknown): value is ExportFormat {
  return typeof value === 'string' && (EXPORT_FORMATS as readonly string[]).includes(value)
}

export function normalizeExportOptions(value: unknown): ExportOptions {
  if (!value || typeof value !== 'object') return {}
  const raw = value as Record<string, unknown>
  return {
    includeProfile: raw.includeProfile === true,
    includeWatermark: raw.includeWatermark === true,
    includeAnnotations: raw.includeAnnotations === true,
    ...(typeof raw.watermarkText === 'string' && raw.watermarkText.trim()
      ? { watermarkText: raw.watermarkText.trim().slice(0, 160) }
      : {})
  }
}

export function exportFormatExtension(format: ExportFormat): 'pdf' | 'md' | 'docx' {
  if (format === 'docx-bilingual') return 'docx'
  if (format === 'md-bilingual' || format === 'md-zh') return 'md'
  return 'pdf'
}
