/** 跨主进程、Electron IPC 与渲染进程共享的结构化业务错误码（替代中文文案正则匹配） */
export type AppErrorCode =
  | 'CREDITS_EXHAUSTED'
  | 'AUTH_REQUIRED'
  | 'LLM_NOT_CONFIGURED'
  | 'LLM_AUTH_FAILED'
  | 'LLM_ENDPOINT_INVALID'
  | 'ORDER_RETRYABLE'

const APP_ERROR_CODES: ReadonlySet<string> = new Set<AppErrorCode>([
  'CREDITS_EXHAUSTED',
  'AUTH_REQUIRED',
  'LLM_NOT_CONFIGURED',
  'LLM_AUTH_FAILED',
  'LLM_ENDPOINT_INVALID',
  'ORDER_RETRYABLE'
])

const IPC_ERROR_TAG_PREFIX = '[INSITU_CODE:'
const IPC_ERROR_PREFIX_RE =
  /^Error invoking remote method '[^']+':\s*(?:[\w$]*Error:\s*)?/i
const IPC_CODE_TAG_RE = /^\[INSITU_CODE:([A-Z0-9_]+)\]\s*/

export class AppCodedError extends Error {
  readonly appCode: AppErrorCode

  constructor(appCode: AppErrorCode, message: string) {
    super(message)
    this.name = 'AppCodedError'
    this.appCode = appCode
  }
}

export function normalizeAppErrorCode(value: unknown): AppErrorCode | undefined {
  return typeof value === 'string' && APP_ERROR_CODES.has(value) ? (value as AppErrorCode) : undefined
}

export function getAppErrorCode(err: unknown): AppErrorCode | undefined {
  if (!err || typeof err !== 'object') return undefined
  return normalizeAppErrorCode((err as { appCode?: unknown }).appCode)
}

/** 判断错误码是否属于 AI 配置缺失、认证失败、接口无效或托管账号未登录 */
export function isAiConfigOrAuthErrorCode(code?: AppErrorCode): boolean {
  return (
    code === 'AUTH_REQUIRED' ||
    code === 'LLM_NOT_CONFIGURED' ||
    code === 'LLM_AUTH_FAILED' ||
    code === 'LLM_ENDPOINT_INVALID'
  )
}

/**
 * 在 ipcMain.handle 边界编码结构化错误码：
 * Electron IPC 与 contextBridge 会剥离 Error 自定义属性及非内置 name，仅可靠透传 message。
 */
export function encodeIpcError(err: unknown): unknown {
  const code = getAppErrorCode(err)
  if (!code) return err
  const raw = err instanceof Error ? err.message : String(err ?? '')
  const cleanMsg = raw.replace(IPC_CODE_TAG_RE, '').trim()
  return new Error(`${IPC_ERROR_TAG_PREFIX}${code}] ${cleanMsg}`)
}

/** 解析 Electron IPC 抛出的错误：剥离远端调用与内部错误码前缀，返回干净展示文案与结构化错误码 */
export function parseIpcError(
  err: unknown,
  fallback = '请求失败'
): { code?: AppErrorCode; message: string } {
  const directCode = getAppErrorCode(err)
  const raw = err instanceof Error ? err.message : String(err ?? '')
  const withoutRemote = raw.replace(IPC_ERROR_PREFIX_RE, '').trim()
  const tagMatch = withoutRemote.match(IPC_CODE_TAG_RE)
  const taggedCode = tagMatch ? normalizeAppErrorCode(tagMatch[1]) : undefined
  const message = (tagMatch ? withoutRemote.slice(tagMatch[0].length) : withoutRemote).trim() || fallback
  const code = directCode ?? taggedCode
  return code ? { code, message } : { message }
}
