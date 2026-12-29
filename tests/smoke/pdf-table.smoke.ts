// 冒烟测试：PDF 表格检测、单元格合并、三线表/无框表切分与单元格受限原位排版
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ParaPair } from '../../src/shared/types.ts'
import { buildLines, dropNoise, extractPdfText } from '../../src/main/parsers/pdf.ts'
import {
  EMPTY_VECTOR_GRAPHICS,
  extractPageTables,
  joinCellLinesText,
  type PdfFrag
} from '../../src/main/parsers/pdfTable.ts'
import { layoutPageOverlays, type PlannedOverlay } from '../../src/renderer/src/core/pdfLayout.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

function buildSinglePagePdf(stream: string, width = 595, height = 842): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>'
  ]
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

const esc = (s: string): string => s.replace(/([\\()])/g, '\\$1')
const pdfText = (text: string, x: number, y: number, size = 10, bold = false): string =>
  `BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x} ${y} Td (${esc(text)}) Tj ET`

const testDir = join(tmpdir(), `bilingual-reader-pdf-table-${Date.now()}`)
mkdirSync(testDir, { recursive: true })

try {
  // 1) 单元测试：单元格内多行文本拼接（连字符保留 + CJK 无多余空格 + 斜杠/词间空格）
  assert(
    joinCellLinesText(['Independent samples t-', 'test']) === 'Independent samples t-test',
    '连字符断行完整还原为 Independent samples t-test'
  )
  assert(
    joinCellLinesText(['one sample /', 'hypothesised value']) === 'one sample / hypothesised value',
    '斜杠断行合并为空格分隔完整短语'
  )
  assert(
    joinCellLinesText(['单样本：一组样本与某个假设', '值比较']) === '单样本：一组样本与某个假设值比较',
    '中文断行合并时不插入多余空格'
  )

  // 2) 端到端真实 PDF：复现截屏中的 4 列 × 4 行有边框统计检验表（含紧邻列间距、垂直居中单行、两行折行）
  // 列边界 x: [40, 175, 310, 440, 555]；行边界 y (PDF 向上): [560, 600, 640, 680, 706]
  const xs = [40, 175, 310, 440, 555]
  const ys = [560, 600, 640, 680, 706]
  const gridOps: string[] = []
  // 模拟 Chromium printToPDF 常见的逐格细填充矩形边框
  for (const y of ys) {
    for (let c = 0; c < xs.length - 1; c++) {
      gridOps.push(`${xs[c]} ${y - 0.3} ${xs[c + 1] - xs[c]} 0.6 re f`)
    }
  }
  for (const x of xs) {
    for (let r = 0; r < ys.length - 1; r++) {
      gridOps.push(`${x - 0.3} ${ys[r]} 0.6 ${ys[r + 1] - ys[r]} re f`)
    }
  }
  // 标题 + 4×4 表格文本（注意：Row 1/2 Col 1 与 Col 2 同基线；Row 3 Col 0 与 Col 1 同基线且右缘紧贴竖线！）
  const table1Stream = [
    pdfText('Common Statistical Tests', 40, 740, 16, true),
    ...gridOps,
    // Header (y: 680..706)
    pdfText('Scenario', 46, 689, 10, true),
    pdfText('Parametric Test', 181, 689, 10, true),
    pdfText('Non-parametric Test', 316, 689, 10, true),
    pdfText('Keywords', 446, 689, 10, true),
    // Row 1 (y: 640..680): Col 0 两行，Col 1 & Col 2 单行垂直居中且同基线，Col 3 两行
    pdfText('One sample compared to', 46, 663, 10),
    pdfText('a hypothesised value', 46, 649, 10),
    pdfText('One-sample t-test', 181, 656, 10),
    pdfText('Wilcoxon signed-rank test', 316, 656, 10),
    pdfText('one sample /', 446, 663, 10),
    pdfText('hypothesised value', 446, 649, 10),
    // Row 2 (y: 600..640)
    pdfText('Paired measurements on', 46, 623, 10),
    pdfText('the same subject', 46, 609, 10),
    pdfText('Paired samples t-test', 181, 616, 10),
    pdfText('Wilcoxon signed-rank test', 316, 616, 10),
    pdfText('paired / before and after /', 446, 623, 10),
    pdfText('repeated measures', 446, 609, 10),
    // Row 3 (y: 560..600): Col 0 与 Col 1 两行同基线且几乎贴边；Col 2 居中；Col 3 两行
    pdfText('Two different independent', 46, 583, 10),
    pdfText('groups of individuals', 46, 569, 10),
    pdfText('Independent samples t-', 181, 583, 10),
    pdfText('test', 181, 569, 10),
    pdfText('Mann-Whitney U test', 316, 576, 10),
    pdfText('independent groups / two', 446, 583, 10),
    pdfText('separate samples', 446, 569, 10)
  ].join('\n')

  const pdf1Path = join(testDir, 'stat-table.pdf')
  writeFileSync(pdf1Path, buildSinglePagePdf(table1Stream))
  const res1 = await extractPdfText(pdf1Path, { ocrMode: 'off' })
  const pairs1 = res1.pairs ?? []
  const cellPairs1 = pairs1.filter((p) => p.layoutType === 'table-cell')

  assert(pairs1[0]?.en === 'Common Statistical Tests', `表前标题保持独立（got "${pairs1[0]?.en}"）`)
  assert(cellPairs1.length === 16, `4×4 表格准确切分为 16 个单元格（got ${cellPairs1.length}）`)
  assert(
    !cellPairs1.some((p) => p.en.includes('One-sample t-test') && p.en.includes('Wilcoxon')),
    '同行第 2 列与第 3 列不再粘连合并'
  )
  assert(
    cellPairs1.some((p) => p.en === 'One-sample t-test'),
    'Row 1 Col 2 保持独立单元格 One-sample t-test'
  )
  assert(
    cellPairs1.some((p) => p.en === 'Independent samples t-test' && p.lineCount === 2),
    'Row 3 Col 2 跨行断词准确合并为 Independent samples t-test (lineCount=2)'
  )
  assert(
    cellPairs1.some((p) => p.en === 'independent groups / two separate samples' && p.lineCount === 2),
    'Row 3 Col 4 两行关键词合并为完整单元格短语'
  )
  assert(
    cellPairs1.every((p) => Boolean(p.cellBox) && p.layoutType === 'table-cell'),
    '所有表格单元格均保留 cellBox 且不被 markFigureText 误归类为 figure-text'
  )
  // 校验按行从左到右阅读顺序：Row 3 依次为 Col 0, 1, 2, 3
  const row3Texts = cellPairs1.slice(12, 16).map((p) => p.en)
  assert(
    row3Texts[0].startsWith('Two different') &&
      row3Texts[1] === 'Independent samples t-test' &&
      row3Texts[2] === 'Mann-Whitney U test' &&
      row3Texts[3] === 'independent groups / two separate samples',
    `表格按行从左到右连续输出（row3=${JSON.stringify(row3Texts)}）`
  )

  // 3) 把上述解析结果灌入译文并检验 layoutPageOverlays：遮罩不压边线、文字不跨列/不跨行、居中单元格保持居中
  const zhMap: Record<string, string> = {
    'Common Statistical Tests': '常见检验方法',
    'Scenario': '研究情境',
    'Parametric Test': '参数检验',
    'Non-parametric Test': '非参数检验',
    'Keywords': '识别关键词',
    'One sample compared to a hypothesised value': '单样本：一组样本与某个假设值比较',
    'One-sample t-test': '单样本 t 检验',
    'Wilcoxon signed-rank test': 'Wilcoxon 符号秩检验',
    'one sample / hypothesised value': '单样本 / 假设值',
    'Paired measurements on the same subject': '配对样本：同一对象两次测量或两种处理',
    'Paired samples t-test': '配对样本 t 检验',
    'paired / before and after / repeated measures': '配对 / 前后对比 / 重复测量',
    'Two different independent groups of individuals': '独立样本：两个不同个体组成的组别',
    'Independent samples t-test': '独立样本 t 检验',
    'Mann-Whitney U test': 'Mann-Whitney U 检验',
    'independent groups / two separate samples': '独立组 / 两个独立样本'
  }
  const translated1: ParaPair[] = pairs1.map((p) => ({
    ...p,
    zh: zhMap[p.en] ?? p.en,
    zhStatus: 'done'
  }))
  const overlays1 = layoutPageOverlays({
    pairs: translated1,
    pageWidth: 595,
    pageHeight: 842,
    scale: 1
  })
  const pairById1 = new Map(translated1.map((p) => [p.id, p]))
  const assertOverlaysWithinCells = (overlays: PlannedOverlay[], pMap: Map<string, ParaPair>, label: string): void => {
    for (const o of overlays) {
      const src = pMap.get(o.id)
      if (!src?.cellBox) continue
      const cx1 = src.cellBox.x
      const cy1 = 842 - (src.cellBox.y + src.cellBox.height)
      const cx2 = cx1 + src.cellBox.width
      const cy2 = cy1 + src.cellBox.height
      assert(
        o.maskBox.x >= cx1 + 0.9 &&
          o.maskBox.x + o.maskBox.w <= cx2 - 0.9 &&
          o.maskBox.y >= cy1 + 0.9 &&
          o.maskBox.y + o.maskBox.h <= cy2 - 0.9,
        `${label} 遮罩严格内缩不压边线 (${o.text})`
      )
      assert(
        o.textBox.x >= cx1 + 1 &&
          o.textBox.x + o.textBox.w <= cx2 - 1 &&
          o.textBox.y >= cy1 + 1 &&
          o.textBox.y + o.textBox.h <= cy2 - 1,
        `${label} 译文严格留在单元格内不跨列越界 (${o.text})`
      )
    }
    // 任意两个译文框零重叠
    for (let i = 0; i < overlays.length; i++) {
      for (let j = i + 1; j < overlays.length; j++) {
        const a = overlays[i].textBox
        const b = overlays[j].textBox
        const ox = a.x < b.x + b.w - 0.5 && a.x + a.w > b.x + 0.5
        const oy = a.y < b.y + b.h - 0.5 && a.y + a.h > b.y + 0.5
        if (ox && oy) {
          assert(false, `${label} 出现译文重叠: ${overlays[i].text} vs ${overlays[j].text}`)
        }
      }
    }
  }
  assertOverlaysWithinCells(overlays1, pairById1, '4×4统计检验表')

  // 验证垂直居中的单行单元格（One-sample t-test）译文仍位于单元格垂直中部
  const oneSamplePair = translated1.find((p) => p.en === 'One-sample t-test')!
  const oneSampleOverlay = overlays1.find((o) => o.id === oneSamplePair.id)!
  const oneSampleCellTop = 842 - (oneSamplePair.cellBox!.y + oneSamplePair.cellBox!.height)
  const oneSampleCellMid = oneSampleCellTop + oneSamplePair.cellBox!.height / 2
  const oneSampleTextMid = oneSampleOverlay.textBox.y + oneSampleOverlay.textBox.h / 2
  assert(
    Math.abs(oneSampleTextMid - oneSampleCellMid) <= 4,
    `垂直居中单元格译文保持居中对齐（diff=${Math.abs(oneSampleTextMid - oneSampleCellMid).toFixed(1)}px）`
  )

  // 4) 真实 PDF：Skia Y-翻转矩阵 + 合并表头单元格 (colspan=2)
  // 用 q 1 0 0 -1 0 842 cm 将 y_top 坐标系映射回 PDF 坐标，测试 CTM 栈与合并单元格
  const colspanStream = [
    'q 1 0 0 -1 0 842 cm',
    // 外框与内部横竖线（top=100..220, left=50..500, 3列: 50, 200, 350, 500；首行合并 Col 1+2 不画 x=350）
    '0.8 w',
    '50 100 m 500 100 l S',
    '50 140 m 500 140 l S',
    '50 180 m 500 180 l S',
    '50 220 m 500 220 l S',
    '50 100 m 50 220 l S',
    '200 100 m 200 220 l S',
    '350 140 m 350 220 l S', // 仅第 2、3 行有竖线，首行 Col 1+2 合并
    '500 100 m 500 220 l S',
    'Q',
    // 文本（标准 PDF 坐标，对应 top=100..140 → y=702..742 等）
    pdfText('Model', 60, 718, 10, true),
    pdfText('Benchmark Accuracy', 260, 718, 10, true),
    pdfText('Baseline', 60, 678, 10),
    pdfText('78.4%', 220, 678, 10),
    pdfText('72.1%', 370, 678, 10),
    pdfText('Proposed', 60, 638, 10),
    pdfText('88.2%', 220, 638, 10),
    pdfText('84.6%', 370, 638, 10)
  ].join('\n')
  const pdf2Path = join(testDir, 'colspan-table.pdf')
  writeFileSync(pdf2Path, buildSinglePagePdf(colspanStream))
  const res2 = await extractPdfText(pdf2Path, { ocrMode: 'off' })
  const mergedHeader = (res2.pairs ?? []).find((p) => p.en === 'Benchmark Accuracy')
  assert(
    Boolean(mergedHeader?.cellBox) && Math.abs(mergedHeader!.cellBox!.width - 300) < 4,
    `CTM 翻转坐标与 colspan=2 合并表头准确识别（cellW=${mergedHeader?.cellBox?.width.toFixed(1)}）`
  )

  // 5) 真实 PDF：学术三线表（仅有 3 条横线，无任何竖线）
  const booktabsStream = [
    // 三线表横线：顶线 y=720，表头分隔线 y=696，底线 y=620
    '50 720 480 1.2 re f',
    '50 696 480 0.6 re f',
    '50 620 480 1.2 re f',
    // 表头
    pdfText('Method', 56, 704, 10, true),
    pdfText('Dataset Alpha', 180, 704, 10, true),
    pdfText('Dataset Beta', 310, 704, 10, true),
    pdfText('Latency', 440, 704, 10, true),
    // Row 1
    pdfText('Linear baseline', 56, 676, 10),
    pdfText('High variance', 180, 676, 10),
    pdfText('Low recall', 310, 676, 10),
    pdfText('Fast', 440, 676, 10),
    // Row 2
    pdfText('Tree ensemble', 56, 654, 10),
    pdfText('Balanced score', 180, 654, 10),
    pdfText('Good precision', 310, 654, 10),
    pdfText('Medium', 440, 654, 10),
    // Row 3
    pdfText('Neural model', 56, 632, 10),
    pdfText('Best accuracy', 180, 632, 10),
    pdfText('Best overall', 310, 632, 10),
    pdfText('Moderate', 440, 632, 10)
  ].join('\n')
  const pdf3Path = join(testDir, 'booktabs-table.pdf')
  writeFileSync(pdf3Path, buildSinglePagePdf(booktabsStream))
  const res3 = await extractPdfText(pdf3Path, { ocrMode: 'off' })
  const cells3 = (res3.pairs ?? []).filter((p) => p.layoutType === 'table-cell')
  assert(cells3.length === 16, `学术三线表无竖线时准确切分为 16 个单元格（got ${cells3.length}）`)
  assert(
    cells3.some((p) => p.en === 'Linear baseline') && cells3.some((p) => p.en === 'High variance'),
    '三线表同行不同列准确分离'
  )

  // 6) 真实 PDF：仅画行间横线（border-bottom）的现代网页表，顶行与尾行均被纳入
  const borderBottomStream = [
    '50 694 460 0.6 re f',
    '50 668 460 0.6 re f',
    '50 642 460 0.6 re f',
    pdfText('Metric', 56, 702, 10, true),
    pdfText('Control Group', 200, 702, 10, true),
    pdfText('Treatment Group', 360, 702, 10, true),
    pdfText('Mean Age', 56, 676, 10),
    pdfText('42 years', 200, 676, 10),
    pdfText('41 years', 360, 676, 10),
    pdfText('Response Rate', 56, 650, 10),
    pdfText('31 percent', 200, 650, 10),
    pdfText('58 percent', 360, 650, 10),
    pdfText('Adverse Events', 56, 624, 10),
    pdfText('Mild fatigue', 200, 624, 10),
    pdfText('None reported', 360, 624, 10)
  ].join('\n')
  const pdf4Path = join(testDir, 'border-bottom-table.pdf')
  writeFileSync(pdf4Path, buildSinglePagePdf(borderBottomStream))
  const res4 = await extractPdfText(pdf4Path, { ocrMode: 'off' })
  const cells4 = (res4.pairs ?? []).filter((p) => p.layoutType === 'table-cell')
  assert(cells4.length === 12, `仅行间横线表格准确纳入顶行与尾行共 12 个单元格（got ${cells4.length}）`)

  // 7) 无边框 3 列严格对齐表格检测
  const mkFrag = (text: string, x: number, y: number, w: number, fs = 10): PdfFrag => ({
    text,
    x,
    y,
    width: w,
    height: fs,
    fontName: 'Helvetica',
    fontSize: fs,
    page: 1
  })
  const borderlessFrags: PdfFrag[] = [
    mkFrag('Drug Class', 50, 700, 60), mkFrag('Mechanism', 200, 700, 60), mkFrag('Example', 380, 700, 50),
    mkFrag('Beta-lactam', 50, 680, 62), mkFrag('Cell wall inhibition', 200, 680, 95), mkFrag('Amoxicillin', 380, 680, 55),
    mkFrag('Macrolide', 50, 660, 50), mkFrag('Protein synthesis', 200, 660, 88), mkFrag('Azithromycin', 380, 660, 65),
    mkFrag('Fluoroquinolone', 50, 640, 82), mkFrag('DNA gyrase block', 200, 640, 92), mkFrag('Ciprofloxacin', 380, 640, 65)
  ]
  const borderlessRes = extractPageTables({
    frags: borderlessFrags,
    graphics: EMPTY_VECTOR_GRAPHICS,
    page: 1,
    pageWidth: 595,
    pageHeight: 842,
    isSlide: false
  })
  assert(
    borderlessRes.tables.length === 1 && borderlessRes.tables[0].source === 'borderless' && borderlessRes.units.length === 12,
    `无边框 3 列表格准确识别为 12 个单元格（tables=${borderlessRes.tables.length}, units=${borderlessRes.units.length}）`
  )

  // 8) 误判防护：普通双栏论文正文与单框卡片不被误识别为表格；普通页宽间距仍会切分同行独立文本框
  const twoColProse: PdfFrag[] = []
  for (let i = 0; i < 12; i++) {
    const y = 740 - i * 16
    twoColProse.push(mkFrag('This is a long left column sentence that wraps normally across lines.', 50, y, 220))
    twoColProse.push(mkFrag('This is a long right column sentence that continues the paper body.', 310, y, 220))
  }
  const proseTableRes = extractPageTables({
    frags: twoColProse,
    graphics: EMPTY_VECTOR_GRAPHICS,
    page: 1,
    pageWidth: 595,
    pageHeight: 842,
    isSlide: false,
    hasPageTwoColSplit: () => true
  })
  assert(proseTableRes.tables.length === 0, '双栏论文正文不被误识别为无边框表格')

  // 两条 <hr> 之间的单栏引文不被误识别为三线表
  const hrQuoteRes = extractPageTables({
    frags: [
      mkFrag('A single column quotation placed between two horizontal rules on the page.', 60, 680, 420),
      mkFrag('It continues onto the second line without any aligned column gutters.', 60, 664, 410)
    ],
    graphics: {
      hSegs: [{ y: 700, x1: 50, x2: 520 }, { y: 650, x1: 50, x2: 520 }],
      vSegs: [],
      filledRects: []
    },
    page: 1,
    pageWidth: 595,
    pageHeight: 842,
    isSlide: false
  })
  assert(hrQuoteRes.tables.length === 0, '两条横线间的单栏正文不被误识别为三线表')

  // buildLines 对非幻灯片页的宽水平间距也自动切分
  const splitNonSlide = buildLines({
    page: 1,
    width: 595,
    height: 842,
    hasImage: false,
    frags: [
      mkFrag('Left label', 50, 700, 50, 10),
      mkFrag('Right value', 220, 700, 60, 10)
    ]
  })
  assert(splitNonSlide.length === 2, `普通页面同行超宽间距切分为 2 个独立框（got ${splitNonSlide.length}）`)

  // 9) 多页重复表头（靠近页面顶部）不被 dropNoise 误当作页眉丢弃
  const multiPages = [1, 2, 3, 4].map((page) => ({ page, width: 595, height: 842 }))
  const repeatedHeaders = multiPages.map((pg) => ({
    bbox: { x: 50, y: 790, width: 120, height: 14, page: pg.page },
    text: 'Parameter Name',
    fontSize: 10,
    layoutType: 'table-cell' as const
  }))
  assert(dropNoise(repeatedHeaders, multiPages).length === 4, '多页表格顶部重复表头不被 dropNoise 过滤')

  // 10) 窄单元格超长译文压力测试：自动在格内折行/缩字/裁切，绝不侵入相邻空列或下一行
  const crampedPairs: ParaPair[] = [
    {
      id: 'c1',
      en: 'Long description',
      zh: '这是一段非常长的中文说明译文，应当在当前窄单元格内自动折行并在极端情况下适度缩小或裁切而绝不越界到右侧空列',
      zhStatus: 'done',
      bbox: { x: 56, y: 650, width: 80, height: 12, page: 1 },
      cellBox: { x: 50, y: 640, width: 100, height: 34, page: 1 },
      layoutType: 'table-cell',
      fontSize: 10,
      lineCount: 1,
      origin: 'text'
    },
    {
      id: 'c2',
      en: 'Centered',
      zh: '居中项',
      zhStatus: 'done',
      bbox: { x: 185, y: 651, width: 30, height: 12, page: 1 },
      cellBox: { x: 150, y: 640, width: 100, height: 34, page: 1 },
      layoutType: 'table-cell',
      fontSize: 10,
      lineCount: 1,
      origin: 'text'
    }
  ]
  const crampedOverlays = layoutPageOverlays({ pairs: crampedPairs, pageWidth: 595, pageHeight: 842, scale: 1 })
  const cramped1 = crampedOverlays.find((o) => o.id === 'c1')!
  const cramped2 = crampedOverlays.find((o) => o.id === 'c2')!
  assert(
    cramped1.textBox.x + cramped1.textBox.w <= 150 - 1 &&
      cramped1.textBox.y + cramped1.textBox.h <= (842 - 640) - 1,
    `超长译文严格锁定在自身单元格内不侵占右侧空列与下一行（box=${JSON.stringify(cramped1.textBox)}）`
  )
  const c2Center = cramped2.textBox.x + cramped2.textBox.w / 2
  assert(
    Math.abs(c2Center - 200) <= 4,
    `水平居中单元格译文保持居中（center=${c2Center.toFixed(1)} vs 200）`
  )

  // 11) 同一单元格内含多个独立项目符号段落：两者互不重叠且全部严格留在单元格内
  const multiBlockCellPairs: ParaPair[] = [
    {
      id: 'mb1',
      en: '• First bullet item inside cell',
      zh: '• 单元格内第一条说明要点',
      zhStatus: 'done',
      bbox: { x: 56, y: 690, width: 110, height: 12, page: 1 },
      cellBox: { x: 50, y: 640, width: 130, height: 70, page: 1 },
      layoutType: 'table-cell',
      fontSize: 10,
      lineCount: 1,
      origin: 'text'
    },
    {
      id: 'mb2',
      en: '• Second bullet item inside cell',
      zh: '• 单元格内第二条补充要点内容较长需要自动换行显示',
      zhStatus: 'done',
      bbox: { x: 56, y: 668, width: 110, height: 12, page: 1 },
      cellBox: { x: 50, y: 640, width: 130, height: 70, page: 1 },
      layoutType: 'table-cell',
      fontSize: 10,
      lineCount: 1,
      origin: 'text'
    }
  ]
  const multiBlockOverlays = layoutPageOverlays({
    pairs: multiBlockCellPairs,
    pageWidth: 595,
    pageHeight: 842,
    scale: 1
  })
  assertOverlaysWithinCells(
    multiBlockOverlays,
    new Map(multiBlockCellPairs.map((p) => [p.id, p])),
    '同格多条目单元格'
  )

  console.log('\nALL PDF TABLE SMOKE TESTS PASSED')
} finally {
  rmSync(testDir, { recursive: true, force: true })
}
