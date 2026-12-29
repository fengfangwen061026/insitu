import { app, net } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  AppCodedError,
  getAppErrorCode,
  isAiConfigOrAuthErrorCode,
  type AppErrorCode
} from '@shared/appErrors'
import type { HostedLlmFeature } from '@shared/commercial'
import type { TranslateStyle } from '@shared/ipc'
import { normalizeDocProfile, type DocProfile, type LayoutType } from '@shared/types'
import { getTranslationBehavior, loadLlmConfig } from '../storage/settings'
import { CommercialError, hostedOperation } from './commercial/client'
import { getAiMode } from './commercial/authStore'

/** 优先使用 Electron net.fetch，自动继承 macOS / Windows / Linux 系统代理与根证书 */
function getRuntimeFetch(): typeof fetch {
  if (typeof net?.fetch === 'function' && (typeof app?.isReady !== 'function' || app.isReady())) {
    return net.fetch.bind(net) as typeof fetch
  }
  return globalThis.fetch
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ChatOptions {
  messages: ChatMessage[]
  baseUrl?: string
  model?: string
  temperature?: number
  maxTokens?: number
  feature?: HostedLlmFeature
  /** 可选托管幂等键：网络超时重试时透传同一键以复用服务端已结算结果，防止重复扣费 */
  idempotencyKey?: string
  /** 开启模型深度思考（托管模式走 X-Insitu-Feature；BYOK 模式按兼容协议透传并在 400 不支持时自动回退） */
  thinking?: boolean
  signal?: AbortSignal
  /** 请求或流式空闲超时时间（毫秒），默认 90s */
  timeoutMs?: number
}

export interface ChatStreamOptions extends ChatOptions {
  onDelta?: (delta: string, accumulated: string) => void
  onReasoningDelta?: (delta: string, accumulated: string) => void
}

const DEFAULT_TIMEOUT_MS = 90_000

/** 规范化 OpenAI 兼容端点 URL：支持已包含 /chat/completions 的填写方式 */
export function resolveCompletionsUrl(baseUrl: string): string {
  const cleaned = baseUrl.trim().replace(/\/+$/, '')
  if (!cleaned) return ''
  if (/\/chat\/completions$/i.test(cleaned)) return cleaned
  return `${cleaned}/chat/completions`
}

/** 兼容不同 OpenAI 代理返回的 message/delta content（字符串或内容块数组） */
export function extractMessageContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object') {
          const record = part as { type?: unknown; text?: unknown; content?: unknown }
          if (typeof record.text === 'string') return record.text
          if (typeof record.content === 'string') return record.content
        }
        return ''
      })
      .join('')
  }
  return ''
}

/** 去除模型偶发输出的 <think>...</think> 思考过程块；若去除后为空则保留原文本 */
export function stripThinkingBlocks(text: string): string {
  if (!text.includes('<think')) return text
  const stripped = text.replace(/<think>[\s\S]*?<\/think>\s*/gi, '').trim()
  return stripped || text.trim()
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { name?: unknown; code?: unknown }
  return e.name === 'AbortError' || e.code === 'ABORT_ERR'
}

function resolveLlmHttpErrorCode(status: number, hosted: boolean): AppErrorCode | undefined {
  if (hosted && status === 401) return 'AUTH_REQUIRED'
  if (hosted && status === 402) return 'CREDITS_EXHAUSTED'
  if (!hosted && (status === 401 || status === 403)) return 'LLM_AUTH_FAILED'
  if (!hosted && status === 404) return 'LLM_ENDPOINT_INVALID'
  return undefined
}

export class LlmHttpError extends Error {
  status: number
  retryAfterMs?: number
  readonly appCode?: AppErrorCode

  constructor(
    status: number,
    message: string,
    retryAfterMs?: number,
    readonly hosted = false,
    readonly rotateIdempotencyKey = true
  ) {
    super(message)
    this.name = 'LlmHttpError'
    this.status = status
    this.retryAfterMs = retryAfterMs
    this.appCode = resolveLlmHttpErrorCode(status, hosted)
  }
}

/** 仅当服务端明确返回未结算终态 HTTP 错误时才轮换幂等键；网络断连/超时/202 仍在执行中/已返回 200 空正文均不轮换，防止重复扣费 */
export function shouldRotateIdempotencyKey(err: unknown): boolean {
  return err instanceof LlmHttpError && err.rotateIdempotencyKey
}

export function isRateLimitError(err: unknown): boolean {
  return err instanceof LlmHttpError && err.status === 429
}

export function getRetryAfterMs(err: unknown): number | undefined {
  return err instanceof LlmHttpError ? err.retryAfterMs : undefined
}

export function isNonRetryableLlmError(err: unknown): boolean {
  if (isAbortError(err)) return true
  const code = getAppErrorCode(err)
  if (code === 'CREDITS_EXHAUSTED' || isAiConfigOrAuthErrorCode(code)) return true
  return err instanceof LlmHttpError && (err.status === 403 || err.status === 404)
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined
  const trimmed = header.trim()
  if (!trimmed) return undefined
  const seconds = Number(trimmed)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(30_000, Math.max(500, Math.round(seconds * 1000)))
  }
  const dateMs = Date.parse(trimmed)
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now()
    if (delta > 0) return Math.min(30_000, Math.max(500, delta))
  }
  return undefined
}

function formatHttpError(status: number, body: string, retryAfterMs?: number): LlmHttpError {
  const snippet = body.replace(/\s+/g, ' ').trim().slice(0, 260)
  if (snippet) console.warn(`[llm] HTTP ${status}:`, snippet)
  if (status === 401 || status === 403) {
    return new LlmHttpError(status, 'AI 接口认证失败，请检查「设置」中的 API Key 或模型权限')
  }
  if (status === 404) {
    return new LlmHttpError(status, 'AI 接口地址无效，请检查「设置」中的接口地址与模型名称')
  }
  if (status === 429) {
    return new LlmHttpError(status, 'AI 请求过于频繁或额度不足，请稍后再试', retryAfterMs)
  }
  if (status >= 500) {
    return new LlmHttpError(status, 'AI 服务暂时异常，请稍后重试', retryAfterMs)
  }
  return new LlmHttpError(status, 'AI 请求失败，请检查模型设置或稍后重试', retryAfterMs)
}

function formatNetworkError(err: unknown, timedOut: boolean, timeoutMs: number, hosted = false): Error {
  if (timedOut) {
    return new Error(`AI 请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒无响应），请检查网络后重试`)
  }
  if (isAbortError(err)) {
    const abortErr = new Error('已取消生成')
    abortErr.name = 'AbortError'
    return abortErr
  }
  const msg = err instanceof Error ? err.message : String(err)
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|network/i.test(msg)) {
    console.warn('[llm] network error:', msg)
    return new Error(
      hosted
        ? '无法连接到云端服务，请检查网络连接后重试'
        : '无法连接到 AI 服务，请检查接口地址与网络连接'
    )
  }
  return err instanceof Error ? err : new Error(msg)
}

function shouldRetryWithoutTemperature(status: number, body: string, hasTemp: boolean): boolean {
  if (!hasTemp || status !== 400) return false
  return /temperature|unsupported[_\s-]?param|unsupported[_\s-]?value/i.test(body)
}

function shouldRetryWithoutThinking(status: number, body: string, hasThinking: boolean): boolean {
  if (!hasThinking || status !== 400) return false
  if (/temperature/i.test(body) && !/thinking|reasoning/i.test(body)) return false
  return /thinking|reasoning|unsupported[_\s-]?param|unsupported[_\s-]?value|unknown[_\s-]?field|extra_forbidden|unrecognized/i.test(body)
}

/** 记住不支持自定义 temperature / thinking 参数的 endpoint|model，避免每次请求重复吃一次 400 再重试 */
const modelsWithoutTemperature = new Set<string>()
const modelsWithoutThinking = new Set<string>()

function handleUnsupportedParamRetry(
  target: ResolvedLlmTarget,
  status: number,
  body: string,
  state: { includeTemp: boolean; includeThinking: boolean }
): boolean {
  if (shouldRetryWithoutThinking(status, body, state.includeThinking)) {
    modelsWithoutThinking.add(target.modelKey)
    state.includeThinking = false
    return true
  }
  if (shouldRetryWithoutTemperature(status, body, state.includeTemp)) {
    modelsWithoutTemperature.add(target.modelKey)
    state.includeTemp = false
    return true
  }
  return false
}

interface ResolvedLlmTarget {
  endpoint: string
  model: string
  key: string
  modelKey: string
  timeoutMs: number
  hosted?: ReturnType<typeof hostedOperation>
}

function isLocalLoopbackEndpoint(baseUrl: string): boolean {
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase()
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
  } catch {
    return false
  }
}

function resolveLlmTarget(opts: ChatOptions): ResolvedLlmTarget {
  if (getAiMode() === 'hosted') {
    return {
      endpoint: '',
      model: 'insitu-default',
      key: '',
      modelKey: '',
      timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      hosted: hostedOperation(opts.feature, opts.idempotencyKey)
    }
  }
  const { baseUrl, model, key, keyNeedsReentry, timeoutMs } = loadLlmConfig()
  const configuredBaseUrl = opts.baseUrl ?? baseUrl
  const endpoint = resolveCompletionsUrl(configuredBaseUrl)
  const mdl = (opts.model?.trim() || model).trim()
  const missingConfigMessage = 'AI 模型未配置：请在「设置」页填写接口地址、模型名称和 API Key'
  if (!endpoint || !mdl) throw new AppCodedError('LLM_NOT_CONFIGURED', missingConfigMessage)
  if (!key && !isLocalLoopbackEndpoint(configuredBaseUrl)) {
    if (!keyNeedsReentry) throw new AppCodedError('LLM_NOT_CONFIGURED', missingConfigMessage)
    throw new AppCodedError(
      'LLM_NOT_CONFIGURED',
      process.platform === 'darwin'
        ? 'AI 模型未配置：密钥存储方式已更新，请在「设置」页重新填写一次 API Key 并保存'
        : 'AI 模型未配置：无法读取已保存的 API Key，请在「设置」页重新填写并保存'
    )
  }
  return {
    endpoint,
    model: mdl,
    key,
    modelKey: `${endpoint}|${mdl}`,
    timeoutMs: opts.timeoutMs ?? timeoutMs ?? DEFAULT_TIMEOUT_MS
  }
}

async function fetchCompletions(
  target: ResolvedLlmTarget,
  opts: ChatOptions,
  stream: boolean,
  includeTemperature: boolean,
  includeThinking = false,
  timeoutOverrideMs?: number
): Promise<{ res: Response; resetIdleTimer: () => void; cleanup: () => void; wasTimedOut: () => boolean }> {
  const { endpoint, model: mdl, key, hosted } = target
  const effectiveTimeoutMs = Math.max(1, timeoutOverrideMs ?? target.timeoutMs)
  const controller = new AbortController()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const resetIdleTimer = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, effectiveTimeoutMs)
  }

  const onExternalAbort = (): void => {
    controller.abort()
  }

  if (opts.signal) {
    if (opts.signal.aborted) {
      controller.abort()
    } else {
      opts.signal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }

  const cleanup = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    opts.signal?.removeEventListener('abort', onExternalAbort)
  }

  resetIdleTimer()

  const payload: Record<string, unknown> = {
    model: mdl,
    messages: opts.messages
  }
  if (includeTemperature) {
    payload.temperature = opts.temperature ?? 0.3
  }
  if (includeThinking && !hosted) {
    payload.thinking = { type: 'enabled' }
  }
  if (stream) {
    payload.stream = true
    if (hosted) payload.stream_options = { include_usage: true }
  }
  if (hosted) payload.max_tokens = opts.maxTokens ?? 4096

  try {
    const fetchFn = getRuntimeFetch()
    const requestInit: RequestInit = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(stream ? { Accept: 'text/event-stream, application/json' } : {})
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    }
    const res = hosted ? await hosted.fetch(requestInit, controller.signal) : await fetchFn(endpoint, requestInit)
    if (stream) resetIdleTimer()
    return { res, resetIdleTimer, cleanup, wasTimedOut: () => timedOut }
  } catch (err) {
    cleanup()
    if (err instanceof CommercialError && err.status === 401) throw hostedAuthError()
    throw formatNetworkError(err, timedOut, target.timeoutMs, Boolean(hosted))
  }
}

function hostedAuthError(): LlmHttpError {
  return new LlmHttpError(401, '请前往「账号与积分」登录或重新登录', undefined, true)
}

function createHostedStreamError(raw: string): Error {
  console.warn('[llm] hosted stream error:', raw.slice(0, 260))
  const code = raw.trim().toUpperCase()
  if (code.includes('INTERRUPTED')) return new Error('生成过程意外中断，请重试')
  if (code.includes('INSUFFICIENT_CREDITS')) {
    return new LlmHttpError(402, '原页积分不足，请前往「账号与积分」充值后继续使用', undefined, true)
  }
  if (code.includes('PAYLOAD_TOO_LARGE')) return new Error('请求内容过长，请缩短后重试')
  if (code.includes('RATE_LIMIT')) return new Error('当前请求过于频繁，请稍后再试')
  return new Error('云端 AI 服务暂时繁忙，请稍后重试')
}

function completionError(target: ResolvedLlmTarget, res: Response, body: string): LlmHttpError {
  if (target.hosted) {
    if (res.status === 401) return hostedAuthError()
    if (res.status === 402) {
      target.hosted.balanceChanged()
      return new LlmHttpError(402, '原页积分不足，请前往「账号与积分」充值后继续使用', undefined, true)
    }
    const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'))
    const snippet = body.replace(/\s+/g, ' ').trim().slice(0, 260)
    if (snippet) console.warn(`[llm] hosted HTTP ${res.status}:`, snippet)
    if (res.status === 413 || snippet.includes('PAYLOAD_TOO_LARGE')) {
      return new LlmHttpError(res.status, '请求内容过长，请缩短后重试', undefined, true)
    }
    if (res.status === 429) {
      return new LlmHttpError(429, '当前请求过于频繁，请稍后再试', retryAfterMs, true)
    }
    if (res.status >= 500 || snippet.includes('UPSTREAM_FAILED')) {
      return new LlmHttpError(res.status, '云端 AI 服务暂时繁忙，请稍后重试', retryAfterMs, true)
    }
    return new LlmHttpError(res.status, '云端 AI 请求失败，请稍后重试', retryAfterMs, true)
  }
  return formatHttpError(res.status, body, parseRetryAfterMs(res.headers.get('retry-after')))
}

function syncHostedBalance(target: ResolvedLlmTarget, res: Response, embedded: unknown): void {
  if (!target.hosted) return
  const fields = embedded && typeof embedded === 'object' ? Object.entries(embedded) : []
  const raw = res.headers.get('x-insitu-balance-remaining') ??
    fields.find(([key]) => key.toLowerCase() === 'x-insitu-balance-remaining')?.[1]
  const parsed = typeof raw === 'number' || (typeof raw === 'string' && raw.trim()) ? Number(raw) : NaN
  target.hosted.balanceChanged(Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined)
}

const POLL_202_DELAYS_MS = [600, 1000, 1500, 2000, 2500, 3000, 3000, 3000]

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    const abortErr = new Error('已取消生成')
    abortErr.name = 'AbortError'
    return Promise.reject(abortErr)
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      const abortErr = new Error('已取消生成')
      abortErr.name = 'AbortError'
      reject(abortErr)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** OpenAI 兼容协议的 chat/completions 客户端（任何兼容 provider 通用） */
export async function chat(opts: ChatOptions): Promise<string> {
  let target = resolveLlmTarget(opts)
  const timeoutMs = target.timeoutMs
  const retryState = {
    includeTemp: !target.hosted && !modelsWithoutTemperature.has(target.modelKey),
    includeThinking: Boolean(opts.thinking) && !target.hosted && !modelsWithoutThinking.has(target.modelKey)
  }
  let paramRetries = 0
  let poll202Count = 0
  let rotatedFailed202 = false
  const deadline = Date.now() + timeoutMs

  while (true) {
    const remainingBeforeFetch = deadline - Date.now()
    if (remainingBeforeFetch <= 0) {
      throw formatNetworkError(new Error('timeout'), true, timeoutMs, Boolean(target.hosted))
    }
    const { res, cleanup, wasTimedOut } = await fetchCompletions(
      target,
      opts,
      false,
      retryState.includeTemp,
      retryState.includeThinking,
      remainingBeforeFetch
    )
    let pending202DelayMs = 0
    try {
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        if (paramRetries < 2 && handleUnsupportedParamRetry(target, res.status, body, retryState)) {
          paramRetries++
          continue
        }
        throw completionError(target, res, body)
      }
      const data = (await res.json()) as {
        status?: unknown
        headers?: unknown
        choices?: { message?: { content?: unknown }; text?: unknown }[]
      }
      if (res.status === 202) {
        const opStatus = typeof data.status === 'string' ? data.status : 'unknown'
        if (opStatus === 'reserved' || opStatus === 'running') {
          const delayMs = POLL_202_DELAYS_MS[poll202Count]
          const remainingMs = deadline - Date.now()
          if (delayMs !== undefined && remainingMs > delayMs) {
            poll202Count++
            pending202DelayMs = delayMs
          } else {
            throw new LlmHttpError(
              503,
              '云端 AI 请求尚未完成，请稍后重试',
              undefined,
              Boolean(target.hosted),
              false
            )
          }
        } else if (opStatus === 'failed' && target.hosted && !rotatedFailed202) {
          rotatedFailed202 = true
          poll202Count = 0
          target = resolveLlmTarget({ ...opts, idempotencyKey: undefined })
          continue
        } else {
          throw new LlmHttpError(
            503,
            '云端 AI 请求尚未完成，请稍后重试',
            undefined,
            Boolean(target.hosted),
            opStatus === 'failed'
          )
        }
      } else {
        syncHostedBalance(target, res, data.headers)
        const rawContent =
          extractMessageContent(data.choices?.[0]?.message?.content) ||
          (typeof data.choices?.[0]?.text === 'string' ? data.choices[0].text : '')
        const content = stripThinkingBlocks(rawContent)
        if (!content) throw new Error('AI 未返回有效内容，请检查模型设置或稍后重试')
        return content
      }
    } catch (err) {
      if (wasTimedOut() || isAbortError(err)) {
        throw formatNetworkError(err, wasTimedOut(), timeoutMs, Boolean(target.hosted))
      }
      throw err
    } finally {
      cleanup()
    }
    if (pending202DelayMs > 0) {
      await sleepWithSignal(pending202DelayMs, opts.signal)
    }
  }
}

/** 流式 chat/completions（SSE）；若服务端不支持流式而直接返回 JSON，则自动无缝回退解析 */
export async function chatStream(opts: ChatStreamOptions): Promise<string> {
  const target = resolveLlmTarget(opts)
  const timeoutMs = target.timeoutMs
  const retryState = {
    includeTemp: !target.hosted && !modelsWithoutTemperature.has(target.modelKey),
    includeThinking: Boolean(opts.thinking) && !target.hosted && !modelsWithoutThinking.has(target.modelKey)
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const { res, resetIdleTimer, cleanup, wasTimedOut } = await fetchCompletions(
      target,
      opts,
      true,
      retryState.includeTemp,
      retryState.includeThinking
    )
    try {
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        if (handleUnsupportedParamRetry(target, res.status, body, retryState)) continue
        throw completionError(target, res, body)
      }

      const contentType = res.headers.get('content-type') ?? ''
      if (contentType.includes('application/json') || !res.body) {
        const data = (await res.json()) as {
          headers?: unknown
          choices?: { message?: { content?: unknown; reasoning_content?: unknown }; text?: unknown }[]
        }
        syncHostedBalance(target, res, data.headers)
        const rawReasoning = extractMessageContent(data.choices?.[0]?.message?.reasoning_content).trim()
        if (rawReasoning) opts.onReasoningDelta?.(rawReasoning, rawReasoning)
        const rawContent =
          extractMessageContent(data.choices?.[0]?.message?.content) ||
          (typeof data.choices?.[0]?.text === 'string' ? data.choices[0].text : '')
        const content = stripThinkingBlocks(rawContent)
        if (!content) {
          if (rawReasoning) throw new Error('深度思考已耗尽输出上限，未生成正文回复，请尝试关闭深度思考或缩短问题后重试')
          throw new Error('AI 未返回有效内容，请检查模型设置或稍后重试')
        }
        opts.onDelta?.(content, content)
        return content
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let accumulated = ''
      let accumulatedReasoning = ''
      let streamError = ''
      let billingHeaders: unknown

      const processLine = (rawLine: string): void => {
        const line = rawLine.trim()
        if (!line || line.startsWith(':')) return
        if (!line.startsWith('data:')) return
        const payload = line.slice(5).trim()
        if (!payload || payload === '[DONE]') return
        try {
          const parsed = JSON.parse(payload) as {
            choices?: {
              delta?: { content?: unknown; reasoning_content?: unknown }
              message?: { content?: unknown; reasoning_content?: unknown }
              text?: unknown
            }[]
            headers?: unknown
            error?: { message?: unknown } | string
          }
          billingHeaders = parsed.headers ?? billingHeaders
          if (parsed.error) {
            streamError =
              typeof parsed.error === 'string'
                ? parsed.error
                : typeof parsed.error.message === 'string'
                  ? parsed.error.message
                  : JSON.stringify(parsed.error)
          }
          const choice = parsed.choices?.[0]
          const reasoningPiece =
            extractMessageContent(choice?.delta?.reasoning_content) ||
            extractMessageContent(choice?.message?.reasoning_content)
          if (reasoningPiece) {
            accumulatedReasoning += reasoningPiece
            opts.onReasoningDelta?.(reasoningPiece, accumulatedReasoning)
          }
          const piece =
            extractMessageContent(choice?.delta?.content) ||
            extractMessageContent(choice?.message?.content) ||
            (typeof choice?.text === 'string' ? choice.text : '')
          if (piece) {
            accumulated += piece
            opts.onDelta?.(piece, accumulated)
          }
        } catch {
          // 忽略非标准 SSE 注释或半包事件
        }
      }

      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        resetIdleTimer()
        buffer += decoder.decode(value, { stream: true })
        let idx = buffer.indexOf('\n')
        while (idx !== -1) {
          processLine(buffer.slice(0, idx))
          buffer = buffer.slice(idx + 1)
          idx = buffer.indexOf('\n')
        }
      }
      buffer += decoder.decode()
      if (buffer.trim()) {
        for (const line of buffer.split('\n')) processLine(line)
      }

      syncHostedBalance(target, res, billingHeaders)
      if (target.hosted && streamError) {
        const err = createHostedStreamError(streamError)
        if (getAppErrorCode(err) === 'CREDITS_EXHAUSTED') target.hosted.balanceChanged()
        throw err
      }
      const content = stripThinkingBlocks(accumulated)
      if (!content) {
        if (streamError) {
          console.warn('[llm] stream error:', streamError.slice(0, 260))
          throw new Error('AI 服务返回异常，请稍后重试')
        }
        if (accumulatedReasoning.trim()) {
          throw new Error('深度思考已耗尽输出上限，未生成正文回复，请尝试关闭深度思考或缩短问题后重试')
        }
        throw new Error('AI 未返回有效内容，请检查模型设置或稍后重试')
      }
      return content
    } catch (err) {
      if (wasTimedOut() || isAbortError(err)) {
        throw formatNetworkError(err, wasTimedOut(), timeoutMs, Boolean(target.hosted))
      }
      throw err
    } finally {
      cleanup()
    }
  }
  throw new Error('AI 请求失败')
}

/* ============ 文档定位生成（/init 式全篇预读） ============ */

const PROFILE_SAMPLE_MAX_CHARS = 12_000

const PROFILE_PROMPT = `你是一位文档分析助手。请快速通读以下英文文档内容，输出一份精炼、严格的 JSON 文档定位。
只输出 JSON 本身，不要输出任何解释文字，不要使用 markdown 代码块：
{
  "title": "文档标题",
  "domain": "领域分类，如 '生命科学 · 植物生理'",
  "summary": "2~3 句话概述全文核心内容",
  "audience": "目标读者",
  "style": "文体，如 '学术综述' / '科普' / '新闻'",
  "keyTerms": [{"en": "英文术语", "zh": "推荐统一译法", "note": "简短解释"}],
  "outline": [{"gist": "主要章节或主题的一句话概括"}]
}
要求：keyTerms 选 5~15 个对翻译与理解最重要的术语；outline 提炼 3~12 条全文主要章节/结构脉络即可，不要逐段罗列。`

/** 为文档定位做首/中/尾分层采样，控制输入体积以降低首字延迟并覆盖全文结构 */
export function sampleTextForProfile(fullText: string, maxChars: number = PROFILE_SAMPLE_MAX_CHARS): string {
  const cleaned = fullText.replace(/\n{3,}/g, '\n\n').trim()
  if (cleaned.length <= maxChars) return cleaned
  const headBudget = Math.floor(maxChars * 0.55)
  const midBudget = Math.floor(maxChars * 0.25)
  const tailBudget = Math.max(0, maxChars - headBudget - midBudget)
  const tailStart = cleaned.length - tailBudget
  if (tailStart - headBudget <= midBudget) return cleaned.slice(0, maxChars)
  const midStart = Math.floor((headBudget + tailStart - midBudget) / 2)
  const head = cleaned.slice(0, headBudget).trimEnd()
  const mid = cleaned.slice(midStart, midStart + midBudget).trim()
  const tail = cleaned.slice(tailStart).trimStart()
  return `${head}\n\n[...省略部分正文...]\n\n${mid}\n\n[...省略部分正文...]\n\n${tail}`
}

/** 容错解析 LLM 返回的 JSON（剥离思考块、markdown fence 或前后附加说明） */
export function parseJsonLoose(text: string): unknown {
  const cleaned = stripThinkingBlocks(text).trim()
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const primary = (fence ? fence[1] : cleaned).trim()
  try {
    return JSON.parse(primary)
  } catch (firstErr) {
    const startObj = primary.indexOf('{')
    const endObj = primary.lastIndexOf('}')
    if (startObj !== -1 && endObj > startObj) {
      try {
        return JSON.parse(primary.slice(startObj, endObj + 1))
      } catch {
        // 继续尝试数组提取
      }
    }
    const startArr = primary.indexOf('[')
    const endArr = primary.lastIndexOf(']')
    if (startArr !== -1 && endArr > startArr) {
      return JSON.parse(primary.slice(startArr, endArr + 1))
    }
    throw firstErr
  }
}

export async function generateProfile(fullText: string, signal?: AbortSignal): Promise<DocProfile> {
  const sampled = sampleTextForProfile(fullText)
  const { model: translateModel } = getTranslationBehavior()
  let lastErr: unknown
  let idempotencyKey = randomUUID()
  for (let attempt = 0; attempt < 2; attempt++) {
    let raw = ''
    try {
      raw = await chat({
        feature: 'profile',
        maxTokens: 2048,
        idempotencyKey,
        messages: [
          { role: 'system', content: PROFILE_PROMPT },
          { role: 'user', content: sampled }
        ],
        ...(translateModel ? { model: translateModel } : {}),
        temperature: 0.2,
        ...(signal ? { signal } : {})
      })
    } catch (err) {
      if (isNonRetryableLlmError(err)) throw err
      if (shouldRotateIdempotencyKey(err)) idempotencyKey = randomUUID()
      lastErr = err
      continue
    }
    try {
      return normalizeDocProfile(parseJsonLoose(raw))
    } catch (err) {
      // 上游已返回 200 但 JSON 损坏时，换新幂等键重跑以免重放坏结果
      idempotencyKey = randomUUID()
      lastErr = err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('文档定位生成失败')
}

/* ============ 逐句切分（与翻译 prompt 对齐用） ============ */

export function splitSentences(text: string): string[] {
  const t = text.trim()
  if (!t) return []
  // Markdown 标题整段视为一句
  if (/^#{1,6}\s/.test(t)) return [t]
  // 学术与常见缩写保护：Mr. Dr. Fig. e.g. i.e. et al. Tab. Sec. 等不参与断句（用占位符替换句点）
  const guarded = t
    .replace(/\b(e\.g|i\.e)\.\s/gi, (_, abbr: string) => `${abbr.replace(/\./g, '․')}․ `)
    .replace(
      /\b(Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|Fig|Figs|Eq|Eqs|No|Nos|Tab|Tabs|Sec|Secs|Ref|Refs|Vol|pp|Ch|App|al|cf|ca|Inc|Ltd|Co|Corp|Dept|Univ|Est|Approx)\.\s/gi,
      '$1․ '
    )
  // 按句末标点 + 后续大写开头切分（避免小数、缩写误切）
  const parts = guarded.split(/(?<=[.!?])\s+(?=[A-Z"'(\[])/g)
  return parts
    .map((s) => s.replace(/․/g, '.').trim())
    .filter(Boolean)
}

/**
 * 判断文本是否不含待翻译英文词（空串、纯数字/标点/符号/中文、或纯 URL/邮箱）。
 * 命中时直接保留原文，跳过无意义的 LLM 调用。
 */
export function isUntranslatableText(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return true
  if (!/[A-Za-z]/.test(trimmed)) return true
  if (/^(?:https?:\/\/\S+|www\.\S+|mailto:\S+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,})$/i.test(trimmed)) {
    return true
  }
  return false
}

function joinTranslatedSegments(parts: string[]): string {
  let out = ''
  for (const raw of parts) {
    const seg = raw.trim()
    if (!seg) continue
    if (!out) {
      out = seg
      continue
    }
    const needSpace = /[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(seg)
    out += (needSpace ? ' ' : '') + seg
  }
  return out
}

function formatParagraphTags(en: string, context: { layoutType?: LayoutType; origin?: 'text' | 'ocr' }): string {
  const tags: string[] = []
  if (/^#{1,6}\s/.test(en.trim()) || context.layoutType === 'title') tags.push('标题')
  else if (context.layoutType === 'figure-caption') tags.push('图注')
  else if (context.layoutType === 'table-cell') tags.push('表格单元格')
  if (context.origin === 'ocr') tags.push('OCR')
  return tags.length > 0 ? ` (${tags.join(' / ')})` : ''
}

function normalizeSentencesArray(value: unknown): string[] {
  if (typeof value === 'string') {
    const s = value.trim()
    return s ? [s] : []
  }
  if (!Array.isArray(value)) return []
  return value.map((s) => String(s ?? '').trim()).filter(Boolean)
}

function parseEntryId(rawId: unknown): number | null {
  if (typeof rawId === 'number' && Number.isInteger(rawId)) return rawId
  if (typeof rawId === 'string') {
    const match = rawId.trim().match(/\d+/)
    if (match) return Number(match[0])
  }
  return null
}

/* ============ 逐段翻译与多段批量翻译（术语统一，编号逐句对齐） ============ */

export interface TranslateResult {
  /** 逐句译文；数量与 splitSentences(en) 一致时可做句子级联动；回退时仅 1 条整段译文 */
  sentences: string[]
}

export interface BatchTranslateItem {
  /** 批次内 1-based 编号 */
  id: number
  en: string
  enSentences: string[]
  layoutType?: LayoutType
  origin?: 'text' | 'ocr'
}

export interface BatchTranslateOutput {
  matched: Map<number, TranslateResult>
  unmatchedIds: number[]
}

/** 批量翻译响应结构损坏或无法解析时抛出，调用方可精准降级为单段翻译 */
export class BatchFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BatchFormatError'
  }
}

/** 将译文风格枚举映射为翻译系统提示词描述 */
export function resolveTranslationStyleInstruction(style: TranslateStyle): string {
  switch (style) {
    case 'natural':
      return '译文偏重自然流畅的中文表达，减少生硬翻译腔，读起来像原生中文书刊'
    case 'concise':
      return '译文偏重简洁直译，尽量贴近英文原句结构与语序，便于逐句对照精读'
    default:
      return '中文要符合教材/论文的严谨专业表达，避免逐词硬译'
  }
}

function buildCustomTranslationSection(customPrompt: string): string {
  const trimmed = customPrompt.trim()
  return trimmed ? `\n【用户补充翻译要求】\n${trimmed}` : ''
}

const COMMON_TRANSLATION_RULES = `你是专业译者，将英文文档内容译为适合直接放回原版面的中文。
【通用翻译原则】
1. 严格遵循下方术语表中的译法，保持全文术语与指代统一；
2. 尽量保持原文的数字、单位、缩写、变量名、专有名词、换行语义与 Markdown 标题的 # 前缀；译文长度尽量适配原版面区域；
3. 标题、图注与图表短标签采用简洁的出版物式译法，不补充解释性句子；表格单元格仅翻译该单元格内容并保持简洁紧凑，不补充其他列内容或多余句末标点；
4. 标注(OCR)的内容如有明显识别错字，结合上下文做最小修正，不臆造原文。`

const SINGLE_TASK_INSTRUCTION =
  '将下方英文内容直接译为中文（若首行带有 (标题)/(图注)/(表格单元格)/(OCR) 标签仅作译法参考，不要输出标签）；只输出中文译文本身，不要加引号、编号或任何解释。'

const MULTI_TASK_INSTRUCTION = `下方英文已按 (1)(2)... 预切分句子，请严格按输入编号逐句翻译，sentences 数组长度必须与输入句数完全一致（若首行带有类型标签仅作译法参考，不要输出标签）。
只输出严格 JSON，无任何解释、无 markdown 代码块：
{"sentences": ["第1句译文", "第2句译文"]}`

const BATCH_TASK_INSTRUCTION = `将下方按 [P编号] 分组的英文段落逐句译为中文；严格按输入的 [P编号] 与句号 (1)(2)... 一一对应翻译，每段 sentences 数组长度必须等于该段输入的句数；注意结合标注(标题)/(图注)/(表格单元格)/(OCR)适配版面。
只输出严格 JSON，无任何解释、无 markdown 代码块：
{"paragraphs":[{"id":1,"sentences":["第1句译文"]},{"id":2,"sentences":["第1句译文","第2句译文"]}]}`

const LABELS_TASK_INSTRUCTION = `下面是论文图表中的短标签（轴标、图例、表头、节点名），请逐条译为简洁中文；严格按编号输出，条数与输入一致，译文尽量短以便排进图中。
只输出严格 JSON，无任何解释、无 markdown 代码块：
{"items": ["译文1", "译文2"]}`

/** 按“全局静态规则 → 译文风格 → 文档级定位与术语 → 任务输出格式”拼接 system prompt，最大化上游前缀缓存命中 */
function buildTranslationSystemPrompt(
  profile: DocProfile,
  styleRule: string,
  customSection: string,
  taskInstruction: string
): string {
  const terms = [...new Set(
    profile.keyTerms
      .map((t) => ({ en: t.en.trim(), zh: t.zh.trim() }))
      .filter((t) => t.en && t.zh)
      .map((t) => `${t.en} = ${t.zh}`)
  )]
    .sort((a, b) => a.toLocaleLowerCase().localeCompare(b.toLocaleLowerCase()))
    .join('；')
  return `${COMMON_TRANSLATION_RULES}
【译文风格】${styleRule}${customSection}
【文档定位】领域：${profile.domain}；文体：${profile.style}；概述：${profile.summary}
【术语表】${terms || '（无）'}
【输出格式】
${taskInstruction}`
}

export async function translateParagraph(
  en: string,
  profile: DocProfile,
  context: { layoutType?: LayoutType; origin?: 'text' | 'ocr'; signal?: AbortSignal; idempotencyKey?: string } = {}
): Promise<TranslateResult> {
  if (isUntranslatableText(en)) {
    return { sentences: [en.trim()] }
  }

  const behavior = getTranslationBehavior()
  const modelOverride = behavior.model ? { model: behavior.model } : {}
  const hostedOptions = {
    feature: 'translate',
    maxTokens: 1024,
    ...(context.idempotencyKey ? { idempotencyKey: context.idempotencyKey } : {})
  } as const
  const signalOption = context.signal ? { signal: context.signal } : {}
  const styleRule = resolveTranslationStyleInstruction(behavior.style)
  const customSection = buildCustomTranslationSection(behavior.customPrompt)

  const enSentences = splitSentences(en)
  const tag = formatParagraphTags(en, context).trim()
  const singleSys = buildTranslationSystemPrompt(profile, styleRule, customSection, SINGLE_TASK_INSTRUCTION)
  const singleUser = tag ? `${tag}\n${en}` : en

  // 单句段直接输出纯译文，省去 JSON 封装与句数校验重试开销
  if (enSentences.length <= 1) {
    const zh = await chat({
      messages: [
        { role: 'system', content: singleSys },
        { role: 'user', content: singleUser }
      ],
      ...modelOverride,
      ...signalOption,
      ...hostedOptions,
      temperature: 0.3
    })
    return { sentences: [zh.trim()] }
  }

  // 多句段显式提供预切分编号，动态句数与版面标签放进 user 侧以保持 system 前缀稳定
  const numberedInput = enSentences.map((s, idx) => `(${idx + 1}) ${s}`).join('\n')
  const sys = buildTranslationSystemPrompt(profile, styleRule, customSection, MULTI_TASK_INSTRUCTION)
  const multiUser = `共 ${enSentences.length} 句${tag ? ` ${tag}` : ''}：\n${numberedInput}`

  let fallbackJoined = ''
  const tryParseExact = (raw: string): TranslateResult | null => {
    try {
      const parsed = parseJsonLoose(raw) as { sentences?: unknown }
      const list = normalizeSentencesArray(parsed?.sentences)
      if (list.length === enSentences.length) {
        return { sentences: list }
      }
      if (list.length > 0 && !fallbackJoined) {
        fallbackJoined = joinTranslatedSegments(list)
      }
    } catch {
      // 解析失败，交由重试或回退处理
    }
    return null
  }

  const raw = await chat({
    messages: [
      { role: 'system', content: sys },
      { role: 'user', content: multiUser }
    ],
    ...modelOverride,
    ...signalOption,
    ...hostedOptions,
    temperature: 0.3
  })
  const firstMatch = tryParseExact(raw)
  if (firstMatch) return firstMatch

  // 句数未对齐时仅重试一次（换新幂等键避免重放上次未对齐结果）；若仍不对齐但已有完整译文则直接回退整段，避免第 3 次冗余调用
  const retryRaw = await chat({
    messages: [
      { role: 'system', content: sys },
      {
        role: 'user',
        content: `请严格按编号 (1)~(${enSentences.length}) 一一对应输出，sentences 数组长度必须正好为 ${enSentences.length}${tag ? ` ${tag}` : ''}：\n${numberedInput}`
      }
    ],
    ...modelOverride,
    ...signalOption,
    feature: 'translate',
    maxTokens: 1024,
    temperature: 0.2
  })
  const retryMatch = tryParseExact(retryRaw)
  if (retryMatch) return retryMatch

  if (fallbackJoined) {
    return { sentences: [fallbackJoined] }
  }

  // 兜底：前两次均未解析出可用译文时，复用单句纯文本 system prompt 回退整段翻译
  const zh = await chat({
    messages: [
      { role: 'system', content: singleSys },
      { role: 'user', content: singleUser }
    ],
    ...modelOverride,
    ...signalOption,
    feature: 'translate',
    maxTokens: 1024,
    temperature: 0.3
  })
  return { sentences: [zh.trim()] }
}

/**
 * 一次请求批量翻译多个相邻段落：复用单份系统提示与上下文语境，并按段号/句号校验逐句对齐。
 * 若整个批次返回结构损坏或完全无法匹配，抛出错误由调用方降级为单段翻译。
 */
export async function translateParagraphBatch(
  items: BatchTranslateItem[],
  profile: DocProfile,
  signal?: AbortSignal,
  idempotencyKey?: string
): Promise<BatchTranslateOutput> {
  const matched = new Map<number, TranslateResult>()
  if (items.length === 0) return { matched, unmatchedIds: [] }

  const behavior = getTranslationBehavior()
  const modelOverride = behavior.model ? { model: behavior.model } : {}
  const styleRule = resolveTranslationStyleInstruction(behavior.style)
  const customSection = buildCustomTranslationSection(behavior.customPrompt)
  const sys = buildTranslationSystemPrompt(profile, styleRule, customSection, BATCH_TASK_INSTRUCTION)

  const user = items
    .map((item) => {
      const header = `[P${item.id}]${formatParagraphTags(item.en, item)}`
      const lines = item.enSentences.map((s, idx) => `(${idx + 1}) ${s}`).join('\n')
      return `${header}\n${lines}`
    })
    .join('\n\n')

  const totalEnChars = items.reduce((sum, item) => sum + item.en.length, 0)
  const totalSentences = items.reduce((sum, item) => sum + item.enSentences.length, 0)
  // 常规/首屏小批保持 2048，预热后的大体积批次按中英压缩比适度放宽上限，避免截断同时控制预扣体积
  const batchMaxTokens =
    totalEnChars > 1800 || totalSentences > 24
      ? Math.min(3584, Math.max(2048, Math.ceil(totalEnChars * 0.9) + items.length * 36))
      : 2048

  const raw = await chat({
    messages: [
      { role: 'system', content: sys },
      { role: 'user', content: user }
    ],
    ...modelOverride,
    feature: 'translate',
    maxTokens: batchMaxTokens,
    temperature: 0.25,
    ...(signal ? { signal } : {}),
    ...(idempotencyKey ? { idempotencyKey } : {})
  })

  let parsed: { paragraphs?: unknown; items?: unknown } | unknown[]
  try {
    parsed = parseJsonLoose(raw) as { paragraphs?: unknown; items?: unknown } | unknown[]
  } catch {
    throw new BatchFormatError('翻译结果格式异常，请重试')
  }
  const rawEntries = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.paragraphs)
      ? parsed.paragraphs
      : Array.isArray(parsed?.items)
        ? parsed.items
        : null

  if (!rawEntries || rawEntries.length === 0) {
    throw new BatchFormatError('批量翻译返回格式不正确')
  }

  const byId = new Map<number, string[]>()
  const positional: string[][] = []
  for (const entry of rawEntries) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as { id?: unknown; sentences?: unknown; zh?: unknown; text?: unknown }
    const sentences = normalizeSentencesArray(rec.sentences ?? rec.zh ?? rec.text)
    if (sentences.length === 0) continue
    const id = parseEntryId(rec.id)
    if (id !== null && !byId.has(id)) {
      byId.set(id, sentences)
    }
    positional.push(sentences)
  }

  const usePositionalFallback = byId.size === 0 && positional.length === items.length
  const unmatchedIds: number[] = []

  items.forEach((item, idx) => {
    const sentences = usePositionalFallback ? positional[idx] : byId.get(item.id)
    if (!sentences || sentences.length === 0) {
      unmatchedIds.push(item.id)
      return
    }
    if (item.enSentences.length <= 1) {
      matched.set(item.id, { sentences: [joinTranslatedSegments(sentences)] })
      return
    }
    if (sentences.length === item.enSentences.length) {
      matched.set(item.id, { sentences })
      return
    }
    // 模型已产出完整译文但句数与预切分存在轻微偏差时，直接保留整段译文，避免丢弃 4x 输出再重译 2~3 次
    const joined = joinTranslatedSegments(sentences)
    const minReasonableLen = Math.max(4, Math.floor(item.en.trim().length * 0.12))
    if (joined.length >= minReasonableLen && (sentences.length >= Math.ceil(item.enSentences.length / 2) || joined.length >= Math.floor(item.en.trim().length * 0.22))) {
      matched.set(item.id, { sentences: [joined] })
      return
    }
    unmatchedIds.push(item.id)
  })

  if (matched.size === 0) {
    throw new BatchFormatError('批量翻译未匹配到有效段落译文')
  }

  return { matched, unmatchedIds }
}

/* ============ 图内短标签批量翻译（图表轴标、图例、OCR 碎片） ============ */

/** 一次请求翻译一组短标签，按编号返回；个别缺失的返回空串（调用方保留原文）。
 * 响应结构不完整时抛错，由调用方回退到逐条翻译。 */
export async function translateLabels(
  labels: string[],
  profile: DocProfile,
  signal?: AbortSignal,
  idempotencyKey?: string
): Promise<string[]> {
  if (labels.length === 0) return []
  const behavior = getTranslationBehavior()
  const modelOverride = behavior.model ? { model: behavior.model } : {}
  const styleRule = resolveTranslationStyleInstruction(behavior.style)
  const customSection = buildCustomTranslationSection(behavior.customPrompt)
  const sys = buildTranslationSystemPrompt(profile, styleRule, customSection, LABELS_TASK_INSTRUCTION)
  const user = labels.map((l, i) => `${i + 1}. ${l}`).join('\n')
  const raw = await chat({
    messages: [
      { role: 'system', content: sys },
      { role: 'user', content: user }
    ],
    ...modelOverride,
    feature: 'translate',
    maxTokens: 2048,
    temperature: 0.2,
    ...(signal ? { signal } : {}),
    ...(idempotencyKey ? { idempotencyKey } : {})
  })
  try {
    const parsed = parseJsonLoose(raw) as { items?: unknown }
    if (Array.isArray(parsed.items) && parsed.items.length === labels.length) {
      return parsed.items.map((s) => String(s ?? '').trim())
    }
  } catch {
    // 批量响应格式错误时抛出，让调用方回退到正文批量/逐条翻译；不能把整批
    // 标签静默标记为“已完成”，否则这些段落会永久保持英文且无法续翻。
  }
  throw new BatchFormatError('短标签翻译返回格式不正确')
}
