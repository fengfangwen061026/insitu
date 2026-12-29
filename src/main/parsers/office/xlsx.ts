import { basename } from 'node:path'
import {
  decodeHtmlEntities,
  escapeHtml,
  wrapPrintHtml,
  type ParsedRichDocument
} from '../rich/htmlTemplate'
import {
  extractTopLevelBlocks,
  loadSafeZip,
  parseRelsMap,
  readCoreTitle,
  xmlAttr
} from './ooxmlCore'

const MAX_SHEET_ROWS = 2000
const MAX_SHEET_COLS = 40

function colLettersToIndex(letters: string): number {
  let idx = 0
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64)
  }
  return Math.max(0, idx - 1)
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = /^([A-Z]{1,3})([1-9]\d{0,6})$/i.exec(ref)
  if (!m) return null
  return { col: colLettersToIndex(m[1].toUpperCase()), row: Number(m[2]) - 1 }
}

function parseDateStyleIndices(stylesXml: string | undefined): Set<number> {
  const dateStyleIds = new Set<number>()
  if (!stylesXml) return dateStyleIds
  const customDateNumFmts = new Set<number>()
  for (const m of stylesXml.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]+)"/g)) {
    const decodedCode = decodeHtmlEntities(m[2]).toLowerCase()
    if (/\[h\]/.test(decodedCode)) continue
    const code = decodedCode.replace(/"[^"]*"|\\./g, '').replace(/\[[^\]]*\]/g, '')
    if (/[ymd]/.test(code)) customDateNumFmts.add(Number(m[1]))
  }
  const cellXfs = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? ''
  const xfs = extractTopLevelBlocks(cellXfs, ['xf'])
  xfs.forEach((xf, idx) => {
    const nf = Number(xmlAttr(xf.openTag, 'numFmtId') ?? '-1')
    // Excel 内置日期格式 ID：14..22、45..47
    if ((nf >= 14 && nf <= 22) || (nf >= 45 && nf <= 47) || customDateNumFmts.has(nf)) {
      dateStyleIds.add(idx)
    }
  })
  return dateStyleIds
}

function formatExcelSerialDate(serial: number): string {
  if (!Number.isFinite(serial) || serial < 1 || serial > 100000) return String(serial)
  // Excel 1900 日期系统（含 1900 闰年偏移：基准 1899-12-30）
  const ms = Date.UTC(1899, 11, 30) + Math.round(serial * 86400 * 1000)
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return String(serial)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** XLSX 解析（支持合并单元格 mergeCells 与日期格式） */
export async function parseXlsx(filePath: string, zipInput?: Awaited<ReturnType<typeof loadSafeZip>>): Promise<ParsedRichDocument> {
  const zip = zipInput ?? await loadSafeZip(filePath)
  const wbXml = await zip.file('xl/workbook.xml')?.async('string')
  if (!wbXml) throw new Error('该表格文件（.xlsx）结构异常或已损坏，无法导入')

  const wbRels = parseRelsMap(await zip.file('xl/_rels/workbook.xml.rels')?.async('string'), 'xl')
  const dateStyleIds = parseDateStyleIndices(await zip.file('xl/styles.xml')?.async('string'))

  const sharedStrings: string[] = []
  const sstXml = await zip.file('xl/sharedStrings.xml')?.async('string')
  if (sstXml) {
    for (const si of extractTopLevelBlocks(sstXml, ['si'])) {
      const parts = [...si.inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeHtmlEntities(m[1]))
      sharedStrings.push(parts.join(''))
    }
  }

  const sheets: Array<{ name: string; path: string }> = []
  for (const m of wbXml.matchAll(/<sheet\b[^>]*>/g)) {
    const name = xmlAttr(m[0], 'name') ?? `Sheet ${sheets.length + 1}`
    const rId = xmlAttr(m[0], 'r:id')
    const target = rId ? wbRels.get(rId) : undefined
    if (target) sheets.push({ name, path: target })
  }
  if (sheets.length === 0) {
    Object.keys(zip.files)
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
      .sort()
      .forEach((p, idx) => sheets.push({ name: `Sheet ${idx + 1}`, path: p }))
  }

  const sectionHtmls: string[] = []
  const allParagraphs: string[] = []

  for (const sheet of sheets) {
    const sheetXml = await zip.file(sheet.path)?.async('string')
    if (!sheetXml) continue

    // 解析合并单元格区间（mergeCell ref="A1:C2"）
    const mergeOwners = new Uint32Array(MAX_SHEET_ROWS * MAX_SHEET_COLS)
    const cellKey = (row: number, col: number): number => row * MAX_SHEET_COLS + col
    const mergeSpans = new Map<number, { colspan: number; rowspan: number }>()
    for (const m of sheetXml.matchAll(/<mergeCell\b[^>]*ref="([^"]+)"/g)) {
      const [startRef, endRef] = m[1].split(':')
      if (!startRef || !endRef) continue
      const s = parseCellRef(startRef)
      const e = parseCellRef(endRef)
      if (!s || !e || e.row < s.row || e.col < s.col) continue
      const clippedEndRow = Math.min(e.row, MAX_SHEET_ROWS - 1)
      const clippedEndCol = Math.min(e.col, MAX_SHEET_COLS - 1)
      if (s.row >= MAX_SHEET_ROWS || s.col >= MAX_SHEET_COLS) continue
      const key = cellKey(s.row, s.col)
      mergeSpans.set(key, {
        colspan: clippedEndCol - s.col + 1,
        rowspan: clippedEndRow - s.row + 1
      })
      for (let r = s.row; r <= clippedEndRow; r++) {
        for (let c = s.col; c <= clippedEndCol; c++) {
          const cell = cellKey(r, c)
          if (mergeOwners[cell]) throw new Error('XLSX 合并单元格范围重叠')
          mergeOwners[cell] = key + 1
        }
      }
    }

    const rowBlocks = extractTopLevelBlocks(sheetXml, ['row'])
    const grid = new Map<number, Map<number, string>>()
    let maxCol = 0
    let fallbackRow = 0

    for (const rowBlk of rowBlocks) {
      if (grid.size >= MAX_SHEET_ROWS) break
      const rAttr = Number(xmlAttr(rowBlk.openTag, 'r'))
      const rowIdx = Number.isInteger(rAttr) && rAttr > 0 ? rAttr - 1 : fallbackRow
      fallbackRow = rowIdx + 1
      if (rowIdx >= MAX_SHEET_ROWS) continue

      const cells = extractTopLevelBlocks(rowBlk.inner, ['c'])
      const rowMap = new Map<number, string>()
      let fallbackCol = 0

      for (const c of cells) {
        const ref = xmlAttr(c.openTag, 'r') ?? ''
        const parsedRef = parseCellRef(ref)
        const colIdx = parsedRef ? parsedRef.col : fallbackCol
        fallbackCol = colIdx + 1
        if (colIdx >= MAX_SHEET_COLS) continue

        const cellType = xmlAttr(c.openTag, 't') ?? ''
        const styleIdx = Number(xmlAttr(c.openTag, 's') ?? '-1')
        let text = ''
        if (cellType === 's') {
          const v = c.inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1]
          text = v !== undefined ? (sharedStrings[Number(v)] ?? '') : ''
        } else if (cellType === 'inlineStr') {
          text = [...c.inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeHtmlEntities(m[1])).join('')
        } else {
          const v = c.inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1]
          text = v !== undefined ? decodeHtmlEntities(v) : ''
          if (cellType === 'b') text = text === '1' ? 'TRUE' : 'FALSE'
          else if ((!cellType || cellType === 'n') && text && dateStyleIds.has(styleIdx)) {
            text = formatExcelSerialDate(Number(text))
          }
        }

        if (text.trim()) {
          rowMap.set(colIdx, text.trim())
          if (colIdx + 1 > maxCol) maxCol = colIdx + 1
        }
      }

      if (rowMap.size > 0) grid.set(rowIdx, rowMap)
    }

    if (grid.size === 0 || maxCol === 0) continue
    const cappedCols = maxCol
    const sortedRows = [...grid.keys()].sort((a, b) => a - b)

    const renderRow = (rIdx: number, isHeader: boolean): string => {
      const rm = grid.get(rIdx)!
      const tag = isHeader ? 'th' : 'td'
      const cellsHtml: string[] = []
      for (let c = 0; c < cappedCols; c++) {
        const key = cellKey(rIdx, c)
        const owner = mergeOwners[key] - 1
        if (owner >= 0 && owner !== key) {
          // 表头跨入 tbody 时，保留 tbody 的单元格，不输出跨区段的 rowspan。
          if (isHeader || Math.floor(owner / MAX_SHEET_COLS) !== sortedRows[0]) continue
        }
        const span = mergeSpans.get(key)
        const attrs: string[] = []
        if (span && span.colspan > 1) attrs.push(`colspan="${Math.min(span.colspan, cappedCols - c)}"`)
        if (span && span.rowspan > 1 && rIdx !== sortedRows[0]) {
          const rowspan = sortedRows.filter((row) => row >= rIdx && row <= rIdx + span.rowspan - 1).length
          if (rowspan > 1) attrs.push(`rowspan="${rowspan}"`)
        }
        cellsHtml.push(`<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}>${escapeHtml(rm.get(c) ?? '')}</${tag}>`)
      }
      return `<tr>${cellsHtml.join('')}</tr>`
    }

    const thead = `<thead>${renderRow(sortedRows[0], true)}</thead>`
    const tbody = sortedRows
      .slice(1)
      .map((rIdx) => renderRow(rIdx, false))
      .join('')
    const note =
      rowBlocks.length > MAX_SHEET_ROWS
        ? `<p class="sheet-note">数据量较大，仅渲染前 ${MAX_SHEET_ROWS} 行（共 ${rowBlocks.length} 行）。</p>`
        : ''
    sectionHtmls.push(
      `<section class="sheet-section"><h2 class="sheet-title">${escapeHtml(sheet.name)}</h2><table>${thead}<tbody>${tbody}</tbody></table>${note}</section>`
    )
    allParagraphs.push(`[${sheet.name}]`)
    for (const rIdx of sortedRows) {
      const rm = grid.get(rIdx)!
      const vals = Array.from({ length: cappedCols }, (_, c) => rm.get(c) ?? '').filter(Boolean)
      if (vals.length) allParagraphs.push(vals.join(' | '))
    }
  }

  const coreTitle = await readCoreTitle(zip)
  const title = coreTitle || basename(filePath)
  const html = wrapPrintHtml(sectionHtmls.join('\n'), { title, mode: 'spreadsheet' })
  return { title, html, paragraphs: allParagraphs }
}
