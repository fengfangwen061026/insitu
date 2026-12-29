// 冒烟测试：付费导出能力校验、Markdown / DOCX / PDF 生成与本地历史记录
import JSZip from 'jszip'
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DocData } from '../../src/shared/types.ts'
import {
  computeDocumentHash,
  exportDocument,
  resetExportCapabilityState,
  signExportCapability
} from '../../src/main/services/exporter/index.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

const assertCode = async (task: Promise<unknown>, code: string, msg: string): Promise<void> => {
  try {
    await task
    assert(false, msg)
  } catch (error) {
    assert((error as { code?: string }).code === code, `${msg} (${(error as { code?: string }).code ?? 'unknown'})`)
  }
}

const root = mkdtempSync(join(tmpdir(), 'bilingual-reader-export-smoke-'))
process.env.READER_TEST_USER_DATA = join(root, 'userData')
const secret = 'smoke-only-export-secret'
const doc: DocData = {
  id: 'export-doc',
  title: 'A <Bilingual> Paper',
  name: 'A <Bilingual> Paper.pdf',
  sourcePath: '/tmp/source.pdf',
  folderId: 'root',
  sourceFormat: 'pdf',
  direction: 'en-zh',
  createdAt: 1,
  updatedAt: 7,
  pct: 0,
  lastParaIdx: 0,
  lastParaId: 'p1',
  offsetRatio: 0,
  readMask: [],
  profile: {
    title: 'A <Bilingual> Paper',
    domain: 'biology',
    summary: 'A summary & detail',
    audience: 'researchers',
    style: 'academic',
    keyTerms: [{ en: 'cell | wall', zh: '细胞壁', note: '核心术语' }],
    outline: [{ gist: 'Introduction' }]
  },
  pairsCount: 2,
  translatedCount: 2,
  translationStatus: 'done',
  pdfPages: [{ page: 1, width: 595, height: 842 }],
  pairs: [
    { id: 'p1', en: 'Cell <wall>', zh: '细胞壁', zhStatus: 'done', bbox: { x: 30, y: 700, width: 160, height: 20, page: 1 } },
    { id: 'p2', en: 'Second paragraph', zh: '第二段', zhStatus: 'done', bbox: { x: 30, y: 650, width: 180, height: 20, page: 1 } }
  ]
}

resetExportCapabilityState()
await assertCode(
  exportDocument({ doc, docId: doc.id, format: 'md-bilingual', capabilityToken: '', outputPath: join(root, 'no-file.md') }),
  'EXPORT_REQUIRES_PAID',
  'rejects export without paid capability'
)
assert(!existsSync(join(root, 'no-file.md')), 'does not write a file when authorization is missing')

const hash = computeDocumentHash(doc)
const token = (format: 'md-bilingual' | 'docx-bilingual' | 'pdf-bilingual' | 'pdf-inplace', exp = Math.floor(Date.now() / 1000) + 300, jti = `jti-${format}`): string =>
  signExportCapability({ jti, sub: 'paid-user', deviceId: 'device-1', docHash: hash, revision: doc.updatedAt, format, exp }, { secret })
const withSecret = { capability: { secret } }

await assertCode(
  exportDocument({ doc, docId: doc.id, format: 'md-bilingual', capabilityToken: token('md-bilingual', Math.floor(Date.now() / 1000) - 1), outputPath: join(root, 'expired.md') }, withSecret),
  'EXPORT_CAPABILITY_EXPIRED',
  'rejects expired capability'
)
const signedTamper = token('md-bilingual', undefined, 'jti-tamper').split('.')
signedTamper[2] = `${signedTamper[2][0] === 'A' ? 'B' : 'A'}${signedTamper[2].slice(1)}`
const tampered = signedTamper.join('.')
await assertCode(
  exportDocument({ doc, docId: doc.id, format: 'md-bilingual', capabilityToken: tampered, outputPath: join(root, 'tampered.md') }, withSecret),
  'EXPORT_CAPABILITY_INVALID',
  'rejects tampered capability'
)
const otherDoc = { ...doc, title: 'Other document' }
await assertCode(
  exportDocument({ doc: otherDoc, docId: doc.id, format: 'md-bilingual', capabilityToken: token('md-bilingual', undefined, 'jti-doc'), outputPath: join(root, 'mismatch.md') }, withSecret),
  'EXPORT_CAPABILITY_DOC_MISMATCH',
  'rejects document hash mismatch'
)
const replayToken = token('md-bilingual', undefined, 'jti-replay')
await exportDocument({ doc, docId: doc.id, format: 'md-bilingual', capabilityToken: replayToken, outputPath: join(root, 'first.md') }, withSecret)
await assertCode(
  exportDocument({ doc, docId: doc.id, format: 'md-bilingual', capabilityToken: replayToken, outputPath: join(root, 'second.md') }, withSecret),
  'EXPORT_CAPABILITY_REPLAYED',
  'rejects replayed jti'
)

const markdownPath = join(root, 'bilingual.md')
const markdown = await exportDocument({ doc, docId: doc.id, format: 'md-bilingual', capabilityToken: token('md-bilingual', undefined, 'jti-markdown'), outputPath: markdownPath, options: { includeProfile: true, includeWatermark: true, watermarkText: 'acct-1' } }, withSecret)
assert(markdown.ok && readFileSync(markdownPath, 'utf8').includes('细胞壁') && readFileSync(markdownPath, 'utf8').includes('acct-1'), 'exports Markdown with profile and watermark')

const docxPath = join(root, 'bilingual.docx')
const docx = await exportDocument({ doc, docId: doc.id, format: 'docx-bilingual', capabilityToken: token('docx-bilingual', undefined, 'jti-docx'), outputPath: docxPath, options: { includeProfile: true, includeWatermark: true, watermarkText: 'acct-1' } }, withSecret)
const zip = await JSZip.loadAsync(readFileSync(docxPath))
const xml = await zip.file('word/document.xml')!.async('string')
assert(docx.ok && zip.file('[Content_Types].xml') && zip.file('_rels/.rels') && zip.file('word/document.xml') && zip.file('word/styles.xml'), 'exports standard DOCX package parts')
assert(xml.includes('Cell &lt;wall&gt;') && xml.includes('细胞壁') && zip.file('word/header1.xml') !== null, 'DOCX escapes XML and includes terms/content watermark')

let capturedHtml = ''
const renderMock = async (html: string, outputPath: string): Promise<boolean> => {
  capturedHtml = html
  writeFileSync(outputPath, Buffer.from('%PDF-1.7 mock pdf output'))
  return true
}
const pdfPath = join(root, 'bilingual.pdf')
const pdf = await exportDocument({ doc, docId: doc.id, format: 'pdf-inplace', capabilityToken: token('pdf-inplace', undefined, 'jti-pdf'), outputPath: pdfPath, options: { includeProfile: true, includeWatermark: true, watermarkText: 'acct-1' } }, { capability: { secret }, renderer: { renderHtmlToPdf: renderMock } })
assert(
  pdf.ok &&
    capturedHtml.includes("default-src 'none'; img-src data:; style-src 'unsafe-inline';") &&
    capturedHtml.includes('@page inplace-p0 { size: 595pt 842pt; margin: 0; }') &&
    capturedHtml.includes('style="page:inplace-p0;width:595pt;height:842pt"') &&
    capturedHtml.includes('细胞壁') &&
    capturedHtml.includes('acct-1'),
  'PDF mock renderer receives strict CSP HTML with matching named @page size/margin, rotated page dimensions, terms, and watermark'
)

const landscapeDoc: DocData = {
  ...doc,
  pdfPages: [
    { page: 1, width: 595, height: 842, rotation: 0 },
    { page: 2, width: 792, height: 612, rotation: 90 }
  ],
  pairs: [
    ...doc.pairs,
    { id: 'p3', en: 'Rotated slide', zh: '横屏旋转页', zhStatus: 'done', bbox: { x: 40, y: 500, width: 200, height: 24, page: 2 } }
  ]
}
const landscapeHash = computeDocumentHash(landscapeDoc)
const landscapeToken = signExportCapability(
  { jti: 'jti-pdf-landscape', sub: 'paid-user', deviceId: 'device-1', docHash: landscapeHash, revision: landscapeDoc.updatedAt, format: 'pdf-inplace', exp: Math.floor(Date.now() / 1000) + 300 },
  { secret }
)
const landscapePdf = await exportDocument(
  { doc: landscapeDoc, docId: landscapeDoc.id, format: 'pdf-inplace', capabilityToken: landscapeToken, outputPath: join(root, 'landscape.pdf') },
  { capability: { secret }, renderer: { renderHtmlToPdf: renderMock } }
)
assert(
  landscapePdf.ok &&
    capturedHtml.includes('@page inplace-p0 { size: 595pt 842pt; margin: 0; }') &&
    capturedHtml.includes('@page inplace-p1 { size: 792pt 612pt; margin: 0; }') &&
    capturedHtml.includes('style="page:inplace-p1;width:792pt;height:612pt"') &&
    capturedHtml.includes('top:88pt'),
  'PDF inplace export generates per-size named @page rules with zero margin for mixed portrait/landscape rotated pages'
)

const injectedPath = join(root, 'injected.pdf')
const injected = await exportDocument({ doc, docId: doc.id, format: 'pdf-bilingual', capabilityToken: token('pdf-bilingual', undefined, 'jti-pdf-injected'), outputPath: injectedPath }, { capability: { secret }, renderer: { renderHtmlToPdf: renderMock } })
assert(injected.ok && existsSync(injectedPath), 'PDF export writes output through injected renderer')

rmSync(root, { recursive: true, force: true })
console.log('\nALL DOC EXPORT SMOKE TESTS PASSED')
