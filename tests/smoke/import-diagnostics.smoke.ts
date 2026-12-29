// 冒烟测试：导入失败诊断日志落盘、轮转、权限错误提示与错误 Toast 停留时长/交互控制
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  formatImportErrorMessage,
  formatImportLogEntry,
  getImportLogPath,
  recordImportError,
  recordImportWarning
} from '../../src/main/services/importLog.ts'
import { importFile } from '../../src/main/services/importer.ts'
import {
  DEFAULT_TOAST_DURATION_MS,
  ERROR_TOAST_DURATION_MS,
  MAX_TOAST_DURATION_MS,
  dismissToast,
  pauseToastTimer,
  resolveToastDuration,
  resumeToastTimer,
  toast,
  toastState
} from '../../src/renderer/src/utils/toast.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

const workDir = mkdtempSync(join(tmpdir(), 'bilingual-reader-import-diag-'))
const prevUserData = process.env.READER_TEST_USER_DATA
process.env.READER_TEST_USER_DATA = workDir

try {
  // 1) 权限错误文案整理
  const epermErr = Object.assign(new Error("EPERM: operation not permitted, open '/Users/test/Downloads/a.pdf'"), {
    code: 'EPERM',
    syscall: 'open'
  })
  const macHint = formatImportErrorMessage(epermErr, 'convert', 'darwin')
  assert(
    macHint.includes('EPERM') && macHint.includes('隐私与安全性') && macHint.includes('文稿'),
    'macOS convert 阶段 EPERM 返回可读权限排查提示'
  )

  const linuxHint = formatImportErrorMessage(
    Object.assign(new Error('permission denied'), { code: 'EACCES' }),
    'parse',
    'linux'
  )
  assert(
    linuxHint.includes('EACCES') && linuxHint.includes('读取权限'),
    '非 macOS parse 阶段 EACCES 返回通用权限提示'
  )

  const saveEperm = formatImportErrorMessage(epermErr, 'save', 'darwin')
  assert(
    !saveEperm.includes('无权读取文件') && saveEperm.includes('operation not permitted'),
    'save 阶段 EPERM 不误报为源文件读取权限问题'
  )

  assert(
    formatImportErrorMessage(new Error('文件为空或无法解析出段落'), 'parse', 'darwin') ===
      '文件为空或无法解析出段落',
    '普通导入业务报错文案保持原样'
  )

  const invalidPdfErr = Object.assign(new Error('Invalid PDF structure.'), { name: 'InvalidPDFException' })
  assert(
    formatImportErrorMessage(invalidPdfErr, 'parse', 'darwin').includes('PDF 文件已损坏'),
    'parse 阶段 InvalidPDFException 转换为可读中文提示'
  )

  const passwordPdfErr = Object.assign(new Error('No password given'), { name: 'PasswordException' })
  assert(
    formatImportErrorMessage(passwordPdfErr, 'parse', 'darwin').includes('已加密'),
    'parse 阶段 PasswordException 转换为可读中文提示'
  )

  // 2) 日志格式化与文件写入（含堆栈、文件大小与无文件容错）
  const sampleFile = join(workDir, 'sample.pdf')
  writeFileSync(sampleFile, '%PDF-1.4\nnot-a-real-pdf', 'utf-8')

  const entry = formatImportLogEntry(
    'ERROR',
    'convert',
    { docId: 'doc_1', filePath: sampleFile, folderId: 'f_rmda' },
    epermErr,
    new Date('2026-12-23T12:00:00.000Z')
  )
  assert(
    entry.startsWith('[2026-12-23T12:00:00.000Z] [ERROR] [convert] ') &&
      entry.includes('file="sample.pdf"') &&
      entry.includes('ext=".pdf"') &&
      entry.includes('size=23') &&
      entry.includes('docId="doc_1"') &&
      entry.includes('folderId="f_rmda"') &&
      entry.includes('code="EPERM"') &&
      entry.includes('syscall="open"'),
    '诊断日志条目包含时间、级别、阶段、文件信息与错误码'
  )

  const logDirA = join(workDir, 'ud-a')
  recordImportWarning('pdf-parse-fallback', { userDataDir: logDirA, filePath: sampleFile }, new Error('bad xref'))
  recordImportError('parse', { userDataDir: logDirA, filePath: sampleFile, docId: 'doc_2' }, new Error('解析失败'))
  const logPathA = getImportLogPath(logDirA)
  const contentA = readFileSync(logPathA, 'utf-8')
  assert(
    contentA.includes('[WARN] [pdf-parse-fallback]') && contentA.includes('bad xref'),
    'PDF 回退警告成功落盘到 import.log'
  )
  assert(
    contentA.includes('[ERROR] [parse]') && contentA.includes('docId="doc_2"') && contentA.includes('解析失败'),
    '导入错误成功追加落盘到 import.log'
  )

  // 3) 日志超过上限自动轮转到 import.log.1
  const logDirRotate = join(workDir, 'ud-rotate')
  recordImportError(
    'convert',
    { userDataDir: logDirRotate, filePath: sampleFile, maxBytes: 120 },
    new Error('first-large-error-' + 'x'.repeat(140))
  )
  recordImportError(
    'parse',
    { userDataDir: logDirRotate, filePath: sampleFile, maxBytes: 120 },
    new Error('second-entry-after-rotate')
  )
  const rotatePath = getImportLogPath(logDirRotate)
  const backupPath = `${rotatePath}.1`
  assert(existsSync(backupPath), '日志超出阈值时生成轮转备份 import.log.1')
  assert(
    readFileSync(backupPath, 'utf-8').includes('first-large-error-') &&
      readFileSync(rotatePath, 'utf-8').includes('second-entry-after-rotate') &&
      !readFileSync(rotatePath, 'utf-8').includes('first-large-error-'),
    '轮转后旧条目留在 import.log.1，新条目写入新 import.log'
  )

  // 4) 日志路径不可写时静默兜底不抛异常
  const fileAsDir = join(workDir, 'not-a-dir')
  writeFileSync(fileAsDir, 'occupied', 'utf-8')
  let threwOnUnwritable = false
  try {
    recordImportError('convert', { userDataDir: fileAsDir }, new Error('should not crash'))
  } catch {
    threwOnUnwritable = true
  }
  assert(!threwOnUnwritable, '日志目录不可写时静默容错不影响主流程')

  // 5) 端到端 importFile 失败自动写入主进程 import.log（缺失文件 + 损坏 PDF 回退链）
  let missingRejected = false
  try {
    await importFile(join(workDir, 'missing.pdf'), 'root', { autoTranslate: false })
  } catch (err) {
    missingRejected = err instanceof Error && err.message.includes('找不到要导入的文件')
  }
  assert(missingRejected, 'importFile 缺失文件按预期抛出错误')

  let corruptMessage = ''
  try {
    await importFile(sampleFile, 'root', { autoTranslate: false })
  } catch (err) {
    corruptMessage = err instanceof Error ? err.message : ''
  }
  assert(corruptMessage.includes('PDF 文件已损坏'), 'importFile 损坏 PDF 抛出可读中文解析错误')

  const appleDoubleFile = join(workDir, '_lecture.pdf')
  const appleDoubleBytes = Buffer.alloc(64)
  Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00]).copy(appleDoubleBytes, 0)
  appleDoubleBytes.write('Mac OS X        ', 8, 'ascii')
  writeFileSync(appleDoubleFile, appleDoubleBytes)
  let appleDoubleMessage = ''
  try {
    await importFile(appleDoubleFile, 'root', { autoTranslate: false })
  } catch (err) {
    appleDoubleMessage = err instanceof Error ? err.message : ''
  }
  assert(
    appleDoubleMessage.includes('元数据占位文件'),
    'importFile 拦截 AppleDouble 占位文件并返回中文引导文案'
  )

  const runtimeLog = readFileSync(getImportLogPath(workDir), 'utf-8')
  assert(
    runtimeLog.includes('[ERROR] [convert]') && runtimeLog.includes('file="missing.pdf"'),
    'importFile 在 convert 阶段失败时写入主进程 import.log'
  )
  assert(
    runtimeLog.includes('[WARN] [pdf-parse-fallback]') &&
      runtimeLog.includes('[ERROR] [parse]') &&
      runtimeLog.includes('file="sample.pdf"'),
    '损坏 PDF 导入同时记录 pdf-parse-fallback 警告与 parse 阶段错误'
  )

  // 6) Toast 停留时长策略与错误提示暂停/恢复/手动关闭
  assert(
    resolveToastDuration('已删除') === DEFAULT_TOAST_DURATION_MS,
    '短常规提示保持 2400ms 停留时长'
  )
  assert(
    resolveToastDuration('已将 12 个文件加入「RMDA 课程资料归档与期末复习」并同步更新索引') >
      DEFAULT_TOAST_DURATION_MS,
    '较长常规提示适度延长停留时长'
  )
  assert(
    resolveToastDuration('导入失败：权限不足', { tone: 'error' }) === ERROR_TOAST_DURATION_MS,
    '短错误提示停留 6500ms'
  )
  const longError = '导入失败：RMDA_Course_Knowledge_Points(1).pdf：无权读取文件（EPERM），请在系统「隐私与安全性 → 文件与文件夹」允许访问，或将文件移至「文稿」目录后重试'
  const longErrorDuration = resolveToastDuration(longError, { tone: 'error' })
  assert(
    longErrorDuration > ERROR_TOAST_DURATION_MS && longErrorDuration <= MAX_TOAST_DURATION_MS,
    `长错误提示按长度延长至上限内（${longErrorDuration}ms）`
  )
  assert(
    resolveToastDuration('自定义', { durationMs: 99999 }) === MAX_TOAST_DURATION_MS &&
      resolveToastDuration('自定义', { durationMs: 100 }) === 1200,
    '自定义 durationMs 受安全上下限约束'
  )

  toast('导入失败：测试错误', { tone: 'error', durationMs: 4000 })
  assert(toastState.show && toastState.tone === 'error' && toastState.timer !== null, '错误 toast 状态与定时器正常激活')

  pauseToastTimer()
  assert(toastState.show && toastState.timer === null, '悬停暂停后清除自动消失定时器并保持显示')

  resumeToastTimer()
  assert(toastState.show && toastState.timer !== null, '移出后恢复自动消失定时器')

  dismissToast()
  assert(!toastState.show && toastState.timer === null, '手动关闭立即隐藏 toast 并清理定时器')

  console.log('\nALL IMPORT DIAGNOSTICS SMOKE TESTS PASSED')
} finally {
  dismissToast()
  if (prevUserData === undefined) delete process.env.READER_TEST_USER_DATA
  else process.env.READER_TEST_USER_DATA = prevUserData
  rmSync(workDir, { recursive: true, force: true })
}
