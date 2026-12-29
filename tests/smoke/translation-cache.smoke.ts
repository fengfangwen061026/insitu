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

  // 4. 端到端：图内标签读缓存 + 同文档图内标签去重 + 同文档正文去重 + 跨文档缓存命中
  cache.setCachedTranslation('PreCachedLabel', 'academic', cache.glossaryHash([]), JSON.stringify(['预缓存标签']))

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

  console.log('\nALL TRANSLATION CACHE SMOKE TESTS PASSED')
} finally {
  globalThis.fetch = origFetch
  rmSync(tmpRoot, { recursive: true, force: true })
}
