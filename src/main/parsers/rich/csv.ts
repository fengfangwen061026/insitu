import { basename, extname } from 'node:path'
import { escapeHtml, wrapPrintHtml, type ParsedRichDocument } from './htmlTemplate'

const MAX_CSV_ROWS = 2500

function parseCsvRows(raw: string, delimiter: string): string[][] {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(cell.trim())
      cell = ''
    } else if (ch === '\n') {
      row.push(cell.trim())
      if (row.some((c) => c.length > 0)) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  row.push(cell.trim())
  if (row.some((c) => c.length > 0)) rows.push(row)
  return rows
}

export function parseCsvToHtml(raw: string, sourcePath: string, explicitDelimiter?: string): ParsedRichDocument {
  const ext = extname(sourcePath).toLowerCase()
  let delimiter = explicitDelimiter ?? (ext === '.tsv' ? '\t' : ',')
  if (!explicitDelimiter && ext !== '.tsv') {
    const firstLine = raw.split(/\r?\n/, 1)[0] ?? ''
    if (!firstLine.includes(',') && firstLine.includes('\t')) delimiter = '\t'
    else if (!firstLine.includes(',') && firstLine.includes(';')) delimiter = ';'
  }

  const allRows = parseCsvRows(raw, delimiter)
  const title = basename(sourcePath)
  const truncated = allRows.length > MAX_CSV_ROWS
  const rows = truncated ? allRows.slice(0, MAX_CSV_ROWS) : allRows
  const colCount = rows.reduce((m, r) => Math.max(m, r.length), 0)

  const header = rows[0] ?? []
  const dataRows = rows.slice(1)
  const theadHtml =
    header.length > 0
      ? `<thead><tr>${Array.from({ length: colCount }, (_, idx) => `<th>${escapeHtml(header[idx] ?? '')}</th>`).join('')}</tr></thead>`
      : ''
  const tbodyHtml = dataRows
    .map(
      (r) =>
        `<tr>${Array.from({ length: colCount }, (_, idx) => `<td>${escapeHtml(r[idx] ?? '')}</td>`).join('')}</tr>`
    )
    .join('')
  const noteHtml = truncated ? `<p class="sheet-note">数据量较大，仅渲染前 ${MAX_CSV_ROWS} 行（共 ${allRows.length} 行）。</p>` : ''
  const bodyHtml = `<section class="sheet-section"><h2 class="sheet-title">${escapeHtml(title)}</h2><table>${theadHtml}<tbody>${tbodyHtml}</tbody></table>${noteHtml}</section>`

  const paragraphs = rows
    .map((r) => r.filter(Boolean).join(' | '))
    .filter((line) => line.length > 0)

  return {
    title,
    html: wrapPrintHtml(bodyHtml, { title, mode: 'spreadsheet' }),
    paragraphs
  }
}
