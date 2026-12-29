// 冒烟测试：全应用所有模型调用入口走托管积分计费、定位 402/401 立即止损与 insitu-v2 积分估算
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow, ipcMain } from 'electron'
import { registerAssistantIpc } from '../../src/main/ipc/assistant'
import { registerDocsIpc } from '../../src/main/ipc/docs'
import { registerSettingsIpc } from '../../src/main/ipc/settings'
import { registerWordsIpc } from '../../src/main/ipc/words'
import * as commercial from '../../src/main/services/commercial/client'
import {
  continueTranslation,
  estimateDocumentTranslation,
  importFile,
  retranslatePara,
  translateDocumentRange,
  updateDocGlossaryAndRetranslate
} from '../../src/main/services/importer'
import { getDoc, saveDoc } from '../../src/main/storage/docstore'
import type { CommercialAccountState } from '../../src/shared/commercial'
import type { DocData } from '../../src/shared/types'
import { EMPTY_PROFILE } from '../../src/shared/types'

const root = mkdtempSync(join(tmpdir(), 'insitu-model-billing-smoke-'))
process.env.READER_TEST_USER_DATA = root
delete process.env.INSITU_CLOUD_URL

const balanceEvents: CommercialAccountState[] = []
const originalWindows = BrowserWindow.getAllWindows
BrowserWindow.getAllWindows = () => {
  const win = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) => {
        if (channel === 'commercial:balanceChanged') balanceEvents.push(payload as CommercialAccountState)
      }
    }
  }
  return [win as unknown as BrowserWindow]
}

const access = 'access-billing-audit'
const refresh = 'refresh-billing-audit'
let balanceMicro = 50_000
let rejectFeatureWith402: string | null = null
const requests: Array<{
  operationId: string
  idempotencyKey: string
  feature: string
  maxTokens: number
  stream: boolean
  model: string
}> = []

const server = createServer(async (req, res) => {
  const send = (status: number, data: object) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(data))
  }
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = raw ? JSON.parse(raw) : {}
  const path = req.url

  if (path === '/api/auth/send-code') return send(200, { ok: true })
  if (path === '/api/auth/verify-code') {
    return send(200, { access_token: access, refresh_token: refresh, user_id: 'u1', device_id: body.device_id })
  }
  if (path === '/api/auth/logout') return send(200, { ok: true })
  if (req.headers.authorization !== `Bearer ${access}`) return send(401, { error: 'UNAUTHORIZED' })
  if (path === '/api/me') {
    return send(200, {
      user_id: 'u1',
      email: 'audit@example.test',
      balance: { bonus_micro: balanceMicro, bonus_expires_at: null, paid_micro: 0, reserved_micro: 0, points: balanceMicro / 1000 },
      export_unlocked: false,
      device_count: 1,
      pricing_version: 'insitu-v2'
    })
  }
  if (path === '/v1/chat/completions') {
    const operationId = String(req.headers['x-operation-id'] || '')
    const idempotencyKey = String(req.headers['x-idempotency-key'] || '')
    const feature = String(req.headers['x-insitu-feature'] || '')
    assert.ok(operationId.length > 10, 'hosted request must carry x-operation-id')
    assert.equal(idempotencyKey, operationId, 'hosted request must carry matching x-idempotency-key')
    assert.equal(body.model, 'insitu-default', 'hosted request must lock model to insitu-default')
    assert.ok(body.max_tokens > 0 && body.max_tokens <= 4096, `max_tokens out of bounds: ${body.max_tokens}`)

    requests.push({
      operationId,
      idempotencyKey,
      feature,
      maxTokens: body.max_tokens,
      stream: Boolean(body.stream),
      model: body.model
    })

    if (rejectFeatureWith402 && feature === rejectFeatureWith402) {
      return send(402, { error: 'INSUFFICIENT_CREDITS' })
    }

    balanceMicro = Math.max(0, balanceMicro - 500)
    const bill = {
      'X-Insitu-Operation-Id': operationId,
      'X-Insitu-Credits-Charged': '500',
      'X-Insitu-Balance-Remaining': String(balanceMicro)
    }
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }

    if (body.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(
        `data: {"choices":[{"delta":{"content":"流式回复"}}]}\n\n` +
        `data: ${JSON.stringify({ choices: [], usage, headers: bill })}\n\n` +
        `data: [DONE]\n\n`
      )
      return
    }

    const sys = String(body.messages?.[0]?.content ?? '')
    const user = String(body.messages?.[1]?.content ?? '')
    let content = '连接正常。'
    if (feature === 'profile') {
      content = JSON.stringify({
        title: 'Audit Doc',
        domain: '软件工程',
        summary: '验证计费链路。',
        audience: '开发者',
        style: '技术文档',
        keyTerms: [{ en: 'billing', zh: '计费', note: '积分结算' }],
        outline: [{ gist: '计费验证' }]
      })
    } else if (feature === 'lookup') {
      content = JSON.stringify({ phon: '/ˈbɪlɪŋ/', pos: 'n.', def: '计费；账单结算', eg: 'Credit billing is enabled.' })
    } else if (feature === 'ask') {
      content = '这是划词问答的托管回复。'
    } else if (feature === 'translate') {
      if (sys.includes('[P编号]')) {
        const blocks = user.split(/\n\n(?=\[P\d+\])/)
        content = JSON.stringify({
          paragraphs: blocks.map((block) => ({
            id: Number(block.match(/^\[P(\d+)\]/)?.[1] ?? 1),
            sentences: block.split('\n').slice(1).map((line) => `译：${line.replace(/^\(\d+\)\s*/, '')}`)
          }))
        })
      } else if (sys.includes('图表中的短标签')) {
        const lines = user.split('\n').filter(Boolean)
        content = JSON.stringify({ items: lines.map((line) => `图译:${line.replace(/^\d+\.\s*/, '')}`) })
      } else {
        content = `单译：${user.trim()}`
      }
    }
    return send(200, { choices: [{ message: { content } }], usage, headers: bill })
  }
  send(404, { error: 'NOT_FOUND' })
})

server.listen(0, '127.0.0.1')
try {
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const baseUrl = `http://127.0.0.1:${addr.port}`

  registerSettingsIpc()
  registerWordsIpc()
  registerAssistantIpc()
  registerDocsIpc()
  const handlers = (ipcMain as unknown as { _handlers: Map<string, (event: object, input?: unknown) => unknown> })._handlers
  const invoke = async <T>(channel: string, input?: unknown): Promise<T> =>
    (await handlers.get(channel)!({ sender: { isDestroyed: () => true, send: () => {} } }, input)) as T

  commercial.setConfig({ apiBaseUrl: baseUrl, aiMode: 'hosted' })
  await commercial.sendCode('audit@example.test')
  await commercial.login('audit@example.test', '123456')

  // 1) 覆盖全部模型调用入口，确认在托管模式下全部命中 /v1/chat/completions 并扣分
  const testReply = await invoke<string>('llm:test')
  assert.equal(testReply, '连接正常。')

  const mdPath = join(root, 'hosted-import.md')
  writeFileSync(
    mdPath,
    [
      'Billing paragraph alpha covers hosted credits.',
      'Billing paragraph beta verifies batch translation.'
    ].join('\n\n'),
    'utf-8'
  )
  const importedMeta = await importFile(mdPath)
  const importedDoc = getDoc(importedMeta.id)!
  assert.equal(importedDoc.translationStatus, 'done')
  assert.equal(importedDoc.profile?.domain, '软件工程')

  // 范围翻译 + 图内短标签翻译
  const rangeDocId = 'doc_hosted_range'
  const rangeDoc: DocData = {
    id: rangeDocId,
    title: 'Range Doc',
    name: 'range.pdf',
    sourcePath: '',
    folderId: 'root',
    sourceFormat: 'pdf',
    direction: 'en-zh',
    createdAt: 1,
    updatedAt: 1,
    pct: 0,
    lastParaIdx: 0,
    lastParaId: 'p0',
    offsetRatio: 0,
    readMask: [],
    profile: { ...EMPTY_PROFILE, keyTerms: [{ en: 'billing', zh: '计费', note: '' }] },
    pairsCount: 3,
    translatedCount: 0,
    translationStatus: 'pending',
    pairs: [
      { id: 'p0', en: 'Latency', zh: '', zhStatus: 'pending', layoutType: 'figure-text', bbox: { x: 0, y: 0, width: 30, height: 10, page: 1 } },
      { id: 'p1', en: 'Unique range billing paragraph on page one.', zh: '', zhStatus: 'pending', bbox: { x: 0, y: 20, width: 100, height: 12, page: 1 } },
      { id: 'p2', en: 'Untouched page two paragraph.', zh: '', zhStatus: 'pending', bbox: { x: 0, y: 20, width: 100, height: 12, page: 2 } }
    ]
  }
  saveDoc(rangeDoc)
  const afterRange = await translateDocumentRange(rangeDocId, { startPage: 1, endPage: 1 })
  assert.equal(afterRange?.pairs[0].zh, '图译:Latency')
  assert.equal(afterRange?.pairs[1].zhStatus, 'done')
  assert.equal(afterRange?.pairs[2].zhStatus, 'pending')

  // 术语表变更触发局部重译
  const afterGlossary = await updateDocGlossaryAndRetranslate(
    rangeDocId,
    [{ en: 'billing', zh: '点数计费', note: '新译法' }],
    true
  )
  assert.ok(afterGlossary?.pairs[1].zh.includes('Unique range billing paragraph'))

  // 单段重译
  const retranslated = await retranslatePara(rangeDocId, 1)
  assert.equal(retranslated.zhStatus, 'done')

  // 语境查词（阅读器查词 & 单词本 AI 补全共用 lookup:word）
  const lookupRes = await invoke<{ def: string }>('lookup:word', {
    word: 'billing',
    context: { docTitle: 'Range Doc', domain: '软件工程', terms: ['billing 计费'], sentence: 'Credit billing is enabled.' }
  })
  assert.equal(lookupRes.def, '计费；账单结算')

  // 划词问 AI
  const askRes = await invoke<{ reply: string }>('reader:askSelection', {
    context: { docId: importedDoc.id, selectedText: 'hosted credits' },
    messages: [{ role: 'user', content: '解释这一段' }]
  })
  assert.equal(askRes.reply, '这是划词问答的托管回复。')

  // 知识库助手（问答 + 导读）
  const qaRes = await invoke<{ reply: string }>('assistant:chat', {
    scope: { type: 'doc', docId: importedDoc.id },
    mode: 'qa',
    messages: [{ role: 'user', content: '概括本文' }]
  })
  assert.equal(qaRes.reply, '流式回复')

  const tutorRes = await invoke<{ reply: string }>('assistant:chat', {
    scope: { type: 'doc', docId: importedDoc.id },
    mode: 'tutor',
    messages: [{ role: 'user', content: '开始导读' }]
  })
  assert.equal(tutorRes.reply, '流式回复')

  assert.deepEqual(
    requests.map((r) => [r.feature, r.maxTokens, r.stream]),
    [
      ['chat', 64, false], // llm:test
      ['profile', 2048, false], // importFile -> generateProfile
      ['translate', 2048, false], // importFile -> translateParagraphBatch
      ['translate', 2048, false], // translateDocumentRange -> translateLabels
      ['translate', 1024, false], // translateDocumentRange -> single pair translateParagraph
      ['translate', 1024, false], // updateDocGlossaryAndRetranslate -> translateParagraph
      ['translate', 1024, false], // retranslatePara -> translateParagraph
      ['lookup', 512, false], // lookup:word
      ['ask', 4096, false], // reader:askSelection
      ['ask', 4096, true], // assistant:chat (qa)
      ['tutor', 4096, true] // assistant:chat (tutor)
    ]
  )
  assert.ok(balanceEvents.some((state) => state.availableCredits === balanceMicro / 1000), 'hosted balance updates broadcast after billing')
  console.log('PASS: 软件内 11 类模型调用路径全部走托管积分网关并正确透传 feature 与 max_tokens')

  // 2) 文档定位 402 积分不足时立即暂停，禁止继续消耗残余积分或发起多余翻译请求
  rejectFeatureWith402 = 'profile'
  const before402Count = requests.length
  const lowCreditPath = join(root, 'low-credit.md')
  writeFileSync(
    lowCreditPath,
    'Unique low-credit paragraph one for profile halt test.\n\nUnique low-credit paragraph two for profile halt test.',
    'utf-8'
  )
  const lowCreditMeta = await importFile(lowCreditPath)
  const lowCreditDoc = getDoc(lowCreditMeta.id)!
  assert.equal(lowCreditDoc.translationStatus, 'paused')
  assert.equal(lowCreditDoc.translationErrorCode, 'CREDITS_EXHAUSTED')
  assert.match(lowCreditDoc.translationError ?? '', /原页积分不足/)
  assert.equal(lowCreditDoc.profile, null)
  assert.equal(lowCreditDoc.translatedCount, 0)
  assert.equal(requests.length - before402Count, 1, 'profile 402 must not dispatch any follow-up translate requests')
  assert.equal(requests[requests.length - 1].feature, 'profile')

  // continueTranslation 在无 profile 且命中 402 时同样立即止损
  const beforeContinue402 = requests.length
  await continueTranslation(lowCreditDoc.id)
  const afterContinue402 = getDoc(lowCreditDoc.id)!
  assert.equal(afterContinue402.translationStatus, 'paused')
  assert.equal(afterContinue402.translationErrorCode, 'CREDITS_EXHAUSTED')
  assert.match(afterContinue402.translationError ?? '', /原页积分不足/)
  assert.equal(requests.length - beforeContinue402, 1, 'continueTranslation profile 402 must not dispatch translate requests')
  rejectFeatureWith402 = null
  console.log('PASS: 导入与续翻在文档定位阶段遇到 402 立即暂停，不再静默跳过定位或继续发翻译请求')

  // 3) 未登录（401）时续翻立即暂停且零冗余请求
  await commercial.logout()
  const before401Count = requests.length
  await continueTranslation(lowCreditDoc.id)
  const after401 = getDoc(lowCreditDoc.id)!
  assert.equal(after401.translationStatus, 'paused')
  assert.equal(after401.translationErrorCode, 'AUTH_REQUIRED')
  assert.match(after401.translationError ?? '', /账号与积分.*登录/)
  assert.equal(requests.length, before401Count, 'logged-out hosted continue must fail locally on 401 without calling /v1/chat/completions')
  console.log('PASS: 托管未登录时续翻立即暂停并给出登录提示')

  // 4) estimateDocumentTranslation 对齐 insitu-v2（100 积分 ≈ 1 万词 ≈ 6 万字符）且排除无需翻译段落
  const estDocId = 'doc_estimate_v2'
  saveDoc({
    id: estDocId,
    title: 'Estimate v2',
    name: 'est.md',
    sourcePath: '',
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
    profile: EMPTY_PROFILE,
    pairsCount: 3,
    translatedCount: 1,
    translationStatus: 'paused',
    pairs: [
      { id: 'p0', en: 'Already translated.', zh: '已翻译。', zhStatus: 'done', bbox: { x: 0, y: 0, width: 10, height: 10, page: 1 } },
      { id: 'p1', en: '2026-12-27 100%', zh: '', zhStatus: 'pending', bbox: { x: 0, y: 10, width: 10, height: 10, page: 2 } },
      { id: 'p2', en: 'A'.repeat(60_000), zh: '', zhStatus: 'pending', bbox: { x: 0, y: 20, width: 10, height: 10, page: 3 } }
    ]
  })
  const emptyPageEst = estimateDocumentTranslation(estDocId, { startPage: 2, endPage: 2 })
  assert.equal(emptyPageEst.pendingParagraphs, 0)
  assert.deepEqual(emptyPageEst.estimatedCredits, { min: 0, max: 0 })

  const tenKWordsEst = estimateDocumentTranslation(estDocId, { startPage: 3, endPage: 3 })
  assert.equal(tenKWordsEst.pendingParagraphs, 1)
  assert.equal(tenKWordsEst.sourceCharacters, 60_000)
  assert.ok(tenKWordsEst.estimatedCredits.min >= 85 && tenKWordsEst.estimatedCredits.min <= 105, `min credits aligned with insitu-v2: ${tenKWordsEst.estimatedCredits.min}`)
  assert.ok(tenKWordsEst.estimatedCredits.max >= 120 && tenKWordsEst.estimatedCredits.max <= 150, `max credits aligned with insitu-v2: ${tenKWordsEst.estimatedCredits.max}`)
  console.log('PASS: estimateDocumentTranslation 跳过纯数字段、空范围为 0 积分、长文对齐 insitu-v2 费率')

  console.log('\nALL MODEL CREDIT BILLING SMOKE TESTS PASSED')
} finally {
  BrowserWindow.getAllWindows = originalWindows
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  rmSync(root, { recursive: true, force: true })
}
