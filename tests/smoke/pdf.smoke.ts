// 冒烟测试：PDF 文本层提取、跳过 OCR 回归、原生 /Rotate 坐标统一与逐页保守自动转正（不启动 Electron）
import { dropNoise, extractPdfText, isAlreadyChineseOcr } from '../../src/main/parsers/pdf.ts'
import {
  countEffectiveLetters,
  detectPageOrientation,
  quantizeReadingAngle,
  type OrientationSample
} from '../../src/main/parsers/pdfOrientation.ts'
import type { OcrExtractOptions } from '../../src/main/parsers/ocr.ts'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

interface MockPageSpec {
  mediaBox?: [number, number, number, number]
  rotate?: number
  stream: string
  withImage?: boolean
}

function buildMultiPagePdfBuffer(pageSpecs: MockPageSpec[]): Buffer {
  // Obj 1: Catalog, Obj 2: Pages, Obj 3: Helvetica font, Obj 4: 1x1 Image XObject
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '', // filled after Kids are known
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\n\xff\nendstream'
  ]
  const kidRefs: string[] = []
  for (const spec of pageSpecs) {
    const [x1, y1, x2, y2] = spec.mediaBox ?? [0, 0, 612, 792]
    const rotateEntry = spec.rotate !== undefined ? ` /Rotate ${spec.rotate}` : ''
    const xObjEntry = spec.withImage ? ' /XObject << /Im1 4 0 R >>' : ''
    const pageObjNum = objects.length + 1
    const streamObjNum = objects.length + 2
    kidRefs.push(`${pageObjNum} 0 R`)
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [${x1} ${y1} ${x2} ${y2}]${rotateEntry} /Resources << /Font << /F1 3 0 R >>${xObjEntry} >> /Contents ${streamObjNum} 0 R >>`
    )
    objects.push(`<< /Length ${Buffer.byteLength(spec.stream)} >>\nstream\n${spec.stream}\nendstream`)
  }
  objects[1] = `<< /Type /Pages /Kids [${kidRefs.join(' ')}] /Count ${pageSpecs.length} >>`
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(pdf))
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = Buffer.byteLength(pdf)
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i < offsets.length; i++) pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(pdf, 'binary')
}

function buildPdfBuffer(opts: MockPageSpec): Buffer {
  return buildMultiPagePdfBuffer([opts])
}

function makePdf(): Buffer {
  const lines = [
    { text: 'Photosynthesis Review', y: 720 },
    { text: 'Photosynthesis is the process by which green plants transform light energy', y: 690 },
    { text: 'algae, and certain bacteria transform light energy', y: 672 },
    { text: 'into chemical energy stored in glucose.', y: 654 },
    { text: 'The reaction takes place inside organelles called chloroplasts', y: 600 },
    { text: 'cells of leaves.', y: 582 }
  ]
  const esc = (s: string): string => s.replace(/([\\()])/g, '\\$1')
  const stream = lines.map((line) => `BT /F1 12 Tf 72 ${line.y} Td (${esc(line.text)}) Tj ET`).join('\n')
  return buildPdfBuffer({ stream })
}

const assert = (cond: boolean, msg: string) => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

const testDir = join(tmpdir(), 'reader-test')
const samplePdfPath = join(testDir, 'sample.pdf')
mkdirSync(testDir, { recursive: true })
writeFileSync(samplePdfPath, makePdf())
const { title, paragraphs, pages } = await extractPdfText(samplePdfPath)

console.log('title:', JSON.stringify(title))
console.log('paragraphs:', paragraphs.length)
paragraphs.forEach((p, i) => console.log(`[${i}] ${p}`))

assert(title === 'Photosynthesis Review', 'title extracted from first short paragraph')
assert(pages?.length === 1 && pages[0].width === 612 && pages[0].height === 792 && pages[0].rotation === 0, 'page dimensions and rotation retained for PDF canvas rendering')
assert(paragraphs.length === 6, 'each PDF text line remains an independent translation unit')
assert(paragraphs[0] === 'Photosynthesis Review', 'title line as its own text unit')
assert(paragraphs[1].includes('Photosynthesis is the process by which green plants'), 'line 1 preserved')
assert(paragraphs[2].includes('algae, and certain bacteria transform light energy'), 'line 2 preserved')
assert(paragraphs[3].includes('into chemical energy stored in glucose.'), 'line 3 preserved')
assert(paragraphs[4].includes('The reaction takes place inside organelles called chloroplasts'), 'line 4 preserved')
assert(paragraphs[5].includes('cells of leaves.'), 'line 5 preserved')
assert(!paragraphs.some((p) => p.includes('  ')), 'no double spaces in joined text')

// 回归：仅含侧边竖排水印 + 位图的扫描 PDF 不得因 textFrags===0 绕过 OCR 落入无 bbox 的 fallback
const verticalWatermarkScanPath = join(testDir, 'vertical-watermark-scan.pdf')
writeFileSync(
  verticalWatermarkScanPath,
  buildPdfBuffer({
    mediaBox: [0, 0, 612, 792],
    withImage: true,
    stream: [
      'q 500 0 0 700 56 46 cm /Im1 Do Q',
      'BT /F1 10 Tf 0 1 -1 0 24 220 Tm (arXiv:2401.12345v1 [cs.CV] 12 Jan 2024) Tj ET'
    ].join('\n')
  })
)
let ocrCalls = 0
let seenOcrOptions: OcrExtractOptions | undefined
const scanRes = await extractPdfText(verticalWatermarkScanPath, {
  ocrMode: 'scanned-only',
  ocrExtractor: async (_pdfPath, opts) => {
    ocrCalls++
    seenOcrOptions = opts
    return [
      { page: 1, text: 'Scanned Lecture Title', x: 72, y: 680, width: 260, height: 22, confidence: 0.96 },
      { page: 1, text: 'Cellular respiration generates ATP in mitochondria.', x: 72, y: 620, width: 420, height: 14, confidence: 0.94 }
    ]
  }
})
assert(ocrCalls === 1, 'vertical-watermark + image PDF invokes OCR instead of skipping via fallback')
assert(
  seenOcrOptions?.pages?.length === 1 &&
    seenOcrOptions.pages[0].width === 612 &&
    seenOcrOptions.pages[0].height === 792 &&
    seenOcrOptions.pages[0].rotation === 0,
  'OCR receives page dimensions and rotation'
)
assert(
  Boolean(scanRes.pairs?.length === 2) &&
    scanRes.pairs!.every((p) => Boolean(p.bbox) && p.origin === 'ocr'),
  'vertical-watermark + image PDF produces OCR pairs with valid bbox'
)
assert(scanRes.pairs![0].en === 'Scanned Lecture Title', 'OCR title preserved in reading order')

// 回归：带原生 /Rotate 90 与 /Rotate 270（含非零 MediaBox 偏移）的 PDF 文本与页尺寸坐标统一
const rot90Path = join(testDir, 'rotate-90.pdf')
writeFileSync(
  rot90Path,
  buildPdfBuffer({
    mediaBox: [10, 20, 610, 820],
    rotate: 90,
    // 原始坐标中向上书写（0 1 -1 0），页面顺时针旋转 90° 后变为正向水平文本
    stream: [
      'BT /F1 18 Tf 0 1 -1 0 110 120 Tm (Rotated Ninety Heading) Tj ET',
      'BT /F1 12 Tf 0 1 -1 0 150 120 Tm (Body text remains horizontal after ninety degree rotation.) Tj ET'
    ].join('\n')
  })
)
const rot90Res = await extractPdfText(rot90Path, { ocrMode: 'off' })
assert(
  rot90Res.pages?.length === 1 &&
    rot90Res.pages[0].width === 800 &&
    rot90Res.pages[0].height === 600 &&
    rot90Res.pages[0].rotation === 90,
  '/Rotate 90 page exposes swapped visible dimensions (800x600) and rotation=90'
)
assert(rot90Res.pairs?.length === 2, `/Rotate 90 upright text is not dropped by horizontal filter (got ${rot90Res.pairs?.length ?? 0})`)
assert(
  Math.abs(rot90Res.pairs![0].bbox!.x - 100) < 1 &&
    Math.abs(rot90Res.pairs![0].bbox!.y - (500 - 18 * 0.25)) < 1,
  `/Rotate 90 maps baseline (110,120) with offset [10,20] to visible (100,500) (got x=${rot90Res.pairs![0].bbox!.x}, y=${rot90Res.pairs![0].bbox!.y})`
)
assert(
  rot90Res.pairs![0].bbox!.y > rot90Res.pairs![1].bbox!.y,
  '/Rotate 90 reading order places heading above body text'
)

const rot270Path = join(testDir, 'rotate-270.pdf')
writeFileSync(
  rot270Path,
  buildPdfBuffer({
    mediaBox: [0, 0, 600, 800],
    rotate: 270,
    // 原始坐标中向下书写（0 -1 1 0），页面顺时针旋转 270°（逆时针 90°）后变为正向水平文本
    stream: [
      'BT /F1 16 Tf 0 -1 1 0 500 700 Tm (Rotated Two Seventy Heading) Tj ET',
      'BT /F1 12 Tf 0 -1 1 0 460 700 Tm (Paragraph text aligns cleanly after counter-clockwise rotation.) Tj ET'
    ].join('\n')
  })
)
const rot270Res = await extractPdfText(rot270Path, { ocrMode: 'off' })
assert(
  rot270Res.pages?.length === 1 &&
    rot270Res.pages[0].width === 800 &&
    rot270Res.pages[0].height === 600 &&
    rot270Res.pages[0].rotation === 270,
  '/Rotate 270 page exposes swapped visible dimensions (800x600) and rotation=270'
)
assert(rot270Res.pairs?.length === 2, `/Rotate 270 upright text extracted cleanly (got ${rot270Res.pairs?.length ?? 0})`)
assert(
  Math.abs(rot270Res.pairs![0].bbox!.x - 100) < 1 &&
    Math.abs(rot270Res.pairs![0].bbox!.y - (500 - 16 * 0.25)) < 1,
  `/Rotate 270 maps baseline (500,700) to visible (100,500) (got x=${rot270Res.pairs![0].bbox!.x}, y=${rot270Res.pairs![0].bbox!.y})`
)

// OCR 纯中文跳过与跨页固定角落微小徽标过滤
assert(isAlreadyChineseOcr('国际创新药学院'), 'pure Chinese OCR badge detected')
assert(!isAlreadyChineseOcr('Bacterial genome'), 'English text not flagged as Chinese')
assert(!isAlreadyChineseOcr('DNA 碱基对'), 'mixed English-Chinese text not skipped')

const slidePages = [1, 2, 3].map((page) => ({ page, width: 720, height: 405 }))
const noisyParas = [
  // 跨 3 页出现在右下角同一槽位的微小徽标（即使 OCR 字形略有抖动）
  { bbox: { x: 610, y: 18, width: 85, height: 5, page: 1 }, text: 'INTERNATIONAL COLLEGE', fontSize: 5, layoutType: 'figure-text' as const },
  { bbox: { x: 611, y: 18, width: 85, height: 5, page: 2 }, text: 'INTERNATIONAL COLLECE', fontSize: 5, layoutType: 'figure-text' as const },
  { bbox: { x: 609, y: 19, width: 85, height: 5, page: 3 }, text: 'INTERNATlONAL COLLEGE', fontSize: 5, layoutType: 'figure-text' as const },
  // 仅出现于单页底部的参考文献引用应保留
  { bbox: { x: 380, y: 24, width: 220, height: 6, page: 2 }, text: 'Ref: Prokaryotic genome structure', fontSize: 6, layoutType: 'figure-text' as const },
  // 正文应保留
  { bbox: { x: 45, y: 250, width: 240, height: 22, page: 2 }, text: 'Bacterial genome', fontSize: 18, layoutType: 'text' as const }
]
const cleaned = dropNoise(noisyParas, slidePages)
assert(cleaned.length === 2, `repeated corner micro-logo dropped while keeping ref and body (${cleaned.length})`)
assert(cleaned.some((p) => p.text.startsWith('Ref:')), 'single-page bottom reference preserved')

/* ============ 阶段 2：pdfOrientation 方向判定矩阵与逐页保守自动转正 ============ */
assert(countEffectiveLetters('Page 12 — ATP & DNA 能量!') === 12, 'counts only ASCII/CJK letters, dropping digits and punctuation')
assert(
  quantizeReadingAngle(2) === 0 &&
    quantizeReadingAngle(88) === 90 &&
    quantizeReadingAngle(-92) === 270 &&
    quantizeReadingAngle(179) === 180 &&
    quantizeReadingAngle(-178) === 180 &&
    quantizeReadingAngle(45) === null,
  'quantizes cardinal angles within ±20° and rejects 45° diagonal watermarks'
)

const sample = (overrides: Partial<OrientationSample> & Pick<OrientationSample, 'text' | 'x' | 'y' | 'width' | 'height' | 'source'>): OrientationSample => ({
  angleDeg: 0,
  ...overrides
})

// 矩阵 1：纯 90° 歪页（文本层多行）→ 自动转正 +90°
const pureSkew90 = detectPageOrientation({
  pageWidth: 600,
  pageHeight: 800,
  hasImage: false,
  samples: [
    sample({ text: 'Molecular Genetics Overview', x: 140, y: 180, width: 16, height: 220, angleDeg: 90, fontSize: 16, source: 'text' }),
    sample({ text: 'Chromosomes carry hereditary information across cells.', x: 200, y: 180, width: 12, height: 340, angleDeg: 90, fontSize: 12, source: 'text' })
  ]
})
assert(pureSkew90.delta === 90, `pure 90° skewed text page auto-rotates +90° (got ${pureSkew90.delta})`)

// 矩阵 2：单行大标题 270° 歪页且无其他方向正文 → 自动转正 270°；单行小字竖排轴标 → 拒绝误转
const soloBigHeading = detectPageOrientation({
  pageWidth: 600,
  pageHeight: 800,
  hasImage: false,
  samples: [
    sample({ text: 'Chapter Three Cellular Metabolism', x: 280, y: 200, width: 26, height: 380, angleDeg: -90, fontSize: 26, source: 'text' })
  ]
})
assert(soloBigHeading.delta === 270, `single large rotated heading auto-rotates 270° (got ${soloBigHeading.delta})`)

const soloSmallAxis = detectPageOrientation({
  pageWidth: 600,
  pageHeight: 800,
  hasImage: false,
  samples: [
    sample({ text: 'Fluorescence Intensity Arbitrary Units', x: 180, y: 200, width: 10, height: 260, angleDeg: 90, fontSize: 10, source: 'text' })
  ]
})
assert(soloSmallAxis.delta === 0, 'single small vertical axis label does not trigger auto-rotation')

// 矩阵 3：图 1 式正放海报 + 90° 侧栏 → 坚决不转
const posterWithSidebar = detectPageOrientation({
  pageWidth: 600,
  pageHeight: 800,
  hasImage: true,
  samples: [
    sample({ text: 'Annual Biology Poster', x: 140, y: 660, width: 320, height: 24, angleDeg: 0, fontSize: 22, source: 'ocr' }),
    sample({ text: 'Vertical Side Panel Description One', x: 500, y: 160, width: 14, height: 280, angleDeg: 90, source: 'ocr' }),
    sample({ text: 'Vertical Side Panel Description Two', x: 525, y: 160, width: 14, height: 280, angleDeg: 90, source: 'ocr' })
  ]
})
assert(posterWithSidebar.delta === 0, 'upright poster with 90° sidebar stays at 0°')

// 矩阵 4：正放论文正文 + 90° 旋转大表（即使大表字数占 >90%，只要正放非页边字数 >=15 仍坚决不转）
const paperWithRotatedTable = detectPageOrientation({
  pageWidth: 600,
  pageHeight: 800,
  hasImage: false,
  samples: [
    sample({ text: 'Table 2 Summary of clinical trial metrics', x: 80, y: 700, width: 320, height: 12, angleDeg: 0, fontSize: 12, source: 'text' }),
    sample({ text: 'Patient Cohort Baseline Measurements and Control Group Statistics', x: 150, y: 140, width: 10, height: 420, angleDeg: 90, fontSize: 10, source: 'text' }),
    sample({ text: 'Treatment Outcome Variance Confidence Interval and Significance Level', x: 180, y: 140, width: 10, height: 420, angleDeg: 90, fontSize: 10, source: 'text' }),
    sample({ text: 'Longitudinal Followup Recovery Rate Across Subpopulations Reported Here', x: 210, y: 140, width: 10, height: 420, angleDeg: 90, fontSize: 10, source: 'text' }),
    sample({ text: 'Additional Experimental Parameters Collected During Multi Center Study', x: 240, y: 140, width: 10, height: 420, angleDeg: 90, fontSize: 10, source: 'text' })
  ]
})
assert(paperWithRotatedTable.delta === 0, 'upright paper with huge 90° rotated table stays at 0°')

// 矩阵 5：正放扫描件 + 竖排 arXiv 水印（页边与偏内稀疏文本均不误转，无论有无 OCR 角度）
const scanWithWatermarkNoOcr = detectPageOrientation({
  pageWidth: 600,
  pageHeight: 800,
  hasImage: true,
  samples: [
    // 故意放偏内一点（x=60, 10%）测试稀疏文本保护闸门
    sample({ text: 'arXiv Preprint Manuscript Identifier', x: 60, y: 200, width: 12, height: 300, angleDeg: 90, fontSize: 12, source: 'text' })
  ]
})
assert(
  scanWithWatermarkNoOcr.delta === 0 && scanWithWatermarkNoOcr.reason === 'sparse-text-image-guard',
  'sparse vertical watermark on image page without OCR angles is blocked by sparse-text guard'
)

const scanWithWatermarkAndUprightOcr = detectPageOrientation({
  pageWidth: 600,
  pageHeight: 800,
  hasImage: true,
  samples: [
    sample({ text: 'arXiv Preprint Manuscript Identifier', x: 60, y: 200, width: 12, height: 300, angleDeg: 90, fontSize: 12, source: 'text' }),
    sample({ text: 'Deep Residual Learning for Image Recognition', x: 100, y: 660, width: 380, height: 18, angleDeg: 0, source: 'ocr' }),
    sample({ text: 'Deeper neural networks are more difficult to train.', x: 100, y: 610, width: 380, height: 12, angleDeg: 0, source: 'ocr' })
  ]
})
assert(scanWithWatermarkAndUprightOcr.delta === 0, 'joint voting keeps upright scan + vertical watermark at 0°')

// WinRT / Tesseract OCR 无 angleDeg 时不触发自动旋转
const ocrWithoutAngles = detectPageOrientation({
  pageWidth: 600,
  pageHeight: 800,
  hasImage: true,
  samples: [
    sample({ text: 'Scanned paragraph without angle info', x: 100, y: 400, width: 300, height: 14, angleDeg: undefined, source: 'ocr' }),
    sample({ text: 'Second scanned paragraph without angle info', x: 100, y: 360, width: 300, height: 14, angleDeg: undefined, source: 'ocr' })
  ]
})
assert(ocrWithoutAngles.delta === 0, 'OCR results without angleDeg degrade safely to no auto-rotation')

// 端到端测试 A：多页 PDF（3 页中仅第 2 页为 90° 歪页），只转第 2 页且正常页 0 额外开销
const multiPageSkewPath = join(testDir, 'multi-page-single-skew.pdf')
writeFileSync(
  multiPageSkewPath,
  buildMultiPagePdfBuffer([
    {
      mediaBox: [0, 0, 600, 800],
      stream: [
        'BT /F1 16 Tf 1 0 0 1 80 700 Tm (Normal Upright Page One) Tj ET',
        'BT /F1 12 Tf 1 0 0 1 80 660 Tm (Regular horizontal body text on page one.) Tj ET'
      ].join('\n')
    },
    {
      mediaBox: [0, 0, 600, 800],
      // 原生 /Rotate 0，但整页正文都是向上书写的 90° 歪页
      stream: [
        'BT /F1 16 Tf 0 1 -1 0 140 160 Tm (Sideways Slide Two Title) Tj ET',
        'BT /F1 12 Tf 0 1 -1 0 180 160 Tm (This entire slide was exported sideways without Rotate.) Tj ET'
      ].join('\n')
    },
    {
      mediaBox: [0, 0, 600, 800],
      stream: [
        'BT /F1 16 Tf 1 0 0 1 80 700 Tm (Normal Upright Page Three) Tj ET',
        'BT /F1 12 Tf 1 0 0 1 80 660 Tm (Regular horizontal body text on page three.) Tj ET'
      ].join('\n')
    }
  ])
)
let multiOcrCalls = 0
const multiRes = await extractPdfText(multiPageSkewPath, {
  ocrMode: 'auto',
  ocrExtractor: async () => {
    multiOcrCalls++
    return []
  }
})
assert(multiOcrCalls === 0, 'text-only rotated page 2 auto-orients before OCR so 0 OCR calls are wasted')
assert(
  multiRes.pages?.length === 3 &&
    multiRes.pages[0].rotation === 0 &&
    multiRes.pages[0].width === 600 &&
    multiRes.pages[1].rotation === 90 &&
    multiRes.pages[1].width === 800 &&
    multiRes.pages[1].height === 600 &&
    multiRes.pages[2].rotation === 0 &&
    multiRes.pages[2].width === 600,
  'only skewed page 2 is auto-rotated to 90° (800x600) while pages 1 and 3 stay 0° (600x800)'
)
assert(
  multiRes.pairs?.some((p) => p.bbox?.page === 2 && p.en === 'Sideways Slide Two Title') &&
    multiRes.pairs?.some((p) => p.bbox?.page === 2 && p.en.includes('exported sideways')),
  'page 2 text is re-extracted cleanly in upright reading orientation'
)

// 端到端测试 B：2 页扫描件中仅第 2 页歪放，Vision OCR 检出第 2 页 90° 后仅重扫第 2 页
const scannedMultiSkewPath = join(testDir, 'scanned-multi-skew.pdf')
writeFileSync(
  scannedMultiSkewPath,
  buildMultiPagePdfBuffer([
    { mediaBox: [0, 0, 600, 800], withImage: true, stream: 'q 500 0 0 700 50 50 cm /Im1 Do Q' },
    { mediaBox: [0, 0, 600, 800], withImage: true, stream: 'q 500 0 0 700 50 50 cm /Im1 Do Q' }
  ])
)
const ocrBatches: Array<Array<{ page: number; rotation?: number; width: number; height: number }>> = []
const scannedMultiRes = await extractPdfText(scannedMultiSkewPath, {
  ocrMode: 'scanned-only',
  ocrExtractor: async (_pdfPath, opts) => {
    const reqPages = (opts?.pages ?? []).map((p) => ({
      page: p.page,
      rotation: p.rotation,
      width: p.width,
      height: p.height
    }))
    ocrBatches.push(reqPages)
    const out = []
    for (const p of reqPages) {
      if (p.page === 1) {
        out.push(
          { page: 1, text: 'Upright Scanned Page One Title', x: 100, y: 650, width: 320, height: 18, confidence: 0.95, angleDeg: 0 },
          { page: 1, text: 'Normal scanned prose on the first page.', x: 100, y: 600, width: 360, height: 12, confidence: 0.94, angleDeg: 0 }
        )
      } else if (p.page === 2 && p.rotation === 0) {
        // 首轮在 0° 下识别出歪放 90° 方向
        out.push(
          { page: 2, text: 'Sideways Scanned Slide Title', x: 140, y: 180, width: 18, height: 280, confidence: 0.85, angleDeg: 90 },
          { page: 2, text: 'Sideways scanned lecture explanation line.', x: 190, y: 180, width: 14, height: 340, confidence: 0.82, angleDeg: 90 }
        )
      } else if (p.page === 2 && p.rotation === 90) {
        // 二轮仅对第 2 页按 90° 正向重扫
        out.push(
          { page: 2, text: 'Upright Re-scanned Slide Two Title', x: 90, y: 500, width: 340, height: 18, confidence: 0.98, angleDeg: 0 },
          { page: 2, text: 'Clean upright text recognized after rotation.', x: 90, y: 450, width: 380, height: 14, confidence: 0.97, angleDeg: 0 }
        )
      }
    }
    return out
  }
})
assert(
  ocrBatches.length === 2 &&
    ocrBatches[0].map((p) => `${p.page}@${p.rotation}`).join(',') === '1@0,2@0' &&
    ocrBatches[1].map((p) => `${p.page}@${p.rotation}`).join(',') === '2@90' &&
    ocrBatches[1][0].width === 800 &&
    ocrBatches[1][0].height === 600,
  're-OCRs ONLY skewed page 2 at rotation=90 (800x600) without re-scanning upright page 1'
)
assert(
  scannedMultiRes.pages?.[0].rotation === 0 &&
    scannedMultiRes.pages?.[1].rotation === 90 &&
    scannedMultiRes.pairs?.some((p) => p.bbox?.page === 2 && p.en === 'Upright Re-scanned Slide Two Title') &&
    !scannedMultiRes.pairs?.some((p) => p.en === 'Sideways Scanned Slide Title'),
  'replaces skewed page 2 pairs and pdfPages[1] with upright OCR results while preserving page 1'
)

console.log('\nALL PDF SMOKE TESTS PASSED')
