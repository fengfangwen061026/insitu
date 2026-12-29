// 冒烟测试：翻译管线提速（文档定位采样、预编号句级对齐、多段批量翻译、受控并发与限流退避、按批增量落盘）
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ImportProgressEvent } from '../../src/shared/ipc.ts'

const tmpRoot = mkdtempSync(join(tmpdir(), 'reader-translate-smoke-'))
process.env.READER_TEST_USER_DATA = join(tmpRoot, 'userdata')

const assert = (cond: boolean, msg: string) => {
  if (!cond) {
    console.error('FAIL:', msg)
    rmSync(tmpRoot, { recursive: true, force: true })
    process.exit(1)
  }
  console.log('PASS:', msg)
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  })
}

function chatOk(content: string): Response {
  return jsonResponse({ choices: [{ message: { content } }] })
}

const origFetch = globalThis.fetch

try {
  const {
    BatchFormatError,
    LlmHttpError,
    chat,
    isUntranslatableText,
    parseJsonLoose,
    sampleTextForProfile,
    splitSentences,
    translateParagraph,
    translateParagraphBatch
  } = await import('../../src/main/services/llm.ts')
  const {
    buildTranslationBatches,
    continueTranslation,
    genDocId,
    importFile,
    pauseTranslation,
    rebuildPdfLayout,
    rotatePdfPage,
    runConcurrentTasks,
    translateDocumentRange,
    updateDocGlossaryAndRetranslate
  } = await import('../../src/main/services/importer.ts')
  const cache = await import('../../src/main/services/translationCache.ts')
  const { getSettings, getTranslateConcurrency, getTranslationBehavior, saveSettings } = await import('../../src/main/storage/settings.ts')
  const docstore = await import('../../src/main/storage/docstore.ts')
  const annotationStore = await import('../../src/main/storage/annotationStore.ts')
  const { BrowserWindow } = await import('electron')
  const {
    DEFAULT_TRANSLATE_CONCURRENCY,
    normalizeTranslateConcurrency
  } = await import('../../src/shared/ipc.ts')
  const { applyLiveTranslationEvent, isImportActive } = await import('../../src/renderer/src/core/liveTranslation.ts')
  const { EMPTY_PROFILE } = await import('../../src/shared/types.ts')

  // 1. 文档定位采样：短文保留全文，长文覆盖首/中/尾且控制体积
  const shortDoc = 'Intro paragraph.\n\nConclusion paragraph.'
  assert(sampleTextForProfile(shortDoc, 500) === shortDoc, 'short doc kept verbatim for profile')

  const longDoc = `${'HEAD_MARKER '.repeat(400)}\n\n${'MID_MARKER '.repeat(500)}\n\n${'TAIL_MARKER '.repeat(400)}`
  const sampled = sampleTextForProfile(longDoc, 2000)
  assert(sampled.length <= 2100, `long doc sampled within budget (${sampled.length})`)
  assert(sampled.includes('HEAD_MARKER'), 'sampled profile text preserves head')
  assert(sampled.includes('MID_MARKER'), 'sampled profile text preserves middle')
  assert(sampled.includes('TAIL_MARKER'), 'sampled profile text preserves tail')

  // 2. 容错 JSON 解析
  const loose1 = parseJsonLoose('<think>思考中</think>\n以下是结果：\n{"paragraphs":[{"id":1,"sentences":["译文"]}]}\n完毕') as {
    paragraphs: { id: number; sentences: string[] }[]
  }
  assert(loose1.paragraphs[0].sentences[0] === '译文', 'parseJsonLoose strips thinking and prose wrapper')

  // 3. 无需翻译文本识别
  assert(isUntranslatableText(''), 'empty text is untranslatable')
  assert(isUntranslatableText('  2024.05 ± 1.2%  '), 'pure numbers and symbols skipped')
  assert(isUntranslatableText('第三章 实验结果'), 'pure Chinese skipped')
  assert(isUntranslatableText('https://example.org/paper.pdf'), 'pure URL skipped')
  assert(isUntranslatableText('alice@lab.edu'), 'pure email skipped')
  assert(!isUntranslatableText('Fig. 1'), 'English figure label still translated')
  assert(!isUntranslatableText('Light reactions occur in chloroplasts.'), 'English prose translated')

  // 4. 批次打包：按段数 / 字符数 / 句数切分，超长单段独占一批
  const samplePairs = [
    { id: 'p0', en: 'Short one.', zh: '', zhStatus: 'pending' as const },
    { id: 'p1', en: 'Short two.', zh: '', zhStatus: 'pending' as const },
    { id: 'p2', en: 'Short three.', zh: '', zhStatus: 'pending' as const },
    { id: 'p3', en: 'A '.repeat(150).trim() + '.', zh: '', zhStatus: 'pending' as const },
    { id: 'p4', en: 'Tail sentence.', zh: '', zhStatus: 'pending' as const }
  ]
  const batches = buildTranslationBatches(samplePairs, [0, 1, 2, 3, 4], {
    maxPairsPerBatch: 2,
    maxCharsPerBatch: 220,
    maxSentencesPerBatch: 10
  })
  assert(batches.length === 4, `batches split by pair/char limits (got ${batches.length})`)
  assert(batches[0].join(',') === '0,1', 'batch 0 groups first two short pairs')
  assert(batches[1].join(',') === '2', 'batch 1 isolated before oversized pair')
  assert(batches[2].join(',') === '3', 'oversized pair gets dedicated batch')
  assert(batches[3].join(',') === '4', 'tail pair placed in final batch')

  // 5. 受控并发池：真实并行 + 429 同窗降并发与冷却 + 401 致命错误立即止损
  let peakInFlight = 0
  let curInFlight = 0
  const finishedOrder: number[] = []
  await runConcurrentTasks([0, 1, 2, 3, 4, 5], {
    concurrency: 3,
    worker: async (n) => {
      curInFlight++
      peakInFlight = Math.max(peakInFlight, curInFlight)
      await new Promise((r) => setTimeout(r, 15))
      curInFlight--
      finishedOrder.push(n)
    }
  })
  assert(peakInFlight === 3, `concurrent pool reached target concurrency (${peakInFlight})`)
  assert(finishedOrder.length === 6, 'all 6 concurrent tasks completed')

  // 429 冷却与降并发测试（注入虚拟时钟，零等待耗时）
  let fakeNow = 10_000
  const sleepCalls: number[] = []
  let activePeakAfter429 = 0
  let cur429 = 0
  const rateLimitResult = await runConcurrentTasks([0, 1, 2, 3, 4, 5, 6, 7], {
    concurrency: 4,
    now: () => fakeNow,
    sleep: async (ms) => {
      sleepCalls.push(ms)
      fakeNow += ms
    },
    worker: async (n, controls) => {
      cur429++
      // n >= 4 是 429 冷却后新派发的任务，此时并发上限应已从 4 降至 2（同窗双 429 不应连降到 1）
      if (n >= 4) activePeakAfter429 = Math.max(activePeakAfter429, cur429)
      if (n === 0 || n === 1) {
        controls.notifyRateLimit(1500)
      }
      await new Promise((r) => setTimeout(r, 10))
      cur429--
    }
  })
  assert(rateLimitResult.completed === 8, 'all tasks completed after 429 backoff')
  assert(sleepCalls.length >= 1 && sleepCalls[0] === 1500, `cooldown respected Retry-After (${sleepCalls.join(',')})`)
  assert(activePeakAfter429 === 2, `concurrency dropped cleanly from 4 to 2 after same-window 429s (got ${activePeakAfter429})`)

  // 401 致命错误止损
  let startedFatal = 0
  const fatalResult = await runConcurrentTasks([0, 1, 2, 3, 4, 5], {
    concurrency: 2,
    worker: async (n) => {
      startedFatal++
      if (n === 0) throw new LlmHttpError(401, 'LLM 鉴权失败（401）')
    }
  })
  assert(fatalResult.stoppedEarly && fatalResult.fatalError instanceof LlmHttpError, '401 triggers immediate fatal stop')
  assert(startedFatal <= 2, `401 did not dispatch remaining queued tasks (started=${startedFatal})`)

  // 配置测试用 LLM 设置
  saveSettings({ baseUrl: 'https://mock-llm.local/v1', model: 'mock-fast-model', key: 'sk-test-key' })

  // 6. temperature 400 自动记忆：首次降级重试，后续不再浪费双倍请求
  let tempReqCount = 0
  let sawTempOnThirdCall = false
  globalThis.fetch = (async (_url, init) => {
    tempReqCount++
    const body = JSON.parse(String(init?.body ?? '{}')) as { temperature?: number }
    if (tempReqCount === 1 && body.temperature !== undefined) {
      return jsonResponse({ error: 'unsupported_value: temperature is not supported' }, 400)
    }
    if (tempReqCount === 3 && body.temperature !== undefined) {
      sawTempOnThirdCall = true
    }
    return chatOk('连接正常')
  }) as typeof fetch

  await chat({ model: 'o-series-no-temp', messages: [{ role: 'user', content: 'ping' }], temperature: 0.3 })
  await chat({ model: 'o-series-no-temp', messages: [{ role: 'user', content: 'ping2' }], temperature: 0.3 })
  assert(tempReqCount === 3 && !sawTempOnThirdCall, `unsupported temperature cached across calls (reqs=${tempReqCount})`)

  // 7. 单段翻译优化：单句走纯文本快路径；多句带编号输入且不对齐时复用译文不发第 3 次请求
  let singleCalls = 0
  let capturedUserPrompts: string[] = []
  globalThis.fetch = (async (_url, init) => {
    singleCalls++
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages: { role: string; content: string }[] }
    const userMsg = body.messages[body.messages.length - 1]?.content ?? ''
    capturedUserPrompts.push(userMsg)
    if (singleCalls === 1) {
      return chatOk('光合作用导论')
    }
    if (singleCalls === 2) {
      return chatOk('{"sentences":["第一句译文。","第二句译文。"]}')
    }
    // 故意返回句数不匹配但完整的译文，验证最多 2 次请求即直接回退整段，不再触发第 3 次调用
    return chatOk('{"sentences":["合并后的完整译文。"]}')
  }) as typeof fetch

  const rSingle = await translateParagraph('Introduction to Photosynthesis', EMPTY_PROFILE)
  assert(rSingle.sentences.length === 1 && rSingle.sentences[0] === '光合作用导论', 'single-sentence uses direct fast path')
  assert(singleCalls === 1, 'single-sentence takes exactly 1 LLM call')

  const rMulti = await translateParagraph('First sentence. Second sentence.', EMPTY_PROFILE)
  assert(rMulti.sentences.length === 2 && rMulti.sentences[1] === '第二句译文。', 'multi-sentence numbered alignment hits on 1st call')
  assert(capturedUserPrompts[1].includes('(1) First sentence.') && capturedUserPrompts[1].includes('(2) Second sentence.'), 'multi-sentence prompt supplies explicit numbered split')
  assert(singleCalls === 2, 'aligned multi-sentence takes exactly 1 LLM call')

  const rMismatch = await translateParagraph('Alpha one. Beta two.', EMPTY_PROFILE)
  assert(rMismatch.sentences.length === 1 && rMismatch.sentences[0] === '合并后的完整译文。', 'mismatched multi-sentence reuses parsed translation without 3rd call')
  assert(singleCalls === 4, `mismatched multi-sentence made 2 calls instead of 3 (total=${singleCalls})`)

  // 8. 批量翻译解析与 FormatError 降级信号
  globalThis.fetch = (async () => {
    return chatOk(
      JSON.stringify({
        paragraphs: [
          { id: 'P1', sentences: ['标题翻译'] },
          { id: 2, sentences: ['第一句。', '第二句。'] }
          // 故意遗漏 id: 3 以测试精准 unmatchedIds 补翻
        ]
      })
    )
  }) as typeof fetch

  const batchOut = await translateParagraphBatch(
    [
      { id: 1, en: '# Title', enSentences: ['# Title'], layoutType: 'title' },
      { id: 2, en: 'One. Two.', enSentences: splitSentences('One. Two.') },
      { id: 3, en: 'Missing para.', enSentences: ['Missing para.'] }
    ],
    EMPTY_PROFILE
  )
  assert(batchOut.matched.size === 2, 'batch matched 2 paragraphs while isolating 1 missing')
  assert(batchOut.unmatchedIds.length === 1 && batchOut.unmatchedIds[0] === 3, 'unmatchedIds captures only missing paragraph')

  // 8b. 批量返回完整译文但句数与预切分轻微偏差时直接保留整段译文，避免丢弃 4x 输出再重译；严重截断仍重译
  globalThis.fetch = (async () => {
    return chatOk(
      JSON.stringify({
        paragraphs: [
          { id: 1, sentences: ['第一句与第二句自然合并后的完整高质量中文译文，清晰传达三句核心语义。', '第三句补充细节。'] },
          { id: 2, sentences: ['短'] }
        ]
      })
    )
  }) as typeof fetch
  const softMismatchOut = await translateParagraphBatch(
    [
      {
        id: 1,
        en: 'First sentence explains the architecture. Second sentence details the encoder. Third sentence summarizes results.',
        enSentences: [
          'First sentence explains the architecture.',
          'Second sentence details the encoder.',
          'Third sentence summarizes results.'
        ]
      },
      {
        id: 2,
        en: 'A very long academic paragraph discussing multi-head attention and positional encoding across deep transformer layers. It also analyzes scaling behavior.',
        enSentences: [
          'A very long academic paragraph discussing multi-head attention and positional encoding across deep transformer layers.',
          'It also analyzes scaling behavior.'
        ]
      }
    ],
    EMPTY_PROFILE
  )
  assert(
    softMismatchOut.matched.has(1) &&
      softMismatchOut.matched.get(1)!.sentences.length === 1 &&
      softMismatchOut.matched.get(1)!.sentences[0].includes('第三句补充细节') &&
      softMismatchOut.unmatchedIds.length === 1 &&
      softMismatchOut.unmatchedIds[0] === 2,
    'keeps complete softly-mismatched batch translation while still retrying truncated ones'
  )

  globalThis.fetch = (async () => chatOk('not valid json at all')) as typeof fetch
  let caughtFormatErr = false
  try {
    await translateParagraphBatch(
      [{ id: 1, en: 'Hello world.', enSentences: ['Hello world.'] }],
      EMPTY_PROFILE
    )
  } catch (err) {
    caughtFormatErr = err instanceof BatchFormatError
  }
  assert(caughtFormatErr, 'broken batch JSON throws BatchFormatError for single-para fallback')

  // 9. 端到端 importFile + 并发批量翻译 + 跳过纯数字/URL + 偶发批格式降级 + 增量落盘不覆盖并发字段
  const pureNumericPara = '2026-01-01  2026-02-02  2026-03-03  2026-04-04  2026-05-05'
  const pureUrlPara = 'https://example.com/specifications/bilingual-reader-throughput-benchmark-v2'
  const sampleMd = [
    '# Efficient Translation',
    pureNumericPara,
    pureUrlPara,
    ...Array.from(
      { length: 14 },
      (_, i) => `Paragraph ${i + 1} explains throughput. It verifies batching ${i + 1}.`
    )
  ].join('\n\n')
  const samplePath = join(tmpRoot, 'sample.md')
  writeFileSync(samplePath, sampleMd, 'utf-8')

  let e2eProfileReqs = 0
  let e2eBatchReqs = 0
  let e2eSingleReqs = 0
  let e2eInFlight = 0
  let e2eMaxInFlight = 0
  let injectedBrokenBatch = false

  globalThis.fetch = (async (_url, init) => {
    e2eInFlight++
    e2eMaxInFlight = Math.max(e2eMaxInFlight, e2eInFlight)
    try {
      await new Promise((r) => setTimeout(r, 25))
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages: { role: string; content: string }[] }
      const sys = body.messages[0]?.content ?? ''
      const user = body.messages[1]?.content ?? ''

      if (sys.includes('JSON 文档定位')) {
        e2eProfileReqs++
        assert(!sys.includes('与输入段落一一对应'), 'profile prompt no longer demands per-paragraph outline')
        return chatOk(
          JSON.stringify({
            title: 'Efficient Translation',
            domain: '计算机科学',
            summary: '验证批量并发翻译。',
            audience: '开发者',
            style: '技术文档',
            keyTerms: [{ en: 'throughput', zh: '吞吐量', note: '单位时间处理量' }],
            outline: [{ gist: '吞吐优化概述' }]
          })
        )
      }

      if (sys.includes('[P编号]')) {
        e2eBatchReqs++
        // 故意让第 2 个批次返回坏 JSON，验证自动降级为单段翻译且全部完成
        if (!injectedBrokenBatch && e2eBatchReqs === 2) {
          injectedBrokenBatch = true
          return chatOk('broken batch output')
        }
        const blocks = user.split(/\n\n(?=\[P\d+\])/)
        const paragraphs = blocks.map((block) => {
          const idMatch = block.match(/^\[P(\d+)\]/)
          const id = Number(idMatch?.[1] ?? 0)
          const lines = block.split('\n').slice(1)
          return {
            id,
            sentences: lines.map((line) => `译：${line.replace(/^\(\d+\)\s*/, '')}`)
          }
        })
        return chatOk(JSON.stringify({ paragraphs }))
      }

      e2eSingleReqs++
      const lines = user.split('\n').filter((l) => /^\(\d+\)\s+/.test(l))
      if (lines.length > 1) {
        return chatOk(JSON.stringify({ sentences: lines.map((l) => `单译：${l.replace(/^\(\d+\)\s*/, '')}`) }))
      }
      return chatOk(`单译：${user.trim()}`)
    } finally {
      e2eInFlight--
    }
  }) as typeof fetch

  const meta = await importFile(samplePath)
  const saved = docstore.getDoc(meta.id)
  assert(saved !== null, 'imported doc persisted to docstore')
  assert(saved!.translationStatus === 'done', `e2e import finished as done (got ${saved!.translationStatus})`)
  assert(saved!.translatedCount === saved!.pairs.length, `all ${saved!.pairs.length} pairs translated`)
  assert(e2eProfileReqs === 1, 'profile generated once')
  assert(e2eBatchReqs >= 2, `used batch translation (${e2eBatchReqs} batch reqs)`)
  assert(e2eMaxInFlight >= 2, `executed multiple translation requests concurrently (peak=${e2eMaxInFlight})`)
  assert(saved!.pairs[1].zh === pureNumericPara && saved!.pairs[1].zhStatus === 'done', 'pure numeric paragraph skipped without LLM call')
  assert(saved!.pairs[2].zh === pureUrlPara && saved!.pairs[2].zhStatus === 'done', 'pure URL paragraph skipped without LLM call')
  assert(
    saved!.pairs[3].sentences?.length === 2 && saved!.pairs[3].sentences[0].zh.includes('Paragraph 1'),
    'batch-translated multi-sentence paragraph keeps exact sentence alignment'
  )
  assert(e2eSingleReqs > 0, `broken batch cleanly fell back to single-para translation (${e2eSingleReqs} fallback calls)`)

  // 10. mergeTranslatedPairs 增量落盘不覆盖并发修改的阅读进度及其他段落
  docstore.saveReadingProgress(meta.id, {
    pct: 42,
    lastParaIdx: 5,
    lastParaId: 'p5',
    offsetRatio: 0,
    readMask: []
  })
  const targetPair = { ...saved!.pairs[0], zh: '手动重译标题', zhStatus: 'done' as const }
  docstore.mergeTranslatedPairs(meta.id, new Map([[targetPair.id, targetPair]]))
  const afterMerge = docstore.getDoc(meta.id)!
  assert(afterMerge.pct === 42 && afterMerge.lastParaIdx === 5, 'mergeTranslatedPairs preserves concurrent reading progress')
  assert(afterMerge.pairs[0].zh === '手动重译标题', 'mergeTranslatedPairs applies target pair update')
  assert(afterMerge.pairs[3].zh === saved!.pairs[3].zh, 'mergeTranslatedPairs preserves untouched pairs')

  // 11. 401 暂停 + continueTranslation 断点续翻
  const resumePath = join(tmpRoot, 'resume.md')
  writeFileSync(
    resumePath,
    [
      'First alpha paragraph with enough characters to stay an independent paragraph.',
      'Second beta paragraph with enough characters to stay an independent paragraph.',
      'Third gamma paragraph with enough characters to stay an independent paragraph.'
    ].join('\n\n'),
    'utf-8'
  )
  let authFixed = false
  globalThis.fetch = (async (_url, init) => {
    if (!authFixed) {
      return jsonResponse({ error: 'invalid api key' }, 401)
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages: { role: string; content: string }[] }
    const sys = body.messages[0]?.content ?? ''
    const user = body.messages[1]?.content ?? ''
    if (sys.includes('[P编号]')) {
      const blocks = user.split(/\n\n(?=\[P\d+\])/)
      return chatOk(
        JSON.stringify({
          paragraphs: blocks.map((b) => ({
            id: Number(b.match(/^\[P(\d+)\]/)?.[1] ?? 0),
            sentences: b.split('\n').slice(1).map((l) => `续译：${l.replace(/^\(\d+\)\s*/, '')}`)
          }))
        })
      )
    }
    return chatOk(`续译：${user.trim()}`)
  }) as typeof fetch

  const pausedMeta = await importFile(resumePath)
  assert(pausedMeta.translationStatus === 'paused', '401 error pauses import cleanly for later resume')
  assert((pausedMeta.translationError ?? '').includes('认证失败'), 'paused doc preserves clear auth error detail')

  authFixed = true
  await continueTranslation(pausedMeta.id)
  const resumed = docstore.getDoc(pausedMeta.id)!
  assert(resumed.translationStatus === 'done', 'continueTranslation finishes paused doc after auth restored')
  assert(resumed.translatedCount === 3, 'all 3 paragraphs translated after resume')

  // 12. PDF 图内短标签：纯数字坐标轴跳过 LLM，多页标签并发批量翻译
  const figDocId = 'doc_fig_concurrent_test'
  docstore.saveDoc({
    id: figDocId,
    title: 'Figure Concurrency',
    name: 'fig.pdf',
    sourcePath: '/tmp/fig.pdf',
    folderId: 'root',
    sourceFormat: 'pdf',
    direction: 'en-zh',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pct: 0,
    lastParaIdx: 0,
    lastParaId: 'p0',
    offsetRatio: 0,
    readMask: [],
    profile: EMPTY_PROFILE,
    pairsCount: 5,
    translatedCount: 0,
    translationStatus: 'pending',
    pairs: [
      { id: 'p0', en: '100%', zh: '', zhStatus: 'pending', layoutType: 'figure-text', bbox: { x: 0, y: 0, width: 20, height: 10, page: 1 } },
      { id: 'p1', en: 'Accuracy', zh: '', zhStatus: 'pending', layoutType: 'figure-text', bbox: { x: 0, y: 20, width: 40, height: 10, page: 1 } },
      { id: 'p2', en: 'Latency', zh: '', zhStatus: 'pending', layoutType: 'figure-text', bbox: { x: 0, y: 20, width: 40, height: 10, page: 2 } },
      { id: 'p3', en: 'Throughput', zh: '', zhStatus: 'pending', layoutType: 'figure-text', bbox: { x: 0, y: 20, width: 50, height: 10, page: 3 } },
      { id: 'p4', en: 'Summary paragraph.', zh: '', zhStatus: 'pending', layoutType: 'text' }
    ]
  })
  let figInFlight = 0
  let figPeak = 0
  let figReceived100Pct = false
  globalThis.fetch = (async (_url, init) => {
    figInFlight++
    figPeak = Math.max(figPeak, figInFlight)
    try {
      await new Promise((r) => setTimeout(r, 20))
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages: { role: string; content: string }[] }
      const sys = body.messages[0]?.content ?? ''
      const user = body.messages[1]?.content ?? ''
      if (sys.includes('图表中的短标签')) {
        if (user.includes('100%')) figReceived100Pct = true
        const lines = user.split('\n').filter(Boolean)
        return chatOk(JSON.stringify({ items: lines.map((l) => `图译:${l.replace(/^\d+\.\s*/, '')}`) }))
      }
      return chatOk('总结段落。')
    } finally {
      figInFlight--
    }
  }) as typeof fetch

  await continueTranslation(figDocId)
  const figDone = docstore.getDoc(figDocId)!
  assert(figDone.translationStatus === 'done', 'figure-label doc completed')
  assert(!figReceived100Pct && figDone.pairs[0].zh === '100%', 'numeric axis label 100% skipped without LLM call')
  assert(figPeak >= 2, `multi-page figure labels translated concurrently (peak=${figPeak})`)
  assert(figDone.pairs[1].zh === '图译:Accuracy' && figDone.pairs[3].zh === '图译:Throughput', 'figure labels translated accurately')

  // 13. 翻译并发数设置：默认值、范围裁剪、持久化与实际并发数生效
  assert(
    normalizeTranslateConcurrency(undefined) === DEFAULT_TRANSLATE_CONCURRENCY &&
      normalizeTranslateConcurrency(0) === 1 &&
      normalizeTranslateConcurrency(99) === 12 &&
      normalizeTranslateConcurrency(Number.NaN) === DEFAULT_TRANSLATE_CONCURRENCY,
    'normalizeTranslateConcurrency clamps bounds cleanly'
  )
  assert(getSettings().translateConcurrency === DEFAULT_TRANSLATE_CONCURRENCY, 'default translateConcurrency is 4')
  const savedHighConc = saveSettings({ translateConcurrency: 6 })
  assert(savedHighConc.translateConcurrency === 6 && getTranslateConcurrency() === 6, 'translateConcurrency persisted as 6')

  // 验证 6 路并发配置在真实翻译调度中生效（构造 6 个超长单段以切分为 6 个独立批次）
  const concDocId = 'doc_user_concurrency_6'
  docstore.saveDoc({
    id: concDocId,
    title: 'High Concurrency Test',
    name: 'conc.md',
    sourcePath: '/tmp/conc.md',
    folderId: 'root',
    sourceFormat: 'md',
    direction: 'en-zh',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pct: 0,
    lastParaIdx: 0,
    lastParaId: 'p0',
    offsetRatio: 0,
    readMask: [],
    profile: EMPTY_PROFILE,
    pairsCount: 6,
    translatedCount: 0,
    translationStatus: 'pending',
    pairs: Array.from({ length: 6 }, (_, i) => ({
      id: `p${i}`,
      en: `Long section ${i + 1} `.repeat(120).trim() + '.',
      zh: '',
      zhStatus: 'pending' as const
    }))
  })
  let concInFlight = 0
  let concPeak = 0
  globalThis.fetch = (async () => {
    concInFlight++
    concPeak = Math.max(concPeak, concInFlight)
    try {
      await new Promise((r) => setTimeout(r, 35))
      return chatOk('高并发测试译文。')
    } finally {
      concInFlight--
    }
  }) as typeof fetch
  await continueTranslation(concDocId)
  assert(concPeak >= 5, `configured concurrency=6 drove high parallelism (peak=${concPeak})`)
  saveSettings({ translateConcurrency: DEFAULT_TRANSLATE_CONCURRENCY })

  // 14. 后台非阻塞导入 + 实时增量推送（updatedPairs / profile）+ 阅读页实时合入（保留 PDF 几何字段）
  const bgPath = join(tmpRoot, 'background-live.md')
  writeFileSync(
    bgPath,
    [
      '# Streaming Reader Title',
      ...Array.from(
        { length: 10 },
        (_, i) => `Background paragraph ${i + 1} has sentence one. It also has sentence two ${i + 1}.`
      )
    ].join('\n\n'),
    'utf-8'
  )

  const capturedEvents: ImportProgressEvent[] = []
  const origGetAllWindows = BrowserWindow.getAllWindows
  ;(BrowserWindow as unknown as { getAllWindows: () => unknown[] }).getAllWindows = () => [
    {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, payload: ImportProgressEvent) => {
          if (channel === 'import:progress') capturedEvents.push(payload)
        }
      }
    }
  ]

  let bgLlmCalls = 0
  globalThis.fetch = (async (_url, init) => {
    bgLlmCalls++
    await new Promise((r) => setTimeout(r, 30))
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages: { role: string; content: string }[] }
    const sys = body.messages[0]?.content ?? ''
    const user = body.messages[1]?.content ?? ''
    if (sys.includes('JSON 文档定位')) {
      return chatOk(
        JSON.stringify({
          title: 'Streaming Reader Title',
          domain: '人工智能',
          summary: '测试边翻边看实时合入。',
          audience: '读者',
          style: '教程',
          keyTerms: [{ en: 'streaming', zh: '流式', note: '增量更新' }],
          outline: [{ gist: '实时翻译' }]
        })
      )
    }
    if (sys.includes('[P编号]')) {
      const blocks = user.split(/\n\n(?=\[P\d+\])/)
      return chatOk(
        JSON.stringify({
          paragraphs: blocks.map((b) => ({
            id: Number(b.match(/^\[P(\d+)\]/)?.[1] ?? 0),
            sentences: b.split('\n').slice(1).map((l) => `实译：${l.replace(/^\(\d+\)\s*/, '')}`)
          }))
        })
      )
    }
    return chatOk(`实译：${user.trim()}`)
  }) as typeof fetch

  try {
    const bgMeta = await importFile(bgPath, 'root', { background: true })
    assert(bgMeta.translatedCount === 0, 'background import returns immediately after parse before translation finishes')
    // 模拟用户在解析完成后立刻打开阅读页（带有几何坐标以验证合入时不丢几何字段）
    const readerDoc = docstore.getDoc(bgMeta.id)!
    readerDoc.pairs[0].bbox = { x: 12, y: 34, width: 200, height: 18, page: 1 }
    readerDoc.pairs[0].fontSize = 14
    readerDoc.pairs[0].bold = true

    // 等待同一后台任务收尾（验证 continueTranslation 复用正在运行的后台任务且不重复触发）
    await continueTranslation(bgMeta.id)
    const doneEvents = capturedEvents.filter((e) => e.docId === bgMeta.id && e.phase === 'done')
    const profileEvent = capturedEvents.find((e) => e.docId === bgMeta.id && e.phase === 'profile' && e.profile)
    const pairEvents = capturedEvents.filter((e) => e.docId === bgMeta.id && (e.updatedPairs?.length ?? 0) > 0)

    assert(doneEvents.length === 1, `background import emitted exactly 1 done event (got ${doneEvents.length})`)
    assert(Boolean(profileEvent?.profile?.domain === '人工智能'), 'profile phase event carries live DocProfile')
    assert(pairEvents.length >= 2, `streaming translation emitted incremental pair batches (${pairEvents.length})`)
    assert(bgLlmCalls <= 5, `joining active background import did not duplicate LLM calls (calls=${bgLlmCalls})`)

    // 按顺序把捕获到的全部事件回放到阅读页本地 DocData，验证实时合入后与完整文档一致且保留 bbox
    let appliedCount = 0
    for (const ev of capturedEvents) {
      const r = applyLiveTranslationEvent(readerDoc, ev)
      appliedCount += r.changedPairs
    }
    assert(appliedCount === readerDoc.pairs.length, `live apply updated all ${readerDoc.pairs.length} pairs (got ${appliedCount})`)
    assert(readerDoc.profile?.domain === '人工智能', 'live apply synced profile onto open reader doc')
    assert(readerDoc.translationStatus === 'done', 'live apply transitioned reader doc to done')
    assert(
      readerDoc.pairs[0].bbox?.x === 12 && readerDoc.pairs[0].fontSize === 14 && readerDoc.pairs[0].bold === true,
      'live apply preserved PDF geometry fields on updated pair'
    )
    assert(
      readerDoc.pairs[1].sentences?.length === 2 && readerDoc.pairs[1].zhStatus === 'done',
      'live apply kept sentence-level alignment on streamed pairs'
    )
    const unrelated = applyLiveTranslationEvent(readerDoc, {
      docId: 'other_doc',
      phase: 'error',
      pct: 50,
      message: 'ignore me',
      translatedCount: 0,
      totalCount: 1
    })
    assert(!unrelated.matched && readerDoc.translationStatus === 'done', 'live apply ignores events for other docs')
    assert(isImportActive({ phase: 'translate' }) && !isImportActive({ phase: 'done' }) && !isImportActive({ phase: 'error' }), 'isImportActive distinguishes active vs terminal phases')

    // 15. continueTranslation 单飞去重（含文档定位阶段）+ 暂停后重试仍补跑文档定位 + rebuildPdfLayout 并发/缺文件守卫
    const manualPath = join(tmpRoot, 'manual-continue.md')
    writeFileSync(
      manualPath,
      [
        'Alpha research sentence introduces distributed inference.',
        'Beta sentence discusses scheduling and cache reuse.'
      ].join('\n\n'),
      'utf-8'
    )
    const manualMeta = await importFile(manualPath, 'root', { autoTranslate: false })
    assert(manualMeta.translationStatus === 'pending' && manualMeta.profile === null, 'autoTranslate=false saves pending doc without profile')

    let profileCalls = 0
    let firstProfileShouldFail = true
    let rebuildDuringTranslateErr = ''
    globalThis.fetch = (async (_url, init) => {
      await new Promise((r) => setTimeout(r, 40))
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages: { role: string; content: string }[] }
      const sys = body.messages[0]?.content ?? ''
      const user = body.messages[1]?.content ?? ''
      if (sys.includes('JSON 文档定位')) {
        profileCalls++
        if (firstProfileShouldFail) {
          return jsonResponse({ error: 'temporary 401' }, 401)
        }
        return chatOk(
          JSON.stringify({
            title: 'Manual Continue Doc',
            domain: '分布式系统',
            summary: '验证单飞定位与重试恢复。',
            audience: '工程师',
            style: '技术文档',
            keyTerms: [{ en: 'inference', zh: '推理', note: '模型推断' }],
            outline: [{ gist: '概述' }]
          })
        )
      }
      if (firstProfileShouldFail) {
        return jsonResponse({ error: 'temporary 401' }, 401)
      }
      if (sys.includes('[P编号]')) {
        const blocks = user.split(/\n\n(?=\[P\d+\])/)
        return chatOk(
          JSON.stringify({
            paragraphs: blocks.map((b) => ({
              id: Number(b.match(/^\[P(\d+)\]/)?.[1] ?? 0),
              sentences: b.split('\n').slice(1).map((l) => `单飞译：${l.replace(/^\(\d+\)\s*/, '')}`)
            }))
          })
        )
      }
      return chatOk(`单飞译：${user.trim()}`)
    }) as typeof fetch

    // 首次续翻触发 401 暂停，文档状态变为 paused 且 profile 仍为 null
    await continueTranslation(manualMeta.id)
    const afterFirstFail = docstore.getDoc(manualMeta.id)!
    assert(
      afterFirstFail.translationStatus === 'paused' && afterFirstFail.profile === null && afterFirstFail.translatedCount === 0,
      'failed first continue leaves paused doc without profile'
    )

    // 修复鉴权后同时触发两次 continueTranslation，验证定位只跑一次（无并发重复），且期间 rebuildPdfLayout 被安全拒绝
    firstProfileShouldFail = false
    profileCalls = 0
    capturedEvents.length = 0
    const p1 = continueTranslation(manualMeta.id)
    const p2 = continueTranslation(manualMeta.id)
    try {
      await rebuildPdfLayout(manualMeta.id)
    } catch (err) {
      rebuildDuringTranslateErr = err instanceof Error ? err.message : String(err)
    }
    await Promise.all([p1, p2])

    const afterRetry = docstore.getDoc(manualMeta.id)!
    const retryDoneEvents = capturedEvents.filter((e) => e.docId === manualMeta.id && e.phase === 'done')
    assert(profileCalls === 1, `concurrent continueTranslation generated profile exactly once after paused retry (got ${profileCalls})`)
    assert(retryDoneEvents.length === 1, `concurrent continueTranslation emitted exactly 1 done event (got ${retryDoneEvents.length})`)
    assert(afterRetry.profile?.domain === '分布式系统' && afterRetry.translationStatus === 'done', 'paused doc regenerated profile and completed translation')
    assert(rebuildDuringTranslateErr.includes('正在翻译中'), `rebuildPdfLayout rejects active translation (got "${rebuildDuringTranslateErr}")`)

    // 原 PDF 缺失时 rebuildPdfLayout 抛出清晰错误而非未处理底层 ENOENT
    const missingPdfId = 'doc_missing_pdf_rebuild'
    docstore.saveDoc({
      id: missingPdfId,
      title: 'Missing PDF',
      name: 'missing.pdf',
      sourcePath: join(tmpRoot, 'does-not-exist.pdf'),
      folderId: 'root',
      sourceFormat: 'pdf',
      direction: 'en-zh',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      pct: 20,
      lastParaIdx: 0,
      lastParaId: 'p0',
      offsetRatio: 0,
      readMask: [0],
      lastPdfPage: 2,
      profile: EMPTY_PROFILE,
      pairsCount: 1,
      translatedCount: 1,
      translationStatus: 'done',
      layoutVersion: 2,
      pdfPages: [{ page: 1, width: 600, height: 800 }, { page: 2, width: 600, height: 800 }],
      pairs: [{ id: 'p0', en: 'Saved paragraph.', zh: '已保存译文。', zhStatus: 'done', bbox: { x: 10, y: 10, width: 100, height: 20, page: 1 } }]
    })
    assert(docstore.getDoc(missingPdfId)?.lastPdfPage === 2, 'docstore persists and normalizes lastPdfPage')
    let missingPdfErr = ''
    try {
      await rebuildPdfLayout(missingPdfId)
    } catch (err) {
      missingPdfErr = err instanceof Error ? err.message : String(err)
    }
    assert(missingPdfErr.includes('找不到原 PDF 文件'), `rebuildPdfLayout reports missing source PDF cleanly (got "${missingPdfErr}")`)
  } finally {
    ;(BrowserWindow as unknown as { getAllWindows: typeof origGetAllWindows }).getAllWindows = origGetAllWindows
  }

  // 16. 逐句切分（句子级联动基础：标题、小数、缩写、多句、无标点、空串）
  const twoSents = splitSentences('Photosynthesis is the process by which plants convert light energy. It takes place in chloroplasts.')
  assert(
    twoSents.length === 2 &&
      twoSents[0] === 'Photosynthesis is the process by which plants convert light energy.' &&
      twoSents[1] === 'It takes place in chloroplasts.',
    'splitSentences splits standard two sentences with intact text'
  )
  const headingSent = splitSentences('# Light Reactions')
  assert(headingSent.length === 1 && headingSent[0] === '# Light Reactions', 'splitSentences keeps heading as single sentence')
  assert(splitSentences('The value is 3.14 grams. It matters.').length === 2, 'splitSentences preserves decimal point')
  const abbr = splitSentences('Dr. Smith studied photosynthesis. He found it.')
  assert(abbr.length === 2 && abbr[0] === 'Dr. Smith studied photosynthesis.', 'splitSentences guards Dr. abbreviation')
  assert(splitSentences('One. Two. Three.').length === 3, 'splitSentences splits three short sentences')
  assert(splitSentences('A single sentence without period').length === 1, 'splitSentences handles missing period')
  assert(splitSentences('').length === 0, 'splitSentences returns empty array for empty string')
  assert(
    splitSentences('Prior work by Vaswani et al. (2017) introduced transformers. See e.g. Tab. 1 and Sec. 3 for details.').length === 2,
    'splitSentences guards academic abbreviations (et al., e.g., Tab., Sec.)'
  )
  assert(
    splitSentences('We compare models (i.e. Transformer variants on pp. 12). Results improve.').length === 2,
    'splitSentences guards i.e. and pp. abbreviations'
  )

  // 17. 按页局部翻译（命中本地缓存零请求）、删除术语触发局部重译、暂停翻译立即中止 fetch AbortSignal
  const style = getTranslationBehavior().style
  const rangeDocId = genDocId()
  docstore.saveDoc({
    id: rangeDocId,
    title: 'Range test', name: 'range.md', sourcePath: '/tmp/range.md', folderId: 'root', sourceFormat: 'md',
    direction: 'en-zh', createdAt: Date.now(), updatedAt: Date.now(), pct: 0, lastParaIdx: 0, lastParaId: 'p0',
    offsetRatio: 0, readMask: [], profile: { ...EMPTY_PROFILE }, pairsCount: 3, translatedCount: 1,
    translationStatus: 'paused', pairs: [
      { id: 'p0', en: 'Done.', zh: '已完成。', zhStatus: 'done' },
      { id: 'p1', en: 'Pending paragraph.', zh: '', zhStatus: 'pending', bbox: { x: 0, y: 0, width: 10, height: 10, page: 2 } },
      { id: 'p2', en: 'Another paragraph.', zh: '', zhStatus: 'pending', bbox: { x: 0, y: 0, width: 10, height: 10, page: 3 } }
    ]
  })
  cache.setCachedTranslation('Pending paragraph.', style, cache.glossaryHash(EMPTY_PROFILE.keyTerms), JSON.stringify(['已缓存段落。']))
  let rangeLlmCalls = 0
  globalThis.fetch = (async () => { rangeLlmCalls++; throw new Error('cache hit should not call LLM') }) as typeof fetch
  const translatedRange = await translateDocumentRange(rangeDocId, { startPage: 2, endPage: 2 })
  assert(
    translatedRange?.pairs[1].zh === '已缓存段落。' && translatedRange.pairs[2].zhStatus === 'pending' && rangeLlmCalls === 0,
    'translateDocumentRange translates only target page from local cache with 0 LLM requests'
  )

  const glossaryDocId = genDocId()
  docstore.saveDoc({
    id: glossaryDocId, title: 'Glossary test', name: 'glossary.md', sourcePath: '/tmp/glossary.md', folderId: 'root', sourceFormat: 'md',
    direction: 'en-zh', createdAt: Date.now(), updatedAt: Date.now(), pct: 0, lastParaIdx: 0, lastParaId: 'p0',
    offsetRatio: 0, readMask: [], profile: { ...EMPTY_PROFILE, keyTerms: [{ en: 'neural network', zh: '旧译法', note: '' }] },
    pairsCount: 2, translatedCount: 2, translationStatus: 'done',
    pairs: [
      { id: 'p0', en: 'A neural network learns.', zh: '旧译法学习。', zhStatus: 'done' },
      { id: 'p1', en: 'The author said the detail matters.', zh: '作者说细节很重要。', zhStatus: 'done' }
    ]
  })
  cache.setCachedTranslation('A neural network learns.', style, cache.glossaryHash([]), JSON.stringify(['神经网络会学习。']))
  const updatedGlossary = await updateDocGlossaryAndRetranslate(glossaryDocId, [], true)
  assert(updatedGlossary?.pairs[0].zh === '神经网络会学习。', 'deleting glossary term retranslates affected paragraphs')

  // 修改短术语 AI 时，只重译含独立词 AI 的段落，绝不误伤含 said/detail 的无关段落
  let shortTermRetranslateCalls = 0
  globalThis.fetch = (async () => {
    shortTermRetranslateCalls++
    return chatOk('新译法')
  }) as typeof fetch
  const afterShortTerm = await updateDocGlossaryAndRetranslate(
    glossaryDocId,
    [{ en: 'AI', zh: '人工智能', note: '' }],
    true
  )
  assert(
    shortTermRetranslateCalls === 0 && afterShortTerm?.pairs[1].zh === '作者说细节很重要。',
    'updateDocGlossaryAndRetranslate uses word boundaries and does not retranslate unrelated said/detail paragraphs'
  )

  const abortDocId = genDocId()
  docstore.saveDoc({
    id: abortDocId, title: 'Abort test', name: 'abort.md', sourcePath: '/tmp/abort.md', folderId: 'root', sourceFormat: 'md',
    direction: 'en-zh', createdAt: Date.now(), updatedAt: Date.now(), pct: 0, lastParaIdx: 0, lastParaId: 'p0',
    offsetRatio: 0, readMask: [], profile: { ...EMPTY_PROFILE }, pairsCount: 1, translatedCount: 0, translationStatus: 'pending',
    pairs: [{ id: 'p0', en: 'Abort this paid request.', zh: '', zhStatus: 'pending' }]
  })
  saveSettings({ baseUrl: 'https://llm.example.test/v1', model: 'test-model', key: 'test-key' })
  let requestSignal: AbortSignal | null = null
  const fetchStarted = new Promise<void>((resolve) => {
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
      requestSignal = init?.signal ?? null
      resolve()
      return new Promise<Response>((_resolve, reject) => {
        requestSignal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        }, { once: true })
      })
    }) as typeof fetch
  })
  const abortRun = translateDocumentRange(abortDocId)
  await fetchStarted
  assert(pauseTranslation(abortDocId), 'pauseTranslation finds and aborts active translation')
  await abortRun
  assert(requestSignal?.aborted === true, 'pauseTranslation aborts underlying fetch AbortSignal')
  assert(docstore.getDoc(abortDocId)?.translationError === undefined, 'user abort is not recorded as error pause reason')

  // 18. 单页手动旋转重建（rotatePdfPage）：仅重提目标页、保留他页与已有译文、重映射 readMask/lastParaIdx、复用本地缓存并增量翻译新段、翻译中互斥
  function makeThreePageRotatePdf(): Buffer {
    const p1Stream = 'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Page one body paragraph remains untouched.) Tj ET'
    const p2Stream = [
      'BT /F1 14 Tf 0 1 -1 0 140 160 Tm (Cached line on rotated page two.) Tj ET',
      'BT /F1 12 Tf 0 1 -1 0 180 160 Tm (Brand new rotated sentence needing translation.) Tj ET'
    ].join('\n')
    const p3Stream = 'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Page three trailing paragraph stays intact.) Tj ET'
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
      `<< /Length ${Buffer.byteLength(p1Stream)} >>\nstream\n${p1Stream}\nendstream`,
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents 7 0 R >>',
      `<< /Length ${Buffer.byteLength(p2Stream)} >>\nstream\n${p2Stream}\nendstream`,
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents 9 0 R >>',
      `<< /Length ${Buffer.byteLength(p3Stream)} >>\nstream\n${p3Stream}\nendstream`
    ]
    let pdf = '%PDF-1.4\n'
    const offsets = [0]
    objects.forEach((o, i) => {
      offsets.push(Buffer.byteLength(pdf))
      pdf += `${i + 1} 0 obj\n${o}\nendobj\n`
    })
    const xref = Buffer.byteLength(pdf)
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
    for (let i = 1; i < offsets.length; i++) pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
    return Buffer.from(pdf, 'binary')
  }

  const rotatePdfPath = join(tmpRoot, 'rotate-single-page.pdf')
  writeFileSync(rotatePdfPath, makeThreePageRotatePdf())
  const rotateDocId = genDocId()
  docstore.saveDoc({
    id: rotateDocId,
    title: 'Rotate Single Page',
    name: 'rotate-single-page.pdf',
    sourcePath: rotatePdfPath,
    folderId: 'root',
    sourceFormat: 'pdf',
    direction: 'en-zh',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pct: 67,
    lastParaIdx: 2,
    lastParaId: 'p_page3',
    offsetRatio: 0,
    readMask: [0, 2],
    lastPdfPage: 2,
    profile: { ...EMPTY_PROFILE },
    pairsCount: 3,
    translatedCount: 2,
    translationStatus: 'paused',
    pdfPages: [
      { page: 1, width: 600, height: 800, rotation: 0 },
      { page: 2, width: 600, height: 800, rotation: 0 },
      { page: 3, width: 600, height: 800, rotation: 0 }
    ],
    pairs: [
      {
        id: 'p0',
        en: 'Page one body paragraph remains untouched.',
        zh: '第一页正文保持原样。',
        zhStatus: 'done',
        bbox: { page: 1, x: 72, y: 697, width: 240, height: 15 }
      },
      {
        id: 'p_old_2',
        en: 'Old misaligned page two text.',
        zh: '旧歪页残留。',
        zhStatus: 'pending',
        bbox: { page: 2, x: 20, y: 20, width: 100, height: 14 }
      },
      {
        id: 'p_page3',
        en: 'Page three trailing paragraph stays intact.',
        zh: '第三页正文保持原样。',
        zhStatus: 'done',
        bbox: { page: 3, x: 72, y: 697, width: 240, height: 15 }
      }
    ]
  })
  cache.setCachedTranslation(
    'Cached line on rotated page two.',
    style,
    cache.glossaryHash(EMPTY_PROFILE.keyTerms, 'Cached line on rotated page two.'),
    JSON.stringify(['第二页命中缓存的译文。'])
  )
  annotationStore.upsertAnnotation({
    id: 'ann_rot_p2',
    docId: rotateDocId,
    color: 'amber',
    quote: 'Cached line on rotated page two',
    note: '旋转页批注',
    paraIdx: 1,
    pageNumber: 2,
    side: 'en',
    anchor: { pdfRects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }] }
  })
  annotationStore.upsertAnnotation({
    id: 'ann_rot_p3',
    docId: rotateDocId,
    color: 'blue',
    quote: 'Page three trailing paragraph',
    note: '后续页批注',
    paraIdx: 2,
    pageNumber: 3,
    side: 'en',
    anchor: { pdfRects: [{ x: 0.15, y: 0.25, w: 0.2, h: 0.05 }] }
  })
  let rotateLlmCalls = 0
  globalThis.fetch = (async () => {
    rotateLlmCalls++
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '旋转后新增段落的增量译文。' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  }) as typeof fetch

  const rotatedDoc = await rotatePdfPage(rotateDocId, 2, 90, { ocrMode: 'off' })
  assert(
    rotatedDoc !== null &&
      rotatedDoc.pdfPages?.length === 3 &&
      rotatedDoc.pdfPages[0].rotation === 0 &&
      rotatedDoc.pdfPages[0].width === 600 &&
      rotatedDoc.pdfPages[1].rotation === 90 &&
      rotatedDoc.pdfPages[1].width === 800 &&
      rotatedDoc.pdfPages[1].height === 600 &&
      rotatedDoc.pdfPages[2].rotation === 0 &&
      rotatedDoc.pdfPages[2].width === 600,
    'rotatePdfPage updates ONLY target page dimensions and rotation'
  )
  const page1Pairs = rotatedDoc!.pairs.filter((p) => p.bbox?.page === 1)
  const page2Pairs = rotatedDoc!.pairs.filter((p) => p.bbox?.page === 2)
  const page3Pairs = rotatedDoc!.pairs.filter((p) => p.bbox?.page === 3)
  assert(
    page1Pairs.length === 1 &&
      page1Pairs[0].id === 'p0' &&
      page1Pairs[0].zh === '第一页正文保持原样。' &&
      page3Pairs.length === 1 &&
      page3Pairs[0].id === 'p_page3' &&
      page3Pairs[0].zh === '第三页正文保持原样。',
    'rotatePdfPage preserves other pages pairs, ids, and translations completely'
  )
  assert(
    page2Pairs.length === 2 &&
      page2Pairs.some((p) => p.en === 'Cached line on rotated page two.' && p.zh === '第二页命中缓存的译文。') &&
      page2Pairs.some((p) => p.en === 'Brand new rotated sentence needing translation.' && p.zh === '旋转后新增段落的增量译文。'),
    'rotatePdfPage reuses local cache and incrementally translates ONLY new pending paragraphs on target page'
  )
  assert(
    rotatedDoc!.readMask.join(',') === '0,3' &&
      rotatedDoc!.pairs[3]?.id === 'p_page3' &&
      rotatedDoc!.lastParaIdx === 1 &&
      rotatedDoc!.lastParaId === rotatedDoc!.pairs[1].id,
    `rotatePdfPage remaps readMask ([${rotatedDoc!.readMask.join(',')}]) and lastParaIdx/lastParaId when target page pair count shifts trailing pages`
  )
  assert(rotateLlmCalls === 1, `rotatePdfPage made exactly 1 incremental LLM call (got ${rotateLlmCalls})`)
  assert(rotatedDoc!.translationStatus === 'done' && rotatedDoc!.translatedCount === 4, 'rotatePdfPage updates translatedCount and status')
  const rotatedAnns = annotationStore.listAnnotations(rotateDocId)
  const rotatedP2Ann = rotatedAnns.find((a) => a.id === 'ann_rot_p2')
  const rotatedP3Ann = rotatedAnns.find((a) => a.id === 'ann_rot_p3')
  assert(
    rotatedP2Ann !== undefined &&
      rotatedP2Ann.paraIdx === 1 &&
      JSON.stringify(rotatedP2Ann.anchor?.pdfRects) === JSON.stringify([{ x: 0.7, y: 0.1, w: 0.1, h: 0.3 }]) &&
      rotatedP3Ann !== undefined &&
      rotatedP3Ann.paraIdx === 3 &&
      JSON.stringify(rotatedP3Ann.anchor?.pdfRects) === JSON.stringify([{ x: 0.15, y: 0.25, w: 0.2, h: 0.05 }]),
    'rotatePdfPage rotates target-page annotation pdfRects and remaps trailing-page annotation paraIdx'
  )

  // 并发互斥：翻译运行期间拒绝 rotatePdfPage 防止脏写
  let releaseBusyFetch!: () => void
  const busyDocId = genDocId()
  docstore.saveDoc({
    id: busyDocId,
    title: 'Busy Rotate',
    name: 'busy.pdf',
    sourcePath: rotatePdfPath,
    folderId: 'root',
    sourceFormat: 'pdf',
    direction: 'en-zh',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pct: 0,
    lastParaIdx: 0,
    lastParaId: 'p0',
    offsetRatio: 0,
    readMask: [],
    profile: { ...EMPTY_PROFILE },
    pairsCount: 1,
    translatedCount: 0,
    translationStatus: 'pending',
    pdfPages: [{ page: 1, width: 600, height: 800, rotation: 0 }],
    pairs: [{ id: 'p0', en: 'In-flight translation paragraph.', zh: '', zhStatus: 'pending', bbox: { page: 1, x: 10, y: 10, width: 100, height: 14 } }]
  })
  const busyStarted = new Promise<void>((resolve) => {
    globalThis.fetch = (() => {
      resolve()
      return new Promise<Response>((res) => {
        releaseBusyFetch = () =>
          res(new Response(JSON.stringify({ choices: [{ message: { content: '完成。' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      })
    }) as typeof fetch
  })
  const activeRun = translateDocumentRange(busyDocId)
  await busyStarted
  let busyRotateErr = ''
  try {
    await rotatePdfPage(busyDocId, 1, 90, { ocrMode: 'off' })
  } catch (err) {
    busyRotateErr = err instanceof Error ? err.message : String(err)
  }
  releaseBusyFetch()
  await activeRun
  assert(busyRotateErr.includes('正在翻译中'), `rotatePdfPage rejects concurrent active translation (got "${busyRotateErr}")`)

  // 14. 托管模式网络重试幂等键保护：超时/断连重试复用同一 X-Idempotency-Key；明确 HTTP 500 重试换新键
  const commercial = await import('../../src/main/services/commercial/client.ts')
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const seenKeys: string[] = []
  let reqPhase = 0
  const idempServer = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    const send = (status: number, data: object) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (req.url === '/api/auth/verify-code') {
      return send(200, { access_token: 'acc-idemp', refresh_token: 'ref-idemp', user_id: 'u1', device_id: body.device_id })
    }
    if (req.url === '/api/me') {
      return send(200, { user_id: 'u1', email: 'idemp@test.local', balance: { bonus_micro: 100_000, paid_micro: 0, reserved_micro: 0, points: 100 }, export_unlocked: false })
    }
    if (req.url === '/v1/chat/completions') {
      const key = String(req.headers['x-idempotency-key'] || '')
      seenKeys.push(key)
      reqPhase++
      if (reqPhase === 1) {
        // 首次直接断连模拟超时/丢包
        req.socket.destroy()
        return
      }
      if (reqPhase === 2 || reqPhase === 3 || reqPhase === 4) {
        // 连续 3 次 202 reserved/running，验证独立长轮询不会在 2 次后提前失败或换键
        return send(202, { operation_id: key, status: reqPhase === 2 ? 'reserved' : 'running' })
      }
      if (reqPhase === 5) {
        return send(200, { choices: [{ message: { content: '幂等重放成功。' } }] })
      }
      if (reqPhase === 6) {
        // 新任务明确 HTTP 500，客户端应换新幂等键重试
        return send(500, { error: 'UPSTREAM_FAILED' })
      }
      if (reqPhase === 7) {
        return send(200, { choices: [{ message: { content: '500后新键成功。' } }] })
      }
      if (reqPhase === 8) {
        // 断连后云端中止上游并标记为 failed，复用原键重放返回 202 failed
        req.socket.destroy()
        return
      }
      if (reqPhase === 9) {
        return send(202, { operation_id: key, status: 'failed' })
      }
      if (reqPhase === 10) {
        return send(200, { choices: [{ message: { content: '202失败后换键成功。' } }] })
      }
      if (reqPhase === 11) {
        // 服务端若已返回 200 但正文为空，客户端重试不得擅自轮换幂等键防止重复扣费
        return send(200, { choices: [{ message: { content: '' } }] })
      }
      if (reqPhase === 12) {
        return send(200, { choices: [{ message: { content: '原键安全结束。' } }] })
      }
      // 13+: 持续返回 202 running，用于验证端到端 timeoutMs 守卫（绝不在超时预算外继续发新请求）
      return send(202, { operation_id: key, status: 'running' })
    }
    send(404, { error: 'NOT_FOUND' })
  })
  idempServer.listen(0, '127.0.0.1')
  try {
    await once(idempServer, 'listening')
    const iAddr = idempServer.address()
    if (!iAddr || typeof iAddr === 'string') throw new Error('failed to bind idemp server')
    globalThis.fetch = origFetch
    commercial.setConfig({ apiBaseUrl: `http://127.0.0.1:${iAddr.port}`, aiMode: 'hosted' })
    await commercial.login('idemp@test.local', '123456')

    const idempDocId = genDocId()
    docstore.saveDoc({
      id: idempDocId,
      title: 'Idempotency Retry Doc',
      name: 'idemp.md',
      sourcePath: '',
      folderId: 'root',
      sourceFormat: 'md',
      direction: 'en-zh',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      pct: 0,
      lastParaIdx: 0,
      lastParaId: 'p0',
      offsetRatio: 0,
      readMask: [],
      profile: { ...EMPTY_PROFILE },
      pairsCount: 4,
      translatedCount: 0,
      translationStatus: 'pending',
      pairs: [
        { id: 'p0', en: 'Network drop retry idempotency paragraph.', zh: '', zhStatus: 'pending' },
        { id: 'p1', en: 'Explicit HTTP 500 retry new key paragraph.', zh: '', zhStatus: 'pending' },
        { id: 'p2', en: 'Aborted replay 202 failed rotate key paragraph.', zh: '', zhStatus: 'pending' },
        { id: 'p3', en: 'Empty 200 content keeps key paragraph.', zh: '', zhStatus: 'pending' }
      ]
    })

    await translateDocumentRange(idempDocId, { paraStart: 0, paraEnd: 0 })
    await translateDocumentRange(idempDocId, { paraStart: 1, paraEnd: 1 })
    await translateDocumentRange(idempDocId, { paraStart: 2, paraEnd: 2 })
    await translateDocumentRange(idempDocId, { paraStart: 3, paraEnd: 3 })
    const afterIdemp = docstore.getDoc(idempDocId)!
    assert(
      afterIdemp.pairs[0].zh === '幂等重放成功。' &&
        seenKeys[0] === seenKeys[1] &&
        seenKeys[1] === seenKeys[2] &&
        seenKeys[2] === seenKeys[3] &&
        seenKeys[3] === seenKeys[4],
      'network disconnect retry reuses identical X-Idempotency-Key across multi-round 202 polling'
    )
    assert(
      afterIdemp.pairs[1].zh === '500后新键成功。' &&
        seenKeys[5] !== seenKeys[6],
      'explicit HTTP 500 retry rotates to a fresh X-Idempotency-Key'
    )
    assert(
      afterIdemp.pairs[2].zh === '202失败后换键成功。' &&
        seenKeys[7] === seenKeys[8] &&
        seenKeys[8] !== seenKeys[9],
      '202 failed replay rotates X-Idempotency-Key and recovers within the retry attempt'
    )
    assert(
      seenKeys[10] === seenKeys[11],
      'empty 200 response never rotates X-Idempotency-Key to avoid double-charging an already-settled operation'
    )

    // 验证 202 轮询严格遵守端到端 timeoutMs（300ms 预算内首包 202 后立即终止，不再发超时后请求且不轮换幂等键）
    const { chat: rawChat, shouldRotateIdempotencyKey } = await import('../../src/main/services/llm.ts')
    const keysBeforeBudget = seenKeys.length
    const budgetStart = Date.now()
    let budgetErr: unknown
    try {
      await rawChat({
        messages: [{ role: 'user', content: '202 budget guard' }],
        feature: 'translate',
        timeoutMs: 300
      })
    } catch (err) {
      budgetErr = err
    }
    const elapsed = Date.now() - budgetStart
    assert(
      Boolean(budgetErr) &&
        seenKeys.length - keysBeforeBudget === 1 &&
        elapsed < 300 &&
        !shouldRotateIdempotencyKey(budgetErr),
      `202 polling enforces end-to-end timeoutMs without extra overdue request or key rotation (reqs=${seenKeys.length - keysBeforeBudget}, elapsed=${elapsed}ms)`
    )
  } finally {
    commercial.setConfig({ aiMode: 'byok' })
    idempServer.closeAllConnections()
    await new Promise<void>((resolve) => idempServer.close(() => resolve()))
  }

  console.log('\nALL TRANSLATION PIPELINE SMOKE TESTS PASSED')
} finally {
  globalThis.fetch = origFetch
  rmSync(tmpRoot, { recursive: true, force: true })
}
