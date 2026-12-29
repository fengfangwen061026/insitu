// 冒烟测试：翻译缓存优化（Prompt 前缀稳定性、首批预热并发、按段术语哈希、图内标签读缓存与同文档去重）
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmpRoot = mkdtempSync(join(tmpdir(), 'reader-translation-cache-'))
process.env.READER_TEST_USER_DATA = join(tmpRoot, 'userdata')

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    rmSync(tmpRoot, { recursive: true, force: true })
    process.exit(1)
  }
  console.log('PASS:', msg)
}

function chatOk(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}

const origFetch = globalThis.fetch

try {
  const cache = await import('../../src/main/services/translationCache.ts')
  const {
    splitSentences,
    translateLabels,
    translateParagraph,
    translateParagraphBatch
  } = await import('../../src/main/services/llm.ts')
  const {
    buildTranslationBatches,
    continueTranslation,
    genDocId,
    runConcurrentTasks
  } = await import('../../src/main/services/importer.ts')
  const docstore = await import('../../src/main/storage/docstore.ts')
  const settings = await import('../../src/main/storage/settings.ts')

  settings.saveSettings({
    baseUrl: 'https://mock-cache-llm.local/v1',
    model: 'mock-model',
    key: 'sk-cache-test',
    translateStyle: 'academic',
    translateCustomPrompt: ''
  })

  // 1. LLM Prompt 前缀稳定性：静态规范与风格置顶、文档定位与术语共享、动态句数与版面标签移入 user
  const captured: Array<{ sys: string; user: string }> = []
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages: { role: string; content: string }[] }
    const sys = body.messages[0]?.content ?? ''
    const user = body.messages[1]?.content ?? ''
    captured.push({ sys, user })
    if (sys.includes('[P编号]')) {
      return chatOk(JSON.stringify({ paragraphs: [{ id: 1, sentences: ['批量译文。'] }] }))
    }
    if (sys.includes('图表中的短标签')) {
      return chatOk(JSON.stringify({ items: ['标签译文'] }))
    }
    const numbered = user.split('\n').filter((line) => /^\(\d+\)\s+/.test(line))
    if (numbered.length > 1) {
      return chatOk(JSON.stringify({ sentences: numbered.map((_, i) => `第${i + 1}句。`) }))
    }
    return chatOk('单句译文。')
  }) as typeof fetch

  const profileA = {
    title: 'Doc A',
    domain: '机器学习',
    summary: '介绍注意力机制。',
    audience: '研究者',
    style: '论文',
    keyTerms: [{ en: 'attention', zh: '注意力', note: '随机说明 A' }],
    outline: []
  }
  const profileB = {
    title: 'Doc B',
    domain: '植物生理',
    summary: '介绍光合作用。',
    audience: '学生',
    style: '教材',
    keyTerms: [{ en: 'chloroplast', zh: '叶绿体', note: '随机说明 B' }],
    outline: []
  }

  await translateParagraphBatch([{ id: 1, en: 'Attention helps.', enSentences: ['Attention helps.'] }], profileA)
  await translateParagraphBatch([{ id: 1, en: 'Chloroplasts absorb light.', enSentences: ['Chloroplasts absorb light.'] }], profileB)
  await translateLabels(['Accuracy'], profileA)
  await translateParagraph('Heading title', profileA, { layoutType: 'title' })
  await translateParagraph('Cell text', profileA, { layoutType: 'table-cell', origin: 'ocr' })
  await translateParagraph('One. Two.', profileA)
  await translateParagraph('One. Two. Three. Four.', profileA, { layoutType: 'title', origin: 'ocr' })

  const [batchSysA, batchSysB, labelsSysA, singleTitleSysA, singleCellOcrSysA, multi2SysA, multi4OcrSysA] =
    captured.map((item) => item.sys)

  // 跨文档共享长静态前缀（静态原则 + 译文风格在【文档定位】之前）
  const docMarkerA = batchSysA.indexOf('【文档定位】')
  const docMarkerB = batchSysB.indexOf('【文档定位】')
  assert(
    docMarkerA > 200 && docMarkerA === docMarkerB && batchSysA.slice(0, docMarkerA) === batchSysB.slice(0, docMarkerB),
    `cross-doc batch prompts share >200 char static prefix before doc profile (${docMarkerA} chars)`
  )

  // 同文档内批量、图内标签、单句、多句全部共享完整文档定位与术语前缀（直至【输出格式】）
  const formatMarker = batchSysA.indexOf('【输出格式】')
  const sharedDocPrefix = batchSysA.slice(0, formatMarker)
  assert(
    formatMarker > docMarkerA &&
      labelsSysA.startsWith(sharedDocPrefix) &&
      singleTitleSysA.startsWith(sharedDocPrefix) &&
      multi2SysA.startsWith(sharedDocPrefix),
    'batch, figure labels, single-sentence, and multi-sentence prompts share identical doc prefix'
  )

  // 单段翻译：不同版面类型、OCR 标记与不同句数不再破坏 system prompt
  assert(
    singleTitleSysA === singleCellOcrSysA,
    'single-sentence system prompt stays byte-identical across title/table-cell/ocr variants'
  )
  assert(
    multi2SysA === multi4OcrSysA,
    'multi-sentence system prompt stays byte-identical across 2-sentence vs 4-sentence/ocr variants'
  )
  assert(
    captured[4].user.includes('(表格单元格 / OCR)') && captured[6].user.includes('共 4 句 (标题 / OCR)'),
    'dynamic layout/OCR tags and sentence counts are passed in user prompt instead of system prompt'
  )

  // 2. runConcurrentTasks 首批预热并发：>=3 任务先单发任务 0 再并发；2 任务保持直接并行
  let warmupInFlight = 0
  let warmupPeakDuringFirst = 0
  let warmupPeakAfterFirst = 0
  let firstDone = false
  await runConcurrentTasks([0, 1, 2, 3, 4], {
    concurrency: 4,
    warmupFirst: true,
    worker: async (task) => {
      warmupInFlight++
      if (!firstDone) {
        warmupPeakDuringFirst = Math.max(warmupPeakDuringFirst, warmupInFlight)
      } else {
        warmupPeakAfterFirst = Math.max(warmupPeakAfterFirst, warmupInFlight)
      }
      await new Promise((r) => setTimeout(r, 20))
      if (task === 0) firstDone = true
      warmupInFlight--
    }
  })
  assert(
    warmupPeakDuringFirst === 1 && warmupPeakAfterFirst >= 3,
    `warmupFirst runs batch 0 solo then fans out concurrently (first=${warmupPeakDuringFirst}, after=${warmupPeakAfterFirst})`
  )

  let twoTaskInFlight = 0
  let twoTaskPeak = 0
  await runConcurrentTasks([0, 1], {
    concurrency: 4,
    warmupFirst: true,
    worker: async () => {
      twoTaskInFlight++
      twoTaskPeak = Math.max(twoTaskPeak, twoTaskInFlight)
      await new Promise((r) => setTimeout(r, 20))
      twoTaskInFlight--
    }
  })
  assert(twoTaskPeak === 2, `warmupFirst keeps 2-batch documents parallel without latency penalty (peak=${twoTaskPeak})`)

  // 3. 本地翻译记忆：按段相关术语哈希 + 忽略 note + 空白归一化 + customPrompt 隔离
  const unrelatedHashA = cache.glossaryHash(profileA.keyTerms, 'Introduction')
  const unrelatedHashB = cache.glossaryHash(profileB.keyTerms, 'Introduction')
  assert(
    unrelatedHashA === unrelatedHashB && unrelatedHashA === cache.glossaryHash([]),
    'glossaryHash ignores unrelated document terms so generic paragraphs hit across docs'
  )

  const relevantHash1 = cache.glossaryHash(
    [{ en: 'Attention', zh: '注意力', note: '注释 1' }, { en: 'unused', zh: '无关', note: 'x' }],
    'Self-attention improves accuracy.'
  )
  const relevantHash2 = cache.glossaryHash(
    [{ en: 'attention', zh: '注意力', note: '完全不同的注释 2' }],
    'Self-attention improves accuracy.'
  )
  const relevantHashChanged = cache.glossaryHash(
    [{ en: 'attention', zh: '注意力机制', note: '注释 1' }],
    'Self-attention improves accuracy.'
  )
  assert(relevantHash1 === relevantHash2, 'glossaryHash ignores term note and casing differences')
  assert(relevantHash1 !== relevantHashChanged, 'glossaryHash changes when a relevant term translation changes')
  // 词边界防误匹配：短术语 AI / at 不应误命中 said / data，但应命中独立词 AI
  const boundaryTerms = [{ en: 'AI', zh: '人工智能' }, { en: 'at', zh: '在' }]
  assert(
    cache.glossaryHash(boundaryTerms, 'The author said the detail matters.') === cache.glossaryHash([]),
    'glossaryHash uses word boundaries so short terms do not match inside unrelated words'
  )
  assert(
    cache.glossaryHash(boundaryTerms, 'Modern AI systems scale well.') !== cache.glossaryHash([]),
    'glossaryHash still matches standalone short English terms'
  )

  // 渐进分批：首批保持 8 段快出首屏，后续批放大至 12 段减少长文请求次数
  const progressivePairs = Array.from({ length: 20 }, (_, i) => ({
    id: `pp${i}`,
    en: `Short sentence number ${i + 1}.`,
    zh: '',
    zhStatus: 'pending' as const
  }))
  const progressiveBatches = buildTranslationBatches(
    progressivePairs,
    progressivePairs.map((_, i) => i)
  )
  assert(
    progressiveBatches.length === 2 && progressiveBatches[0].length === 8 && progressiveBatches[1].length === 12,
    `progressive batching warms first batch at 8 pairs then scales to 12 (got ${progressiveBatches.map((b) => b.length).join(',')})`
  )

  cache.setCachedTranslation('Experimental Results', 'academic', unrelatedHashA, JSON.stringify(['实验结果']))
  assert(
    cache.getCachedTranslation('  Experimental   Results  ', 'academic', unrelatedHashB) === JSON.stringify(['实验结果']),
    'translationCache normalizes extra spaces and hits across documents'
  )
  assert(
    cache.getCachedTranslation('Experimental Results', 'natural', unrelatedHashB) === undefined,
    'translationCache separates entries by translation style'
  )
  assert(
    cache.getCachedTranslation('Experimental Results', 'academic', unrelatedHashB, '保留英文原词') === undefined,
    'translationCache isolates entries by customPrompt'
  )

  // 4. 端到端：图内标签读缓存（且与正文命名空间隔离、结构化编码防碰撞） + 同文档去重 + 跨文档缓存命中
  cache.setCachedTranslation('PreCachedLabel', 'academic', cache.glossaryHash([]), JSON.stringify(['预缓存标签']), '', 'figure-text')
  assert(
    cache.getCachedTranslation('PreCachedLabel', 'academic', cache.glossaryHash([])) === undefined &&
      cache.getCachedTranslation('PreCachedLabel', 'academic', cache.glossaryHash([]), '', 'figure-text') === JSON.stringify(['预缓存标签']) &&
      cache.translationCacheKey('PreCachedLabel', 'academic', cache.glossaryHash([]), '__scope:figure-text') !==
        cache.translationCacheKey('PreCachedLabel', 'academic', cache.glossaryHash([]), '', 'figure-text'),
    'figure-text translation cache is structurally isolated from body cache and customPrompt values'
  )

  const dedupDocId = genDocId()
  docstore.saveDoc({
    id: dedupDocId,
    title: 'Dedup & Cache Doc 1',
    name: 'dedup1.pdf',
    sourcePath: '/tmp/dedup1.pdf',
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
    profile: profileA,
    pairsCount: 10,
    translatedCount: 0,
    translationStatus: 'pending',
    pairs: [
      { id: 'p0', en: 'PreCachedLabel', zh: '', zhStatus: 'pending', layoutType: 'figure-text', bbox: { x: 0, y: 0, width: 30, height: 10, page: 1 } },
      { id: 'p1', en: 'Epoch', zh: '', zhStatus: 'pending', layoutType: 'figure-text', bbox: { x: 0, y: 10, width: 30, height: 10, page: 1 } },
      { id: 'p2', en: 'Epoch', zh: '', zhStatus: 'pending', layoutType: 'figure-text', bbox: { x: 0, y: 20, width: 30, height: 10, page: 1 } },
      { id: 'p3', en: '  Epoch ', zh: '', zhStatus: 'pending', layoutType: 'figure-text', bbox: { x: 0, y: 10, width: 30, height: 10, page: 2 } },
      { id: 'p4', en: 'Baseline', zh: '', zhStatus: 'pending', layoutType: 'figure-text', bbox: { x: 0, y: 20, width: 30, height: 10, page: 2 } },
      { id: 'p5', en: 'Running Header Text', zh: '', zhStatus: 'pending', layoutType: 'text' },
      { id: 'p6', en: 'Running  Header Text', zh: '', zhStatus: 'pending', layoutType: 'text' },
      { id: 'p7', en: 'Running Header Text', zh: '', zhStatus: 'pending', layoutType: 'text' },
      { id: 'p8', en: 'Attention scales well. It trains in parallel.', zh: '', zhStatus: 'pending', layoutType: 'text' },
      { id: 'p9', en: 'Attention scales well. It trains in parallel.', zh: '', zhStatus: 'pending', layoutType: 'text' }
    ]
  })

  const sentLabels: string[] = []
  const sentBodyBlocks: string[] = []
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages: { role: string; content: string }[] }
    const sys = body.messages[0]?.content ?? ''
    const user = body.messages[1]?.content ?? ''
    if (sys.includes('图表中的短标签')) {
      const items = user.split('\n').filter(Boolean).map((line) => line.replace(/^\d+\.\s*/, ''))
      sentLabels.push(...items)
      return chatOk(JSON.stringify({ items: items.map((l) => `图译:${l}`) }))
    }
    if (sys.includes('[P编号]')) {
      const blocks = user.split(/\n\n(?=\[P\d+\])/)
      const paragraphs = blocks.map((block) => {
        const id = Number(block.match(/^\[P(\d+)\]/)?.[1] ?? 0)
        const lines = block.split('\n').slice(1)
        sentBodyBlocks.push(lines.join(' '))
        return {
          id,
          sentences: lines.map((line) => `正译:${line.replace(/^\(\d+\)\s*/, '')}`)
        }
      })
      return chatOk(JSON.stringify({ paragraphs }))
    }
    sentBodyBlocks.push(user)
    const lines = user.split('\n').filter((line) => /^\(\d+\)\s+/.test(line))
    if (lines.length > 1) {
      return chatOk(JSON.stringify({ sentences: lines.map((line) => `单译:${line.replace(/^\(\d+\)\s*/, '')}`) }))
    }
    return chatOk(`单译:${user}`)
  }) as typeof fetch

  await continueTranslation(dedupDocId)
  const doc1Done = docstore.getDoc(dedupDocId)!
  assert(doc1Done.translationStatus === 'done' && doc1Done.translatedCount === 10, 'doc 1 translated all 10 pairs')
  assert(doc1Done.pairs[0].zh === '预缓存标签', 'figure label hit local translation cache before LLM call')
  assert(
    !sentLabels.includes('PreCachedLabel') &&
      sentLabels.filter((x) => x.trim() === 'Epoch').length === 1 &&
      sentLabels.filter((x) => x.trim() === 'Baseline').length === 1,
    `figure labels skipped cached entry and deduplicated repeats (sent=${JSON.stringify(sentLabels)})`
  )
  assert(
    doc1Done.pairs[1].zh === '图译:Epoch' &&
      doc1Done.pairs[2].zh === '图译:Epoch' &&
      doc1Done.pairs[3].zh === '图译:Epoch',
    'deduplicated figure label translation filled all duplicate occurrences across pages'
  )
  assert(
    sentBodyBlocks.length === 2,
    `body paragraphs deduplicated identical headers and repeated multi-sentence paragraphs (sent=${sentBodyBlocks.length})`
  )
  assert(
    doc1Done.pairs[5].zh === doc1Done.pairs[6].zh &&
      doc1Done.pairs[6].zh === doc1Done.pairs[7].zh &&
      doc1Done.pairs[8].sentences?.length === splitSentences(doc1Done.pairs[8].en).length &&
      doc1Done.pairs[9].sentences?.length === 2,
    'deduplicated body paragraphs backfilled identical text and sentence alignment'
  )

  // 文档 2：拥有完全不同的无关术语与 note，仍应 100% 命中文档 1 写入的图内标签与正文缓存（0 次 LLM 请求）
  const crossDocId = genDocId()
  docstore.saveDoc({
    id: crossDocId,
    title: 'Cross Doc Cache Hit',
    name: 'dedup2.pdf',
    sourcePath: '/tmp/dedup2.pdf',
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
    profile: {
      ...profileB,
      keyTerms: [
        { en: 'chloroplast', zh: '叶绿体', note: '无关术语' },
        { en: 'ATTENTION', zh: '注意力', note: '不同注释但相同译法' }
      ]
    },
    pairsCount: 3,
    translatedCount: 0,
    translationStatus: 'pending',
    pairs: [
      { id: 'p0', en: 'Epoch', zh: '', zhStatus: 'pending', layoutType: 'figure-text', bbox: { x: 0, y: 0, width: 30, height: 10, page: 1 } },
      { id: 'p1', en: 'Running Header Text', zh: '', zhStatus: 'pending', layoutType: 'text' },
      { id: 'p2', en: 'Attention scales well. It trains in parallel.', zh: '', zhStatus: 'pending', layoutType: 'text' }
    ]
  })

  let crossDocLlmCalls = 0
  globalThis.fetch = (async () => {
    crossDocLlmCalls++
    throw new Error('cross-document cache hit should not invoke LLM')
  }) as typeof fetch

  await continueTranslation(crossDocId)
  const doc2Done = docstore.getDoc(crossDocId)!
  assert(
    crossDocLlmCalls === 0 &&
      doc2Done.translationStatus === 'done' &&
      doc2Done.pairs[0].zh === '图译:Epoch' &&
      doc2Done.pairs[1].zh === doc1Done.pairs[5].zh &&
      doc2Done.pairs[2].zh === doc1Done.pairs[8].zh,
    'second document with different unrelated terms/notes hit local cache with 0 LLM calls'
  )

  // 5. 句子级翻译缓存兜底 + 端到端自动写入/命中文档定位 profile 缓存 + 大批次动态 maxTokens + 术语顺序稳定化
  const reorderedSysProfile = {
    ...profileA,
    keyTerms: [
      { en: 'transformer', zh: '变换器', note: 'a' },
      { en: 'attention', zh: '注意力', note: 'b' }
    ]
  }
  const reversedSysProfile = {
    ...profileA,
    keyTerms: [
      { en: 'attention', zh: '注意力', note: 'c' },
      { en: 'transformer', zh: '变换器', note: 'd' }
    ]
  }
  const buildBatchReply = (user: string, prefix: string): string => {
    const blocks = user.split(/\n\n(?=\[P\d+\])/)
    return JSON.stringify({
      paragraphs: blocks.map((block) => {
        const id = Number(block.match(/^\[P(\d+)\]/)?.[1] ?? 0)
        const lines = block.split('\n').slice(1)
        return { id, sentences: lines.map((_, i) => `${prefix}${id}-${i + 1}。`) }
      })
    })
  }
  const capturedSysOrder: string[] = []
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      messages: { role: string; content: string }[]
    }
    capturedSysOrder.push(body.messages[0]?.content ?? '')
    return chatOk(buildBatchReply(body.messages[1]?.content ?? '', '大译'))
  }) as typeof fetch

  await translateParagraphBatch([{ id: 1, en: 'Short.', enSentences: ['Short.'] }], reorderedSysProfile)
  await translateParagraphBatch([{ id: 1, en: 'Short.', enSentences: ['Short.'] }], reversedSysProfile)
  assert(
    capturedSysOrder[0] === capturedSysOrder[1],
    'translation system prompt stays byte-identical regardless of glossary term ordering'
  )

  // 托管模式下校验预热后大批次自动放宽 max_tokens（避免 2800 字符批次撞穿 2048 截断），小批保持 2048
  const commercial = await import('../../src/main/services/commercial/client.ts')
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const hostedMaxTokens: number[] = []
  const tokenServer = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    const send = (status: number, data: object) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (req.url === '/api/auth/verify-code') {
      return send(200, { access_token: 'acc-tok', refresh_token: 'ref-tok', user_id: 'u1', device_id: body.device_id })
    }
    if (req.url === '/api/me') {
      return send(200, { user_id: 'u1', email: 'tok@test.local', balance: { bonus_micro: 100_000, paid_micro: 0, reserved_micro: 0, points: 100 }, export_unlocked: false })
    }
    if (req.url === '/v1/chat/completions') {
      hostedMaxTokens.push(Number(body.max_tokens ?? 0))
      const user = String(body.messages?.[1]?.content ?? '')
      return send(200, {
        choices: [{ message: { content: buildBatchReply(user, '批译') } }]
      })
    }
    send(404, { error: 'NOT_FOUND' })
  })
  tokenServer.listen(0, '127.0.0.1')
  try {
    await once(tokenServer, 'listening')
    const addr = tokenServer.address()
    if (!addr || typeof addr === 'string') throw new Error('failed to bind tokenServer')
    globalThis.fetch = origFetch
    commercial.setConfig({ apiBaseUrl: `http://127.0.0.1:${addr.port}`, aiMode: 'hosted' })
    await commercial.login('tok@test.local', '123456')

    await translateParagraphBatch(
      [{ id: 1, en: 'Short sentence.', enSentences: ['Short sentence.'] }],
      profileA
    )
    const largeBatch = Array.from({ length: 10 }, (_, idx) => {
      const sentence = `Paragraph ${idx + 1} explains scalable architecture details and empirical benchmarks across domains. `.repeat(3).trim()
      return { id: idx + 1, en: sentence, enSentences: splitSentences(sentence) }
    })
    await translateParagraphBatch(largeBatch, profileA)
    assert(
      hostedMaxTokens[0] === 2048 && hostedMaxTokens[1] > 2048 && hostedMaxTokens[1] <= 3584,
      `batch max_tokens stays 2048 for small batch and scales up for warmed large batch (got ${JSON.stringify(hostedMaxTokens)})`
    )
  } finally {
    commercial.setConfig({ aiMode: 'byok' })
    tokenServer.closeAllConnections()
    await new Promise<void>((resolve) => tokenServer.close(() => resolve()))
  }

  // 端到端 profile 自动写缓存 + 二次导入/续翻 0 LLM 命中 + 句子级翻译缓存兜底
  const profileSeedDocId = genDocId()
  const recombinedPairs = [
    { id: 'p0', en: 'It trains in parallel. Attention scales well.', zh: '', zhStatus: 'pending' as const, layoutType: 'text' as const },
    { id: 'p1', en: 'Running Header Text', zh: '', zhStatus: 'pending' as const, layoutType: 'text' as const }
  ]
  docstore.saveDoc({
    id: profileSeedDocId,
    title: 'Profile Seed Doc',
    name: 'profile-seed.md',
    sourcePath: '/tmp/profile-seed.md',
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
    profile: null,
    pairsCount: 2,
    translatedCount: 0,
    translationStatus: 'pending',
    pairs: recombinedPairs.map((p) => ({ ...p }))
  })
  let profileLlmCalls = 0
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages: { role: string; content: string }[] }
    const sys = body.messages[0]?.content ?? ''
    if (sys.includes('文档分析助手')) {
      profileLlmCalls++
      return chatOk(JSON.stringify(profileA))
    }
    throw new Error('sentences should hit local sentence-level cache without LLM translation calls')
  }) as typeof fetch

  await continueTranslation(profileSeedDocId)
  const seedDone = docstore.getDoc(profileSeedDocId)!
  assert(
    profileLlmCalls === 1 &&
      seedDone.profile?.domain === profileA.domain &&
      seedDone.translationStatus === 'done' &&
      seedDone.pairs[0].sentences?.length === 2,
    'first run generates and caches profile while sentence-level cache translates recombined paragraph with 0 translate calls'
  )

  const recombinedDocId = genDocId()
  docstore.saveDoc({
    id: recombinedDocId,
    title: 'Recombined Sentences & Profile Cache',
    name: 'recombined.md',
    sourcePath: '/tmp/recombined.md',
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
    profile: null,
    pairsCount: 2,
    translatedCount: 0,
    translationStatus: 'pending',
    pairs: recombinedPairs.map((p) => ({ ...p }))
  })
  let sentenceCacheLlmCalls = 0
  globalThis.fetch = (async () => {
    sentenceCacheLlmCalls++
    throw new Error('sentence-level & profile cache should avoid LLM calls')
  }) as typeof fetch

  await continueTranslation(recombinedDocId)
  const recombinedDone = docstore.getDoc(recombinedDocId)!
  assert(
    sentenceCacheLlmCalls === 0 &&
      recombinedDone.profile?.domain === profileA.domain &&
      recombinedDone.translationStatus === 'done' &&
      recombinedDone.pairs[0].sentences?.length === 2 &&
      recombinedDone.pairs[0].sentences[0].en === 'It trains in parallel.' &&
      recombinedDone.pairs[0].sentences[1].en === 'Attention scales well.',
    'recombined paragraph hits sentence-level fallback and auto-cached profile with 0 LLM calls'
  )

  // 6. 持久化 LRU 缓存异步写入中触发 will-quit：既不丢新写条目，也不会被滞后的旧快照覆盖
  const { readdirSync, readFileSync } = await import('node:fs')
  const { app: stubApp } = await import('electron')
  const { createPersistentLruCache } = await import('../../src/main/storage/persistentLruCache.ts')
  const quitTestDir = join(tmpRoot, 'quit-race-userdata')
  const prevUserData = process.env.READER_TEST_USER_DATA
  process.env.READER_TEST_USER_DATA = quitTestDir
  try {
    const raceCache = createPersistentLruCache<{ value: string }>({
      fileName: 'race-cache.json',
      maxEntries: 5_000,
      logTag: 'race-cache',
      isValid: (entry) => typeof entry.value === 'string'
    })
    const raceFile = join(quitTestDir, 'data', 'race-cache.json')
    // 写入大体积 v1，待 200ms 触发异步落盘窗口期间立刻写入 v2 并触发 will-quit
    for (let i = 0; i < 400; i++) {
      raceCache.set(`bulk-${i}`, { value: `v1-payload-${i}-${'x'.repeat(200)}` })
    }
    await new Promise((r) => setTimeout(r, 200))
    raceCache.set('latest', { value: 'v2-final-entry' })
    ;(stubApp as unknown as { emit: (event: string) => void }).emit('will-quit')
    const immediateOnDisk = JSON.parse(readFileSync(raceFile, 'utf8')) as Record<string, { value: string }>
    assert(
      immediateOnDisk.latest?.value === 'v2-final-entry',
      'will-quit synchronously persists latest cache entry even while an async flush is in flight'
    )
    // 等待任何在飞的异步 writeFile 结束，确认旧快照不会覆盖 will-quit 写入的最新快照且无 .tmp 残留
    await new Promise((r) => setTimeout(r, 120))
    const settledOnDisk = JSON.parse(readFileSync(raceFile, 'utf8')) as Record<string, { value: string }>
    const leftoverTmp = readdirSync(join(quitTestDir, 'data')).filter((f) => f.includes('.tmp.'))
    assert(
      settledOnDisk.latest?.value === 'v2-final-entry' && leftoverTmp.length === 0,
      'stale in-flight async flush never overwrites newer will-quit snapshot and leaves no temp files'
    )
  } finally {
    process.env.READER_TEST_USER_DATA = prevUserData
  }

  console.log('\nALL TRANSLATION CACHE SMOKE TESTS PASSED')
} finally {
  globalThis.fetch = origFetch
  rmSync(tmpRoot, { recursive: true, force: true })
}
