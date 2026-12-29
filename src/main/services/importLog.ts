import { app } from 'electron'
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'

export type ImportLogLevel = 'WARN' | 'ERROR'

export type ImportLogStage =
  | 'convert'
  | 'parse'
  | 'pdf-parse-fallback'
  | 'save'
  | 'background-translate'

export interface ImportLogContext {
  docId?: string
  filePath?: string
  folderId?: string
  /** 可选覆盖日志根目录（用于测试隔离） */
  userDataDir?: string
  /** 可选覆盖单文件轮转上限字节数（用于测试） */
  maxBytes?: number
}

const MAX_IMPORT_LOG_BYTES = 512 * 1024
const MAX_MESSAGE_CHARS = 1000
const MAX_STACK_LINES = 12

/** 返回主进程导入诊断日志文件路径（userData/logs/import.log） */
export function getImportLogPath(userDataDir?: string): string {
  const baseDir = userDataDir ?? app.getPath('userData')
  return join(baseDir, 'logs', 'import.log')
}

function sanitizeInline(value: string, maxLen = MAX_MESSAGE_CHARS): string {
  const compact = value.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  if (compact.length <= maxLen) return compact
  return `${compact.slice(0, Math.max(0, maxLen - 1))}…`
}

function quoteField(value: string, maxLen = MAX_MESSAGE_CHARS): string {
  return JSON.stringify(sanitizeInline(value, maxLen))
}

interface ExtractedErrorInfo {
  name: string
  code?: string
  syscall?: string
  message: string
  stackLines: string[]
}

function extractErrorInfo(err: unknown): ExtractedErrorInfo {
  if (err instanceof Error) {
    const nodeErr = err as NodeJS.ErrnoException
    const code = typeof nodeErr.code === 'string' && nodeErr.code.trim() ? nodeErr.code.trim() : undefined
    const syscall =
      typeof nodeErr.syscall === 'string' && nodeErr.syscall.trim() ? nodeErr.syscall.trim() : undefined
    const stackLines = (err.stack ?? '')
      .split(/\r?\n/)
      .slice(1)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, MAX_STACK_LINES)
    return {
      name: err.name || 'Error',
      code,
      syscall,
      message: err.message || err.name || '未知错误',
      stackLines
    }
  }
  return {
    name: typeof err,
    message: String(err ?? '未知错误'),
    stackLines: []
  }
}

/** 将底层导入异常整理为适合界面展示的中文错误文案（读取权限类错误附带排查提示） */
export function formatImportErrorMessage(
  err: unknown,
  stage: ImportLogStage = 'convert',
  platform: NodeJS.Platform = process.platform
): string {
  const info = extractErrorInfo(err)
  const rawMessage = sanitizeInline(info.message)
  const permCode =
    info.code === 'EPERM' || info.code === 'EACCES'
      ? info.code
      : /\b(EPERM|EACCES)\b/.exec(rawMessage)?.[1]

  if (permCode && (stage === 'convert' || stage === 'parse')) {
    return platform === 'darwin'
      ? `无权读取文件（${permCode}），请在系统「隐私与安全性 → 文件与文件夹」允许访问，或将文件移至「文稿」目录后重试`
      : `无权读取文件（${permCode}），请检查文件读取权限或确认文件未被其他程序占用`
  }

  if (stage === 'parse') {
    if (info.name === 'PasswordException' || /password/i.test(rawMessage)) {
      return '该 PDF 文件已加密，暂不支持导入，请解除密码保护后重试'
    }
    if (info.name === 'InvalidPDFException' || /invalid pdf/i.test(rawMessage)) {
      return 'PDF 文件已损坏或不是有效的 PDF，请确认文件完整后重试'
    }
  }

  return rawMessage || '导入失败'
}

/** 构造单条导入诊断日志文本（仅包含阶段、路径、错误码与精简堆栈，不记录密钥或文档正文） */
export function formatImportLogEntry(
  level: ImportLogLevel,
  stage: ImportLogStage,
  ctx: ImportLogContext,
  err: unknown,
  now: Date = new Date()
): string {
  const info = extractErrorInfo(err)
  const fields: string[] = []

  if (ctx.filePath) {
    fields.push(`file=${quoteField(basename(ctx.filePath), 240)}`)
    const ext = extname(ctx.filePath).toLowerCase()
    if (ext) fields.push(`ext=${quoteField(ext, 32)}`)
    fields.push(`path=${quoteField(ctx.filePath, 512)}`)
    try {
      const st = statSync(ctx.filePath)
      fields.push(`size=${st.size}`)
    } catch {
      // 文件不可访问或不存在时忽略体积读取
    }
  }
  if (ctx.docId) fields.push(`docId=${quoteField(ctx.docId, 80)}`)
  if (ctx.folderId) fields.push(`folderId=${quoteField(ctx.folderId, 80)}`)
  if (info.code) fields.push(`code=${quoteField(info.code, 40)}`)
  if (info.syscall) fields.push(`syscall=${quoteField(info.syscall, 40)}`)
  fields.push(`error=${quoteField(`${info.name}: ${info.message}`)}`)

  const header = `[${now.toISOString()}] [${level}] [${stage}] ${fields.join(' ')}`
  if (info.stackLines.length === 0) {
    return `${header}\n`
  }
  return `${header}\n${info.stackLines.map((line) => `  ${line}`).join('\n')}\n`
}

function rotateLogIfNeeded(logPath: string, maxBytes: number): void {
  let size = 0
  try {
    size = statSync(logPath).size
  } catch {
    return
  }
  if (size < maxBytes) return
  const backupPath = `${logPath}.1`
  try {
    rmSync(backupPath, { force: true })
    renameSync(logPath, backupPath)
  } catch {
    // 轮转失败时跳过，避免阻塞日志写入
  }
}

function appendImportLog(
  level: ImportLogLevel,
  stage: ImportLogStage,
  ctx: ImportLogContext,
  err: unknown
): void {
  try {
    const logPath = getImportLogPath(ctx.userDataDir)
    mkdirSync(dirname(logPath), { recursive: true })
    const maxBytes =
      typeof ctx.maxBytes === 'number' && Number.isFinite(ctx.maxBytes) && ctx.maxBytes > 0
        ? ctx.maxBytes
        : MAX_IMPORT_LOG_BYTES
    rotateLogIfNeeded(logPath, maxBytes)
    const entry = formatImportLogEntry(level, stage, ctx, err)
    appendFileSync(logPath, entry, 'utf-8')
  } catch {
    // 诊断日志写入失败不应影响正常导入或报错返回
  }
}

export function recordImportError(stage: ImportLogStage, ctx: ImportLogContext, err: unknown): void {
  appendImportLog('ERROR', stage, ctx, err)
}

export function recordImportWarning(stage: ImportLogStage, ctx: ImportLogContext, err: unknown): void {
  appendImportLog('WARN', stage, ctx, err)
}
