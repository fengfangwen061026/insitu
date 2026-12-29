// 冒烟测试：阅读器划词问 AI（文档简介、内容类型定位、整页背景上下文与引用构造）
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const testUserData = mkdtempSync(join(tmpdir(), 'reader-selection-ask-'))
process.env.READER_TEST_USER_DATA = testUserData

import type { DocData } from '../../src/shared/types.ts'
import {
  buildSelectionAskMessages,
  normalizeSelectedText,
  resolveSelectionContext
} from '../../src/shared/selectionAsk.ts'
import { saveDoc } from '../../src/main/storage/docstore.ts'
import { askSelection } from '../../src/main/services/selectionAsk.ts'
import {
  buildSelectionApiHistory,
  mergeSelectionSessionContext,
  toPlainSelectionContext,
  type SelectionAskHistoryItem
} from '../../src/renderer/src/core/selectionAskHelpers.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    rmSync(testUserData, { recursive: true, force: true })
    process.exit(1)
  }
  console.log('PASS:', msg)
}

async function run(): Promise<void> {
  // 1. 划词文本规范化
  const norm = normalizeSelectedText('  ATP   synthase \r\n\r\n\r\n drives  proton   flow  ')
  assert(norm === 'ATP synthase\n\ndrives proton flow', 'normalizes whitespace while preserving paragraphs')

  // 2. PDF 文档：携带简介、内容类型定位与精确整页上下文
  const pdfDoc: DocData = {
    id: 'doc_pdf_1',
    title: 'Chloroplast Bioenergetics',
    name: 'bioenergetics.pdf',
    sourcePath: '/tmp/bioenergetics.pdf',
    folderId: 'root',
    sourceFormat: 'pdf',
    direction: 'en-zh',
    createdAt: 1,
    updatedAt: 1,
    pct: 30,
    lastParaIdx: 1,
    lastParaId: 'p1',
    offsetRatio: 0,
    readMask: [0, 1],
    profile: {
      title: '叶绿体生物能量学综述',
      domain: '生命科学 · 植物生理',
      summary: '本文系统回顾了类囊体膜上的光反应电子传递链与质子梯度偶联合成 ATP 的分子机制。',
      audience: '生物化学研究生',
      style: '学术综述',
      keyTerms: [
        { en: 'thylakoid', zh: '类囊体', note: '叶绿体中进行光反应的膜结构' },
        { en: 'chemiosmosis', zh: '化学渗透', note: '跨膜质子梯度驱动 ATP 合成的机制' }
      ],
      outline: [{ gist: '引言' }, { gist: '光反应机制' }, { gist: '结论' }]
    },
    pairsCount: 4,
    translatedCount: 4,
    translationStatus: 'done',
    pdfPages: [
      { page: 1, width: 612, height: 792 },
      { page: 2, width: 612, height: 792 },
      { page: 3, width: 612, height: 792 }
    ],
    pairs: [
      {
        id: 'p0',
        en: 'Page one introduction about solar capture.',
        zh: '第一页关于太阳能捕获的引言。',
        zhStatus: 'done',
        bbox: { x: 40, y: 700, width: 500, height: 24, page: 1 }
      },
      {
        id: 'p1',
        en: 'Protons accumulate inside the thylakoid lumen during linear electron flow.',
        zh: '在线性电子传递过程中，质子在类囊体腔内不断累积。',
        zhStatus: 'done',
        bbox: { x: 40, y: 680, width: 500, height: 28, page: 2 }
      },
      {
        id: 'p2',
        en: 'The resulting proton-motive force drives ATP synthesis via chemiosmosis.',
        zh: '由此产生的质子动力通过化学渗透驱动 ATP 合成。',
        zhStatus: 'done',
        bbox: { x: 40, y: 640, width: 500, height: 28, page: 2 }
      },
      {
        id: 'p3',
        en: 'Page three discusses Calvin cycle carbon fixation.',
        zh: '第三页讨论卡尔文循环的碳固定过程。',
        zhStatus: 'done',
        bbox: { x: 40, y: 700, width: 500, height: 24, page: 3 }
      }
    ]
  }

  const pdfCtx = resolveSelectionContext(pdfDoc, {
    selectedText: 'proton-motive force',
    sourceSide: 'en',
    pageNumber: 2
  })
  assert(pdfCtx.docTitle === '叶绿体生物能量学综述', 'uses profile title when available')
  assert(pdfCtx.domain === '生命科学 · 植物生理', 'carries document domain positioning')
  assert(pdfCtx.style === '学术综述', 'carries document content style positioning')
  assert(pdfCtx.summary.includes('光反应电子传递链'), 'carries document summary')
  assert(pdfCtx.pageLabel === '第 2 页 / 共 3 页', 'formats exact PDF page label')
  assert(
    pdfCtx.pageText.includes('thylakoid lumen') && pdfCtx.pageText.includes('ATP 合成'),
    'includes all bilingual pairs on selected PDF page'
  )
  assert(
    !pdfCtx.pageText.includes('Page one introduction') && !pdfCtx.pageText.includes('Page three discusses'),
    'excludes content from unrelated PDF pages'
  )

  // 2b. PDF 跨页划词
  const crossPageCtx = resolveSelectionContext(pdfDoc, {
    selectedText: 'chemiosmosis',
    sourceSide: 'en',
    pageNumber: 2,
    endPageNumber: 3
  })
  assert(crossPageCtx.pageLabel === '第 2~3 页 / 共 3 页', 'formats cross-page PDF label')
  assert(
    crossPageCtx.pageText.includes('--- 第 2 页 ---') && crossPageCtx.pageText.includes('--- 第 3 页 ---'),
    'includes both pages on cross-page selection'
  )

  // 2c. PDF 选中被过滤掉的公式文本时补充原始文本层
  const formulaCtx = resolveSelectionContext(pdfDoc, {
    selectedText: 'Δp = Δψ - 2.3RT/F ΔpH',
    sourceSide: 'en',
    pageNumber: 2,
    fallbackPageText: 'Protons accumulate... Formula: Δp = Δψ - 2.3RT/F ΔpH'
  })
  assert(
    formulaCtx.pageText.includes('【本页原始文本层补充】') && formulaCtx.pageText.includes('Δp = Δψ'),
    'appends raw PDF text layer when selected text is outside filtered pairs'
  )

  // 3. Prompt 构造完整性校验
  const promptMessages = buildSelectionAskMessages(pdfCtx, [
    { role: 'user', quote: 'proton-motive force', content: '这里的质子动力由哪两部分组成？' },
    { role: 'assistant', content: '由跨膜电位差和 pH 梯度两部分组成。' },
    { role: 'user', content: '在本页语境里哪一部分占主导？' }
  ])
  assert(promptMessages.length === 4, 'builds system + 3 conversation turns')
  const sys = promptMessages[0].content
  assert(sys.includes('【当前文档简介】') && sys.includes(pdfDoc.profile!.summary), 'system prompt includes doc summary')
  assert(
    sys.includes('【内容类型定位】') &&
      sys.includes('生命科学 · 植物生理') &&
      sys.includes('学术综述') &&
      sys.includes('生物化学研究生'),
    'system prompt includes content type positioning'
  )
  assert(sys.includes('【选中文字所在整页背景上下文（第 2 页 / 共 3 页）】'), 'system prompt includes full page context header')
  assert(sys.includes('thylakoid = 类囊体'), 'system prompt includes key terms')
  assert(
    promptMessages[1].content.includes('【引用内容】\n> proton-motive force') &&
      promptMessages[1].content.includes('【我的问题】\n这里的质子动力由哪两部分组成？'),
    'first user turn formats embedded quote and question'
  )
  assert(
    promptMessages[3].content === '在本页语境里哪一部分占主导？',
    'follow-up turn without new quote stays clean'
  )
  assert(
    !sys.includes('【当前选中的引用文字'),
    'system prompt excludes per-selection quote to keep page prefix cacheable'
  )

  // 3b. 同页连续划词 system 完全一致，且仅在历史无 quote 时将 selectedText 兜底固定注入首个 user
  const pdfCtxSecondQuote = resolveSelectionContext(pdfDoc, {
    selectedText: 'thylakoid lumen',
    sourceSide: 'en',
    pageNumber: 2
  })
  const secondQuoteMessages = buildSelectionAskMessages(pdfCtxSecondQuote, [
    { role: 'user', quote: 'proton-motive force', content: 'Q1' },
    { role: 'assistant', content: 'A1' },
    { role: 'user', quote: 'thylakoid lumen', content: 'Q2' }
  ])
  assert(
    secondQuoteMessages[0].content === sys,
    'system prompt stays byte-identical when selecting another quote on the same PDF page'
  )

  // 3b-2. 超长单页（>14K 字符）：中间锚点位于 7K~14K 时固定使用页头窗口保前缀一致，尾部锚点超过 14K 时居中截断保上下文
  const earlyFiller = 'Early page filler sentence. '.repeat(350) // ~9,800 chars
  const midFiller = 'Middle page filler sentence. '.repeat(250) // ~7,250 chars
  const hugeEn = `Early anchor alpha phrase. ${earlyFiller} Middle anchor beta phrase. ${midFiller} Late anchor gamma phrase. ${'Trailing page text. '.repeat(120)}`
  const midOffset = hugeEn.indexOf('Middle anchor beta phrase.')
  const lateOffset = hugeEn.indexOf('Late anchor gamma phrase.')
  assert(midOffset > 7_000 && midOffset < 13_500 && lateOffset > 15_000, 'oversized page test anchors span head and overflow regions')
  const hugePageDoc: DocData = {
    ...pdfDoc,
    id: 'doc_huge_page',
    pairs: [
      {
        id: 'h0',
        en: hugeEn,
        zh: '',
        zhStatus: 'pending',
        bbox: { x: 40, y: 700, width: 500, height: 100, page: 1 }
      }
    ]
  }
  const hugeEarlyA = resolveSelectionContext(hugePageDoc, {
    selectedText: 'Early anchor alpha phrase.',
    sourceSide: 'en',
    pageNumber: 1
  })
  const hugeEarlyB = resolveSelectionContext(hugePageDoc, {
    selectedText: 'Middle anchor beta phrase.',
    sourceSide: 'en',
    pageNumber: 1
  })
  const hugeLate = resolveSelectionContext(hugePageDoc, {
    selectedText: 'Late anchor gamma phrase.',
    sourceSide: 'en',
    pageNumber: 1
  })
  assert(
    hugeEarlyA.pageText === hugeEarlyB.pageText &&
      hugeEarlyA.pageText.includes('Middle anchor beta phrase.') &&
      !hugeEarlyA.pageText.includes('Late anchor gamma phrase.') &&
      hugeLate.pageText !== hugeEarlyA.pageText &&
      hugeLate.pageText.includes('Late anchor gamma phrase.') &&
      hugeLate.pageText.includes('本页前文已省略'),
    'oversized page keeps head slice stable for 7K-14K selections while centering >14K selections'
  )
  const fallbackQuoteTurn1 = buildSelectionAskMessages(pdfCtxSecondQuote, [
    { role: 'user', content: '解释这一句' }
  ])
  const fallbackQuoteTurn2 = buildSelectionAskMessages(pdfCtxSecondQuote, [
    { role: 'user', content: '解释这一句' },
    { role: 'assistant', content: 'A1' },
    { role: 'user', content: '再举例说明' }
  ])
  assert(
    fallbackQuoteTurn1[0].content === sys &&
      fallbackQuoteTurn1[1].content.includes('> thylakoid lumen') &&
      fallbackQuoteTurn2[1].content === fallbackQuoteTurn1[1].content &&
      fallbackQuoteTurn2[3].content === '再举例说明',
    'pins fallback context.selectedText to the first user message without rewriting prior turns'
  )

  // 3c. 同页会话锚定与块对齐历史裁剪
  const lockedPdf = mergeSelectionSessionContext(
    { selectedText: 'proton-motive force', sourceSide: 'en', pageNumber: 2, paraIdx: 1, fallbackPageText: 'orig page 2' },
    { selectedText: 'thylakoid lumen', sourceSide: 'zh', pageNumber: 2, paraIdx: 2, fallbackPageText: 'slightly different' },
    true
  )
  assert(
    lockedPdf.fallbackPageText === 'orig page 2' &&
      lockedPdf.selectedText === 'thylakoid lumen' &&
      lockedPdf.paraIdx === 2,
    'same PDF page selection reuses locked page context while updating selected quote and paraIdx'
  )
  const crossPdf = mergeSelectionSessionContext(
    { selectedText: 'proton-motive force', sourceSide: 'en', pageNumber: 2, fallbackPageText: 'orig page 2' },
    { selectedText: 'Calvin cycle', sourceSide: 'en', pageNumber: 3, fallbackPageText: 'page 3 text' },
    true
  )
  assert(
    crossPdf.pageNumber === 3 && crossPdf.fallbackPageText === 'page 3 text',
    'cross-page PDF selection switches to the new page context'
  )
  const lockedFlow = mergeSelectionSessionContext(
    { selectedText: 'a', sourceSide: 'en', paraIdx: 2, visibleParaIndices: [1, 2, 3, 4] },
    { selectedText: 'b', sourceSide: 'en', paraIdx: 3, visibleParaIndices: [2, 3, 4, 5] },
    true
  )
  assert(
    lockedFlow.visibleParaIndices?.join(',') === '1,2,3,4' &&
      lockedFlow.selectedText === 'b' &&
      lockedFlow.paraIdx === 3,
    'flow selection inside locked viewport window preserves visibleParaIndices while updating paraIdx'
  )
  const longAskHistory = Array.from({ length: 29 }, (_, idx) =>
    idx % 2 === 0
      ? {
          role: 'user' as const,
          content: `Q${idx / 2 + 1}`,
          ...(idx === 0 ? { quote: 'proton-motive force' } : {})
        }
      : { role: 'assistant' as const, content: `A${(idx + 1) / 2}` }
  )
  const longAsk13 = buildSelectionAskMessages(pdfCtx, longAskHistory.slice(0, 25))
  const longAsk15 = buildSelectionAskMessages(pdfCtx, longAskHistory)
  assert(
    longAsk13[1].role === 'user' &&
      longAsk13[1].content === 'Q5' &&
      longAsk13[17].content === 'Q13' &&
      longAsk13.every((msg, idx) => msg.role === longAsk15[idx].role && msg.content === longAsk15[idx].content),
    'selection ask history keeps evicted-quote follow-ups clean and prefix-identical across hysteresis window'
  )

  // 4. 非 PDF 流式文档（Markdown）：按当前视口可见段落组页 + 无 profile 降级
  const mdDoc: DocData = {
    id: 'doc_md_1',
    title: 'Distributed Consensus Notes',
    name: 'consensus.md',
    sourcePath: '/tmp/consensus.md',
    folderId: 'root',
    sourceFormat: 'md',
    direction: 'en-zh',
    createdAt: 1,
    updatedAt: 1,
    pct: 40,
    lastParaIdx: 2,
    lastParaId: 'p2',
    offsetRatio: 0,
    readMask: [0, 1, 2],
    profile: null,
    pairsCount: 5,
    translatedCount: 5,
    translationStatus: 'done',
    pairs: Array.from({ length: 5 }, (_, i) => ({
      id: `p${i}`,
      en: `Paragraph ${i + 1}: ` + 'Consensus protocols replicate deterministic state machines across faulty nodes. '.repeat(4),
      zh: `第 ${i + 1} 段：` + '共识协议在容错节点之间复制确定性状态机。'.repeat(4),
      zhStatus: 'done' as const
    }))
  }

  const mdCtx = resolveSelectionContext(mdDoc, {
    selectedText: 'deterministic state machines',
    sourceSide: 'en',
    paraIdx: 2,
    visibleParaIndices: [1, 2, 3]
  })
  assert(mdCtx.domain === '未定位' && mdCtx.summary === '', 'gracefully handles doc without profile')
  assert(mdCtx.pageLabel === '当前页（第 2~4 段 / 共 5 段）', 'builds visible-page label for flow documents')
  assert(
    mdCtx.pageText.includes('[§2]') && mdCtx.pageText.includes('[§3]') && mdCtx.pageText.includes('[§4]'),
    'includes visible paragraphs in non-PDF page context'
  )

  // 5. 主进程服务参数校验（隔离临时 userData）
  saveDoc(pdfDoc)
  let missingDocErr = ''
  try {
    await askSelection({
      context: { docId: 'non_existent', selectedText: 'test' },
      messages: [{ role: 'user', content: '解释一下' }]
    })
  } catch (err) {
    missingDocErr = err instanceof Error ? err.message : String(err)
  }
  assert(missingDocErr.includes('文档不存在'), 'rejects missing document clearly')

  let emptyMsgErr = ''
  try {
    await askSelection({
      context: { docId: pdfDoc.id, selectedText: '' },
      messages: [{ role: 'user', content: '   ' }]
    })
  } catch (err) {
    emptyMsgErr = err instanceof Error ? err.message : String(err)
  }
  assert(emptyMsgErr.includes('请输入要向 AI 询问的内容'), 'rejects blank question cleanly')

  // 6. 渲染端纯对象序列化：剥离 Vue 响应式 Proxy（含嵌套 visibleParaIndices Proxy 数组），确保可通过 structuredClone
  const proxiedVisibleIndices = new Proxy([1, 2, 3], {})
  const proxiedTextCtx = new Proxy(
    {
      selectedText: 'deterministic state machines',
      sourceSide: 'en' as const,
      paraIdx: 2,
      visibleParaIndices: proxiedVisibleIndices
    },
    {}
  )

  let shallowCloneFailed = false
  try {
    structuredClone({ ...proxiedTextCtx, docId: mdDoc.id })
  } catch {
    shallowCloneFailed = true
  }
  assert(shallowCloneFailed, 'shallow spread of Proxy context fails structuredClone (reproduces IPC crash)')

  const plainTextCtx = toPlainSelectionContext(proxiedTextCtx, mdDoc.id)
  const clonedTextCtx = structuredClone(plainTextCtx)
  assert(
    clonedTextCtx.docId === mdDoc.id &&
      clonedTextCtx.selectedText === 'deterministic state machines' &&
      clonedTextCtx.sourceSide === 'en' &&
      clonedTextCtx.paraIdx === 2 &&
      Array.isArray(clonedTextCtx.visibleParaIndices) &&
      clonedTextCtx.visibleParaIndices.join(',') === '1,2,3',
    'toPlainSelectionContext unwraps nested Proxy array into structuredClone-safe plain object'
  )

  const overriddenCtx = toPlainSelectionContext(proxiedTextCtx, mdDoc.id, 'custom override quote')
  assert(
    overriddenCtx.selectedText === 'custom override quote',
    'toPlainSelectionContext prefers explicit selectedTextOverride when non-empty'
  )

  const proxiedPdfCtx = new Proxy(
    {
      selectedText: 'proton-motive force',
      sourceSide: 'zh' as const,
      pageNumber: 2,
      endPageNumber: 3,
      paraIdx: 1,
      fallbackPageText: 'raw fallback text'
    },
    {}
  )
  const plainPdfCtx = structuredClone(toPlainSelectionContext(proxiedPdfCtx, pdfDoc.id))
  assert(
    plainPdfCtx.pageNumber === 2 &&
      plainPdfCtx.endPageNumber === 3 &&
      plainPdfCtx.fallbackPageText === 'raw fallback text' &&
      plainPdfCtx.visibleParaIndices === undefined,
    'toPlainSelectionContext preserves PDF context fields without adding visibleParaIndices'
  )

  // 7. 历史消息构造：跳过失败气泡及其前置 user 轮次，并剥离 Proxy 与 UI 展示字段
  const wrapMsg = <T extends SelectionAskHistoryItem & Record<string, unknown>>(item: T): T =>
    new Proxy(item, {})

  const singleErrorMessages = new Proxy(
    [
      wrapMsg({ id: 'u1', role: 'user', content: '失败的第一问', quote: 'failed quote' }),
      wrapMsg({ id: 'e1', role: 'assistant', content: '网络超时', error: true, needSettings: false }),
      wrapMsg({ id: 'u2', role: 'user', content: '换个新问题' })
    ],
    {}
  )
  const singleErrorHistory = structuredClone(buildSelectionApiHistory(singleErrorMessages))
  assert(
    singleErrorHistory.length === 1 &&
      singleErrorHistory[0].role === 'user' &&
      singleErrorHistory[0].content === '换个新问题' &&
      !('id' in singleErrorHistory[0]) &&
      !('error' in singleErrorHistory[0]),
    'buildSelectionApiHistory skips failed assistant error AND its preceding user turn'
  )

  const multiErrorMessages = new Proxy(
    [
      wrapMsg({ id: 'u1', role: 'user', content: '第一问', quote: 'proton-motive force' }),
      wrapMsg({ id: 'a1', role: 'assistant', content: '**第一答**' }),
      wrapMsg({ id: 'u2', role: 'user', content: '失败的第二问', quote: 'bad quote' }),
      wrapMsg({ id: 'e2', role: 'assistant', content: 'HTTP 429', error: true, needSettings: false }),
      wrapMsg({ id: 'u3', role: 'user', content: '失败的第三问' }),
      wrapMsg({ id: 'e3', role: 'assistant', content: 'HTTP 500', error: true, needSettings: false }),
      wrapMsg({ id: 'u4', role: 'user', content: '最终追问', quote: 'chemiosmosis' })
    ],
    {}
  )
  const multiErrorHistory = structuredClone(buildSelectionApiHistory(multiErrorMessages))
  assert(
    multiErrorHistory.length === 3 &&
      multiErrorHistory.map((m) => m.role).join(',') === 'user,assistant,user' &&
      multiErrorHistory[0].content === '第一问' &&
      multiErrorHistory[0].quote === 'proton-motive force' &&
      multiErrorHistory[1].content === '**第一答**' &&
      multiErrorHistory[2].content === '最终追问' &&
      multiErrorHistory[2].quote === 'chemiosmosis',
    'buildSelectionApiHistory prevents consecutive user turns across multiple failed turns and preserves valid quotes'
  )

  const trailingErrorHistory = buildSelectionApiHistory([
    { role: 'user', content: 'Q1' },
    { role: 'assistant', content: 'A1' },
    { role: 'user', content: 'Q2' },
    { role: 'assistant', content: 'ERR', error: true }
  ])
  assert(
    trailingErrorHistory.length === 2 && trailingErrorHistory.map((m) => m.content).join(',') === 'Q1,A1',
    'buildSelectionApiHistory strips trailing failed turn pair cleanly'
  )

  const combinedPrompt = buildSelectionAskMessages(
    resolveSelectionContext(mdDoc, plainTextCtx),
    multiErrorHistory
  )
  assert(
    combinedPrompt.length === 4 && combinedPrompt.slice(1).map((m) => m.role).join(',') === 'user,assistant,user',
    'serialized plain context and history integrate cleanly with shared prompt builder'
  )

  // 7. 划词问 AI 浮窗组件统一使用 AppIcon 矢量图标，不含 emoji 或粗糙 Unicode 符号
  const selectionAskDir = join(process.cwd(), 'src', 'renderer', 'src', 'components', 'selectionAsk')
  const legacyGlyphRe = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF⤡⤢✕❝↻▾▴]/u
  for (const file of readdirSync(selectionAskDir).filter((name) => name.endsWith('.vue'))) {
    const src = readFileSync(join(selectionAskDir, file), 'utf-8')
    assert(src.includes('<AppIcon'), `${file} uses AppIcon instead of raw glyphs`)
    assert(!legacyGlyphRe.test(src), `${file} contains no emoji or unstyled Unicode control symbols`)
  }

  console.log('\nALL SELECTION ASK SMOKE TESTS PASSED')
}

run()
  .catch((err) => {
    console.error('UNEXPECTED ERROR:', err)
    process.exit(1)
  })
  .finally(() => {
    rmSync(testUserData, { recursive: true, force: true })
  })
