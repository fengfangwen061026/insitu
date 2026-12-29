import { basename } from 'node:path'
import { escapeHtml, wrapPrintHtml, type ParsedRichDocument } from '../rich/htmlTemplate'
import { decodeByCodepage } from './ole2'

/* ============ RTF 富文本解析（支持 ansicpg 多字节编码、colortbl、样式栈与表格） ============ */

const SKIP_RTF_DESTINATIONS = new Set([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'header',
  'footer',
  'headerl',
  'headerr',
  'headerf',
  'footerl',
  'footerr',
  'footerf',
  'listtable',
  'listoverridetable',
  'revtbl',
  'rsidtbl',
  'generator',
  'datastore',
  'themedata',
  'colorschememapping',
  'latentstyles',
  'mmathPr',
  'fldinst'
])

interface RtfGroupState {
  skip: boolean
  uc: number
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  fontSizePt: number
  colorIdx: number
}

interface RtfParaBuffer {
  htmlParts: string[]
  textParts: string[]
  align?: 'left' | 'center' | 'right' | 'justify'
  inTable: boolean
}

function parseRtfColorTable(raw: string): string[] {
  const colors: string[] = ['']
  const match = raw.match(/\{\\colortbl\b([^}]*)\}/)
  if (!match) return colors
  const entries = match[1].split(';')
  for (let idx = 0; idx < entries.length - 1; idx++) {
    const entry = entries[idx].trim()
    if (!entry) {
      if (idx > 0) colors.push('')
      continue
    }
    const r = Number(entry.match(/\\red(\d+)/)?.[1] ?? 0)
    const g = Number(entry.match(/\\green(\d+)/)?.[1] ?? 0)
    const b = Number(entry.match(/\\blue(\d+)/)?.[1] ?? 0)
    const hex =
      '#' +
      [r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')
    if (idx === 0) colors[0] = hex
    else colors.push(hex)
  }
  return colors
}

export function parseRtf(raw: string, filePath: string): ParsedRichDocument {
  const cpgMatch = raw.match(/\\ansicpg(\d+)/)
  const codepage = cpgMatch ? Number(cpgMatch[1]) : 1252
  const colorTable = parseRtfColorTable(raw)

  const stack: RtfGroupState[] = [
    {
      skip: false,
      uc: 1,
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      fontSizePt: 11,
      colorIdx: 0
    }
  ]

  const htmlBlocks: string[] = []
  const paragraphs: string[] = []
  let curPara: RtfParaBuffer = { htmlParts: [], textParts: [], inTable: false }
  let pendingHexBytes: number[] = []
  let currentTableRows: string[][] = []
  let currentTableCells: string[] = []
  let currentTableCellTexts: string[] = []

  let bufferedStyleKey = ''
  let bufferedOpen = ''
  let bufferedClose = ''
  let bufferedText = ''
  const flushStyledText = (): void => {
    if (bufferedText) curPara.htmlParts.push(`${bufferedOpen}${escapeHtml(bufferedText)}${bufferedClose}`)
    bufferedStyleKey = ''
    bufferedOpen = ''
    bufferedClose = ''
    bufferedText = ''
  }
  const appendStyledText = (text: string, state: RtfGroupState): void => {
    if (!text) return
    curPara.textParts.push(text)
    const styles: string[] = []
    if (Math.abs(state.fontSizePt - 11) > 1 && state.fontSizePt >= 7 && state.fontSizePt <= 48) {
      styles.push(`font-size:${state.fontSizePt.toFixed(1)}pt`)
    }
    const color = colorTable[state.colorIdx]
    if (color && color !== '#000000' && color !== '#ffffff') styles.push(`color:${color}`)
    const key = `${state.bold}|${state.italic}|${state.underline}|${state.strike}|${styles.join(';')}`
    if (bufferedText && key !== bufferedStyleKey) flushStyledText()
    if (!bufferedText) {
      bufferedStyleKey = key
      const opens: string[] = []
      const closes: string[] = []
      if (styles.length > 0) {
        opens.push(`<span style="${styles.join(';')}">`)
        closes.unshift('</span>')
      }
      if (state.bold) {
        opens.push('<strong>')
        closes.unshift('</strong>')
      }
      if (state.italic) {
        opens.push('<em>')
        closes.unshift('</em>')
      }
      if (state.underline) {
        opens.push('<u>')
        closes.unshift('</u>')
      }
      if (state.strike) {
        opens.push('<del>')
        closes.unshift('</del>')
      }
      bufferedOpen = opens.join('')
      bufferedClose = closes.join('')
    }
    bufferedText += text
  }

  const flushHexBytes = (state: RtfGroupState): void => {
    if (pendingHexBytes.length === 0) return
    const decoded = decodeByCodepage(new Uint8Array(pendingHexBytes), codepage)
    pendingHexBytes = []
    if (!state.skip) appendStyledText(decoded, state)
  }

  const flushTable = (): void => {
    if (currentTableRows.length === 0) return
    const rowsHtml = currentTableRows.map((cells) => `<tr>${cells.join('')}</tr>`).join('')
    htmlBlocks.push(`<table><tbody>${rowsHtml}</tbody></table>`)
    currentTableRows = []
  }

  const flushParagraph = (): void => {
    flushStyledText()
    const text = curPara.textParts.join('').replace(/[ \t]+/g, ' ').trim()
    const innerHtml = curPara.htmlParts.join('').trim()
    const align = curPara.align
    curPara = { htmlParts: [], textParts: [], inTable: curPara.inTable }
    if (!text && !innerHtml) return
    flushTable()
    paragraphs.push(text)
    const alignAttr = align && align !== 'left' ? ` style="text-align:${align}"` : ''
    if (htmlBlocks.length === 0 && text.length <= 80) {
      htmlBlocks.push(`<h1${alignAttr}>${innerHtml}</h1>`)
    } else {
      htmlBlocks.push(`<p${alignAttr}>${innerHtml}</p>`)
    }
  }

  let i = 0
  const len = raw.length

  while (i < len) {
    const ch = raw[i]
    const top = stack[stack.length - 1]

    if (ch === '{') {
      flushHexBytes(top)
      stack.push({ ...top })
      i++
      continue
    }
    if (ch === '}') {
      flushHexBytes(top)
      if (stack.length > 1) stack.pop()
      i++
      continue
    }
    if (ch === '\r' || ch === '\n') {
      i++
      continue
    }
    if (ch === '\\') {
      i++
      if (i >= len) break
      const next = raw[i]

      // 连续 \'hh 多字节序列先缓冲，便于 GBK/Big5/Shift-JIS 正确解码
      if (next === "'" && i + 2 < len) {
        const byte = parseInt(raw.slice(i + 1, i + 3), 16)
        if (!top.skip && Number.isFinite(byte)) {
          pendingHexBytes.push(byte)
        }
        i += 3
        continue
      }

      flushHexBytes(top)

      if (next === '*' && i + 1 < len) {
        top.skip = true
        i++
        continue
      }
      if (next === '\\' || next === '{' || next === '}') {
        if (!top.skip) appendStyledText(next, top)
        i++
        continue
      }
      if (next === '~') {
        if (!top.skip) appendStyledText(' ', top)
        i++
        continue
      }
      if (next === '-' || next === '_') {
        if (!top.skip) appendStyledText('-', top)
        i++
        continue
      }
      if (next === '\r' || next === '\n') {
        if (!top.skip) flushParagraph()
        i++
        continue
      }

      let word = ''
      while (i < len && /[a-zA-Z]/.test(raw[i])) {
        word += raw[i]
        i++
      }
      let paramStr = ''
      if (i < len && (raw[i] === '-' || /\d/.test(raw[i]))) {
        if (raw[i] === '-') {
          paramStr += '-'
          i++
        }
        while (i < len && /\d/.test(raw[i])) {
          paramStr += raw[i]
          i++
        }
      }
      if (i < len && raw[i] === ' ') i++

      if (SKIP_RTF_DESTINATIONS.has(word)) {
        top.skip = true
        continue
      }
      if (word === 'uc' && paramStr) {
        top.uc = Math.max(0, Number(paramStr))
        continue
      }
      if (top.skip) continue

      const paramNum = paramStr ? Number(paramStr) : undefined
      if (word === 'plain') {
        top.bold = false
        top.italic = false
        top.underline = false
        top.strike = false
        top.fontSizePt = 11
        top.colorIdx = 0
      } else if (word === 'b') {
        top.bold = paramNum !== 0
      } else if (word === 'i') {
        top.italic = paramNum !== 0
      } else if (word === 'ul') {
        top.underline = paramNum !== 0
      } else if (word === 'ulnone') {
        top.underline = false
      } else if (word === 'strike') {
        top.strike = paramNum !== 0
      } else if (word === 'fs' && paramNum && paramNum > 0) {
        top.fontSizePt = paramNum / 2
      } else if (word === 'cf' && paramNum !== undefined && paramNum >= 0) {
        top.colorIdx = paramNum
      } else if (word === 'pard') {
        curPara.align = undefined
        curPara.inTable = false
      } else if (word === 'qc') {
        curPara.align = 'center'
      } else if (word === 'qr') {
        curPara.align = 'right'
      } else if (word === 'qj') {
        curPara.align = 'justify'
      } else if (word === 'ql') {
        curPara.align = 'left'
      } else if (word === 'trowd' || word === 'intbl') {
        curPara.inTable = true
      } else if (word === 'cell') {
        flushStyledText()
        const cellHtml = curPara.htmlParts.join('').trim()
        const cellText = curPara.textParts.join('').replace(/[ \t]+/g, ' ').trim()
        const tag = currentTableRows.length === 0 ? 'th' : 'td'
        currentTableCells.push(`<${tag}>${cellHtml}</${tag}>`)
        if (cellText) currentTableCellTexts.push(cellText)
        curPara = { htmlParts: [], textParts: [], inTable: true }
      } else if (word === 'row') {
        flushStyledText()
        if (currentTableCells.length > 0) {
          currentTableRows.push(currentTableCells)
          if (currentTableCellTexts.length > 0) {
            paragraphs.push(currentTableCellTexts.join(' | '))
          }
        }
        currentTableCells = []
        currentTableCellTexts = []
        curPara = { htmlParts: [], textParts: [], inTable: false }
      } else if (word === 'u' && paramNum !== undefined) {
        let code = paramNum
        if (code < 0) code += 65536
        if (code >= 0 && code <= 0xffff) appendStyledText(String.fromCharCode(code), top)
        let skipped = 0
        while (skipped < top.uc && i < len) {
          if (raw[i] === '\\' && raw[i + 1] === "'" && i + 3 < len) {
            i += 4
          } else if (raw[i] === '{' || raw[i] === '}') {
            break
          } else {
            i++
          }
          skipped++
        }
      } else if (word === 'par' || word === 'page') {
        if (!curPara.inTable) flushParagraph()
        else {
          flushStyledText()
          curPara.htmlParts.push('<br>')
          curPara.textParts.push(' ')
        }
      } else if (word === 'line') {
        flushStyledText()
        curPara.htmlParts.push('<br>')
        curPara.textParts.push('\n')
      } else if (word === 'tab') {
        appendStyledText(' ', top)
      } else if (word === 'emdash') {
        appendStyledText('—', top)
      } else if (word === 'endash') {
        appendStyledText('–', top)
      } else if (word === 'lquote') {
        appendStyledText('‘', top)
      } else if (word === 'rquote') {
        appendStyledText('’', top)
      } else if (word === 'ldblquote') {
        appendStyledText('“', top)
      } else if (word === 'rdblquote') {
        appendStyledText('”', top)
      } else if (word === 'bullet') {
        appendStyledText('• ', top)
      }
      continue
    }

    flushHexBytes(top)
    if (!top.skip) appendStyledText(ch, top)
    i++
  }

  flushHexBytes(stack[stack.length - 1])
  if (currentTableCells.length > 0) {
    currentTableRows.push(currentTableCells)
    if (currentTableCellTexts.length > 0) paragraphs.push(currentTableCellTexts.join(' | '))
  }
  flushTable()
  flushParagraph()

  const title = paragraphs[0] && paragraphs[0].length <= 80 ? paragraphs[0] : basename(filePath)
  return {
    title,
    html: wrapPrintHtml(htmlBlocks.join('\n'), { title, mode: 'document' }),
    paragraphs
  }
}
