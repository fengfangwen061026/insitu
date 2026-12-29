// 冒烟测试：语境查词前缀缓存对齐、持久化本地缓存与单词本词形复用
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const testUserData = mkdtempSync(join(tmpdir(), 'reader-lookup-cache-'))
process.env.READER_TEST_USER_DATA = testUserData

import {
  buildLookupMessages,
  clipLookupSentence,
  lookupCacheKey,
  lookupWord
} from '../../src/main/services/lookup.ts'
import { saveSettings } from '../../src/main/storage/settings.ts'
import { findSavedWordDefinition, lookupLocalDict } from '../../src/renderer/src/data/dict.ts'
import type { WordItem } from '../../src/shared/types.ts'

// 1. Prompt 前缀顺序：同文档查不同词时 system 逐字节一致，变动单词与原句放在 user 侧
const docCtx1 = {
  docTitle: '3D Gaussian Splatting',
  domain: '计算机图形学',
  terms: ['splatting 泼溅', 'radiance field 辐射场'],
  sentence: 'Anisotropic Gaussians represent the radiance field compactly.'
}
const docCtx2 = {
  ...docCtx1,
  terms: [...docCtx1.terms].reverse(),
  sentence: ''
}
const built1 = buildLookupMessages('anisotropic', docCtx1, 'us')
const built2 = buildLookupMessages('compactly', docCtx2, 'us')
assert.equal(
  built1.messages[0].content,
  built2.messages[0].content,
  'same-document lookups keep identical system prefix regardless of word, sentence, or term order'
)
assert.ok(
  built1.messages[0].content.includes('3D Gaussian Splatting') &&
    built1.messages[0].content.includes('splatting 泼溅'),
  'system prompt carries stable doc metadata and glossary ahead of dynamic word'
)
assert.ok(
  built1.messages[1].content.startsWith('【单词】anisotropic') &&
    !built1.messages[1].content.includes('splatting 泼溅'),
  'user message carries only the varying word and clipped sentence'
)

// 2. 超长原句围绕目标词裁剪，防止整段文本灌入单次查词
const longSentence = `${'alpha '.repeat(80)}anisotropic ${'beta '.repeat(80)}`
const clipped = clipLookupSentence(longSentence, 'anisotropic')
assert.ok(clipped.length <= 480 && clipped.includes('anisotropic'), 'clips long lookup sentence around target word')

// 3. 缓存键按词边界过滤无关术语以支持同领域跨文档命中
const keyA = lookupCacheKey(
  'anisotropic',
  { docTitle: 'Doc A', domain: '计算机图形学', terms: ['unrelated 无关词', 'AI 人工智能'], sentence: 'The author said the detail uses anisotropic filter.' },
  'us'
)
const keyB = lookupCacheKey(
  'anisotropic',
  { docTitle: 'Doc B', domain: '计算机图形学', terms: ['other 其他词'], sentence: 'The author said the detail uses anisotropic filter.' },
  'us'
)
assert.equal(keyA, keyB, 'cache key uses word boundaries and ignores unrelated glossary entries to maximize cross-doc reuse')

// 4. 单词本词形复用 & 离线核心词库覆盖
const savedWords: WordItem[] = [
  {
    id: 'w1',
    word: 'anisotropic',
    phon: '/ˌænaɪsəˈtrɒpɪk/',
    pos: 'adj.',
    def: '各向异性的',
    src: 'paper.pdf',
    eg: 'Anisotropic Gaussians.',
    time: '今天',
    known: false
  },
  {
    id: 'w2',
    word: 'anisotropic',
    phon: '',
    def: '',
    src: 'paper2.pdf',
    eg: '',
    time: '今天',
    known: false
  }
]
assert.equal(findSavedWordDefinition(savedWords, 'anisotropic', 'w2')?.id, 'w1', 'reuses saved word definition across entries')
assert.equal(findSavedWordDefinition(savedWords, 'anisotropic', 'w1'), undefined, 'excludes self id when searching saved definitions')
assert.ok(lookupLocalDict('approximating')?.def.includes('近似'), 'lookupLocalDict covers core offline entries with lemmatization')

// 5. 端到端 Mock LLM：首查写缓存，复查 0 次请求，省略 eg 时回退到原句
let requestCount = 0
const server = createServer((req, res) => {
  let raw = ''
  req.on('data', (chunk) => {
    raw += chunk
  })
  req.on('end', () => {
    requestCount++
    const body = JSON.parse(raw || '{}') as { messages?: { role: string; content: string }[] }
    const userMsg = body.messages?.[1]?.content ?? ''
    const hasSentence = userMsg.includes('【原句】')
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                phon: '/ˌænaɪsəˈtrɑːpɪk/',
                pos: 'adj.',
                def: '各向异性的（不同方向性质不同）',
                ...(hasSentence ? {} : { eg: 'Anisotropic filtering improves texture clarity.' })
              })
            }
          }
        ]
      })
    )
  })
})

server.listen(0, '127.0.0.1')
try {
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  saveSettings({
    baseUrl: `http://127.0.0.1:${addr.port}/v1/chat/completions`,
    model: 'mock-lookup-model',
    key: 'test-only-dummy-key',
    phoneticPreference: 'us'
  })

  // 并发查询同一词时合并为单次请求，且返回结果不泄漏内部 lastUsedAt 字段
  const [first, concurrentFirst] = await Promise.all([
    lookupWord('anisotropic', docCtx1),
    lookupWord('anisotropic', docCtx1)
  ])
  assert.equal(requestCount, 1, 'concurrent identical lookups coalesce into a single LLM request')
  assert.equal(first.def, '各向异性的（不同方向性质不同）')
  assert.equal(concurrentFirst.def, first.def)
  assert.equal(first.eg, docCtx1.sentence, 'falls back to clipped source sentence when LLM omits eg')
  assert.equal('lastUsedAt' in (first as unknown as Record<string, unknown>), false, 'lookup result does not leak cache metadata')

  // 第二次查询：保留与原句相关的术语，更换文档名与无关术语仍直接命中缓存，零 LLM 请求
  const second = await lookupWord('anisotropic', {
    ...docCtx1,
    docTitle: 'Another Paper',
    terms: ['radiance field 辐射场', 'irrelevant 无关术语']
  })
  assert.equal(requestCount, 1, 'repeat lookup hits local cache without calling LLM')
  assert.equal(second.def, first.def)
  assert.equal('lastUsedAt' in (second as unknown as Record<string, unknown>), false, 'cached lookup result does not leak cache metadata')

  // 相关术语变更时不误用旧缓存，重新请求语境释义
  await lookupWord('anisotropic', {
    ...docCtx1,
    terms: ['radiance field 光辉场']
  })
  assert.equal(requestCount, 2, 'relevant glossary change bypasses stale cache cleanly')

  // 无原句查询独立命中 LLM 并保留模型生成例句
  const noSentence = await lookupWord('anisotropic', docCtx2)
  assert.equal(requestCount, 3, 'sentence-less lookup fetches definition with generated example')
  assert.equal(noSentence.eg, 'Anisotropic filtering improves texture clarity.')

  // 等待防抖写盘确认持久化落盘
  await new Promise((resolve) => setTimeout(resolve, 260))
  assert.ok(existsSync(join(testUserData, 'data', 'lookup-cache.json')), 'persists lookup-cache.json to disk')

  console.log('ALL LOOKUP CACHE SMOKE TESTS PASSED')
} finally {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  rmSync(testUserData, { recursive: true, force: true })
}
