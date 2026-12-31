import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron'
import { assistantChat } from '../../src/main/services/assistant'
import * as authStore from '../../src/main/services/commercial/authStore'
import * as commercial from '../../src/main/services/commercial/client'
import { registerCommercialIpc } from '../../src/main/ipc/commercial'
import { registerExportIpc } from '../../src/main/ipc/export'
import { chat, chatStream, generateProfile, translateLabels, translateParagraph, translateParagraphBatch } from '../../src/main/services/llm'
import { lookupWord } from '../../src/main/services/lookup'
import { askSelection } from '../../src/main/services/selectionAsk'
import { computeDocumentHash, signExportCapability, verifyExportCapability } from '../../src/main/services/exporter'
import { saveSettings } from '../../src/main/storage/settings'
import { saveDoc } from '../../src/main/storage/docstore'
import type { CommercialAccountState, ExportAuthorizeResult } from '../../src/shared/commercial'
import type { ExportResult } from '../../src/shared/export'
import type { DocData } from '../../src/shared/types'

const initialRefresh = 'refresh-1'
if (process.argv[2] === '--check-restart') {
  assert.ok(process.env.READER_TEST_USER_DATA)
  // 统一模拟由无密钥环环境切换至可用的系统存储，不依赖宿主签名。
  Object.defineProperty(process, 'platform', { value: 'linux' })
  const { apiBaseUrl } = authStore.getConfig()
  assert.equal(commercial.currentState().loggedIn, true)
  assert.equal(authStore.getRefreshToken(apiBaseUrl), initialRefresh)
  assert.equal(authStore.getRefreshToken('https://other.example.test'), undefined)

  const blob = Buffer.from('system-storage-fixture')
  safeStorage.isEncryptionAvailable = () => true
  safeStorage.encryptString = (token) => {
    assert.equal(token, initialRefresh)
    return blob
  }
  safeStorage.decryptString = (cipher) => {
    assert.deepEqual(cipher, blob)
    return initialRefresh
  }
  assert.equal(authStore.getRefreshToken(apiBaseUrl), initialRefresh)
  const migrated = JSON.parse(readFileSync(join(process.env.READER_TEST_USER_DATA, 'commercial.json'), 'utf8'))
  assert.equal(migrated.fallbackRefreshToken, undefined)
  assert.equal(migrated.encryptedRefreshToken, blob.toString('base64'))
  assert.equal(authStore.getRefreshToken(apiBaseUrl), initialRefresh)
  process.exit(0)
}
if (process.argv[2] === '--check-legacy-scrub') {
  assert.ok(process.env.READER_TEST_USER_DATA)
  delete process.env.INSITU_CLOUD_URL
  const { apiBaseUrl, customApiBaseUrl } = authStore.getConfig()
  assert.equal(customApiBaseUrl, '')
  assert.equal(commercial.currentState().apiBaseUrl, '')
  assert.equal(commercial.currentState().loggedIn, true)
  assert.equal(authStore.getRefreshToken(apiBaseUrl), initialRefresh)
  const scrubbed = readFileSync(join(process.env.READER_TEST_USER_DATA, 'commercial.json'), 'utf8')
  assert.equal(scrubbed.includes(apiBaseUrl), false)
  assert.equal(JSON.parse(scrubbed).apiBaseUrl, undefined)
  assert.equal(JSON.parse(scrubbed).sessionOrigin, 'default')
  process.exit(0)
}

const root = mkdtempSync(join(tmpdir(), 'insitu-commercial-smoke-'))
process.env.READER_TEST_USER_DATA = root
delete process.env.INSITU_CLOUD_URL
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
const { privateKey: attackerPrivateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
const events: CommercialAccountState[] = []
const opened: string[] = []
const originalWindows = BrowserWindow.getAllWindows
const originalOpen = shell.openExternal
const originalDialog = dialog.showSaveDialog
shell.openExternal = async (url) => { opened.push(url) }
const output = join(root, 'bilingual.md')
BrowserWindow.getAllWindows = () => {
  const win = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: (channel: string, state: CommercialAccountState) => {
    assert.equal(channel, 'commercial:balanceChanged')
    events.push(state)
  } } }
  return [win as unknown as BrowserWindow]
}
dialog.showSaveDialog = async () => ({ canceled: false, filePath: output })

const email = 'reader@example.test'
let access = 'access-1'
let refresh = initialRefresh
let bonusExpiresAt: number | undefined = Math.floor(Date.now() / 1000) + 3 * 86_400
let cloudNickname = ''
let cloudAvatar = ''
let deviceId = ''
let rotation = 0
let mail = false
let paid = false
let balance = 10_000
let pollCount = 0
let completionCount = 0
let used = false
let loggedOut = false
let deleted = false
let exportBinding: { docHash: string; format: 'md-bilingual'; revision: number } | undefined
let issued = ''
const hostedRequests: Array<{ id: string; auth: string | undefined; stream: boolean; feature: string | string[] | undefined; maxTokens: number }> = []
const serverErrors: unknown[] = []
const server = createServer(async (req, res) => {
  const send = (status: number, value: object) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(value))
  }
  try {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    const path = req.url
    const auth = req.headers.authorization
    const me = () => ({
      user_id: 'reader',
      email,
      nickname: cloudNickname,
      avatar: cloudAvatar,
      balance: { bonus_micro: 10_000, bonus_expires_at: bonusExpiresAt, paid_micro: paid ? 100_000 : 0, reserved_micro: 0, points: balance / 1000 },
      export_unlocked: paid,
      device_count: 1,
      pricing_version: 'insitu-v2'
    })
    if (path === '/api/auth/send-code') {
      assert.equal(body.email, email)
      mail = true
      return send(200, { ok: true })
    }
    if (path === '/api/auth/verify-code') {
      assert.equal(mail, true)
      assert.equal(body.email, email)
      assert.equal(body.code, '123456')
      assert.ok(body.device_name)
      deviceId = body.device_id
      return send(200, { access_token: access, refresh_token: refresh, user_id: 'reader', device_id: deviceId })
    }
    if (path === '/api/auth/refresh') {
      assert.equal(body.refresh_token, refresh)
      rotation++
      access = `access-rotated-${rotation}`
      refresh = `refresh-rotated-${rotation}`
      return send(200, { access_token: access, refresh_token: refresh, device_id: deviceId })
    }
    if (path === '/byok/chat/completions') {
      assert.equal(auth, 'Bearer test-byok')
      assert.equal(body.model, 'local-override')
      assert.equal(body.temperature, 0.3)
      assert.equal(body.max_tokens, undefined)
      assert.equal(req.headers['x-insitu-feature'], undefined)
      assert.equal(req.headers['x-operation-id'], undefined)
      assert.equal(req.headers['x-idempotency-key'], undefined)
      return send(200, { choices: [{ message: { content: '本地' } }] })
    }
    if (path === '/v1/chat/completions') {
      const id = req.headers['x-operation-id']
      assert.ok(typeof id === 'string' && id.length > 10)
      assert.ok(req.headers['x-idempotency-key'])
      assert.equal(body.model, 'insitu-default')
      const feature = req.headers['x-insitu-feature']
      const maxAllowedTokens = feature === 'tutor_thinking' ? 8192 : 4096
      assert.ok(body.max_tokens > 0 && body.max_tokens <= maxAllowedTokens)
      assert.equal(body.thinking, undefined)
      hostedRequests.push({ id, auth, stream: !!body.stream, feature, maxTokens: body.max_tokens })
      if (auth !== `Bearer ${access}`) return send(401, { error: 'UNAUTHORIZED' })
      if (body.messages[0].content === 'depleted') return send(402, { error: 'INSUFFICIENT_CREDITS' })
      if (body.messages[0].content === 'abort') {
        // 保持请求打开，验证 AbortSignal 能结束客户端等待。
        return
      }
      balance -= 500
      const usage = { prompt_tokens: 6, completion_tokens: 4, total_tokens: 10 }
      const bill = { 'X-Insitu-Operation-Id': id, 'X-Insitu-Credits-Charged': '500', 'X-Insitu-Balance-Remaining': String(balance) }
      if (body.stream) {
        assert.deepEqual(body.stream_options, { include_usage: true })
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        if (feature === 'tutor_thinking') {
          res.write('data: {"choices":[{"delta":{"reasoning_content":"托管思考"}}]}\r\n\r\n')
        }
        res.write('data: {"choices":[{"delta":{"content":"流"}}]}\r\n\r\n')
        res.end(`data: {"choices":[{"delta":{"content":"式"}}]}\n\ndata: ${JSON.stringify({ choices: [], usage, headers: bill })}\n\ndata: [DONE]\n\n`)
        return
      }
      assert.equal(body.stream_options, undefined)
      const userInput = body.messages[1]?.content
      let content = '托管'
      if (feature === 'lookup') content = JSON.stringify({ def: '测试释义' })
      if (feature === 'profile') content = JSON.stringify({ title: '测试定位' })
      if (feature === 'translate' && userInput?.startsWith('[P1]')) {
        content = JSON.stringify({ paragraphs: [{ id: 1, sentences: ['测试批量译文'] }] })
      }
      if (feature === 'translate' && userInput?.startsWith('1. ')) {
        content = JSON.stringify({ items: ['测试标签译文'] })
      }
      return send(200, { choices: [{ message: { content } }], usage, headers: bill })
    }
    if (path === '/api/export/public-key') return send(200, { alg: 'ES256', publicKeyPem: publicKey })
    if (auth !== `Bearer ${access}`) return send(401, { error: 'UNAUTHORIZED' })
    if (path === '/api/me') return send(200, me())
    if (path === '/api/me/profile') {
      assert.equal(req.method, 'PATCH')
      if (typeof body.nickname === 'string') cloudNickname = body.nickname
      if (typeof body.avatar === 'string') cloudAvatar = body.avatar
      return send(200, { user_id: 'reader', email, nickname: cloudNickname, avatar: cloudAvatar })
    }
    if (path === '/api/auth/logout') {
      assert.equal(req.method, 'POST')
      loggedOut = true
      return send(200, { ok: true })
    }
    if (path === '/api/account') {
      assert.equal(req.method, 'DELETE')
      deleted = true
      return send(200, { ok: true })
    }
    if (path === '/api/billing/packages') return send(200, { packages: [{ skuId: 'sku', name: '100 积分', points: 100, amountFen: 990, micro: 100_000 }] })
    if (path === '/api/billing/orders') {
      assert.equal(body.sku_id, 'sku')
      assert.equal(req.headers['x-idempotency-key'], body.idempotency_key)
      if (body.idempotency_key === 'bad-link') {
        return send(201, { order: { status: 'PENDING', payment_url: 'file:///tmp/unsafe' }, payment: { paymentUrl: 'file:///tmp/unsafe' } })
      }
      if (body.idempotency_key === 'bad-creds') {
        return send(201, { order: { status: 'PENDING', payment_url: 'alipays://user:pass@platformapi/startapp?appId=1' }, payment: {} })
      }
      if (body.idempotency_key === 'alipay-real') {
        const paymentUrl = 'alipays://platformapi/startapp?appId=2021000000000000&page=pages%2Fpay'
        const qrCode = 'https://mobilecodec.alipay.com/show.htm?code=EXAMPLE'
        return send(201, {
          order: { status: 'PENDING', payment_url: paymentUrl, qr_code: qrCode, expire_time: '2026-12-28 08:00:00' },
          payment: { paymentUrl, qrCode, expireTime: '2026-12-28 08:00:00' }
        })
      }
      if (body.idempotency_key === 'alipay-no-qr-url') {
        const paymentUrl = 'alipays://platformapi/startapp?appId=2021000000000000'
        return send(201, {
          order: { status: 'PENDING', payment_url: paymentUrl, qr_code: '' },
          payment: { paymentUrl }
        })
      }
      if (body.idempotency_key === 'qr-https-only') {
        const qrCode = 'https://mobilecodec.alipay.com/show.htm?code=FALLBACK'
        return send(201, {
          order: { status: 'PENDING', payment_url: '', qr_code: qrCode },
          payment: { qrCode }
        })
      }
      const paymentUrl = 'https://pay.example.test/checkout'
      return send(201, { order: { status: 'PENDING', payment_url: paymentUrl }, payment: { paymentUrl } })
    }
    if (path === '/api/billing/orders/order-1') {
      pollCount++
      if (pollCount === 1) return send(200, { order: { status: 'PENDING' }, provider_status: 'UNKNOWN', checked_at: null })
      paid = true
      balance += 100_000
      return send(200, { order: { status: 'PAID' }, provider_status: 'PAID', checked_at: '2026-12-27T10:00:00Z' })
    }
    if (path === '/api/billing/ledger') return send(200, { entries: [{ id: 'ledger-1', kind: 'purchase', amount_micro: 100_000, created_at: 123 }] })
    if (path === '/api/export/authorize') {
      assert.equal(body.deviceId, deviceId)
      assert.deepEqual({ docHash: body.docHash, format: body.format, revision: body.revision }, exportBinding)
      if (!paid) return send(403, { error: 'EXPORT_REQUIRES_PAID' })
      const exp = Math.floor(Date.now() / 1000) + 300
      issued = signExportCapability({ jti: 'ticket-1', sub: 'reader', deviceId, ...exportBinding!, exp }, { privateKey, algorithm: 'ES256' })
      return send(201, { capability_token: issued, expires_at: exp })
    }
    if (path === '/api/export/complete') {
      assert.equal(body.capabilityToken, issued)
      assert.equal(body.jti, 'ticket-1')
      assert.equal(body.docHash, exportBinding?.docHash)
      assert.equal(body.format, exportBinding?.format)
      assert.equal(used, false)
      assert.match(readFileSync(output, 'utf8'), /Test paragraph/)
      used = true
      completionCount++
      return send(200, { ok: true, jti: 'ticket-1' })
    }
    throw new Error(`意外请求路径：${path}`)
  } catch (error) {
    serverErrors.push(error)
    if (!res.headersSent) send(500, { error: 'TEST_ASSERTION_FAILED' })
    else res.end()
  }
})

server.listen(0, '127.0.0.1')
try {
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const baseUrl = `http://127.0.0.1:${addr.port}`
  registerCommercialIpc()
  registerExportIpc()
  const handlers = (ipcMain as unknown as { _handlers: Map<string, (event: object, input: object) => unknown> })._handlers
  const invoke = async <T>(name: string, input: object): Promise<T> => await handlers.get(name)!({}, input) as T
  const defaultConfig = authStore.getConfig()
  assert.ok(defaultConfig.apiBaseUrl.startsWith('https://'))
  assert.equal(defaultConfig.customApiBaseUrl, '')
  assert.equal(commercial.currentState().apiBaseUrl, '')
  assert.equal(commercial.currentState().apiBaseUrlLocked, false)
  const defaultDisk = readFileSync(join(root, 'commercial.json'), 'utf8')
  assert.equal(defaultDisk.includes(defaultConfig.apiBaseUrl), false)
  assert.equal(JSON.parse(defaultDisk).apiBaseUrl, undefined)

  authStore.setRefreshToken(defaultConfig.apiBaseUrl, initialRefresh)
  const defaultSessionDisk = readFileSync(join(root, 'commercial.json'), 'utf8')
  assert.equal(defaultSessionDisk.includes(defaultConfig.apiBaseUrl), false)
  assert.equal(JSON.parse(defaultSessionDisk).sessionOrigin, 'default')
  const legacyRoot = mkdtempSync(join(tmpdir(), 'insitu-commercial-legacy-'))
  try {
    const legacyStored = {
      ...JSON.parse(defaultSessionDisk),
      apiBaseUrl: defaultConfig.apiBaseUrl,
      sessionOrigin: defaultConfig.apiBaseUrl
    }
    writeFileSync(join(legacyRoot, 'commercial.json'), JSON.stringify(legacyStored, null, 2), 'utf8')
    execFileSync(process.execPath, [process.argv[1], '--check-legacy-scrub'], {
      stdio: 'inherit',
      timeout: 5_000,
      env: { ...process.env, READER_TEST_USER_DATA: legacyRoot }
    })
  } finally {
    rmSync(legacyRoot, { recursive: true, force: true })
  }
  authStore.clearRefreshToken()

  process.env.INSITU_CLOUD_URL = 'https://locked.example.test'
  try {
    const locked = commercial.currentState()
    assert.equal(locked.apiBaseUrlLocked, true)
    assert.equal(locked.apiBaseUrl, '')
    assert.equal(authStore.getConfig().apiBaseUrl, 'https://locked.example.test')
    await assert.rejects(invoke('commercial:setConfig', { apiBaseUrl: 'https://other.example.test' }), /已由系统配置锁定/)
  } finally {
    delete process.env.INSITU_CLOUD_URL
  }

  const customState = await invoke<CommercialAccountState>('commercial:setConfig', { apiBaseUrl: 'https://custom.example.test/' })
  assert.equal(customState.apiBaseUrl, 'https://custom.example.test')
  assert.equal(authStore.getConfig().apiBaseUrl, 'https://custom.example.test')
  const restored = await invoke<CommercialAccountState>('commercial:setConfig', { apiBaseUrl: '' })
  assert.equal(restored.apiBaseUrl, '')
  assert.equal(authStore.getConfig().apiBaseUrl, defaultConfig.apiBaseUrl)
  assert.equal(readFileSync(join(root, 'commercial.json'), 'utf8').includes(defaultConfig.apiBaseUrl), false)
  await invoke<CommercialAccountState>('commercial:setConfig', { apiBaseUrl: 'https://custom.example.test' })
  const echoDefault = await invoke<CommercialAccountState>('commercial:setConfig', { apiBaseUrl: defaultConfig.apiBaseUrl })
  assert.equal(echoDefault.apiBaseUrl, '')
  assert.equal(authStore.getConfig().apiBaseUrl, defaultConfig.apiBaseUrl)
  assert.equal(readFileSync(join(root, 'commercial.json'), 'utf8').includes(defaultConfig.apiBaseUrl), false)
  console.log('PASS: 默认云端地址不向渲染层与本地配置暴露、旧配置自动清理且支持自定义替换与恢复默认')

  const initial = commercial.setConfig({ apiBaseUrl: baseUrl })
  assert.equal(initial.apiBaseUrl, baseUrl)
  assert.equal(initial.aiMode, 'hosted')
  assert.equal(initial.loggedIn, false)
  assert.equal(initial.bonusExpiresAt, null)
  const localProfile = await invoke<CommercialAccountState>('commercial:updateProfile', { nickname: '本地读者', avatar: 'preset:amber' })
  assert.equal(localProfile.nickname, '本地读者')
  assert.equal(localProfile.avatar, 'preset:amber')
  await commercial.sendCode(email)
  const loggedIn = await commercial.login(email, '123456')
  assert.equal(loggedIn.deviceId, initial.deviceId)
  assert.equal(loggedIn.email, email)
  assert.equal(loggedIn.nickname, '')
  assert.equal(loggedIn.avatar, '')
  const syncedProfile = await invoke<CommercialAccountState>('commercial:updateProfile', { nickname: '林清浅', avatar: 'preset:sage' })
  assert.equal(syncedProfile.nickname, '林清浅')
  assert.equal(syncedProfile.avatar, 'preset:sage')
  assert.equal(cloudNickname, '林清浅')
  assert.equal(cloudAvatar, 'preset:sage')
  assert.equal(events.at(-1)?.nickname, '林清浅')
  await assert.rejects(invoke('commercial:updateProfile', { avatar: 'data:image/svg+xml;base64,PHN2Zz4=' }), /头像格式或大小无效/)
  assert.equal(loggedIn.bonusCredits, 10)
  assert.equal(loggedIn.bonusExpiresAt, bonusExpiresAt)
  assert.equal(events.at(-1)?.bonusExpiresAt, bonusExpiresAt)
  const diskPath = join(root, 'commercial.json')
  const disk = readFileSync(diskPath, 'utf8')
  assert.ok(!disk.includes(access) && !disk.includes(refresh))
  const stored = JSON.parse(disk)
  assert.ok(stored.fallbackRefreshToken)
  assert.equal(stored.encryptedRefreshToken, undefined)
  if (process.platform !== 'win32') assert.equal(statSync(diskPath).mode & 0o777, 0o600)
  const restartRoot = mkdtempSync(join(tmpdir(), 'insitu-commercial-restart-'))
  try {
    copyFileSync(diskPath, join(restartRoot, 'commercial.json'))
    execFileSync(process.execPath, [process.argv[1], '--check-restart'], {
      stdio: 'inherit',
      timeout: 5_000,
      env: { ...process.env, READER_TEST_USER_DATA: restartRoot }
    })
  } finally {
    rmSync(restartRoot, { recursive: true, force: true })
  }
  console.log('PASS: 登录回落密文、重启恢复、系统存储迁移与体验积分到期广播')

  const opts = { messages: [{ role: 'user' as const, content: 'chat' }], model: 'must-be-ignored', baseUrl: 'https://unused.example.test' }
  access = 'expired-on-server'
  assert.equal(await chat(opts), '托管')
  assert.equal(rotation, 1)
  assert.equal(hostedRequests[0].id, hostedRequests[1].id)
  assert.equal(hostedRequests[1].auth, `Bearer ${access}`)
  assert.equal(hostedRequests[1].feature, undefined)
  assert.equal(hostedRequests[1].maxTokens, 4096)
  assert.ok(events.some(event => event.availableCredits === 9.5))
  let streamed = ''
  assert.equal(await chatStream({ ...opts, onDelta: delta => { streamed += delta } }), '流式')
  assert.equal(streamed, '流式')
  assert.ok(events.some(event => event.availableCredits === 9))
  await assert.rejects(chat({ messages: [{ role: 'user', content: 'depleted' }] }), /原页积分不足/)
  const controller = new AbortController()
  const abort = chat({ messages: [{ role: 'user', content: 'abort' }], signal: controller.signal })
  setTimeout(() => controller.abort(), 30)
  await assert.rejects(abort, { name: 'AbortError' })
  console.log('PASS: 托管 Bearer、401 续期同幂等键、余额广播、402 和取消')

  const doc: DocData = { id: 'test-doc', name: 'Test', title: 'Test', sourcePath: '', folderId: 'root', sourceFormat: 'pdf', direction: 'en-zh', createdAt: 1, updatedAt: 1, pct: 0, lastParaIdx: 0, lastParaId: '', offsetRatio: 0, readMask: [], profile: null, pairsCount: 1, translatedCount: 1, translationStatus: 'done', pairs: [{ id: 'p1', en: 'Test paragraph', zh: '测试段落', zhStatus: 'done' }] }
  saveDoc(doc)
  const sceneStart = hostedRequests.length
  const profile = await generateProfile('Test paragraph')
  assert.equal(profile.title, '测试定位')
  assert.equal((await lookupWord('test', { docTitle: doc.title, domain: '', terms: [], sentence: 'Test paragraph' })).def, '测试释义')
  assert.deepEqual((await translateParagraph('Test paragraph.', profile)).sentences, ['托管'])
  assert.deepEqual((await translateParagraphBatch([{ id: 1, en: 'Test paragraph.', enSentences: ['Test paragraph.'] }], profile)).matched.get(1)?.sentences, ['测试批量译文'])
  assert.deepEqual(await translateLabels(['Test label'], profile), ['测试标签译文'])
  const messages = [{ role: 'user' as const, content: '请解释测试段落' }]
  assert.equal((await askSelection({ context: { docId: doc.id, selectedText: 'Test paragraph' }, messages })).reply, '托管')
  const scope = { type: 'doc' as const, docId: doc.id }
  assert.equal((await assistantChat(messages, { scope, mode: 'qa' })).reply, '流式')
  assert.equal((await assistantChat(messages, { scope, mode: 'qa', thinking: true })).reply, '流式')
  assert.equal((await assistantChat(messages, { scope: { type: 'all' }, mode: 'tutor', thinking: true })).reply, '流式')
  assert.equal((await assistantChat(messages, { scope, mode: 'tutor' })).reply, '流式')
  const tutorThinkingRes = await assistantChat(messages, { scope, mode: 'tutor', thinking: true })
  assert.equal(tutorThinkingRes.reply, '流式')
  assert.equal(tutorThinkingRes.reasoning, '托管思考')
  assert.deepEqual(hostedRequests.slice(sceneStart).map(({ feature, maxTokens, stream }) => [feature, maxTokens, stream]), [
    ['profile', 2048, false], ['lookup', 512, false], ['translate', 1024, false], ['translate', 2048, false],
    ['translate', 2048, false], ['ask', 4096, false], ['ask', 4096, true], ['ask', 4096, true],
    ['ask', 4096, true], ['tutor', 4096, true], ['tutor_thinking', 6144, true]
  ])
  console.log('PASS: 托管各场景请求发送对应输出上限和场景标记（含导读深度思考计费）')

  saveSettings({ baseUrl: `${baseUrl}/byok`, model: 'local', key: 'test-byok' })
  assert.equal(commercial.currentState().aiMode, 'byok')
  commercial.setConfig({ aiMode: 'byok' })
  process.env.INSITU_CLOUD_URL = 'invalid-hosted-url'
  try {
    assert.equal(await chat({ ...opts, baseUrl: undefined, model: 'local-override', feature: 'lookup', maxTokens: 512 }), '本地')
  } finally { delete process.env.INSITU_CLOUD_URL }
  assert.equal(hostedRequests.length, sceneStart + 11)
  console.log('PASS: 旧 BYOK 自动保留，模式切换后不发送托管字段')

  const exportInput = { docId: doc.id, format: 'md-bilingual' as const }
  exportBinding = { docHash: computeDocumentHash(doc), revision: doc.updatedAt, format: exportInput.format }
  assert.deepEqual(await invoke('commercial:authorizeExport', exportInput), { ok: false, code: 'EXPORT_REQUIRES_PAID' })
  assert.deepEqual(await commercial.packages(), [{ skuId: 'sku', name: '100 积分', credits: 100, priceFen: 990 }])
  const badLink = await commercial.createOrder('sku', 'bad-link')
  assert.equal(badLink.paymentOpened, false)
  assert.equal(badLink.qrCode, undefined)
  assert.equal(badLink.externalPaymentUrl, undefined)
  const badCreds = await commercial.createOrder('sku', 'bad-creds')
  assert.equal(badCreds.paymentOpened, false)
  assert.equal(badCreds.qrCode, undefined)
  const alipayReal = await commercial.createOrder('sku', 'alipay-real')
  assert.equal(alipayReal.paymentOpened, false)
  assert.equal(alipayReal.externalPaymentUrl, 'https://mobilecodec.alipay.com/show.htm?code=EXAMPLE')
  assert.equal(alipayReal.expireTime, '2026-12-28 08:00:00')
  assert.match(alipayReal.qrCode ?? '', /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/)
  assert.match(Buffer.from((alipayReal.qrCode ?? '').split(',')[1], 'base64').toString('utf8'), /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  const alipayOnly = await commercial.createOrder('sku', 'alipay-no-qr-url')
  assert.equal(alipayOnly.paymentOpened, false)
  assert.equal(alipayOnly.externalPaymentUrl, undefined)
  assert.match(alipayOnly.qrCode ?? '', /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/)
  const qrHttpsOnly = await commercial.createOrder('sku', 'qr-https-only')
  assert.equal(qrHttpsOnly.paymentOpened, true)
  assert.equal(qrHttpsOnly.externalPaymentUrl, 'https://mobilecodec.alipay.com/show.htm?code=FALLBACK')
  const webOrder = await commercial.createOrder('sku', 'order-1')
  assert.equal(webOrder.paymentOpened, true)
  assert.equal(webOrder.externalPaymentUrl, 'https://pay.example.test/checkout')
  assert.match(webOrder.qrCode ?? '', /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/)
  assert.deepEqual(opened, ['https://mobilecodec.alipay.com/show.htm?code=FALLBACK', 'https://pay.example.test/checkout'])
  const firstPoll = await commercial.pollOrder('order-1', 0)
  assert.equal(firstPoll.status, 'PENDING')
  assert.equal(firstPoll.providerStatus, 'UNKNOWN')
  assert.equal(firstPoll.checkedAt, null)
  assert.equal((await commercial.pollOrder('order-1', 14_999)).status, 'PENDING')
  assert.equal(pollCount, 1)
  const paidPoll = await commercial.pollOrder('order-1', 15_000)
  assert.equal(paidPoll.status, 'PAID')
  assert.equal(paidPoll.providerStatus, 'PAID')
  assert.equal(paidPoll.checkedAt, '2026-12-27T10:00:00Z')
  assert.equal(pollCount, 2)
  assert.equal(events.at(-1)?.exportUnlocked, true)
  assert.equal((await commercial.ledger())[0].amountMicro, 100_000)
  console.log('PASS: 支付宝充值下单、外链校验、15 秒查单限制、到账与流水')

  const ticket = await invoke<ExportAuthorizeResult>('commercial:authorizeExport', exportInput)
  assert.ok(ticket.ok)
  const signatureParts = ticket.capabilityToken.split('.')
  const changed = Buffer.from(signatureParts[2], 'base64url')
  changed[0] ^= 1
  const tampered = `${signatureParts[0]}.${signatureParts[1]}.${changed.toString('base64url')}`
  assert.equal((await invoke<ExportResult>('export:document', { ...exportInput, capabilityToken: tampered })).error?.code, 'EXPORT_CAPABILITY_INVALID')
  const forged = signExportCapability({ jti: 'ticket-forged', sub: 'reader', deviceId, ...exportBinding!, exp: ticket.exp }, { privateKey: attackerPrivateKey, algorithm: 'ES256' })
  assert.equal((await invoke<ExportResult>('export:document', { ...exportInput, capabilityToken: forged })).error?.code, 'EXPORT_CAPABILITY_INVALID')
  assert.equal(verifyExportCapability(forged, exportBinding!, { verifyToken: () => true, consume: false }).error?.code, 'EXPORT_CAPABILITY_INVALID')
  assert.equal(verifyExportCapability(ticket.capabilityToken, { ...exportBinding!, sub: 'other-account', deviceId }, { publicKey, verifyToken: () => true, consume: false }).error?.code, 'EXPORT_CAPABILITY_INVALID')
  assert.equal(verifyExportCapability(ticket.capabilityToken, { ...exportBinding!, sub: 'reader', deviceId }, { publicKey, verifyToken: () => false, consume: false }).error?.code, 'EXPORT_CAPABILITY_INVALID')
  assert.equal(verifyExportCapability(ticket.capabilityToken, { ...exportBinding!, sub: 'reader', deviceId }, { publicKey, consume: false }).ok, true)
  const exportResult = await invoke<ExportResult>('export:document', { ...exportInput, capabilityToken: ticket.capabilityToken })
  assert.equal(exportResult.ok, true)
  assert.equal(completionCount, 0)
  const receipt = { jti: ticket.jti, docHash: ticket.docHash, format: exportInput.format }
  await invoke('commercial:completeExport', receipt)
  assert.equal(completionCount, 1)
  assert.equal((await invoke<ExportResult>('export:document', { ...exportInput, capabilityToken: ticket.capabilityToken })).error?.code, 'EXPORT_CAPABILITY_REPLAYED')
  console.log('PASS: 未付费 403、真实导出 IPC 落盘后核销、拒绝票据重放')

  access = 'expired-again'
  await commercial.logout()
  assert.equal(rotation, 2)
  assert.equal(loggedOut, true)
  assert.equal(commercial.currentState().loggedIn, false)
  assert.equal(commercial.currentState().nickname, '本地读者')
  assert.equal(JSON.parse(readFileSync(diskPath, 'utf8')).fallbackRefreshToken, undefined)
  bonusExpiresAt = undefined
  const relogin = await commercial.login(email, '123456')
  assert.equal(relogin.bonusExpiresAt, null)
  assert.equal(relogin.nickname, '林清浅')
  assert.equal(relogin.avatar, 'preset:sage')
  await commercial.deleteAccount()
  assert.equal(deleted, true)
  assert.equal(commercial.currentState().loggedIn, false)
  assert.deepEqual(serverErrors, [])
  console.log('PASS: 会话续期后登出与注销')

  const closedServer = createServer()
  closedServer.listen(0, '127.0.0.1')
  await once(closedServer, 'listening')
  const closedAddr = closedServer.address()
  assert.ok(closedAddr && typeof closedAddr !== 'string')
  const unreachableUrl = `http://127.0.0.1:${closedAddr.port}`
  await new Promise<void>(resolve => closedServer.close(() => resolve()))
  commercial.setConfig({ apiBaseUrl: unreachableUrl })
  await assert.rejects(commercial.sendCode(email), (err: unknown) => {
    assert.ok(err instanceof Error)
    assert.match(err.message, /无法连接到云端服务/)
    assert.equal(err.message.includes('127.0.0.1'), false)
    assert.equal(err.message.includes(String(closedAddr.port)), false)
    return true
  })
  console.log('PASS: 云端网络异常提示不暴露服务地址')
} finally {
  BrowserWindow.getAllWindows = originalWindows
  shell.openExternal = originalOpen
  dialog.showSaveDialog = originalDialog
  server.closeAllConnections()
  await new Promise<void>(resolve => server.close(() => resolve()))
  rmSync(root, { recursive: true, force: true })
}
