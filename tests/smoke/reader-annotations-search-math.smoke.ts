import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { formatAnnotationsMarkdown, normalizeAnnotation, type ReaderAnnotation } from '../../src/shared/annotations.ts'
import { normalizeDocProfile } from '../../src/shared/types.ts'
import {
  loadAnnotations,
  persistUpdateAnnotation,
  persistUpsertAnnotation,
  resolveAnnotationParaIdx
} from '../../src/renderer/src/core/annotations.ts'
import {
  buildSentenceTextMap,
  findDuplicateAnnotation,
  mergeAdjacentLineRects,
  resolveAnnotationTextRange,
  resolvePairedQuote,
  resolveParaHighlightRanges,
  sliceHighlightedSegments
} from '../../src/renderer/src/core/annotationHighlight.ts'
import {
  addBookmark,
  buildPdfPageOverviews,
  defaultBookmarkTitle,
  deleteBookmark,
  extractDocOutline,
  extractProfileOutline,
  findActiveOutlineId,
  findBookmarkAtPosition,
  loadBookmarks,
  resolvePdfNativeOutline
} from '../../src/renderer/src/core/docOutline.ts'
import { searchDocPairs } from '../../src/renderer/src/core/docSearch.ts'
import { renderMarkdownWithMath } from '../../src/renderer/src/core/mathRender.ts'
import { renderMarkdown } from '../../src/renderer/src/utils/markdown.ts'

const memory = new Map<string, string>()
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    localStorage: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => { memory.set(key, value) },
      removeItem: (key: string) => { memory.delete(key) }
    }
  }
})
const doc = {
  id: 'doc-test',
  title: 'Test',
  name: 'Test.md',
  sourceFormat: 'md',
  profile: {
    title: '术语标题',
    domain: '科学',
    summary: '简介',
    audience: '',
    style: '',
    keyTerms: [{ en: 'cell', zh: '细胞', note: '术语' }],
    outline: [{ gist: '旧大纲' }]
  },
  pairs: [
    { id: '1', en: 'Chapter One', zh: '第一章', zhStatus: 'done' as const, layoutType: 'title' as const, bbox: { x: 0, y: 0, width: 1, height: 1, page: 3 } },
    {
      id: '2',
      en: 'The Cell is alive. The Cell grows fast.',
      zh: '细胞是活的。细胞生长很快。',
      zhStatus: 'done' as const,
      sentences: [
        { en: 'The Cell is alive.', zh: '细胞是活的。' },
        { en: 'The Cell grows fast.', zh: '细胞生长很快。' }
      ]
    }
  ]
} as any

const first = normalizeAnnotation(
  {
    id: 'ann-1',
    docId: doc.id,
    color: 'amber',
    quote: 'Cell',
    note: '记住\n第二行 #生物',
    paraIdx: 1,
    side: 'en',
    anchor: { startOffset: 23, endOffset: 27, prefix: 'The ', suffix: ' grows fast.' }
  },
  doc.id
)!
assert.deepEqual(first.tags, ['生物'])
const updated: ReaderAnnotation = {
  ...first,
  note: '更新\n多行保留 #核心',
  tags: ['核心']
}
const exportedStd = formatAnnotationsMarkdown(doc, [updated], { template: 'standard', includeTerms: true })
assert.match(exportedStd, /文档术语表/)
assert.match(exportedStd, /更新\n多行保留 #核心/)
assert.match(exportedStd, /琥珀（重点）/)
const exportedObs = formatAnnotationsMarkdown(doc, [updated], { template: 'obsidian', includeTerms: true })
assert.match(exportedObs, /^---\n/)
assert.match(exportedObs, /> \[!quote\]/)
assert.match(exportedObs, /  - 核心/)

// 精准高亮与上下文指纹重锚测试
const { fullText, spans } = buildSentenceTextMap(doc.pairs[1].sentences, 'en')
const range = resolveAnnotationTextRange(fullText, updated)
assert.deepEqual(range, { start: 23, end: 27 })
// 即便旧 offset 失效，仍能根据 prefix/suffix 重锚到第二处 Cell
const shifted = { ...updated, anchor: { startOffset: 0, endOffset: 4, prefix: 'alive. The ', suffix: ' grows fast.' } }
assert.deepEqual(resolveAnnotationTextRange(fullText, shifted), { start: 23, end: 27 })
const ranges = resolveParaHighlightRanges(fullText, [shifted])
const sent1Segs = sliceHighlightedSegments(fullText, ranges, spans[1].start, spans[1].end)
assert.equal(sent1Segs.some((s) => s.annotation?.id === shifted.id && s.text === 'Cell' && s.showNoteBadge), true)

// 双语对照快照与重复标注检测
assert.equal(resolvePairedQuote(doc.pairs, 1, 'en', 'The Cell grows fast.'), '细胞生长很快。')
assert.ok(findDuplicateAnnotation([updated], { paraIdx: 1, side: 'en', quote: 'Cell', anchor: { startOffset: 23, endOffset: 27 } }))

// PDF 同行相邻矩形合并
const mergedRects = mergeAdjacentLineRects([
  { x: 0.1, y: 0.2, w: 0.1, h: 0.02 },
  { x: 0.21, y: 0.201, w: 0.12, h: 0.02 },
  { x: 0.1, y: 0.25, w: 0.15, h: 0.02 }
])
assert.equal(mergedRects.length, 2)
assert.ok(mergedRects[0].w > 0.22)

// Electron IPC 调用前剥离嵌套 Proxy（防止 Vue reactive 触发 DataCloneError）
const proxyRect = new Proxy({ x: 0.1, y: 0.2, w: 0.3, h: 0.04 }, {})
const proxyAnchor = new Proxy({ pdfRects: new Proxy([proxyRect], {}) }, {})
const proxyTags = new Proxy(['核心'], {})
;(globalThis.window as any).electronAPI = {
  annotationsUpsert: async (payload: unknown) => {
    structuredClone(payload)
    return [updated]
  },
  annotationsUpdate: async (args: unknown) => {
    structuredClone(args)
    return [updated]
  }
}
await persistUpsertAnnotation(new Proxy({ ...updated, tags: proxyTags, anchor: proxyAnchor }, {}))
await persistUpdateAnnotation(doc.id, updated.id, new Proxy({ tags: proxyTags, anchor: proxyAnchor }, {}))

// 旧版 localStorage 迁移读取与损坏 JSON 容错
memory.set('reader-annotations:doc-test', JSON.stringify([updated]))
assert.deepEqual(loadAnnotations(doc.id), [updated])
memory.set('reader-annotations:doc-test', '{bad json')
assert.deepEqual(loadAnnotations(doc.id), [])
assert.equal(memory.has('reader-annotations:doc-test'), false)

const pdfPairs = [doc.pairs[1], doc.pairs[0], { ...doc.pairs[0], id: 'later-on-page' }]
assert.equal(resolveAnnotationParaIdx(pdfPairs, -1, 3), 1)
assert.equal(resolveAnnotationParaIdx(pdfPairs, 2, 3), 2)
assert.equal(resolveAnnotationParaIdx(pdfPairs, -1, 4), 0)
assert.equal(resolveAnnotationParaIdx([], -1, 4), 0)
assert.equal(resolveAnnotationParaIdx(pdfPairs, -1), -1)

// 冒烟测试检查笔记模式、内联批注、解耦后的侧边工作台与统一阅读导航的接线。
const reader = readFileSync('src/renderer/src/views/ReaderView.vue', 'utf8')
const noteBar = readFileSync('src/renderer/src/components/reader/ReaderNoteModeBar.vue', 'utf8')
const popover = readFileSync('src/renderer/src/components/reader/ReaderAnnotationPopover.vue', 'utf8')
const drawer = readFileSync('src/renderer/src/components/reader/ReaderAnnotationsDrawer.vue', 'utf8')
const card = readFileSync('src/renderer/src/components/reader/ReaderAnnotationCard.vue', 'utf8')
const tocDrawer = readFileSync('src/renderer/src/components/reader/ReaderTocDrawer.vue', 'utf8')
const navJumpPanel = readFileSync('src/renderer/src/components/reader/ReaderNavJumpPanel.vue', 'utf8')
assert.doesNotMatch(reader, /window\.prompt\s*\(/)
assert.match(reader, /<ReaderNoteModeBar[\s\S]*?:open="noteMode"/)
assert.match(reader, /<ReaderAnnotationPopover[\s\S]*?:mode="annotationPopover\.mode"/)
assert.match(reader, /:current-page="isPdf \? currentPdfPage : 0"/)
assert.match(noteBar, /class="note-mode-bar"/)
assert.match(popover, /data-note-capture="mode === 'capture' \? 'armed' : undefined"/)
assert.doesNotMatch(drawer, /editAnnotationId/)
assert.match(drawer, /<ReaderAnnotationCard/)
assert.match(drawer, /<ReaderAnnotationsFilterBar/)
assert.match(card, /<MarkdownContent/)
assert.match(reader, /useReaderNavigation/)
assert.match(reader, /createReaderShortcutHandlers/)
assert.match(reader, /<ReaderTocDrawer[^>]*@jump-page="jumpToPdfPage"/)
assert.match(tocDrawer, /ReaderNavJumpPanel/)
assert.match(tocDrawer, /ReaderOutlineTab/)
assert.match(tocDrawer, /ReaderPageOverviewTab/)
assert.match(tocDrawer, /ReaderBookmarksTab/)
assert.match(tocDrawer, /defineExpose\(\{ focusJumpInput:/)
assert.match(navJumpPanel, /parsePageJumpInput/)

const hits = searchDocPairs(doc.pairs, 'CELL')
assert.equal(hits.length, 1)
assert.equal(searchDocPairs(doc.pairs, '细胞').length, 1)
assert.equal(searchDocPairs(doc.pairs, '  ').length, 0)
assert.equal(searchDocPairs(doc.pairs, 'cell', 1).length, 1)
assert.equal(extractDocOutline(doc)[0].page, 3)
assert.equal(extractDocOutline(doc)[0].title, '第一章')
assert.equal(extractDocOutline(doc)[0].subtitle, 'Chapter One')

// 目录去噪、多行大标题合并、层级识别与双语展示
const noisyPdfDoc = {
  pairs: [
    { id: 't0', en: 'Deep Residual Learning for', zh: '用于图像识别的', zhStatus: 'done' as const, layoutType: 'title' as const, fontSize: 18, bbox: { x: 40, y: 740, width: 320, height: 20, page: 1 } },
    { id: 't1', en: 'Image Recognition', zh: '深度残差学习', zhStatus: 'done' as const, layoutType: 'title' as const, fontSize: 18, bbox: { x: 40, y: 716, width: 220, height: 20, page: 1 } },
    { id: 'author', en: 'Kaiming He, Xiangyu Zhang, Shaoqing Ren', zh: '何恺明等', zhStatus: 'done' as const, layoutType: 'text' as const, bold: true, fontSize: 10, bbox: { x: 40, y: 690, width: 280, height: 11, page: 1 } },
    { id: 'aff', en: 'Microsoft Research', zh: '微软研究院', zhStatus: 'done' as const, layoutType: 'text' as const, bold: true, fontSize: 10, bbox: { x: 40, y: 675, width: 160, height: 11, page: 1 } },
    { id: 'prose1', en: 'The dominant sequence transduction models are based on complex', zh: '主流序列建模方法基于复杂结构', zhStatus: 'done' as const, layoutType: 'text' as const, fontSize: 10, bbox: { x: 40, y: 630, width: 260, height: 11, page: 1 } },
    { id: 'prose2', en: 'Connecting the encoder and decoder through an attention', zh: '通过注意力连接编码器与解码器', zhStatus: 'done' as const, layoutType: 'text' as const, fontSize: 10, bbox: { x: 40, y: 615, width: 260, height: 11, page: 1 } },
    { id: 'figlbl', en: 'Softmax', zh: '归一化指数', zhStatus: 'done' as const, layoutType: 'figure-text' as const, fontSize: 8, bbox: { x: 100, y: 500, width: 40, height: 9, page: 1 } },
    { id: 'figcap', en: 'Figure 1: Residual block', zh: '图 1：残差块', zhStatus: 'done' as const, layoutType: 'figure-caption' as const, fontSize: 9, bbox: { x: 40, y: 460, width: 180, height: 10, page: 1 } },
    { id: 'cell', en: 'Top-1 Error', zh: 'Top-1 误差', zhStatus: 'done' as const, layoutType: 'table-cell' as const, bold: true, fontSize: 10, bbox: { x: 40, y: 400, width: 80, height: 11, page: 2 } },
    { id: 'sec1', en: '1 Introduction', zh: '引言', zhStatus: 'done' as const, layoutType: 'title' as const, fontSize: 13, bbox: { x: 40, y: 740, width: 150, height: 14, page: 2 } },
    { id: 'sec2', en: '2.1 Scaled Dot-Product Attention', zh: '2.1 缩放点积注意力', zhStatus: 'done' as const, layoutType: 'text' as const, fontSize: 11, bbox: { x: 40, y: 600, width: 220, height: 12, page: 3 } },
    { id: 'sec3', en: '2.1.1 Masking Details', zh: '', zhStatus: 'pending' as const, layoutType: 'text' as const, fontSize: 10.5, bbox: { x: 40, y: 520, width: 180, height: 11, page: 3 } },
    { id: 'ref', en: '[1] Alex Krizhevsky et al', zh: '[1] Krizhevsky 等', zhStatus: 'done' as const, layoutType: 'text' as const, fontSize: 9, bbox: { x: 40, y: 200, width: 200, height: 10, page: 4 } }
  ],
  profile: {
    title: 'ResNet',
    domain: '人工智能',
    summary: '提出残差学习框架缓解深层网络退化问题。',
    audience: '研究者',
    style: '论文',
    keyTerms: [],
    outline: [
      { gist: '通过残差学习与深度学习结构解决图像识别问题' },
      { gist: '讨论缩放点积注意力与掩码设计细节' },
      { gist: '完全不存在于正文中的孤立概括条目' }
    ]
  }
} as any

const cleanOutline = extractDocOutline(noisyPdfDoc)
assert.equal(cleanOutline.length, 4)
assert.equal(cleanOutline[0].title, '用于图像识别的深度残差学习')
assert.equal(cleanOutline[0].subtitle, 'Deep Residual Learning for Image Recognition')
assert.equal(cleanOutline[0].paraIdx, 0)
assert.equal(cleanOutline[0].level, 1)
assert.equal(cleanOutline[1].title, '1 引言')
assert.equal(cleanOutline[1].subtitle, '1 Introduction')
assert.equal(cleanOutline[1].level, 1)
assert.equal(cleanOutline[2].title, '2.1 缩放点积注意力')
assert.equal(cleanOutline[2].level, 2)
assert.equal(cleanOutline[3].title, '2.1.1 Masking Details')
assert.equal(cleanOutline[3].subtitle, undefined)
assert.equal(cleanOutline[3].level, 3)

// Markdown ATX 标题剥离 # 号并识别层级
const mdOutline = extractDocOutline({
  pairs: [
    { id: 'm0', en: '# System Design', zh: '# 系统设计', zhStatus: 'done' as const },
    { id: 'm1', en: 'Regular paragraph without ending period', zh: '普通段落文本', zhStatus: 'done' as const },
    { id: 'm2', en: '## Storage Engine', zh: '## 存储引擎', zhStatus: 'done' as const },
    { id: 'm3', en: '### Cache Layer', zh: '', zhStatus: 'pending' as const }
  ],
  profile: null
})
assert.deepEqual(
  mdOutline.map((item) => ({ title: item.title, subtitle: item.subtitle, level: item.level, paraIdx: item.paraIdx })),
  [
    { title: '系统设计', subtitle: 'System Design', level: 1, paraIdx: 0 },
    { title: '存储引擎', subtitle: 'Storage Engine', level: 2, paraIdx: 2 },
    { title: 'Cache Layer', subtitle: undefined, level: 3, paraIdx: 3 }
  ]
)

// PDF 内置书签树解析与同页中英匹配
const mockPdf = {
  numPages: 4,
  async getOutline() {
    return [
      {
        title: '1 Introduction',
        dest: 'dest-intro',
        items: [{ title: '2.1 Scaled Dot-Product Attention', dest: [{ num: 10, gen: 0 }] }]
      },
      { title: 'Invalid Link', dest: null, items: [] },
      { title: 'Appendix', dest: [3] }
    ]
  },
  async getDestination(id: string) {
    return id === 'dest-intro' ? [{ num: 5, gen: 0 }] : null
  },
  async getPageIndex(ref: unknown) {
    const num = (ref as { num?: number }).num
    if (num === 5) return 1
    if (num === 10) return 2
    throw new Error('unknown ref')
  }
}
const nativeNodes = await resolvePdfNativeOutline(mockPdf)
assert.deepEqual(nativeNodes, [
  { title: '1 Introduction', page: 2, level: 1 },
  { title: '2.1 Scaled Dot-Product Attention', page: 3, level: 2 },
  { title: 'Appendix', page: 4, level: 1 }
])
const nativeOutline = extractDocOutline(noisyPdfDoc, nativeNodes)
assert.equal(nativeOutline[0].source, 'pdf')
assert.equal(nativeOutline[0].title, '1 引言')
assert.equal(nativeOutline[0].subtitle, '1 Introduction')
assert.equal(nativeOutline[0].page, 2)
assert.equal(nativeOutline[1].title, '2.1 缩放点积注意力')
assert.equal(nativeOutline[1].level, 2)
assert.equal(nativeOutline[2].title, 'Appendix')
assert.equal(nativeOutline[2].page, 4)

// AI 脉络尽力锚定到正文位置，未匹配条目保持 paraIdx = -1
const profileOutline = extractProfileOutline(noisyPdfDoc)
assert.equal(profileOutline.length, 3)
assert.equal(profileOutline[0].page, 1)
assert.equal(profileOutline[0].approximate, true)
assert.equal(profileOutline[1].page, 3)
assert.equal(profileOutline[2].paraIdx, -1)
assert.equal(profileOutline[2].approximate, undefined)

// 回归校验：LLM 返回字符串数组或异名字段的 profile.outline 不应导致阅读器渲染崩溃白屏
const normalizedProfile = normalizeDocProfile({
  title: '  3D Gaussian Splatting  ',
  domain: '',
  summary: '概述',
  audience: 123,
  style: null,
  keyTerms: [
    { en: 'Splatting', zh: '溅射' },
    { en: '  ', zh: '应丢弃' },
    'invalid'
  ],
  outline: [
    '引言：介绍残差学习背景',
    { gist: '方法：缩放点积注意力' },
    { title: '实验', summary: '消融与对比' },
    { text: '结论与未来工作' },
    null,
    42
  ]
})
assert.equal(normalizedProfile.title, '3D Gaussian Splatting')
assert.equal(normalizedProfile.domain, '未定位')
assert.deepEqual(normalizedProfile.keyTerms, [{ en: 'Splatting', zh: '溅射', note: '' }])
assert.deepEqual(normalizedProfile.outline, [
  { gist: '引言：介绍残差学习背景' },
  { gist: '方法：缩放点积注意力' },
  { gist: '实验：消融与对比' },
  { gist: '结论与未来工作' }
])

// PDF 按页速览与当前位置激活目录项
const pageOverviews = buildPdfPageOverviews(noisyPdfDoc.pairs, 5)
assert.equal(pageOverviews.length, 5)
assert.equal(pageOverviews[0].preview, '用于图像识别的深度残差学习')
assert.equal(pageOverviews[1].preview, '引言')
assert.equal(pageOverviews[4].preview, '图片或插图页')
assert.equal(pageOverviews[4].paraIdx, -1)
assert.equal(findActiveOutlineId(cleanOutline, 0, 2, true), cleanOutline[1].id)
assert.equal(findActiveOutlineId(mdOutline, 2, 0, false), mdOutline[1].id)

const bookmark = addBookmark({ docId: doc.id, title: '开始', paraIdx: 1, pageNumber: 3, excerpt: '缩放点积注意力' })
assert.equal(loadBookmarks(doc.id)[0].id, bookmark.id)
assert.equal(loadBookmarks(doc.id)[0].excerpt, '缩放点积注意力')
assert.equal(findBookmarkAtPosition(loadBookmarks(doc.id), 99, 3, true)?.id, bookmark.id)
assert.equal(findBookmarkAtPosition(loadBookmarks(doc.id), 1, 0, false), undefined)
assert.equal(deleteBookmark(doc.id, bookmark.id), true)
assert.equal(defaultBookmarkTitle(-1, 4), '第 4 页')
assert.equal(defaultBookmarkTitle(1, 0), '第 2 段')
assert.equal(defaultBookmarkTitle(1, 4, '缩放点积注意力'), '第 4 页 · 缩放点积注意力')

const math = renderMarkdownWithMath('公式 $\\frac{a}{b} x^{2} x_i \\alpha$ and $$\\sqrt{x}$$', renderMarkdown)
assert.match(math, /math-frac/)
assert.match(math, /<sup>2<\/sup>/)
assert.match(math, /<sub>i<\/sub>/)
assert.match(math, /α/)
assert.match(math, /math-block/)
for (const plain of [
  '价格 $10 到 $50',
  '价格 $10-$50',
  '$10/$20',
  '($10) and ($50)',
  '价格$10和$50',
  '价格$10和$，继续读 $x$',
  'cost $10) then `$x`',
  'before $x\ny$',
  'before $x\n```tex\n$y$\n```'
]) {
  if (plain.endsWith(' $x$')) {
    assert.match(renderMarkdownWithMath(plain, renderMarkdown), /价格\$10和\$，继续读 <span class="math-formula math-inline"/)
  } else {
    assert.equal(renderMarkdownWithMath(plain, renderMarkdown), renderMarkdown(plain))
  }
}
assert.match(renderMarkdownWithMath('公式 $2 + x$，价格 $10/$20', renderMarkdown), /math-inline.*2 \+ x.*\$10\/\$20/)

const repeated = renderMarkdownWithMath('hello ' + '\\[$`\\] '.repeat(12), renderMarkdown)
assert.ok(repeated.length < 1500)
assert.equal(repeated.match(/math-block/g)?.length, 12)
assert.match(repeated, />\$`<\/span>/)
const literalAmp = renderMarkdownWithMath('\\[$&\\]', renderMarkdown)
assert.match(literalAmp, />\$&amp;<\/span>/)
assert.doesNotMatch(literalAmp, /INSMATHPLACEHOLDER/)
const unknownCommand = renderMarkdownWithMath('$\\toString$', renderMarkdown)
assert.match(unknownCommand, />toString<\/span>/)
assert.doesNotMatch(unknownCommand, /\[native code\]/)
const code = renderMarkdownWithMath('```tex\n$x$\n```', renderMarkdown)
assert.doesNotMatch(code, /math-formula/)
const xss = renderMarkdownWithMath('$<img onerror=alert(1)>$', renderMarkdown)
assert.doesNotMatch(xss, /<img/)
assert.match(xss, /&lt;img/)
console.log('ALL READER ANNOTATION / SEARCH / MATH SMOKE TESTS PASSED')
