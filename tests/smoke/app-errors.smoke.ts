// 冒烟测试：验证跨进程结构化错误码契约（IPC 编解码、docstore 持久化规范化、实时翻译同步）与 diff 自检规则
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ipcMain } from 'electron'
import {
  AppCodedError,
  encodeIpcError,
  getAppErrorCode,
  isAiConfigOrAuthErrorCode,
  parseIpcError
} from '../../src/shared/appErrors.ts'
import type { DocData } from '../../src/shared/types.ts'
import { handleIpcWithErrorCode } from '../../src/main/ipc/validators.ts'
import { CommercialError } from '../../src/main/services/commercial/client.ts'
import { isNonRetryableLlmError, LlmHttpError } from '../../src/main/services/llm.ts'
import * as docstore from '../../src/main/storage/docstore.ts'
import { applyLiveTranslationEvent } from '../../src/renderer/src/core/liveTranslation.ts'
import { analyzeDiff } from '../../scripts/check-diff.mjs'

// 1. 主进程错误类的结构化错误码映射与不可重试判定
const hosted401 = new LlmHttpError(401, '任意登录文案', undefined, true)
const hosted402 = new LlmHttpError(402, '任意积分文案', undefined, true)
const byok401 = new LlmHttpError(401, '任意认证文案')
const byok404 = new LlmHttpError(404, '任意地址文案')
const byok429 = new LlmHttpError(429, '限流')
const missingCfg = new AppCodedError('LLM_NOT_CONFIGURED', '任意缺配置文案')
const orderUnknown = new CommercialError(503, 'OPCPAY_PURCHASE_UNKNOWN')
const orderRetryable = new CommercialError(504, 'OPCPAY_PURCHASE_RETRYABLE')
const orderFailed = new CommercialError(400, 'OPCPAY_PURCHASE_FAILED')
const commercial401 = new CommercialError(401, 'LOGIN_REQUIRED')

assert.equal(getAppErrorCode(hosted401), 'AUTH_REQUIRED')
assert.equal(getAppErrorCode(hosted402), 'CREDITS_EXHAUSTED')
assert.equal(getAppErrorCode(byok401), 'LLM_AUTH_FAILED')
assert.equal(getAppErrorCode(byok404), 'LLM_ENDPOINT_INVALID')
assert.equal(getAppErrorCode(byok429), undefined)
assert.equal(getAppErrorCode(missingCfg), 'LLM_NOT_CONFIGURED')
assert.equal(getAppErrorCode(orderUnknown), 'ORDER_RETRYABLE')
assert.equal(getAppErrorCode(orderRetryable), 'ORDER_RETRYABLE')
assert.equal(getAppErrorCode(orderFailed), undefined)
assert.equal(getAppErrorCode(commercial401), 'AUTH_REQUIRED')

assert.equal(isNonRetryableLlmError(hosted401), true)
assert.equal(isNonRetryableLlmError(hosted402), true)
assert.equal(isNonRetryableLlmError(byok401), true)
assert.equal(isNonRetryableLlmError(byok404), true)
assert.equal(isNonRetryableLlmError(missingCfg), true)
assert.equal(isNonRetryableLlmError(byok429), false)
assert.equal(isAiConfigOrAuthErrorCode('AUTH_REQUIRED'), true)
assert.equal(isAiConfigOrAuthErrorCode('LLM_NOT_CONFIGURED'), true)
assert.equal(isAiConfigOrAuthErrorCode('LLM_AUTH_FAILED'), true)
assert.equal(isAiConfigOrAuthErrorCode('LLM_ENDPOINT_INVALID'), true)
assert.equal(isAiConfigOrAuthErrorCode('CREDITS_EXHAUSTED'), false)
assert.equal(isAiConfigOrAuthErrorCode('ORDER_RETRYABLE'), false)
assert.equal(isAiConfigOrAuthErrorCode(undefined), false)
console.log('PASS: LlmHttpError / AppCodedError / CommercialError 错误码映射与判定正确')

// 2. Electron IPC 跨进程编解码与前缀清洗（不依赖中文文案且不泄露内部标签/类名）
const encoded402 = encodeIpcError(hosted402) as Error
const electronWrapped = new Error(`Error invoking remote method 'assistant:chat': Error: ${encoded402.message}`)
const parsed402 = parseIpcError(electronWrapped)
assert.equal(parsed402.code, 'CREDITS_EXHAUSTED')
assert.equal(parsed402.message, '任意积分文案')

const parsedNamedErr = parseIpcError(
  new Error("Error invoking remote method 'llm:test': LlmHttpError: 服务暂时异常")
)
assert.equal(parsedNamedErr.code, undefined)
assert.equal(parsedNamedErr.message, '服务暂时异常')
assert.equal(parseIpcError(new Error(''), '自定义兜底').message, '自定义兜底')

const stubIpcMain = ipcMain as unknown as {
  _handlers: Map<string, (...args: unknown[]) => Promise<unknown>>
  removeHandler: (channel: string) => void
}
handleIpcWithErrorCode('__smoke:coded', () => {
  throw new LlmHttpError(404, '地址已变更')
})
handleIpcWithErrorCode('__smoke:plain', () => {
  throw new Error('普通错误')
})
try {
  await assert.rejects(
    () => stubIpcMain._handlers.get('__smoke:coded')!({}),
    (err: unknown) => {
      const parsed = parseIpcError(err)
      assert.equal(parsed.code, 'LLM_ENDPOINT_INVALID')
      assert.equal(parsed.message, '地址已变更')
      return true
    }
  )
  await assert.rejects(
    () => stubIpcMain._handlers.get('__smoke:plain')!({}),
    (err: unknown) => {
      assert.equal(err instanceof Error && err.message, '普通错误')
      return true
    }
  )
} finally {
  stubIpcMain.removeHandler('__smoke:coded')
  stubIpcMain.removeHandler('__smoke:plain')
}
console.log('PASS: handleIpcWithErrorCode 与 parseIpcError 跨 IPC 编解码正确')

// 3. docstore normalizeDoc / toMeta 与 applyLiveTranslationEvent 的 translationErrorCode 同步
const tempUserData = mkdtempSync(join(tmpdir(), 'insitu-app-errors-smoke-'))
const prevUserData = process.env.READER_TEST_USER_DATA
process.env.READER_TEST_USER_DATA = tempUserData
try {
  const baseDoc: DocData = {
    id: 'doc_err_norm',
    title: 'Error Norm',
    name: 'err.md',
    sourcePath: '/tmp/err.md',
    folderId: 'root',
    sourceFormat: 'md',
    direction: 'en-zh',
    createdAt: 1,
    updatedAt: 1,
    pct: 0,
    lastParaIdx: 0,
    lastParaId: 'p0',
    offsetRatio: 0,
    readMask: [],
    profile: null,
    pairsCount: 1,
    translatedCount: 0,
    translationStatus: 'paused',
    translationError: '余额不足提示',
    translationErrorCode: 'CREDITS_EXHAUSTED',
    pairs: [{ id: 'p0', en: 'Hello.', zh: '', zhStatus: 'pending' }]
  }
  docstore.saveDoc(baseDoc)
  const loaded = docstore.getDoc('doc_err_norm')!
  assert.equal(loaded.translationErrorCode, 'CREDITS_EXHAUSTED')
  assert.equal(docstore.listDocs().find((d) => d.id === 'doc_err_norm')?.translationErrorCode, 'CREDITS_EXHAUSTED')

  // 磁盘中存在未知错误码或无 translationError 时自动剥离脏字段
  const docFile = join(tempUserData, 'data', 'docs', 'doc_err_norm.json')
  writeFileSync(
    docFile,
    JSON.stringify({ ...baseDoc, translationErrorCode: 'UNKNOWN_LEGACY_CODE' }),
    'utf-8'
  )
  assert.equal(docstore.getDoc('doc_err_norm')?.translationErrorCode, undefined)

  const liveDoc: DocData = { ...baseDoc, translationError: undefined, translationErrorCode: undefined }
  applyLiveTranslationEvent(liveDoc, {
    docId: liveDoc.id,
    phase: 'error',
    pct: 25,
    message: '需要重新登录',
    translatedCount: 0,
    totalCount: 1,
    translationError: '需要重新登录',
    translationErrorCode: 'AUTH_REQUIRED'
  })
  assert.equal(liveDoc.translationErrorCode, 'AUTH_REQUIRED')
  applyLiveTranslationEvent(liveDoc, {
    docId: liveDoc.id,
    phase: 'done',
    pct: 100,
    message: '翻译完成',
    translatedCount: 1,
    totalCount: 1
  })
  assert.equal(liveDoc.translationError, undefined)
  assert.equal(liveDoc.translationErrorCode, undefined)
} finally {
  if (prevUserData === undefined) delete process.env.READER_TEST_USER_DATA
  else process.env.READER_TEST_USER_DATA = prevUserData
  rmSync(tempUserData, { recursive: true, force: true })
}
console.log('PASS: docstore 与 liveTranslation 正确持久化、清理和同步 translationErrorCode')

// 4. scripts/check-diff.mjs 反膨胀与格式噪声规则实测
const wsBloat = analyzeDiff({
  fullNumstat: '170\t170\tsrc/renderer/src/components/onboarding/FirstRunTour.vue\n10\t0\tsrc/shared/newFile.ts',
  ignoreWsNumstat: '6\t6\tsrc/renderer/src/components/onboarding/FirstRunTour.vue\n10\t0\tsrc/shared/newFile.ts',
  unifiedDiff: ''
})
assert.equal(wsBloat.errors.length, 1)
assert.match(wsBloat.errors[0], /FirstRunTour\.vue.*纯空白\/缩进改动/)

const antiPatterns = analyzeDiff({
  fullNumstat: '',
  ignoreWsNumstat: '',
  unifiedDiff: [
    '+++ b/src/renderer/src/views/DemoView.vue',
    '@@ -10,0 +11,3 @@',
    "+const a = cleanIpcError(err) || '失败'",
    "+const b = /积分不足|402/i.test(msg)",
    "+const c = err.message.startsWith('AI 模型未配置')",
    '+++ b/tests/smoke/feature.smoke.ts',
    '@@ -1,0 +2,4 @@',
    "+const vue = readFileSync('src/renderer/src/views/DemoView.vue', 'utf-8')",
    '+const multi = readFileSync(',
    "+  join(root, 'src/renderer/src/views/OtherView.vue'),",
    "+  'utf-8'",
    '+)',
    '+++ b/tests/smoke/copy-hygiene.smoke.ts',
    '@@ -1,0 +2,1 @@',
    "+const allowed = readFileSync('src/renderer/src/views/DemoView.vue', 'utf-8')"
  ].join('\n')
})
assert.equal(antiPatterns.errors.length, 5)
assert.match(antiPatterns.errors[0], /cleanIpcError/)
assert.match(antiPatterns.errors[1], /AppErrorCode/)
assert.match(antiPatterns.errors[2], /AppErrorCode/)
assert.match(antiPatterns.errors[3], /feature\.smoke\.ts:2:.*readFileSync/)
assert.match(antiPatterns.errors[4], /feature\.smoke\.ts:3:.*readFileSync/)

const largeDiffWarn = analyzeDiff({
  fullNumstat: '900\t0\tsrc/shared/largeNew.ts',
  ignoreWsNumstat: '900\t0\tsrc/shared/largeNew.ts',
  unifiedDiff: ''
})
assert.equal(largeDiffWarn.errors.length, 0)
assert.equal(largeDiffWarn.warnings.length, 1)
console.log('PASS: check-diff.mjs 正确拦截缩进噪声、死兜底、中文错误正则与源码匹配测试')

console.log('\nALL APP ERRORS & DIFF CHECK SMOKE TESTS PASSED')
