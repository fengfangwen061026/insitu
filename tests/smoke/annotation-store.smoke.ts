import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'

const userData = mkdtempSync(join(tmpdir(), 'reader-annotations-store-'))
process.env.READER_TEST_USER_DATA = userData

try {
  const docstore = await import('../../src/main/storage/docstore.ts')
  const annotationStore = await import('../../src/main/storage/annotationStore.ts')
  const { rotateNormalizedPdfRects } = await import('../../src/shared/annotations.ts')
  const { buildDocContext } = await import('../../src/main/services/assistant/retrieval.ts')
  const { exportMarkdown } = await import('../../src/main/services/exporter/markdownExporter.ts')
  const { buildDocx } = await import('../../src/main/services/exporter/docxExporter.ts')
  const { buildPdfHtml } = await import('../../src/main/services/exporter/pdfExporter.ts')

  const doc = {
    id: 'doc_ann_1',
    title: 'Attention Notes Test',
    name: 'attention.pdf',
    sourcePath: '/tmp/attention.pdf',
    folderId: 'root',
    sourceFormat: 'pdf' as const,
    direction: 'en-zh' as const,
    createdAt: 1000,
    updatedAt: 1000,
    pct: 20,
    lastParaIdx: 0,
    lastParaId: 'p0',
    offsetRatio: 0,
    readMask: [0],
    profile: {
      title: 'Attention Notes Test',
      domain: 'AI',
      summary: 'Transformer architecture summary.',
      audience: '研究者',
      style: '学术',
      keyTerms: [{ en: 'Attention', zh: '注意力', note: '核心机制' }],
      outline: [{ gist: '引言' }]
    },
    pairsCount: 1,
    translatedCount: 1,
    translationStatus: 'done' as const,
    pairs: [
      {
        id: 'p0',
        en: 'Scaled Dot-Product Attention computes weights quickly.',
        zh: '缩放点积注意力可以快速计算权重。',
        zhStatus: 'done' as const,
        bbox: { x: 10, y: 100, width: 300, height: 24, page: 1 }
      }
    ]
  }
  docstore.saveDoc(doc)
  assert.equal(docstore.listDocs().find((d) => d.id === doc.id)?.annotationCount, 0)

  // 1) Upsert 高亮 + 自动提取标签 + 同步 DocMeta.annotationCount
  const afterAdd = annotationStore.upsertAnnotation({
    id: 'ann_1',
    docId: doc.id,
    color: 'blue',
    quote: 'Scaled Dot-Product Attention',
    pairedQuote: '缩放点积注意力',
    note: '为什么除以 sqrt(d_k)？ #核心原理',
    paraIdx: 0,
    pageNumber: 1,
    side: 'en',
    anchor: { pdfRects: [{ x: 0.1, y: 0.2, w: 0.4, h: 0.03 }] }
  })
  assert.equal(afterAdd.length, 1)
  assert.deepEqual(afterAdd[0].tags, ['核心原理'])
  assert.equal(docstore.listDocs().find((d) => d.id === doc.id)?.annotationCount, 1)

  // 2) 新增全文自由笔记（AI 沉淀）
  const afterDocNote = annotationStore.upsertAnnotation({
    id: 'ann_doc',
    docId: doc.id,
    kind: 'doc-note',
    source: 'assistant',
    color: 'green',
    quote: '',
    note: '整篇总结：自注意力替代循环结构。',
    paraIdx: -1,
    side: 'zh'
  })
  assert.equal(afterDocNote.length, 2)
  assert.equal(afterDocNote[0].kind, 'doc-note')
  assert.equal(docstore.listDocs().find((d) => d.id === doc.id)?.annotationCount, 2)

  // 3) Update 标记疑问已解决（保留原有标签）与编辑正文删除 #标签
  const afterUpdate = annotationStore.updateAnnotation(doc.id, 'ann_1', { resolved: true })
  assert.equal(afterUpdate.find((a) => a.id === 'ann_1')?.resolved, true)
  assert.deepEqual(afterUpdate.find((a) => a.id === 'ann_1')?.tags, ['核心原理'])
  const afterTagDelete = annotationStore.updateAnnotation(doc.id, 'ann_1', { note: '为什么除以 sqrt(d_k)？' })
  assert.equal(afterTagDelete.find((a) => a.id === 'ann_1')?.tags, undefined)
  const afterUpsertTagReset = annotationStore.upsertAnnotation({
    id: 'ann_1',
    docId: doc.id,
    color: 'blue',
    quote: 'Scaled Dot-Product Attention',
    pairedQuote: '缩放点积注意力',
    note: '为什么除以 sqrt(d_k)？ #新标签',
    paraIdx: 0,
    pageNumber: 1,
    side: 'en'
  })
  assert.deepEqual(afterUpsertTagReset.find((a) => a.id === 'ann_1')?.tags, ['新标签'])
  const afterUpsertTagClear = annotationStore.upsertAnnotation({
    id: 'ann_1',
    docId: doc.id,
    color: 'blue',
    quote: 'Scaled Dot-Product Attention',
    pairedQuote: '缩放点积注意力',
    note: '为什么除以 sqrt(d_k)？',
    paraIdx: 0,
    pageNumber: 1,
    side: 'en'
  })
  assert.equal(afterUpsertTagClear.find((a) => a.id === 'ann_1')?.tags, undefined)

  // 4) 幂等迁移旧版 localStorage（同 ID 不覆盖，新 ID 合入）
  const afterMigrate = annotationStore.migrateAnnotations(doc.id, [
    { id: 'ann_1', docId: doc.id, color: 'amber', quote: 'OLD', note: 'OLD', paraIdx: 0, side: 'en', createdAt: 1, updatedAt: 1 },
    { id: 'ann_legacy', docId: doc.id, color: 'rose', quote: 'weights quickly', note: '旧笔记', paraIdx: 0, side: 'en', createdAt: 2, updatedAt: 2 }
  ])
  assert.equal(afterMigrate.length, 3)
  assert.equal(afterMigrate.find((a) => a.id === 'ann_1')?.color, 'blue')
  assert.equal(afterMigrate.find((a) => a.id === 'ann_legacy')?.note, '旧笔记')
  assert.equal(annotationStore.listAllAnnotations().length, 3)

  // 5) AI 助手上下文检索自动包含用户笔记
  const ctx = buildDocContext(
    doc,
    { read: [], questions: [], nextStart: '', raw: '' },
    '整理我的精读笔记',
    undefined,
    afterMigrate
  )
  assert.match(ctx.contextBlock, /【用户精读笔记与高亮（共 3 条）】/)
  assert.match(ctx.contextBlock, /整篇总结：自注意力替代循环结构/)
  assert.match(ctx.sourceSummary, /3 条精读笔记/)

  // 6) 文档导出（MD / DOCX / PDF HTML）附带精读笔记
  const mdOut = exportMarkdown(doc, 'md-bilingual', { includeAnnotations: true }, afterMigrate)
  assert.match(mdOut, /## 精读笔记与高亮/)
  assert.match(mdOut, /为什么除以 sqrt\(d_k\)/)

  const docxBuf = await buildDocx(doc, { includeAnnotations: true }, afterMigrate)
  const zip = await JSZip.loadAsync(docxBuf)
  const docXml = await zip.file('word/document.xml')!.async('string')
  assert.match(docXml, /精读笔记与高亮/)
  assert.match(docXml, /整篇总结：自注意力替代循环结构/)

  const pdfHtml = buildPdfHtml(doc, 'pdf-bilingual', { includeAnnotations: true }, afterMigrate).html
  assert.match(pdfHtml, /精读笔记与高亮/)
  assert.match(pdfHtml, /缩放点积注意力/)

  // 7) 删除单条笔记与清理文档笔记
  const afterDel = annotationStore.deleteAnnotation(doc.id, 'ann_legacy')
  assert.equal(afterDel.length, 2)
  assert.equal(docstore.listDocs().find((d) => d.id === doc.id)?.annotationCount, 2)

  // 8) PDF 归一化高亮矩形旋转变换与单页旋转后批注重映射
  const baseRect = [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }]
  const rot90 = rotateNormalizedPdfRects(baseRect, 90)
  assert.deepEqual(rot90, [{ x: 0.7, y: 0.1, w: 0.1, h: 0.3 }])
  const rot180 = rotateNormalizedPdfRects(baseRect, 180)
  assert.deepEqual(rot180, [{ x: 0.6, y: 0.7, w: 0.3, h: 0.1 }])
  const rot270 = rotateNormalizedPdfRects(baseRect, 270)
  assert.deepEqual(rot270, [{ x: 0.2, y: 0.6, w: 0.1, h: 0.3 }])
  assert.deepEqual(rotateNormalizedPdfRects(rot90, 270), baseRect)
  assert.deepEqual(rotateNormalizedPdfRects(rot180, 180), baseRect)

  const multiDocId = 'doc_ann_rotate'
  const oldPairs = [
    { id: 'p0', en: 'Page one intro.', zh: '第一页引言。', zhStatus: 'done' as const, bbox: { page: 1, x: 10, y: 100, width: 200, height: 20 } },
    { id: 'p1_old', en: 'Sideways page two line.', zh: '旧第二页。', zhStatus: 'done' as const, bbox: { page: 2, x: 10, y: 100, width: 200, height: 20 } },
    { id: 'p2_tail', en: 'Page three conclusion.', zh: '第三页结论。', zhStatus: 'done' as const, bbox: { page: 3, x: 10, y: 100, width: 200, height: 20 } }
  ]
  const newPairs = [
    oldPairs[0],
    { id: 'p3', en: 'Rotated page two heading.', zh: '旋转后标题。', zhStatus: 'done' as const, bbox: { page: 2, x: 10, y: 400, width: 200, height: 20 } },
    { id: 'p4', en: 'Matched rotated quote target.', zh: '匹配目标段。', zhStatus: 'done' as const, bbox: { page: 2, x: 10, y: 300, width: 200, height: 20 } },
    oldPairs[2]
  ]
  docstore.saveDoc({ ...doc, id: multiDocId, pairsCount: newPairs.length, translatedCount: newPairs.length, pairs: newPairs })
  annotationStore.upsertAnnotation({
    id: 'rot_doc_note',
    docId: multiDocId,
    kind: 'doc-note',
    color: 'green',
    quote: '',
    note: '全文笔记',
    paraIdx: -1,
    side: 'zh'
  })
  annotationStore.upsertAnnotation({
    id: 'rot_p2',
    docId: multiDocId,
    color: 'amber',
    quote: 'Matched rotated quote',
    note: '第2页高亮',
    paraIdx: 1,
    pageNumber: 2,
    side: 'en',
    anchor: { pdfRects: baseRect }
  })
  annotationStore.upsertAnnotation({
    id: 'rot_p3',
    docId: multiDocId,
    color: 'blue',
    quote: 'Page three conclusion',
    note: '第3页高亮',
    paraIdx: 2,
    pageNumber: 3,
    side: 'en',
    anchor: { pdfRects: [{ x: 0.2, y: 0.3, w: 0.25, h: 0.05 }] }
  })
  const remapped = annotationStore.remapAnnotationsForPdfPageRotation({
    docId: multiDocId,
    page: 2,
    deltaRotation: 90,
    oldPairs,
    newPairs,
    pageInsertIndex: 1,
    pagePairCount: 2
  })
  assert.equal(remapped.find((a) => a.id === 'rot_doc_note')?.paraIdx, -1)
  const p2After = remapped.find((a) => a.id === 'rot_p2')
  assert.equal(p2After?.paraIdx, 2)
  assert.deepEqual(p2After?.anchor?.pdfRects, rot90)
  const p3After = remapped.find((a) => a.id === 'rot_p3')
  assert.equal(p3After?.paraIdx, 3)
  assert.deepEqual(p3After?.anchor?.pdfRects, [{ x: 0.2, y: 0.3, w: 0.25, h: 0.05 }])
  annotationStore.deleteDocAnnotations(multiDocId)

  // 9) 损坏文件安全备份而不崩溃
  const annDir = join(userData, 'data', 'annotations')
  writeFileSync(join(annDir, `${doc.id}.json`), '{broken-json', 'utf-8')
  assert.deepEqual(annotationStore.listAnnotations(doc.id), [])
  assert.ok(readdirSync(annDir).some((name) => name.startsWith(`${doc.id}.json.corrupt.`)))

  annotationStore.deleteDocAnnotations(doc.id)
  assert.equal(existsSync(join(annDir, `${doc.id}.json`)), false)
  console.log('ALL ANNOTATION STORE / AI RETRIEVAL / EXPORT SMOKE TESTS PASSED')
} finally {
  rmSync(userData, { recursive: true, force: true })
}
