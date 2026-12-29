// 冒烟测试：多格式自动转换与解析管线（DOCX/DOC/PPTX/PPT/XLSX/XLS/ODT/ODP/ODS/MD/HTML/RTF/CSV/IMG/iWork）
import JSZip from 'jszip'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const testRoot = mkdtempSync(join(tmpdir(), 'bilingual-reader-format-conv-'))
const testUserData = join(testRoot, 'userdata')
process.env.READER_TEST_USER_DATA = testUserData

import {
  detectFormatFromPath,
  formatBadgeText,
  formatBadgeTone,
  formatDisplayLabel,
  hasPdfVisualSupport,
  IMPORT_DIALOG_FILTERS,
  normalizeDocFormat,
  resolveDocPdfPath
} from '../../src/shared/formats.ts'
import { resolveSelectionContext } from '../../src/shared/selectionAsk.ts'
import type { DocData } from '../../src/shared/types.ts'
import {
  extractIworkPreviewPdf,
  parseLegacyDoc,
  parseLegacyPpt,
  parseLegacyXls,
  parseOle2,
  parseRtf,
  sniffBufferKind
} from '../../src/main/parsers/legacy/index.ts'
import { parseDocx, parseOpenDocument, parsePptx, parseXlsx } from '../../src/main/parsers/office/index.ts'
import { parseDocument } from '../../src/main/parsers/text.ts'
import { resolveAlternateContent } from '../../src/main/parsers/office/ooxmlCore.ts'
import {
  buildImagePrintHtml,
  detectImageDimensions,
  parseCsvToHtml,
  parseMarkdownToHtml,
  parsePlainTextToHtml,
  sanitizeHtmlForPdf,
  wrapPrintHtml
} from '../../src/main/parsers/rich/index.ts'
import { convertDocumentForImport } from '../../src/main/services/converter.ts'
import { deleteDoc, getConvertedPdfPath, getDoc, saveDoc } from '../../src/main/storage/docstore.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    rmSync(testRoot, { recursive: true, force: true })
    process.exit(1)
  }
  console.log('PASS:', msg)
}

/* ============ 构造最小合法测试样本（OLE2 / PNG / PDF / OOXML） ============ */

const MINIMAL_PDF = Buffer.from(
  `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj
trailer << /Root 1 0 R >>
%%EOF
`,
  'ascii'
)

/** 构造 1x1 最小合法 PNG（带准确 IHDR 宽高） */
function makeMinimalPng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

/** 构造最小合法 OLE2 / CFBF 容器（用于测试二进制 .doc / .ppt / .xls 解析器） */
function buildMinimalOle2(streams: Array<{ name: string; data: Buffer }>): Buffer {
  const sectorSize = 512
  const ENDOFCHAIN = 0xfffffffe
  const FREESECT = 0xffffffff
  const FATSECT = 0xfffffffd

  // Sector 0 = FAT, Sector 1 = Directory, Sector 2+ = stream data (use cutoff=0 so all streams use regular FAT)
  const streamMeta: Array<{ name: string; start: number; size: number; sectors: Buffer[] }> = []
  let nextSec = 2
  for (const s of streams) {
    const count = Math.max(1, Math.ceil(s.data.length / sectorSize))
    const secs: Buffer[] = []
    for (let i = 0; i < count; i++) {
      const secBuf = Buffer.alloc(sectorSize)
      s.data.subarray(i * sectorSize, (i + 1) * sectorSize).copy(secBuf, 0)
      secs.push(secBuf)
    }
    streamMeta.push({ name: s.name, start: nextSec, size: s.data.length, sectors: secs })
    nextSec += count
  }

  // Header (512 bytes)
  const header = Buffer.alloc(sectorSize, 0)
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0)
  header.writeUInt16LE(0x003e, 0x18) // minor
  header.writeUInt16LE(0x0003, 0x1a) // v3
  header.writeUInt16LE(0xfffe, 0x1c) // byte order
  header.writeUInt16LE(9, 0x1e) // sector shift = 512
  header.writeUInt16LE(6, 0x20) // mini sector shift = 64
  header.writeUInt32LE(1, 0x2c) // num FAT sectors
  header.writeUInt32LE(1, 0x30) // first dir sector = 1
  header.writeUInt32LE(0, 0x38) // miniStreamCutoff = 0 (regular FAT)
  header.writeUInt32LE(ENDOFCHAIN, 0x3c) // firstMiniFatSector
  header.writeUInt32LE(0, 0x40) // numMiniFatSectors
  header.writeUInt32LE(ENDOFCHAIN, 0x44) // firstDifatSector
  header.writeUInt32LE(0, 0x48) // numDifatSectors
  for (let i = 0; i < 109; i++) {
    header.writeUInt32LE(i === 0 ? 0 : FREESECT, 0x4c + i * 4)
  }

  // FAT sector (sector 0)
  const fat = Buffer.alloc(sectorSize)
  for (let i = 0; i < sectorSize / 4; i++) fat.writeUInt32LE(FREESECT, i * 4)
  fat.writeUInt32LE(FATSECT, 0) // sector 0 is FAT
  fat.writeUInt32LE(ENDOFCHAIN, 4) // sector 1 is Directory
  for (const sm of streamMeta) {
    for (let i = 0; i < sm.sectors.length; i++) {
      const secId = sm.start + i
      const next = i + 1 < sm.sectors.length ? secId + 1 : ENDOFCHAIN
      fat.writeUInt32LE(next, secId * 4)
    }
  }

  // Directory sector (sector 1, up to 4 entries of 128 bytes)
  const dir = Buffer.alloc(sectorSize, 0)
  const writeDirEntry = (idx: number, name: string, type: number, start: number, size: number): void => {
    const off = idx * 128
    const nameBuf = Buffer.from(name + '\0', 'utf16le')
    nameBuf.copy(dir, off)
    dir.writeUInt16LE(nameBuf.length, off + 0x40)
    dir[off + 0x42] = type
    dir.writeUInt32LE(start, off + 0x74)
    dir.writeUInt32LE(size, off + 0x78)
  }
  writeDirEntry(0, 'Root Entry', 5, ENDOFCHAIN, 0)
  streamMeta.forEach((sm, idx) => {
    writeDirEntry(idx + 1, sm.name, 2, sm.start, sm.size)
  })

  return Buffer.concat([header, fat, dir, ...streamMeta.flatMap((sm) => sm.sectors)])
}

/** 构造真实带 MS-DOC FIB + Piece Table 的二进制 .doc */
function buildMinimalLegacyDoc(text: string): Buffer {
  const textStart = 0x200
  const textBuf = Buffer.from(text, 'utf16le')
  const wordDoc = Buffer.alloc(textStart + textBuf.length, 0)
  wordDoc.writeUInt16LE(0xa5ec, 0x00) // wIdent
  wordDoc.writeUInt16LE(0x00c1, 0x02) // nFib (Word 97+)
  wordDoc.writeUInt16LE(0x0200, 0x0a) // flags: fWhichTblStm = 1 (1Table)
  wordDoc.writeUInt16LE(14, 0x20) // csw = 14
  wordDoc.writeUInt16LE(22, 0x3e) // cslw = 22
  wordDoc.writeUInt32LE(text.length, 0x4c) // ccpText
  wordDoc.writeUInt16LE(93, 0x98) // cbRgFcLcb

  // 构造 1Table 中的 Clx (Pcdt 0x02 + PlcPcd with 1 piece)
  const plcLen = 4 * 2 + 8 // 2 CPs + 1 PCD = 16
  const tableStream = Buffer.alloc(1 + 4 + plcLen, 0)
  tableStream[0] = 0x02 // Pcdt
  tableStream.writeUInt32LE(plcLen, 1)
  tableStream.writeUInt32LE(0, 5) // cp0
  tableStream.writeUInt32LE(text.length, 9) // cp1
  tableStream.writeUInt32LE(textStart, 13 + 2) // fc (UTF-16LE, bit 30 = 0)

  // fcClx / lcbClx at 0x1A2
  wordDoc.writeUInt32LE(0, 0x1a2)
  wordDoc.writeUInt32LE(tableStream.length, 0x1a6)
  textBuf.copy(wordDoc, textStart)

  return buildMinimalOle2([
    { name: 'WordDocument', data: wordDoc },
    { name: '1Table', data: tableStream }
  ])
}

/** 构造真实带 MS-PPT Record Tree 的二进制 .ppt（含 TextHeaderAtom 标题/正文/备注区分） */
function buildMinimalLegacyPpt(slides: Array<{ title: string; body: string; note?: string }>): Buffer {
  const makeRec = (verInst: number, recType: number, payload: Buffer): Buffer => {
    const hdr = Buffer.alloc(8)
    hdr.writeUInt16LE(verInst, 0)
    hdr.writeUInt16LE(recType, 2)
    hdr.writeUInt32LE(payload.length, 4)
    return Buffer.concat([hdr, payload])
  }
  const makeTextHeader = (textType: number): Buffer => {
    const buf = Buffer.alloc(4)
    buf.writeUInt32LE(textType, 0)
    return makeRec(0x0000, 0x0f9f, buf)
  }

  const children: Buffer[] = []
  for (const s of slides) {
    children.push(makeRec(0x0000, 0x03f3, Buffer.alloc(20))) // SlidePersistAtom
    children.push(makeTextHeader(1)) // BODY
    children.push(makeRec(0x0000, 0x0fa8, Buffer.from(s.body, 'latin1'))) // TextBytesAtom
    children.push(makeTextHeader(0)) // TITLE（故意放在正文之后，验证 TextHeaderAtom 优先识别标题）
    children.push(makeRec(0x0000, 0x0fa0, Buffer.from(s.title, 'utf16le'))) // TextCharsAtom
    if (s.note) {
      children.push(makeTextHeader(2)) // NOTES（应过滤）
      children.push(makeRec(0x0000, 0x0fa0, Buffer.from(s.note, 'utf16le')))
    }
  }
  const slideList = makeRec(0x000f, 0x0ff0, Buffer.concat(children)) // SlideListWithText (instance=0)
  const masterNoise = makeRec(
    0x000f,
    0x03f8,
    makeRec(0x0000, 0x0fa0, Buffer.from('Click to edit Master title style', 'utf16le'))
  )
  const pptStream = Buffer.concat([masterNoise, slideList])
  return buildMinimalOle2([{ name: 'PowerPoint Document', data: pptStream }])
}

/** 构造真实带 BIFF8 BOUNDSHEET + SST + LABELSST + NUMBER + RK 的多列二进制 .xls */
function buildMinimalLegacyXls(): Buffer {
  const makeBiff = (id: number, payload: Buffer): Buffer => {
    const hdr = Buffer.alloc(4)
    hdr.writeUInt16LE(id, 0)
    hdr.writeUInt16LE(payload.length, 2)
    return Buffer.concat([hdr, payload])
  }

  // BOUNDSHEET ("Benchmarks")
  const sheetName = Buffer.from('Benchmarks', 'latin1')
  const bs = Buffer.alloc(8 + sheetName.length)
  bs[6] = sheetName.length
  bs[7] = 0
  sheetName.copy(bs, 8)

  // SST: ["Metric", "Value", "Latency"]
  const strs = ['Metric', 'Value', 'Latency']
  const sstEntries = strs.map((c) => {
    const strBuf = Buffer.from(c, 'latin1')
    const hdr = Buffer.alloc(3)
    hdr.writeUInt16LE(c.length, 0)
    hdr[2] = 0
    return Buffer.concat([hdr, strBuf])
  })
  const sstHdr = Buffer.alloc(8)
  sstHdr.writeUInt32LE(strs.length, 0)
  sstHdr.writeUInt32LE(strs.length, 4)

  // Worksheet BOF (dt = 0x0010)
  const bof = Buffer.alloc(4)
  bof.writeUInt16LE(0x0600, 0)
  bof.writeUInt16LE(0x0010, 2)

  const labelSst = (row: number, col: number, idx: number): Buffer => {
    const p = Buffer.alloc(10)
    p.writeUInt16LE(row, 0)
    p.writeUInt16LE(col, 2)
    p.writeUInt32LE(idx, 6)
    return makeBiff(0x00fd, p)
  }
  const numCell = (row: number, col: number, val: number): Buffer => {
    const p = Buffer.alloc(14)
    p.writeUInt16LE(row, 0)
    p.writeUInt16LE(col, 2)
    p.writeDoubleLE(val, 6)
    return makeBiff(0x0203, p)
  }

  const stream = Buffer.concat([
    makeBiff(0x0085, bs),
    makeBiff(0x00fc, Buffer.concat([sstHdr, ...sstEntries])),
    makeBiff(0x0809, bof),
    labelSst(0, 0, 0),
    labelSst(0, 1, 1),
    labelSst(1, 0, 2),
    numCell(1, 1, 12.5)
  ])
  return buildMinimalOle2([{ name: 'Workbook', data: stream }])
}

async function run(): Promise<void> {
  const samplesDir = join(testRoot, 'samples')
  mkdirSync(samplesDir, { recursive: true })

  // 1. 共享格式注册表
  assert(detectFormatFromPath('/a/report.docx') === 'docx', 'detects .docx')
  assert(detectFormatFromPath('/a/legacy.DOC') === 'doc', 'detects uppercase .DOC')
  assert(detectFormatFromPath('/a/deck.ppt') === 'ppt', 'detects .ppt')
  assert(detectFormatFromPath('/a/slides.pptx') === 'pptx', 'detects .pptx')
  assert(detectFormatFromPath('/a/notes.markdown') === 'md', 'detects .markdown as md')
  assert(detectFormatFromPath('/a/sheet.xlsx') === 'xlsx', 'detects .xlsx')
  assert(detectFormatFromPath('/a/photo.PNG') === 'image', 'detects .PNG as image')
  assert(detectFormatFromPath('/a/photo.tiff') === null, 'does not advertise unsupported TIFF images')
  assert(detectFormatFromPath('/a/page.mhtml') === null, 'does not advertise unsupported MHTML documents')
  assert(normalizeDocFormat(undefined, '/a/deck.pptx') === 'pptx', 'normalizeDocFormat falls back to path ext')
  assert(formatBadgeText('docx') === 'DOCX' && formatBadgeTone('docx') === 'word', 'badge text/tone for docx')
  assert(formatBadgeText('ppt') === 'PPT' && formatBadgeTone('ppt') === 'slide', 'badge text/tone for ppt')
  assert(formatDisplayLabel('pptx').includes('PowerPoint'), 'display label for pptx')
  assert(
    IMPORT_DIALOG_FILTERS[0].extensions.includes('docx') &&
      IMPORT_DIALOG_FILTERS[0].extensions.includes('doc') &&
      IMPORT_DIALOG_FILTERS[0].extensions.includes('ppt') &&
      IMPORT_DIALOG_FILTERS[0].extensions.includes('md'),
    'dialog default filter includes docx, doc, ppt, md'
  )

  // 2. Markdown 解析（含 frontmatter、GFM 表格、公式保护、嵌套列表、脚注、反斜杠转义、本地图片内联与路径穿越拦截）
  const outsideImg = join(testRoot, 'secret-outside.png')
  writeFileSync(outsideImg, makeMinimalPng(200, 200))
  const imgFile = join(samplesDir, 'diagram.png')
  writeFileSync(imgFile, makeMinimalPng(800, 600))
  const mdPath = join(samplesDir, 'guide.md')
  writeFileSync(
    mdPath,
    `---
title: Cellular Respiration Guide
---

# Cellular Respiration

ATP synthesis occurs in **mitochondria** via *oxidative phosphorylation* with equation $x_1 + x_2 = y_0$ and \\*literal\\* stars[^note1].

$$
\\Delta G = \\Delta H - T\\Delta S
$$

1. First stage
   - Sub-item A with \`\`code \` tick\`\`
   - Sub-item B
2. Second stage

| Stage | Location | Yield |
| --- | --- | --- |
| Glycolysis | Cytosol | 2 ATP |
| Krebs Cycle | Matrix | 2 ATP |

![Mitochondria Diagram](./diagram.png)
![Blocked Traversal](../secret-outside.png)

[^note1]: See Lehninger Principles of Biochemistry.

\`\`\`ts
const atp = 32
\`\`\`
`,
    'utf-8'
  )
  const mdParsed = parseMarkdownToHtml(readFileSync(mdPath, 'utf-8'), mdPath)
  assert(mdParsed.title === 'Cellular Respiration Guide', 'Markdown extracts frontmatter title')
  assert(mdParsed.html.includes('<table>') && mdParsed.html.includes('Glycolysis'), 'Markdown renders GFM table')
  assert(mdParsed.html.includes('<span class="md-math-inline">x_1 + x_2 = y_0</span>') && !mdParsed.html.includes('<em>1 + x</em>'), 'Markdown protects inline math subscripts from italic parsing')
  assert(mdParsed.html.includes('<div class="md-math-block">'), 'Markdown renders block math')
  assert(mdParsed.html.includes('<ol>') && mdParsed.html.includes('<ul><li>Sub-item A'), 'Markdown renders nested lists')
  assert(mdParsed.html.includes('<code>code ` tick</code>'), 'Markdown supports multi-backtick inline code')
  assert(mdParsed.html.includes('*literal*') && !mdParsed.html.includes('<em>literal</em>'), 'Markdown respects backslash escapes')
  assert(mdParsed.html.includes('<sup>[1]</sup>') && mdParsed.html.includes('Lehninger Principles'), 'Markdown renders footnotes')
  assert(mdParsed.html.includes('data:image/png;base64,'), 'Markdown inlines local relative image as data URI')
  assert(mdParsed.html.includes('[Image: Blocked Traversal]'), 'Markdown blocks ../ path traversal image reads')
  assert(mdParsed.html.includes('<strong>mitochondria</strong>'), 'Markdown renders bold')
  assert(mdParsed.html.includes('Content-Security-Policy'), 'Markdown print HTML embeds strict CSP')

  // 3. HTML 清洗（防 XSS 与事件属性注入）
  const htmlPath = join(samplesDir, 'article.html')
  writeFileSync(
    htmlPath,
    `<html><head><title>Quantum Tunneling</title><script>alert(1)</script></head>
    <body><h1 onclick="evil()">Quantum Tunneling</h1><p>Particles can cross energy barriers.</p>
    <a href="javascript:alert(2)">bad link</a><img src="./diagram.png"></body></html>`,
    'utf-8'
  )
  const htmlParsed = sanitizeHtmlForPdf(readFileSync(htmlPath, 'utf-8'), htmlPath)
  assert(htmlParsed.title === 'Quantum Tunneling', 'HTML extracts title')
  assert(!htmlParsed.html.includes('<script') && !htmlParsed.html.includes('onclick=') && !htmlParsed.html.includes('javascript:'), 'HTML strips scripts, event handlers, and javascript: URLs')
  assert(htmlParsed.html.includes('data:image/png;base64,'), 'HTML inlines local relative image')
  assert(htmlParsed.paragraphs.some((p) => p.includes('energy barriers')), 'HTML extracts clean paragraphs')
  const sanitizedAfterVoidTag = sanitizeHtmlForPdf('<meta charset="utf-8"><p>Keep this paragraph.</p><iframe>remove this</iframe>', htmlPath)
  assert(sanitizedAfterVoidTag.html.includes('Keep this paragraph.'), 'HTML preserves content after void tags before embedded content')

  // 4. CSV / TSV 解析
  const csvPath = join(samplesDir, 'metrics.csv')
  writeFileSync(csvPath, 'Model,Accuracy,Notes\n"Alpha, v1",94.2%,"Good ""baseline"""\nBeta,96.8%,Improved\n', 'utf-8')
  const csvParsed = parseCsvToHtml(readFileSync(csvPath, 'utf-8'), csvPath)
  assert(csvParsed.html.includes('<th>Model</th>') && csvParsed.html.includes('Alpha, v1'), 'CSV parses quoted fields and renders table')
  assert(csvParsed.paragraphs.length === 3, 'CSV extracts 3 row paragraphs')

  // 5. 图片尺寸探测与 PDF 排版 HTML
  const dims = detectImageDimensions(makeMinimalPng(1600, 900))
  assert(dims?.width === 1600 && dims?.height === 900, 'PNG IHDR dimension detection')
  const imgHtml = buildImagePrintHtml(imgFile)
  assert(imgHtml.pageWidthPt > imgHtml.pageHeightPt, 'landscape image produces landscape PDF page dimensions')
  assert(imgHtml.html.includes('data:image/png;base64,'), 'image HTML embeds base64 data URI')

  // 6. DOCX（OOXML ZIP：theme1、styles basedOn 继承、numbering 有序列表、sectPr 页边距、vMerge rowspan 表格、txbxContent、mc:AlternateContent 去重、脚注、OMML、内嵌图片）
  const docxZip = new JSZip()
  docxZip.file('docProps/core.xml', '<cp:coreProperties xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Transformer Architecture</dc:title></cp:coreProperties>')
  docxZip.file(
    'word/theme/theme1.xml',
    '<a:theme><a:themeElements><a:clrScheme name="Office"><a:accent1><a:srgbClr val="1E40AF"/></a:accent1></a:clrScheme></a:themeElements></a:theme>'
  )
  docxZip.file(
    'word/styles.xml',
    `<w:styles>
      <w:style w:type="paragraph" w:styleId="BaseAccent"><w:rPr><w:color w:themeColor="accent1"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="BaseAccent"/></w:style>
    </w:styles>`
  )
  docxZip.file(
    'word/numbering.xml',
    `<w:numbering>
      <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
      <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
    </w:numbering>`
  )
  docxZip.file(
    'word/footnotes.xml',
    '<w:footnotes><w:footnote w:id="1"><w:p><w:r><w:t>Scaled dot-product attention paper (2017).</w:t></w:r></w:p></w:footnote></w:footnotes>'
  )
  docxZip.file(
    'word/_rels/document.xml.rels',
    '<Relationships><Relationship Id="rIdImg1" Target="media/fig1.png"/></Relationships>'
  )
  docxZip.file('word/media/fig1.png', makeMinimalPng(400, 300))
  docxZip.file(
    'word/document.xml',
    `<w:document><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/><w:jc w:val="center"/></w:pPr><w:r><w:t>Attention Is All You Need</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Self-attention</w:t></w:r><w:r><w:t> relates different positions with </w:t></w:r><m:oMath><m:r><m:t>Q K^T / sqrt(d)</m:t></m:r></m:oMath><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>1</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr><w:r><w:t>Multi-head attention projects queries and keys.</w:t></w:r></w:p>
      <w:p><w:r><mc:AlternateContent><mc:Choice><w:drawing><wp:extent cx="2540000" cy="1905000"/><a:blip r:embed="rIdImg1"/><w:txbxContent><w:p><w:r><w:t>Callout Box Note</w:t></w:r></w:p></w:txbxContent></w:drawing></mc:Choice><mc:Fallback><w:pict><w:txbxContent><w:p><w:r><w:t>Callout Box Note</w:t></w:r></w:p></w:txbxContent></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>
      <w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="6000"/></w:tblGrid>
        <w:tr><w:tc><w:tcPr><w:shd w:fill="EEF2FF"/></w:tcPr><w:p><w:r><w:t>Layer</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Complexity</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>Self-Attention</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>O(n^2 d)</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p><w:r><w:t>O(1) sequential ops</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
      <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
    </w:body></w:document>`
  )
  const docxPath = join(samplesDir, 'transformer.docx')
  writeFileSync(docxPath, await docxZip.generateAsync({ type: 'nodebuffer' }))
  const docxParsed = await parseDocx(docxPath)
  assert(docxParsed.title === 'Transformer Architecture', 'DOCX extracts core title')
  assert(docxParsed.html.includes('text-align:center') && docxParsed.html.includes('#1e40af'), 'DOCX resolves basedOn style inheritance & theme1 accent1 color')
  assert(docxParsed.html.includes('<strong>Self-attention</strong>') && docxParsed.html.includes('<sup>1</sup>'), 'DOCX preserves bold and superscript')
  assert(docxParsed.html.includes('Q K^T / sqrt(d)'), 'DOCX preserves OMML math formula text')
  assert(docxParsed.html.includes('<ol style="list-style-type:decimal">') && docxParsed.html.includes('<li>Multi-head attention'), 'DOCX resolves numbering.xml ordered list')
  assert(docxParsed.html.includes('data:image/png;base64,') && docxParsed.html.includes('width:200.0pt'), 'DOCX embeds image with wp:extent width')
  assert(
    docxParsed.paragraphs.filter((p) => p === 'Callout Box Note').length === 1,
    'DOCX extracts w:txbxContent once and deduplicates mc:AlternateContent'
  )
  assert(docxParsed.html.includes('rowspan="2"') && docxParsed.html.includes('#eef2ff'), 'DOCX computes w:vMerge rowspan and cell shading')
  assert(docxParsed.html.includes('612.0pt 792.0pt') && docxParsed.html.includes('margin: 72.0pt'), 'DOCX applies sectPr Letter page size & margins')
  assert(docxParsed.html.includes('Scaled dot-product attention paper (2017).'), 'DOCX renders referenced footnotes')

  // 7. PPTX（3 层母版→版式→幻灯片继承、theme1 色彩、分组坐标变换、内嵌 SVG 图表与 SmartArt）
  const pptxZip = new JSZip()
  pptxZip.file(
    'ppt/presentation.xml',
    '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>'
  )
  pptxZip.file('ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>')
  pptxZip.file(
    'ppt/theme/theme1.xml',
    '<a:theme><a:themeElements><a:clrScheme name="Lab"><a:dk1><a:srgbClr val="0F172A"/></a:dk1><a:lt1><a:srgbClr val="F8FAFC"/></a:lt1><a:accent1><a:srgbClr val="0284C7"/></a:accent1></a:clrScheme></a:themeElements></a:theme>'
  )
  pptxZip.file(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    '<Relationships><Relationship Id="rIdTh1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>'
  )
  pptxZip.file(
    'ppt/slideMasters/slideMaster1.xml',
    `<p:sldMaster><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></p:bgPr></p:bg><p:spTree/></p:cSld>
      <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1"/>
      <p:txStyles><p:titleStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="3200" b="1"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle></p:txStyles>
    </p:sldMaster>`
  )
  pptxZip.file(
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    '<Relationships><Relationship Id="rIdM1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>'
  )
  pptxZip.file(
    'ppt/slideLayouts/slideLayout1.xml',
    `<p:sldLayout><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="609600" y="342900"/><a:ext cx="10972800" cy="900000"/></a:xfrm></p:spPr></p:sp>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="609600" y="1500000"/><a:ext cx="5000000" cy="2400000"/></a:xfrm></p:spPr></p:sp>
    </p:spTree></p:cSld></p:sldLayout>`
  )
  pptxZip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    `<Relationships>
      <Relationship Id="rIdLay1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
      <Relationship Id="rIdPic1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/slide1.png"/>
      <Relationship Id="rIdDm1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" Target="../diagrams/data1.xml"/>
      <Relationship Id="rIdChart1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
    </Relationships>`
  )
  pptxZip.file('ppt/media/slide1.png', makeMinimalPng(640, 360))
  pptxZip.file(
    'ppt/diagrams/data1.xml',
    '<dgm:dataModel><dgm:ptLst><dgm:pt><dgm:t><a:p><a:r><a:t>Interphase prepares DNA</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>'
  )
  pptxZip.file(
    'ppt/charts/chart1.xml',
    `<c:chartSpace><c:chart>
      <c:title><c:tx><c:rich><a:p><a:r><a:t>Phase Duration (min)</a:t></a:r></a:p></c:rich></c:tx></c:title>
      <c:plotArea><c:barChart><c:ser>
        <c:tx><c:v>Cells</c:v></c:tx>
        <c:cat><c:strRef><c:strCache><c:pt idx="0"><c:v>Prophase</c:v></c:pt><c:pt idx="1"><c:v>Metaphase</c:v></c:pt></c:strCache></c:strRef></c:cat>
        <c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>30</c:v></c:pt><c:pt idx="1"><c:v>15</c:v></c:pt></c:numCache></c:numRef></c:val>
      </c:ser></c:barChart></c:plotArea>
    </c:chart></c:chartSpace>`
  )
  pptxZip.file(
    'ppt/slides/slide1.xml',
    `<p:sld><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Mitosis Overview</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:pPr lvl="0"/><a:r><a:t>Prophase condenses chromosomes.</a:t></a:r></a:p></p:txBody></p:sp>
      <p:grpSp>
        <p:grpSpPr><a:xfrm><a:off x="6000000" y="1500000"/><a:ext cx="5400000" cy="1200000"/><a:chOff x="0" y="0"/><a:chExt cx="5400000" cy="1200000"/></a:xfrm></p:grpSpPr>
        <p:sp><p:spPr><a:xfrm><a:off x="200000" y="100000"/><a:ext cx="5000000" cy="900000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>Grouped Spindle Note</a:t></a:r></a:p></p:txBody></p:sp>
      </p:grpSp>
      <p:graphicFrame><p:xfrm><a:off x="6000000" y="3000000"/><a:ext cx="5400000" cy="3000000"/></p:xfrm><a:graphic><a:graphicData><c:chart r:id="rIdChart1"/></a:graphicData></a:graphic></p:graphicFrame>
      <p:graphicFrame><p:xfrm><a:off x="609600" y="4200000"/><a:ext cx="5000000" cy="1000000"/></p:xfrm><a:graphic><a:graphicData><dgm:relIds r:dm="rIdDm1"/></a:graphicData></a:graphic></p:graphicFrame>
      <p:pic><p:spPr><a:xfrm><a:off x="609600" y="5400000"/><a:ext cx="2000000" cy="1100000"/></a:xfrm></p:spPr><p:blipFill><a:blip r:embed="rIdPic1"/></p:blipFill></p:pic>
    </p:spTree></p:cSld></p:sld>`
  )
  const pptxPath = join(samplesDir, 'mitosis.pptx')
  writeFileSync(pptxPath, await pptxZip.generateAsync({ type: 'nodebuffer' }))
  const pptxParsed = await parsePptx(pptxPath)
  assert(pptxParsed.title === 'Mitosis Overview', 'PPTX extracts slide 1 title')
  assert(Math.abs(pptxParsed.slideWidthIn - 13.333) < 0.05 && Math.abs(pptxParsed.slideHeightIn - 7.5) < 0.05, 'PPTX preserves 16:9 slide dimensions')
  assert(pptxParsed.html.includes('slide-positioned'), 'PPTX inherits layout placeholder coordinates into positioned slide layout')
  assert(pptxParsed.html.includes('#f8fafc') && pptxParsed.html.includes('#0284c7') && pptxParsed.html.includes('32.0pt'), 'PPTX inherits slideMaster background, theme1 accent1 color & txStyles title font size')
  assert(pptxParsed.paragraphs.includes('Grouped Spindle Note'), 'PPTX transforms grouped shape coordinates cleanly')
  assert(pptxParsed.html.includes('<svg') && pptxParsed.html.includes('Phase Duration (min)') && pptxParsed.paragraphs.some((p) => p.includes('Prophase: 30')), 'PPTX renders embedded chart XML as SVG bar chart')
  assert(pptxParsed.html.includes('data:image/png;base64,'), 'PPTX embeds slide media image')
  assert(pptxParsed.paragraphs.includes('Prophase condenses chromosomes.'), 'PPTX extracts slide body text')
  assert(pptxParsed.paragraphs.includes('Interphase prepares DNA'), 'PPTX extracts SmartArt diagram text')

  // 8. XLSX（OOXML ZIP，共享字符串、合并单元格 mergeCells 与日期格式）
  const xlsxZip = new JSZip()
  xlsxZip.file('xl/workbook.xml', '<workbook><sheets><sheet name="Results" r:id="rId1"/></sheets></workbook>')
  xlsxZip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
  xlsxZip.file(
    'xl/styles.xml',
    '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="&quot;USD &quot;#,##0.00"/><numFmt numFmtId="165" formatCode="[h]:mm:ss"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>'
  )
  xlsxZip.file('xl/sharedStrings.xml', '<sst><si><t>Experiment</t></si><si><t>Score</t></si><si><t>Run A</t></si></sst>')
  xlsxZip.file(
    'xl/worksheets/sheet1.xml',
    `<worksheet>
      <sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1"><v>45000</v></c></row>
        <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>98.5</v></c><c r="C2" s="1"><v>45000</v></c><c r="D2" s="2"><v>45000</v></c><c r="E2" s="3"><v>45000</v></c></row>
      </sheetData>
      <mergeCells><mergeCell ref="A1:B1"/></mergeCells>
    </worksheet>`
  )
  const xlsxPath = join(samplesDir, 'results.xlsx')
  writeFileSync(xlsxPath, await xlsxZip.generateAsync({ type: 'nodebuffer' }))
  const xlsxParsed = await parseXlsx(xlsxPath)
  assert(xlsxParsed.html.includes('Results') && xlsxParsed.html.includes('98.5'), 'XLSX parses sharedStrings and cell values')
  assert(xlsxParsed.html.includes('colspan="2"'), 'XLSX applies mergeCells colspan')
  assert(xlsxParsed.html.includes('2023-03-15'), 'XLSX formats Excel date serial numbers')
  assert(xlsxParsed.paragraphs.some((p) => p.includes('Run A | 98.5 | 2023-03-15')), 'XLSX builds clean row paragraphs')
  assert(xlsxParsed.paragraphs.some((p) => p.includes('45000') && !p.includes('2023-03-15')), 'XLSX keeps quoted currency literals and elapsed-hour formats numeric')

  // 9. OpenDocument (ODT / ODP / ODS)
  const odtZip = new JSZip()
  odtZip.file('mimetype', 'application/vnd.oasis.opendocument.text')
  odtZip.file('meta.xml', '<office:meta><dc:title>OpenDoc Essay</dc:title></office:meta>')
  odtZip.file(
    'content.xml',
    '<office:document-content><office:body><office:text><text:h text:outline-level="1">Introduction</text:h><text:p>Open standards matter.</text:p></office:text></office:body></office:document-content>'
  )
  const odtPath = join(samplesDir, 'essay.odt')
  writeFileSync(odtPath, await odtZip.generateAsync({ type: 'nodebuffer' }))
  const odtParsed = await parseOpenDocument(odtPath, 'odt')
  assert(odtParsed.title === 'OpenDoc Essay' && odtParsed.paragraphs.includes('Open standards matter.'), 'ODT parses headings and paragraphs')

  // 10. 传统二进制 OLE2 (.doc Piece Table + 表格 / .ppt Record Tree + TextHeaderAtom / .xls BIFF8 多列表格)
  const legacyDocBuf = buildMinimalLegacyDoc(
    'Neural Plasticity\rSynaptic weights adapt with experience.\rRegion\u0007Role\u0007\u0007Hippocampus\u0007Memory\u0007\u0007'
  )
  const oleCheck = parseOle2(legacyDocBuf)
  assert(oleCheck.listStreams().includes('WordDocument'), 'OLE2 container reads directory streams')
  const legacyDocPath = join(samplesDir, 'plasticity.doc')
  writeFileSync(legacyDocPath, legacyDocBuf)
  const legacyDocParsed = parseLegacyDoc(legacyDocBuf, legacyDocPath)
  assert(legacyDocParsed.title === 'Neural Plasticity', 'Legacy .doc extracts exact Piece Table title')
  assert(legacyDocParsed.paragraphs.includes('Synaptic weights adapt with experience.'), 'Legacy .doc extracts body paragraph')
  assert(legacyDocParsed.html.includes('<table>') && legacyDocParsed.html.includes('<th>Region</th>') && legacyDocParsed.html.includes('<td>Hippocampus</td>'), 'Legacy .doc renders Word tables into HTML tables')

  const legacyPptBuf = buildMinimalLegacyPpt([
    { title: 'DNA Replication', body: 'Helicase unwinds the double helix.', note: 'Speaker only reminder' },
    { title: 'Leading Strand', body: 'DNA polymerase synthesizes continuously.' }
  ])
  const legacyPptPath = join(samplesDir, 'dna.ppt')
  writeFileSync(legacyPptPath, legacyPptBuf)
  const legacyPptParsed = parseLegacyPpt(legacyPptBuf, legacyPptPath)
  assert(legacyPptParsed.title === 'DNA Replication', 'Legacy .ppt honors TextHeaderAtom for slide title even when placed after body')
  assert(legacyPptParsed.paragraphs.includes('DNA polymerase synthesizes continuously.'), 'Legacy .ppt extracts Slide 2 TextBytesAtom')
  assert(!legacyPptParsed.paragraphs.some((p) => p.includes('Master title style')), 'Legacy .ppt skips MainMaster boilerplate')
  assert(!legacyPptParsed.paragraphs.some((p) => p.includes('Speaker only reminder')), 'Legacy .ppt skips speaker notes')

  const legacyXlsBuf = buildMinimalLegacyXls()
  const legacyXlsParsed = parseLegacyXls(legacyXlsBuf, join(samplesDir, 'legacy.xls'))
  assert(
    legacyXlsParsed.html.includes('Benchmarks') &&
      legacyXlsParsed.html.includes('<th>Metric</th>') &&
      legacyXlsParsed.html.includes('<td>12.5</td>'),
    'Legacy .xls reconstructs multi-column BIFF8 sheet table with numbers'
  )
  assert(legacyXlsParsed.paragraphs.includes('Latency | 12.5'), 'Legacy .xls builds clean row paragraphs')

  // 11. RTF 富文本（colortbl、粗斜体、字号、表格、ansicpg 多字节编码与魔数嗅探）
  const rtfRaw = String.raw`{\rtf1\ansi\ansicpg1252{\fonttbl\f0 Arial;}{\colortbl;\red30\green64\blue175;}{\*\generator Test;}\b\cf1 Hello World\b0\cf0\par Second \i paragraph\i0 with \u20013? and \'93quotes\'94.\par\trowd\intbl Col A\cell Col B\cell\row\trowd\intbl Val 1\cell Val 2\cell\row}`
  const fakeDocRtfPath = join(samplesDir, 'actually-rtf.doc')
  writeFileSync(fakeDocRtfPath, rtfRaw, 'utf-8')
  assert((await sniffBufferKind(readFileSync(fakeDocRtfPath))) === 'rtf', 'Magic-byte sniffer identifies RTF disguised as .doc')
  const rtfParsed = parseRtf(rtfRaw, fakeDocRtfPath)
  assert(rtfParsed.paragraphs[0] === 'Hello World', 'RTF skips fonttbl & \\* destination groups')
  assert(rtfParsed.html.includes('#1e40af') && rtfParsed.html.includes('<strong>') && rtfParsed.html.includes('<em>'), 'RTF preserves colortbl colors, bold, and italic')
  assert(rtfParsed.html.includes('<table>') && rtfParsed.html.includes('<th>Col A</th>') && rtfParsed.html.includes('<td>Val 2</td>'), 'RTF parses \\trowd/\\cell/\\row into HTML table')
  assert(rtfParsed.paragraphs[1].includes('中') && rtfParsed.paragraphs[1].includes('“quotes”'), 'RTF decodes \\uN Unicode and hex escapes')
  const styledRtf = String.raw`{\rtf1\b test\b0 \i example\i0\fs26  leading\line\fs26 next}`
  const styledRtfParsed = parseRtf(styledRtf, join(samplesDir, 'styled.rtf'))
  assert(
    styledRtfParsed.html.includes('<strong>test</strong>') &&
      styledRtfParsed.html.includes('<em>example</em>') &&
      styledRtfParsed.html.includes('leading</span><br><span'),
    'RTF buffers styled text without corrupting tags or line breaks'
  )

  const gbkRtf = String.raw`{\rtf1\ansi\ansicpg936 \'d6\'d0\'ce\'c4\par}`
  const gbkRtfParsed = parseRtf(gbkRtf, join(samplesDir, 'gbk.rtf'))
  assert(gbkRtfParsed.paragraphs[0] === '中文', 'RTF decodes multi-byte ansicpg936 (GBK) hex sequences cleanly')

  // 12. iWork QuickLook/Preview.pdf 提取
  const keyZip = new JSZip()
  keyZip.file('QuickLook/Preview.pdf', MINIMAL_PDF)
  const keyPath = join(samplesDir, 'talk.key')
  writeFileSync(keyPath, await keyZip.generateAsync({ type: 'nodebuffer' }))
  const previewPdf = await extractIworkPreviewPdf(keyPath)
  assert(previewPdf !== null && previewPdf.subarray(0, 5).toString('ascii') === '%PDF-', 'Extracts QuickLook/Preview.pdf from .key archive')

  // 13. 全内置自动转换编排器验证（不调用任何宿主机外部程序）
  const fakeRenderPdf = async (html: string, outPath: string): Promise<boolean> => {
    assert(html.includes('<!DOCTYPE html>'), 'renderHtmlToPdf receives full print HTML')
    writeFileSync(outPath, MINIMAL_PDF)
    return true
  }

  // 13a. DOCX 直接走内置 OOXML + Electron PDF 排版引擎
  const docxOutPdf = join(testRoot, 'out-docx.pdf')
  const docxConv = await convertDocumentForImport(docxPath, {
    targetPdfPath: docxOutPdf,
    deps: { renderHtmlToPdf: fakeRenderPdf }
  })
  assert(
    docxConv.sourceFormat === 'docx' && docxConv.engine === 'electron-pdf' && docxConv.pdfPath === docxOutPdf && existsSync(docxOutPdf),
    'DOCX converts via built-in OOXML + Electron PDF engine'
  )

  // 13b. 传统二进制 PPT 直接走内置 OLE2 + Electron PDF 排版引擎
  const pptOutPdf = join(testRoot, 'out-ppt.pdf')
  const pptConv = await convertDocumentForImport(legacyPptPath, {
    targetPdfPath: pptOutPdf,
    deps: { renderHtmlToPdf: fakeRenderPdf }
  })
  assert(
    pptConv.sourceFormat === 'ppt' && pptConv.engine === 'electron-pdf' && pptConv.pdfPath === pptOutPdf && existsSync(pptOutPdf),
    'Legacy PPT converts via built-in OLE2 + Electron PDF engine'
  )

  // 13c. 无图形环境（printToPDF 返回 false）时，Markdown / DOC 自动降级为内置文本解析而不报错
  const mdFallback = await convertDocumentForImport(mdPath, {
    targetPdfPath: join(testRoot, 'out-md.pdf'),
    deps: { renderHtmlToPdf: async () => false }
  })
  assert(
    mdFallback.sourceFormat === 'md' && mdFallback.engine === 'builtin-text' && !mdFallback.pdfPath && (mdFallback.paragraphs?.length ?? 0) > 0,
    'Markdown gracefully degrades to built-in text mode when printToPDF unavailable'
  )

  // 13d. 假 .doc（实为 RTF）自动按内置 RTF 引擎转换并保留 doc 展示格式
  const fakeDocOut = join(testRoot, 'out-fake-doc.pdf')
  const fakeDocConv = await convertDocumentForImport(fakeDocRtfPath, {
    targetPdfPath: fakeDocOut,
    deps: { renderHtmlToPdf: fakeRenderPdf }
  })
  assert(fakeDocConv.sourceFormat === 'doc' && fakeDocConv.engine === 'electron-pdf' && existsSync(fakeDocOut), 'RTF disguised as .doc converts cleanly via built-in engine')

  // 13e. iWork .key 直接读取内嵌 QuickLook/Preview.pdf（不调用 Keynote/LibreOffice）
  const keyOut = join(testRoot, 'out-key.pdf')
  const keyConv = await convertDocumentForImport(keyPath, {
    targetPdfPath: keyOut
  })
  assert(keyConv.sourceFormat === 'key' && keyConv.engine === 'iwork-preview' && existsSync(keyOut), 'Keynote .key uses embedded QuickLook Preview.pdf')

  // 13e2. 后缀误写成 .doc 但魔数为 %PDF- 的文件，识别为 pdf 以确保可读取原文 PDF
  const disguisedPdfPath = join(samplesDir, 'real-pdf-named.doc')
  writeFileSync(disguisedPdfPath, MINIMAL_PDF)
  const disguisedPdfConv = await convertDocumentForImport(disguisedPdfPath, {
    targetPdfPath: join(testRoot, 'out-disguised-pdf.pdf')
  })
  assert(
    disguisedPdfConv.sourceFormat === 'pdf' &&
      disguisedPdfConv.pdfPath === disguisedPdfPath &&
      resolveDocPdfPath({ sourceFormat: disguisedPdfConv.sourceFormat, sourcePath: disguisedPdfPath }) === disguisedPdfPath,
    'PDF disguised with .doc extension resolves cleanly as native pdf'
  )

  // 13f. 不支持的二进制格式与 macOS AppleDouble 元数据占位文件给出明确中文错误
  const binPath = join(samplesDir, 'video.mp4')
  writeFileSync(binPath, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]))
  let rejected = false
  try {
    await convertDocumentForImport(binPath, { targetPdfPath: join(testRoot, 'out-bin.pdf') })
  } catch (err) {
    rejected = err instanceof Error && err.message.includes('暂不支持导入')
  }
  assert(rejected, 'Unsupported binary extension fails with clear Chinese error')

  const appleDoubleBuf = Buffer.alloc(64)
  Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00]).copy(appleDoubleBuf, 0)
  appleDoubleBuf.write('Mac OS X        ', 8, 'ascii')
  assert((await sniffBufferKind(appleDoubleBuf)) === 'appledouble', 'Magic-byte sniffer identifies AppleDouble metadata file')
  const appleDoublePdfPath = join(samplesDir, '_11.12-Non-parametric tests.pdf')
  writeFileSync(appleDoublePdfPath, appleDoubleBuf)
  let appleDoubleRejected = false
  try {
    await convertDocumentForImport(appleDoublePdfPath, { targetPdfPath: join(testRoot, 'out-ad.pdf') })
  } catch (err) {
    appleDoubleRejected = err instanceof Error && err.message.includes('元数据占位文件')
  }
  assert(appleDoubleRejected, 'AppleDouble metadata file disguised as .pdf is rejected with actionable Chinese guidance')

  // 13g. 空白/纯空白 TXT / MD / HTML / CSV 在进入 printToPDF 前即报错拦截；纯图 HTML / MD / 图片 / 原生 PDF 保持放行
  const expectEmptyRejected = async (label: string, fn: () => unknown | Promise<unknown>): Promise<void> => {
    let matched = false
    try {
      await fn()
    } catch (err) {
      matched = err instanceof Error && err.message.includes('文件为空或无法解析出段落')
    }
    assert(matched, label)
  }

  await expectEmptyRejected('parsePlainTextToHtml rejects whitespace-only text', () =>
    parsePlainTextToHtml('   \n\n\t  ', join(samplesDir, 'empty.txt'))
  )
  await expectEmptyRejected('parseMarkdownToHtml rejects frontmatter-only markdown', () =>
    parseMarkdownToHtml('---\ntitle: Empty\n---\n   \n', join(samplesDir, 'empty.md'))
  )
  await expectEmptyRejected('sanitizeHtmlForPdf rejects script/style/comment-only HTML', () =>
    sanitizeHtmlForPdf(
      '<html><head><title>Blank</title><style>p{color:red}</style></head><body><script>alert(1)</script><!-- only comment -->   </body></html>',
      join(samplesDir, 'empty.html')
    )
  )
  await expectEmptyRejected('sanitizeHtmlForPdf rejects HTML whose only image is stripped', () =>
    sanitizeHtmlForPdf('<html><body><img src="https://example.com/blocked.png"></body></html>', join(samplesDir, 'blocked.html'))
  )

  const emptyTxtPath = join(samplesDir, 'empty.txt')
  const emptyMdPath = join(samplesDir, 'empty.md')
  const emptyHtmlPath = join(samplesDir, 'empty.html')
  const emptyCsvPath = join(samplesDir, 'empty.csv')
  writeFileSync(emptyTxtPath, '   \n\n  ', 'utf-8')
  writeFileSync(emptyMdPath, '---\ntitle: Blank\n---\n   ', 'utf-8')
  writeFileSync(emptyHtmlPath, '<html><body>   <div>  </div></body></html>', 'utf-8')
  writeFileSync(emptyCsvPath, '  \n\n ', 'utf-8')

  let emptyRenderCalled = false
  const guardRenderPdf = async (html: string, outPath: string): Promise<boolean> => {
    emptyRenderCalled = true
    return fakeRenderPdf(html, outPath)
  }
  await expectEmptyRejected('converter rejects whitespace-only .txt before printToPDF', () =>
    convertDocumentForImport(emptyTxtPath, {
      targetPdfPath: join(testRoot, 'out-empty-txt.pdf'),
      deps: { renderHtmlToPdf: guardRenderPdf }
    })
  )
  await expectEmptyRejected('converter rejects empty .md before printToPDF', () =>
    convertDocumentForImport(emptyMdPath, {
      targetPdfPath: join(testRoot, 'out-empty-md.pdf'),
      deps: { renderHtmlToPdf: guardRenderPdf }
    })
  )
  await expectEmptyRejected('converter rejects empty .html before printToPDF', () =>
    convertDocumentForImport(emptyHtmlPath, {
      targetPdfPath: join(testRoot, 'out-empty-html.pdf'),
      deps: { renderHtmlToPdf: guardRenderPdf }
    })
  )
  await expectEmptyRejected('converter rejects empty .csv before printToPDF', () =>
    convertDocumentForImport(emptyCsvPath, {
      targetPdfPath: join(testRoot, 'out-empty-csv.pdf'),
      deps: { renderHtmlToPdf: guardRenderPdf }
    })
  )
  assert(!emptyRenderCalled, 'printToPDF is never called for empty/whitespace-only documents')

  const imageOnlyHtmlPath = join(samplesDir, 'image-only.html')
  writeFileSync(imageOnlyHtmlPath, '<html><body><img src="./diagram.png"></body></html>', 'utf-8')
  const imageOnlyHtmlOut = join(testRoot, 'out-image-only-html.pdf')
  const imageOnlyHtmlConv = await convertDocumentForImport(imageOnlyHtmlPath, {
    targetPdfPath: imageOnlyHtmlOut,
    deps: { renderHtmlToPdf: fakeRenderPdf }
  })
  assert(
    imageOnlyHtmlConv.sourceFormat === 'html' && imageOnlyHtmlConv.pdfPath === imageOnlyHtmlOut && existsSync(imageOnlyHtmlOut),
    'converter preserves legitimate image-only HTML documents'
  )

  const svgOnlyHtmlPath = join(samplesDir, 'svg-only.html')
  writeFileSync(svgOnlyHtmlPath, '<html><body><svg width="100" height="60"><rect width="100" height="60"/></svg></body></html>', 'utf-8')
  const svgOnlyHtmlOut = join(testRoot, 'out-svg-only-html.pdf')
  const svgOnlyHtmlConv = await convertDocumentForImport(svgOnlyHtmlPath, {
    targetPdfPath: svgOnlyHtmlOut,
    deps: { renderHtmlToPdf: fakeRenderPdf }
  })
  assert(
    svgOnlyHtmlConv.sourceFormat === 'html' && svgOnlyHtmlConv.pdfPath === svgOnlyHtmlOut && existsSync(svgOnlyHtmlOut),
    'converter preserves legitimate inline SVG-only HTML documents'
  )

  const imageOnlyMdPath = join(samplesDir, 'image-only.md')
  writeFileSync(imageOnlyMdPath, '![](./diagram.png)\n', 'utf-8')
  const imageOnlyMdOut = join(testRoot, 'out-image-only-md.pdf')
  const imageOnlyMdConv = await convertDocumentForImport(imageOnlyMdPath, {
    targetPdfPath: imageOnlyMdOut,
    deps: { renderHtmlToPdf: fakeRenderPdf }
  })
  assert(
    imageOnlyMdConv.sourceFormat === 'md' && imageOnlyMdConv.pdfPath === imageOnlyMdOut && existsSync(imageOnlyMdOut),
    'converter preserves legitimate image-only Markdown documents'
  )

  const imgOut = join(testRoot, 'out-image.pdf')
  const imgConv = await convertDocumentForImport(imgFile, {
    targetPdfPath: imgOut,
    deps: { renderHtmlToPdf: fakeRenderPdf }
  })
  assert(imgConv.sourceFormat === 'image' && imgConv.pdfPath === imgOut && existsSync(imgOut), 'converter preserves direct image files')

  // 13h. resolveAlternateContent 保留含 $' / $` / $$ / $& 的 OOXML 文本而不被 String.replace 特殊模式破坏
  const dollarAltXml =
    '<p:spTree><a:t>BEFORE</a:t><mc:AlternateContent><mc:Choice><a:t>FY$\'26, $`pre, $$100, $&amp;</a:t></mc:Choice><mc:Fallback><a:t>old</a:t></mc:Fallback></mc:AlternateContent><a:t>AFTER</a:t></p:spTree>'
  const resolvedChoiceXml = resolveAlternateContent(dollarAltXml, 'choice')
  assert(
    resolvedChoiceXml === '<p:spTree><a:t>BEFORE</a:t><a:t>FY$\'26, $`pre, $$100, $&amp;</a:t><a:t>AFTER</a:t></p:spTree>',
    'resolveAlternateContent preserves $\', $`, $$, and $& literally without XML duplication'
  )
  const dollarPptxZip = new JSZip()
  dollarPptxZip.file('ppt/presentation.xml', '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>')
  dollarPptxZip.file('ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>')
  dollarPptxZip.file(
    'ppt/slides/slide1.xml',
    `<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><mc:AlternateContent><mc:Choice><a:t>FY$'26 budget $$100</a:t></mc:Choice><mc:Fallback><a:t>fallback</a:t></mc:Fallback></mc:AlternateContent></a:r></a:p></p:txBody></p:sp><p:sp><p:txBody><a:p><a:r><a:t>Trailing Slide Note</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
  )
  const dollarPptxPath = join(samplesDir, 'dollar-alt.pptx')
  writeFileSync(dollarPptxPath, await dollarPptxZip.generateAsync({ type: 'nodebuffer' }))
  const dollarPptxParsed = await parsePptx(dollarPptxPath)
  assert(
    dollarPptxParsed.paragraphs.includes("FY$'26 budget $$100") &&
      dollarPptxParsed.paragraphs.filter((p) => p === 'Trailing Slide Note').length === 1,
    'PPTX parser preserves $\' and $$ inside mc:AlternateContent without duplicating trailing shapes'
  )

  // 14. docstore normalizeDoc + convertedPdfPath + deleteDoc 仅删缓存不删用户源文件 + selectionAsk 整页定位
  const docId = 'doc_conv_test_1'
  const cachedPdf = getConvertedPdfPath(docId)
  writeFileSync(cachedPdf, MINIMAL_PDF)
  const savedDoc: DocData = {
    id: docId,
    title: 'Transformer Architecture',
    name: 'transformer.docx',
    sourcePath: docxPath,
    folderId: 'root',
    sourceFormat: 'docx',
    convertedPdfPath: cachedPdf,
    conversionEngine: 'electron-pdf',
    direction: 'en-zh',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pct: 0,
    lastParaIdx: 0,
    lastParaId: 'p0',
    offsetRatio: 0,
    readMask: [],
    profile: null,
    pairsCount: 1,
    translatedCount: 1,
    translationStatus: 'done',
    layoutVersion: 3,
    pdfPages: [{ page: 1, width: 595, height: 842 }],
    pairs: [
      {
        id: 'p0',
        en: 'Self-attention relates different positions of a single sequence.',
        zh: '自注意力机制关联单个序列中的不同位置。',
        zhStatus: 'done',
        bbox: { x: 48, y: 720, width: 480, height: 18, page: 1 }
      }
    ]
  }
  saveDoc(savedDoc)
  const loaded = getDoc(docId)
  assert(loaded !== null && loaded.sourceFormat === 'docx' && loaded.convertedPdfPath === cachedPdf, 'docstore persists sourceFormat & convertedPdfPath')
  assert(hasPdfVisualSupport(loaded!) && resolveDocPdfPath(loaded!) === cachedPdf, 'converted docx resolves to cached PDF for visual reading')

  const selCtx = resolveSelectionContext(loaded!, {
    selectedText: 'Self-attention',
    sourceSide: 'en'
  })
  assert(selCtx.formatLabel.includes('Word') && selCtx.pageLabel.includes('第 1 页'), 'selectionAsk resolves PDF page context for converted DOCX')

  deleteDoc(docId)
  assert(!existsSync(cachedPdf), 'deleteDoc cleans up managed converted PDF cache')
  assert(existsSync(docxPath), 'deleteDoc never deletes user original source file')

  // 15. 纯文本 / Markdown 分段解析（标题提取、短段合并、超长段切分）
  const plainSample = `# Photosynthesis Review

Photosynthesis is the process by which green plants transform light energy into chemical energy.

## Light Reactions

The light-dependent reactions capture photon energy and use it to split water molecules, releasing oxygen as a by-product. This happens in the thylakoid membranes.

The energy is stored temporarily in ATP and NADPH.

Short one.

## Calvin Cycle

${'This is a very long paragraph about the Calvin cycle. '.repeat(40)}
`
  const parsedPlain = parseDocument(plainSample, '/test/sample.md')
  assert(parsedPlain.title === 'Photosynthesis Review', 'parseDocument extracts title from first # heading')
  assert(parsedPlain.paragraphs.length >= 5, 'parseDocument splits into at least 5 paragraphs')
  assert(parsedPlain.paragraphs.some((p) => p.startsWith('## Light Reactions')), 'parseDocument preserves subheadings')
  assert(parsedPlain.paragraphs.every((p) => p.length <= 950), 'parseDocument caps long paragraph length <= 950 chars')
  assert(parsedPlain.paragraphs.some((p) => p.includes('Short one.')), 'parseDocument merges short paragraph into neighbor')

  // 16. 打印转 PDF 模板字体栈覆盖 Windows 中文默认回落（Microsoft YaHei UI / Microsoft YaHei）
  for (const mode of ['document', 'slides', 'spreadsheet'] as const) {
    const html = wrapPrintHtml('<p>中文排版测试</p>', { mode })
    assert(
      html.includes("'Microsoft YaHei UI'") && html.includes("'Microsoft YaHei'"),
      `wrapPrintHtml(${mode}) includes Windows Microsoft YaHei CJK fallback`
    )
  }

  rmSync(testRoot, { recursive: true, force: true })
  console.log('\nALL FORMAT CONVERSION SMOKE TESTS PASSED')
}

run().catch((err) => {
  console.error(err)
  rmSync(testRoot, { recursive: true, force: true })
  process.exit(1)
})
